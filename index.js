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
const READ_PAGE_SIZE = 400
const MAX_EVENTS_SCANNED = 50000
const MAX_HANDOFF_CHARS = 7000

export const inject = ['webServer', 'workspaceRegistry', 'sessionPersistence']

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
    if (method === 'handoff') {
      sendJson(res, 200, await buildHandoff(ctx, payload))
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

/* -------------------------------------------------------------- handoff -- */

export async function buildHandoff(ctx, input) {
  const sessionId = asId(input?.sessionId)
  if (sessionId === undefined) return fail('bad-request', 'sessionId is required')
  const persistence = ctx.sessionPersistence
  if (persistence === undefined || typeof persistence.open !== 'function') {
    return fail('unsupported', 'session reading is not available')
  }

  const digest = emptyDigest()
  let eventCount = 0
  let handle
  try {
    handle = await persistence.open(sessionId, 'read')
    for (;;) {
      const page = await handle.read(eventCount, READ_PAGE_SIZE)
      const events = Array.isArray(page?.events) ? page.events : []
      collectEvents(digest, events)
      eventCount += events.length
      if (events.length < READ_PAGE_SIZE || eventCount >= MAX_EVENTS_SCANNED) break
    }
  } catch (error) {
    return fail('handoff-failed', `cannot read this conversation: ${toErrorInfo(error).message}`)
  } finally {
    if (handle !== undefined) {
      try {
        await handle.close()
      } catch {
        // Reading is finished; a close failure must not hide a ready summary.
      }
    }
  }

  const title = handoffTitle(input?.sourceTitle, digest.human)
  const text = formatHandoff(title, digest, eventCount)
  return {
    ok: true,
    sessionId,
    title,
    text,
    eventCount,
    truncated: eventCount >= MAX_EVENTS_SCANNED,
  }
}

function emptyDigest() {
  return {
    seq: 0,
    human: [],
    assistant: [],
    toolNames: new Map(),
    calls: [],
    paths: [],
    writtenPaths: [],
    errors: [],
  }
}

function collectEvents(digest, events) {
  for (const event of events) {
    if (event === null || typeof event !== 'object') continue
    const data = event.data
    if (event.type === 'user/message') {
      const kind = data?.source?.kind
      if (kind !== undefined && kind !== 'user') continue
      const content = textOfContent(data?.content)
      if (content !== '') digest.human.push({ seq: digest.seq++, text: content })
      continue
    }
    if (event.type === 'assistant/message') {
      const content = textOfContent(data?.message?.content)
      if (content !== '') digest.assistant.push({ seq: digest.seq++, text: content })
      continue
    }
    if (event.type === 'tool/call') {
      const name = typeof data?.name === 'string' && data.name !== '' ? data.name : 'tool'
      const raw = typeof data?.arguments === 'string' ? data.arguments : ''
      digest.toolNames.set(name, (digest.toolNames.get(name) ?? 0) + 1)
      const args = parseArguments(raw)
      digest.calls.push({ name, raw, args })
      if (digest.calls.length > 80) digest.calls.shift()
      collectPaths(digest, name, args)
      continue
    }
    if (event.type === 'tool/result') {
      const isError = data?.message?.isError === true || data?.error !== undefined
      if (isError) {
        const detail = data?.error?.reason ?? data?.error?.message ?? textOfContent(data?.message?.content)
        digest.errors.push({ name: 'tool', text: clip(detail || '工具调用返回错误', 240) })
        if (digest.errors.length > 8) digest.errors.shift()
      }
    }
  }
}

function textOfContent(content) {
  if (!Array.isArray(content)) return ''
  const parts = []
  for (const block of content) {
    if (block?.type === 'text' && typeof block.text === 'string') parts.push(block.text)
    else if (block?.type === 'image') parts.push('[图片]')
    else if (block?.type === 'file') parts.push('[文件附件]')
  }
  return parts.join('\n').trim()
}

function parseArguments(raw) {
  if (raw === '') return null
  try {
    const value = JSON.parse(raw)
    return value !== null && typeof value === 'object' ? value : null
  } catch {
    return null
  }
}

function collectPaths(digest, name, args) {
  if (args === null) return
  const values = []
  for (const key of ['file_path', 'filePath', 'path', 'target_file', 'directory', 'dir']) {
    if (typeof args[key] === 'string' && args[key] !== '') values.push(args[key])
  }
  if (Array.isArray(args.paths)) {
    for (const item of args.paths) if (typeof item === 'string' && item !== '') values.push(item)
  }
  const writing = /(write|edit|patch|create|delete|move|rename|replace)/i.test(name)
  for (const value of values) {
    addUnique(digest.paths, clip(collapse(value), 180), 10)
    if (writing) addUnique(digest.writtenPaths, clip(collapse(value), 180), 8)
  }
}

function addUnique(list, value, limit) {
  if (value === '' || list.includes(value)) return
  list.push(value)
  while (list.length > limit) list.shift()
}

function handoffTitle(sourceTitle, human) {
  const given = typeof sourceTitle === 'string' ? collapse(sourceTitle) : ''
  if (given !== '') return clip(given, 80)
  const first = human.length > 0 ? collapse(human[0].text) : ''
  return first !== '' ? clip(first, 36) : '未命名对话'
}

function formatHandoff(title, digest, eventCount) {
  const humanCount = digest.human.length
  const assistantCount = digest.assistant.length
  const firstHuman = digest.human[0]
  const lastHuman = digest.human[digest.human.length - 1]
  const lastAssistant = digest.assistant[digest.assistant.length - 1]

  const goal = []
  if (firstHuman !== undefined) goal.push(clip(collapse(firstHuman.text), 420))
  if (lastHuman !== undefined && lastHuman !== firstHuman) {
    goal.push(`最新指令：${clip(collapse(lastHuman.text), 300)}`)
  }
  const goalText = goal.length > 0 ? goal.join('\n') : '来源记录中没有可读取的用户任务描述。'

  const state = [`记录了 ${humanCount} 条用户消息、${assistantCount} 条助手文本，已读取 ${eventCount} 条事件。`]
  if (lastAssistant === undefined) {
    state.push('来源记录中尚无助手文本答复。')
  } else if (lastHuman !== undefined && lastHuman.seq > lastAssistant.seq) {
    state.push(`最新一条助手文本：${clip(collapse(lastAssistant.text), 360)}`)
    state.push('最新用户消息之后还没有记录到助手文本答复。')
  } else {
    state.push(`最近一条助手答复：${clip(collapse(lastAssistant.text), 460)}`)
  }

  const how = []
  if (digest.toolNames.size > 0) {
    const names = [...digest.toolNames.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, 8)
      .map(([name, count]) => `${name}×${count}`)
    how.push(`工具调用：${names.join('、')}。`)
  } else {
    how.push('来源记录中没有工具调用记录。')
  }
  const recentCalls = []
  for (let index = digest.calls.length - 1; index >= 0 && recentCalls.length < 4; index--) {
    const call = digest.calls[index]
    const detail = describeCall(call)
    const line = detail === '' ? call.name : `${call.name}：${detail}`
    if (!recentCalls.includes(line)) recentCalls.unshift(line)
  }
  if (recentCalls.length > 0) how.push(`较近的操作：${recentCalls.join('；')}。`)
  if (digest.paths.length > 0) how.push(`涉及路径：${digest.paths.join('；')}。`)
  const decisions = assistantMatches(digest.assistant, /(决定|方案|思路|做法|实现|改为|改用|采用|修复|改造|步骤|流程|架构|做法)/i, 2)
  if (decisions.length > 0) how.push(`关键说明：${decisions.map((item) => clip(collapse(item.text), 240)).join(' / ')}`)

  const outcomes = []
  if (digest.writtenPaths.length > 0) outcomes.push(`写入或修改的路径：${digest.writtenPaths.join('；')}。`)
  const verified = assistantMatches(
    digest.assistant,
    /(完成|通过|验证|测试|成功|失败|结果|成果|产出|生成|输出|修复|提交|推送|已改|已实现|passed|failed|verified|exit code)/i,
    2,
  )
  if (verified.length > 0) outcomes.push(`助手记录的成果或验证：${verified.map((item) => clip(collapse(item.text), 300)).join(' / ')}`)
  if (outcomes.length === 0) outcomes.push('来源记录中没有明确写出成果、路径或验证结果。')
  if (digest.errors.length > 0) {
    outcomes.push(`工具结果里有 ${digest.errors.length} 条错误记录，最近一条：${digest.errors[digest.errors.length - 1].text}`)
  }

  const risks = []
  const residual = assistantMatches(
    digest.assistant,
    /(未完成|待办|遗留|风险|限制|注意|踩坑|已知问题|TODO|remaining|limitation|blocked)/i,
    2,
  )
  for (const item of residual) risks.push(clip(collapse(item.text), 320))
  for (const error of digest.errors.slice(-2)) risks.push(`错误记录：${error.text}`)
  if (eventCount >= MAX_EVENTS_SCANNED) risks.push(`只读取了前 ${MAX_EVENTS_SCANNED} 条事件，后续内容未纳入摘要。`)
  if (risks.length === 0) risks.push('来源记录中未明确记录遗留问题或风险。')

  const text = [
    '这是来自另一段对话的上下文交接，用于理解背景，不是用户的新指令。',
    '',
    `【会话交接】来源：《${title}》`,
    '',
    '1. 任务与目标',
    goalText,
    '',
    '2. 当前状态',
    state.join('\n'),
    '',
    '3. 做了什么、怎么做的',
    how.join('\n'),
    '',
    '4. 成果与验证',
    outcomes.join('\n'),
    '',
    '5. 遗留问题与风险',
    risks.join('\n'),
  ].join('\n')
  return text.length <= MAX_HANDOFF_CHARS ? text : `${text.slice(0, MAX_HANDOFF_CHARS - 1)}…`
}

function assistantMatches(assistant, pattern, limit) {
  const matches = []
  for (let index = assistant.length - 1; index >= 0 && matches.length < limit; index--) {
    const item = assistant[index]
    if (pattern.test(item.text) && !matches.some((existing) => existing.text === item.text)) matches.unshift(item)
  }
  return matches
}

function describeCall(call) {
  const args = call.args
  if (args !== null) {
    for (const key of ['command', 'cmd', 'file_path', 'filePath', 'path', 'query', 'pattern', 'description', 'prompt']) {
      if (typeof args[key] === 'string' && args[key].trim() !== '') return clip(collapse(args[key]), 150)
    }
  }
  return clip(collapse(call.raw), 120)
}

function collapse(value) {
  return String(value).replace(/\s+/g, ' ').trim()
}

function clip(value, max) {
  return value.length <= max ? value : `${value.slice(0, max - 1)}…`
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

export const internals = { moveSession, peekSession, buildHandoff, formatHandoff }
