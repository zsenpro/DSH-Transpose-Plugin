/**
 * Offline proof for the workspace-membership move path. Uses an in-memory
 * registry shaped like DSH's Workspace / WorkspaceRegistry faces. Nothing under
 * the live `.dsh` home is touched.
 */

import { buildHandoff, moveSession, peekSession } from './index.js'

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

  // Handoff summary: read events through SessionPersistence, keep the five
  // agreed sections, and never add a "next steps" section.
  const handoffEvents = [
    {
      type: 'user/message',
      data: {
        source: { kind: 'user' },
        content: [{ type: 'text', text: '帮我修复插件的拖拽问题，并保留同区排序。' }],
      },
    },
    {
      type: 'user/message',
      data: {
        source: { kind: 'skill' },
        content: [{ type: 'text', text: '这是技能注入，不应进入用户任务。' }],
      },
    },
    {
      type: 'assistant/message',
      data: {
        message: {
          content: [
            { type: 'reasoning', text: '内部推理不应写入摘要。' },
            { type: 'text', text: '决定改为拦截整个工作区区域，并验证通过。' },
          ],
        },
      },
    },
    {
      type: 'tool/call',
      data: {
        name: 'edit',
        arguments: JSON.stringify({ file_path: 'D:\\demo\\client.js' }),
      },
    },
    {
      type: 'tool/result',
      data: {
        message: { isError: true, content: [{ type: 'text', text: '样本错误 build refused' }] },
        error: { reason: '样本错误 build refused' },
      },
    },
    {
      type: 'assistant/message',
      data: {
        message: { content: [{ type: 'text', text: '已完成改动并通过 16 项离线检查。' }] },
      },
    },
  ]
  let handoffClosed = false
  const handoffCtx = {
    sessionPersistence: {
      open: async () => ({
        read: async (offset, length) => ({ events: handoffEvents.slice(offset, offset + length) }),
        close: async () => {
          handoffClosed = true
        },
      }),
    },
  }
  const handoff = await buildHandoff(handoffCtx, { sessionId: 's1', sourceTitle: '来源对话' })
  check('handoff reports success', handoff.ok === true && handoff.eventCount === handoffEvents.length, JSON.stringify(handoff).slice(0, 240))
  const handoffText = handoff.ok === true ? handoff.text : ''
  check('handoff states it is background, not a new instruction', handoffText.includes('不是用户的新指令'))
  check('handoff names its source', handoffText.includes('【会话交接】来源：《来源对话》'))
  check(
    'handoff keeps the five sections',
    ['1. 任务与目标', '2. 当前状态', '3. 做了什么、怎么做的', '4. 成果与验证', '5. 遗留问题与风险'].every((title) => handoffText.includes(title)),
  )
  check('handoff does not add a next-steps section', !handoffText.includes('6.') && !handoffText.includes('建议下一步'))
  check('handoff includes human task but not injected skill text', handoffText.includes('帮我修复插件的拖拽问题') && !handoffText.includes('这是技能注入'))
  check('handoff includes tool work, file path and error', handoffText.includes('edit×1') && handoffText.includes('D:\\demo\\client.js') && handoffText.includes('样本错误 build refused'))
  check('handoff excludes private reasoning blocks', !handoffText.includes('内部推理不应写入摘要'))
  check('handoff closes its read handle', handoffClosed)
  const fallbackTitle = await buildHandoff(handoffCtx, { sessionId: 's1', sourceTitle: '' })
  check('handoff falls back to the first user message as title', fallbackTitle.ok === true && fallbackTitle.title.startsWith('帮我修复插件的拖拽问题'))
  const missingHandoffId = await buildHandoff(handoffCtx, {})
  check('handoff rejects a missing session id', missingHandoffId.ok === false && missingHandoffId.error?.code === 'bad-request')

  const failedChecks = checks.filter((entry) => entry.ok !== true)
  console.log(`\n${checks.length - failedChecks.length}/${checks.length} checks passed`)
  if (failedChecks.length > 0) process.exitCode = 1
}

await main()
