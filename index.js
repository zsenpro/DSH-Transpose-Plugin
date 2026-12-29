/**
 * Host half of @yg/dsh-session-mover.
 *
 * DSH accounts a conversation to a workspace in the workspace registry. Moving
 * a conversation across workspaces is therefore a membership change: detach it
 * from its current workspace and attach it to the target one. The session log,
 * its recorded working directory and its history stay untouched.
 */

const API_PREFIX = '/yg-session-mover/api'
const MAX_BODY_BYTES = 64 * 1024

export const inject = ['webServer', 'workspaceRegistry']

export function apply(ctx) {
  // Serialize moves so two quick drops cannot interleave detach/attach pairs.
  let queue = Promise.resolve()
  const enqueue = (task) => {
    const run = queue.then(task, task)
    queue = run.then(
      () => undefined,
      () => undefined,
    )
    return run
  }

  ctx.effect(
    () =>
      ctx.webServer.register({
        kind: 'prefix',
        path: API_PREFIX,
        auth: 'required',
        handler: (req, res) => handle(ctx, req, res, enqueue),
      }),
    'yg-session-mover: cross-workspace move endpoint',
  )
}

async function handle(ctx, req, res, enqueue) {
  if (req.method !== 'POST') {
    sendJson(res, 405, { ok: false, error: { code: 'method-not-allowed', message: 'POST only' } })
    return
  }
  const pathname = new URL(req.url ?? '/', 'http://dsh.internal').pathname
  const method = pathname.slice(API_PREFIX.length).replace(/^\/+/, '')
  try {
    const payload = await readJsonBody(req)
    if (method === 'move') {
      sendJson(res, 200, await enqueue(() => moveSession(ctx, payload)))
      return
    }
    if (method === 'peek') {
      sendJson(res, 200, peekSession(ctx, payload))
      return
    }
    sendJson(res, 404, {
      ok: false,
      error: { code: 'unknown-method', message: method === '' ? 'name a method' : `unknown method '${method}'` },
    })
  } catch (error) {
    sendJson(res, 200, { ok: false, error: toErrorInfo(error) })
  }
}

/* ------------------------------------------------------------------ move -- */

export async function moveSession(ctx, input) {
  const sessionId = asId(input?.sessionId)
  const targetWorkspaceId = asId(input?.targetWorkspaceId)
  if (sessionId === undefined) return fail('bad-request', 'sessionId is required')
  if (targetWorkspaceId === undefined) return fail('bad-request', 'targetWorkspaceId is required')

  const registry = ctx.workspaceRegistry
  const target = registry.get(targetWorkspaceId)
  if (target === undefined) return fail('unknown-workspace', `no workspace with id '${targetWorkspaceId}'`)

  const owner = resolveOwner(registry, sessionId)
  if (owner !== undefined && owner.id === target.id) {
    return { ok: true, moved: false, reason: 'already-there', workspace: describeWorkspace(target) }
  }

  let detached = false
  try {
    if (owner !== undefined) {
      await owner.detachSession(sessionId)
      detached = true
    }
    await target.attachSession(sessionId)
  } catch (error) {
    const rollback = { attempted: false, ok: null }
    if (detached && owner !== undefined) {
      rollback.attempted = true
      try {
        await owner.attachSession(sessionId)
        rollback.ok = true
      } catch (rollbackError) {
        rollback.ok = false
        rollback.error = toErrorInfo(rollbackError)
      }
    }
    return { ok: false, error: { ...toErrorInfo(error), code: 'attach-rejected' }, rollback }
  }

  return {
    ok: true,
    moved: true,
    from: owner === undefined ? null : describeWorkspace(owner),
    to: describeWorkspace(target),
  }
}

export function peekSession(ctx, input) {
  const sessionId = asId(input?.sessionId)
  if (sessionId === undefined) return fail('bad-request', 'sessionId is required')
  const owner = resolveOwner(ctx.workspaceRegistry, sessionId)
  return {
    ok: true,
    sessionId,
    workspace: owner === undefined ? null : describeWorkspace(owner),
  }
}

function resolveOwner(registry, sessionId) {
  if (typeof registry.resolveBySession === 'function') return registry.resolveBySession(sessionId)
  return registry.list().find((workspace) => workspace.sessionIds.includes(sessionId))
}

function describeWorkspace(workspace) {
  return {
    workspaceId: workspace.id,
    title: workspace.title,
    defaultEnvironmentId: workspace.defaultEnvironmentId,
  }
}

/* --------------------------------------------------------------- helpers -- */

async function readJsonBody(req) {
  const chunks = []
  let total = 0
  for await (const chunk of req) {
    total += chunk.length
    if (total > MAX_BODY_BYTES) throw codedError('bad-request', 'the request body is too large')
    chunks.push(chunk)
  }
  if (chunks.length === 0) return {}
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'))
  } catch {
    throw codedError('bad-request', 'the request body is not JSON')
  }
}

function sendJson(res, status, value) {
  res.statusCode = status
  res.setHeader('content-type', 'application/json; charset=utf-8')
  res.setHeader('cache-control', 'no-store')
  res.end(JSON.stringify(value))
}

function asId(value) {
  return typeof value === 'string' && value !== '' ? value : undefined
}

function codedError(code, message) {
  const error = new Error(message)
  error.code = code
  return error
}

function fail(code, message) {
  return { ok: false, error: { code, message } }
}

function toErrorInfo(error) {
  if (error !== null && typeof error === 'object') {
    return {
      code: typeof error.code === 'string' ? error.code : 'internal',
      message: typeof error.message === 'string' ? error.message : String(error),
    }
  }
  return { code: 'internal', message: String(error) }
}

export const internals = { moveSession, peekSession }
