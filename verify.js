/**
 * Offline proof for the workspace-membership move path. Uses an in-memory
 * registry shaped like DSH's Workspace / WorkspaceRegistry faces. Nothing under
 * the live `.dsh` home is touched.
 */

import { moveSession, peekSession } from './index.js'

const checks = []
function check(name, condition, detail) {
  checks.push({ name, ok: condition === true, detail })
  console.log(`${condition === true ? 'PASS' : 'FAIL'}  ${name}${detail === undefined ? '' : `  — ${detail}`}`)
}

function createWorkspace(id, title, sessionIds = []) {
  const workspace = {
    id,
    title,
    defaultEnvironmentId: `env-${id}`,
    sessionIds: [...sessionIds],
    async attachSession(sessionId) {
      if (!this.sessionIds.includes(sessionId)) this.sessionIds.unshift(sessionId)
    },
    async detachSession(sessionId) {
      this.sessionIds = this.sessionIds.filter((candidate) => candidate !== sessionId)
    },
  }
  return workspace
}

function createRegistry(workspaces) {
  return {
    get: (id) => workspaces.find((workspace) => workspace.id === id),
    list: () => [...workspaces],
    resolveBySession: (sessionId) => workspaces.find((workspace) => workspace.sessionIds.includes(sessionId)),
  }
}

async function main() {
  const alpha = await createWorkspace('alpha', 'Alpha', ['s1', 's2'])
  const beta = await createWorkspace('beta', 'Beta', ['s3'])
  const registry = createRegistry([alpha, beta])
  const ctx = { workspaceRegistry: registry }

  const beforeAlpha = [...alpha.sessionIds]
  const beforeBeta = [...beta.sessionIds]
  const result = await moveSession(ctx, { sessionId: 's1', targetWorkspaceId: 'beta' })
  check('move reports success', result.ok === true && result.moved === true, JSON.stringify(result))
  check('source workspace loses the session', !alpha.sessionIds.includes('s1'))
  check('source workspace keeps remaining order', alpha.sessionIds.join(',') === 's2')
  check('target workspace receives the session first', beta.sessionIds[0] === 's1', beta.sessionIds.join(','))
  check('target workspace keeps existing sessions', beta.sessionIds.includes('s3'))
  check('result carries both workspaces', result.from?.workspaceId === 'alpha' && result.to?.workspaceId === 'beta')

  const again = await moveSession(ctx, { sessionId: 's1', targetWorkspaceId: 'beta' })
  check('moving to the same workspace is a no-op', again.ok === true && again.moved === false && again.reason === 'already-there', JSON.stringify(again))
  check('same-workspace no-op preserves order', beta.sessionIds[0] === 's1' && alpha.sessionIds.join(',') === 's2')

  const peeked = peekSession(ctx, { sessionId: 's1' })
  check('peek resolves current owner', peeked.ok === true && peeked.workspace?.workspaceId === 'beta', JSON.stringify(peeked))

  // Failure path: target attach throws after detach; owner must be restored.
  const gamma = createWorkspace('gamma', 'Gamma', ['s9'])
  gamma.attachSession = async () => {
    throw new Error('attach refused by target')
  }
  const delta = createWorkspace('delta', 'Delta', ['s8'])
  const failingRegistry = createRegistry([delta, gamma])
  const failingCtx = { workspaceRegistry: failingRegistry }
  const failed = await moveSession(failingCtx, { sessionId: 's8', targetWorkspaceId: 'gamma' })
  check('attach failure is reported', failed.ok === false && failed.error?.code === 'attach-rejected', JSON.stringify(failed))
  check('rollback restores the original owner membership', delta.sessionIds.join(',') === 's8')
  check('failed target stays unchanged', gamma.sessionIds.join(',') === 's9')

  // Validation paths.
  const missing = await moveSession(ctx, { sessionId: 's1' })
  check('missing target is rejected', missing.ok === false && missing.error?.code === 'bad-request')
  const unknown = await moveSession(ctx, { sessionId: 's1', targetWorkspaceId: 'nope' })
  check('unknown target is rejected', unknown.ok === false && unknown.error?.code === 'unknown-workspace')

  // Order within the source workspace is untouched by the move path.
  check('source order was only filtered, never sorted', alpha.sessionIds.join(',') === beforeAlpha.filter((id) => id !== 's1').join(','))
  check('target order was prepended, not sorted', beta.sessionIds.join(',') === ['s1', ...beforeBeta].join(','))

  const failedChecks = checks.filter((entry) => entry.ok !== true)
  console.log(`\n${checks.length - failedChecks.length}/${checks.length} checks passed`)
  if (failedChecks.length > 0) process.exitCode = 1
}

await main()
