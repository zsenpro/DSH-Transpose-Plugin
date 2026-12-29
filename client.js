window.__ModuleLoader__.load({
  id: '@yg/dsh-session-mover',
  factory(require) {
    const React = require('react')
    const h = React.createElement

    const SESSION_ROW_PREFIX = 'session:'
    const WORKSPACE_ROW_PREFIX = 'workspace:'
    const OVER_ATTRIBUTE = 'data-yg-mover-over'
    const HANDOFF_ATTRIBUTE = 'data-yg-mover-handoff'

    let hostContext = null

    const TEXT = {
      zh: {
        moving: '正在移动到',
        moved: '已移动到',
        failed: '移动失败',
        handoffMoving: '正在整理交接摘要',
        handoffReady: '交接摘要已写入输入框，尚未发送',
        handoffKept: '输入框已有未发送的草稿，交接内容未写入',
        handoffBlocked: '当前输入框不可写，交接内容未写入',
        handoffFailed: '交接失败',
      },
      en: {
        moving: 'Moving to',
        moved: 'Moved to',
        failed: 'Move failed',
        handoffMoving: 'Preparing handoff summary',
        handoffReady: 'Handoff summary added to the input; not sent',
        handoffKept: 'The input already has an unsent draft; handoff was not written',
        handoffBlocked: 'The input is not writable; handoff was not written',
        handoffFailed: 'Handoff failed',
      },
    }

    function text() {
      try {
        const active = hostContext.locale.getLocale().active
        return typeof active === 'string' && active.toLowerCase().startsWith('zh') ? TEXT.zh : TEXT.en
      } catch {
        return TEXT.en
      }
    }

    function apiUrl(method) {
      const base = new URL(document.baseURI)
      const path = base.pathname
      const directory = path.endsWith('/') ? path : path.slice(0, path.lastIndexOf('/') + 1)
      return `${base.origin}${directory}yg-session-mover/api/${method}`
    }

    const HIGHLIGHT_CSS = `
[${OVER_ATTRIBUTE}="true"],
[${HANDOFF_ATTRIBUTE}="true"] {
  outline: 2px solid var(--dsw-alias-brand-primary, #4c8dff);
  outline-offset: -2px;
  border-radius: 8px;
  background: color-mix(in srgb, var(--dsw-alias-brand-primary, #4c8dff) 16%, transparent);
}
`

    const S = {
      toast: {
        pointerEvents: 'none',
        position: 'fixed',
        left: '50%',
        bottom: '28px',
        transform: 'translateX(-50%)',
        padding: '8px 14px',
        borderRadius: '999px',
        border: '1px solid var(--dsw-alias-border-l2, rgba(128,128,128,0.35))',
        background: 'var(--dsw-alias-bg-overlay, #1f1f22)',
        color: 'var(--dsw-alias-label-primary, #ededed)',
        font: '12.5px/1.4 system-ui, "Segoe UI", sans-serif',
        maxWidth: '60vw',
        overflow: 'hidden',
        textOverflow: 'ellipsis',
        whiteSpace: 'nowrap',
      },
      toastError: { borderColor: 'var(--dsw-alias-state-error-primary, #ff5f5f)' },
      toastOk: { borderColor: 'var(--dsw-alias-state-success-primary, #3ecf8e)' },
    }

    function workspaceIdFromRowKey(key) {
      return typeof key === 'string' && key.startsWith(WORKSPACE_ROW_PREFIX) ? key.slice(WORKSPACE_ROW_PREFIX.length) : null
    }

    function sessionIdFromRowKey(key) {
      return typeof key === 'string' && key.startsWith(SESSION_ROW_PREFIX) ? key.slice(SESSION_ROW_PREFIX.length) : null
    }

    function clearMarkers() {
      for (const element of document.querySelectorAll(`[${OVER_ATTRIBUTE}="true"], [${HANDOFF_ATTRIBUTE}="true"]`)) {
        element.removeAttribute(OVER_ATTRIBUTE)
        element.removeAttribute(HANDOFF_ATTRIBUTE)
      }
    }

    function findSessionRow(sessionId) {
      for (const element of document.querySelectorAll('[data-row-key]')) {
        if (element.getAttribute('data-row-key') === `${SESSION_ROW_PREFIX}${sessionId}`) return element
      }
      return null
    }

    function groupSectionOf(row) {
      let node = row.parentElement
      for (let depth = 0; node !== null && depth < 3; depth++, node = node.parentElement) {
        if (node.querySelector('[data-row-key]') !== null && node.querySelector('[role="group"]') !== null) return node
      }
      return row.parentElement?.parentElement ?? row
    }

    function markOver(over) {
      clearMarkers()
      if (over === null) return
      if (over.kind === 'workspace') {
        const seen = new Set()
        for (const row of document.querySelectorAll('[data-row-key]')) {
          if (workspaceIdFromRowKey(row.getAttribute('data-row-key')) !== over.workspaceId) continue
          const section = groupSectionOf(row)
          if (seen.has(section)) continue
          seen.add(section)
          section.setAttribute(OVER_ATTRIBUTE, 'true')
        }
        return
      }
      const row = findSessionRow(over.sessionId)
      if (row !== null) row.setAttribute(HANDOFF_ATTRIBUTE, 'true')
      if (over.element instanceof Element && over.element.isConnected && over.element !== row) {
        over.element.setAttribute(HANDOFF_ATTRIBUTE, 'true')
      }
    }

    function mainSessionId() {
      try {
        const snapshot = hostContext?.sessions?.list?.getSnapshot?.()
        const byId = snapshot?.byId
        if (byId === undefined || byId === null) return null
        for (const value of Object.values(byId)) {
          if (value === null || typeof value !== 'object') continue
          if ((value.retainedBy?.mainView ?? 0) > 0 && typeof value.id === 'string' && value.id !== '') return value.id
        }
      } catch {
        // Leave the handoff target disabled when session state is unavailable.
      }
      return null
    }

    function sourceTitleOf(sessionId) {
      try {
        const value = hostContext?.sessions?.list?.getSnapshot?.()?.byId?.[sessionId]
        if (typeof value?.title === 'string') return value.title.trim()
        if (typeof value?.displayTitle === 'string') return value.displayTitle.trim()
      } catch {
        // The host falls back to the first readable user message.
      }
      return ''
    }

    function handoffUnder(target, current) {
      const currentId = mainSessionId()
      if (currentId === null || currentId === current.sessionId) return null
      const row = target.closest('[data-row-key]')
      if (row !== null && row.getAttribute('data-row-key') === `${SESSION_ROW_PREFIX}${currentId}`) {
        return { kind: 'handoff', sessionId: currentId, element: row }
      }
      const conversation = target.closest('[data-conversation-session]')
      if (conversation !== null && conversation.getAttribute('data-conversation-session') === currentId) {
        return { kind: 'handoff', sessionId: currentId, element: conversation }
      }
      const composer = target.closest('[data-composer-session]')
      if (composer !== null && composer.getAttribute('data-composer-session') === currentId) {
        return { kind: 'handoff', sessionId: currentId, element: composer }
      }
      return null
    }

    function workspaceUnder(event, current) {
      const x = event.clientX
      const y = event.clientY
      const items = itemsRefForGeometry
      const seen = new Set()
      const candidates = []
      for (const row of document.querySelectorAll('[data-row-key]')) {
        const workspaceId = workspaceIdFromRowKey(row.getAttribute('data-row-key'))
        if (workspaceId === null || workspaceId === '') continue
        if (!items.some((item) => item.workspaceId === workspaceId)) continue
        const section = groupSectionOf(row)
        if (seen.has(section)) continue
        seen.add(section)
        const rect = section.getBoundingClientRect()
        if (rect.width <= 0 || rect.height <= 0) continue
        if (x < rect.left || x > rect.right || y < rect.top || y > rect.bottom) continue
        let depth = 0
        let node = section
        while (node.parentElement !== null) {
          depth += 1
          node = node.parentElement
        }
        candidates.push({ workspaceId, depth, area: rect.width * rect.height })
      }
      if (candidates.length === 0) return null
      candidates.sort((a, b) => b.depth - a.depth || a.area - b.area)
      const innermost = candidates[0]
      if (innermost.workspaceId === current.sourceWorkspaceId) return null
      return { kind: 'workspace', workspaceId: innermost.workspaceId }
    }

    // Kept in sync by the effect below; a module local keeps geometry helpers small.
    let itemsRefForGeometry = []

    function Mover() {
      const ctx = hostContext
      const model = ctx?.workspaces?.list
      const itemsRef = React.useRef([])
      const dragRef = React.useRef(null)
      const overRef = React.useRef(null)
      const [note, setNote] = React.useState(null)

      React.useEffect(() => {
        if (model === undefined || typeof model.getSnapshot !== 'function') return undefined
        const read = () => {
          itemsRef.current = model.getSnapshot().items ?? []
          itemsRefForGeometry = itemsRef.current
        }
        read()
        if (typeof model.subscribe !== 'function') return undefined
        return model.subscribe(read)
      }, [model])

      React.useEffect(() => {
        if (note === null) return undefined
        const timer = window.setTimeout(() => setNote(null), 4200)
        return () => window.clearTimeout(timer)
      }, [note])

      const moveTo = React.useCallback(async (sessionId, targetWorkspaceId) => {
        const labels = text()
        const target = itemsRef.current.find((item) => item.workspaceId === targetWorkspaceId)
        const label = target?.title ?? target?.path ?? targetWorkspaceId
        setNote({ tone: 'idle', message: `${labels.moving} ${label}` })
        try {
          const response = await fetch(apiUrl('move'), {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ sessionId, targetWorkspaceId }),
          })
          const payload = await response.json()
          if (payload !== null && payload.ok === true) {
            setNote({ tone: 'ok', message: `${labels.moved} ${label}` })
          } else {
            const detail = payload?.error?.message ?? `HTTP ${response.status}`
            setNote({ tone: 'error', message: `${labels.failed}: ${detail}` })
          }
        } catch (error) {
          setNote({ tone: 'error', message: `${labels.failed}: ${error?.message ?? String(error)}` })
        }
      }, [])

      const handoffTo = React.useCallback(async (sessionId, currentId, sourceTitle) => {
        const labels = text()
        setNote({ tone: 'idle', message: labels.handoffMoving })
        try {
          const response = await fetch(apiUrl('handoff'), {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ sessionId, sourceTitle }),
          })
          const payload = await response.json()
          if (payload === null || payload.ok !== true || typeof payload.text !== 'string') {
            const detail = payload?.error?.message ?? `HTTP ${response.status}`
            setNote({ tone: 'error', message: `${labels.handoffFailed}: ${detail}` })
            return
          }
          const conversation = ctx?.get?.('conversation')
          const ensureDraft = conversation?.input?.requestDraftInitialization
          if (typeof ensureDraft !== 'function') {
            setNote({ tone: 'error', message: `${labels.handoffFailed}: ${labels.handoffBlocked}` })
            return
          }
          let binding
          try {
            binding = ctx.sessions.binding(currentId)
          } catch (error) {
            setNote({ tone: 'error', message: `${labels.handoffFailed}: ${error?.message ?? labels.handoffBlocked}` })
            return
          }
          if (binding === undefined || binding === null) {
            setNote({ tone: 'error', message: `${labels.handoffFailed}: ${labels.handoffBlocked}` })
            return
          }
          const result = await Promise.resolve(
            ensureDraft.call(conversation.input, binding, {
              prompt: payload.text,
              whenDraftExists: 'append',
            }),
          )
          if (result === 'applied') {
            setNote({ tone: 'ok', message: labels.handoffReady })
          } else if (result === 'preserved') {
            setNote({ tone: 'error', message: labels.handoffKept })
          } else {
            setNote({ tone: 'error', message: labels.handoffBlocked })
          }
        } catch (error) {
          setNote({ tone: 'error', message: `${labels.handoffFailed}: ${error?.message ?? String(error)}` })
        }
      }, [ctx])

      React.useEffect(() => {
        if (ctx === null) return undefined

        const resetDrag = () => {
          dragRef.current = null
          overRef.current = null
          clearMarkers()
        }

        const targetUnder = (event) => {
          const current = dragRef.current
          if (current === null) return null
          const target = event.target
          if (!(target instanceof Element)) return null
          const handoff = handoffUnder(target, current)
          if (handoff !== null) return handoff
          return workspaceUnder(event, current)
        }

        const onDragStart = (event) => {
          resetDrag()
          const target = event.target
          if (!(target instanceof Element)) return
          const row = target.closest('[data-row-key]')
          if (row === null) return
          const sessionId = sessionIdFromRowKey(row.getAttribute('data-row-key'))
          if (sessionId === null || sessionId === '') return
          const owner = itemsRef.current.find(
            (item) => Array.isArray(item.sessionIds) && item.sessionIds.includes(sessionId),
          )
          dragRef.current = {
            sessionId,
            sourceWorkspaceId: owner?.workspaceId ?? null,
            sourceTitle: sourceTitleOf(sessionId),
          }
        }

        const onDragOver = (event) => {
          const over = targetUnder(event)
          if (over === null) {
            if (overRef.current !== null) {
              overRef.current = null
              clearMarkers()
            }
            return
          }
          event.preventDefault()
          event.stopPropagation()
          if (event.dataTransfer !== null) {
            event.dataTransfer.dropEffect = over.kind === 'handoff' ? 'copy' : 'move'
          }
          const previous = overRef.current
          const same = previous !== null && previous.kind === over.kind && previous.sessionId === over.sessionId && previous.workspaceId === over.workspaceId && previous.element === over.element
          if (!same) {
            overRef.current = over
            markOver(over)
          }
        }

        const onDrop = (event) => {
          const current = dragRef.current
          if (current === null) return
          const over = targetUnder(event)
          if (over === null) return
          event.preventDefault()
          event.stopPropagation()
          // Claim the drop as a copy so the row's native dragend does not
          // commit a stale within-workspace reorder after this cross-workspace move.
          if (event.dataTransfer !== null) event.dataTransfer.dropEffect = 'copy'
          resetDrag()
          if (over.kind === 'handoff') handoffTo(current.sessionId, over.sessionId, current.sourceTitle)
          else moveTo(current.sessionId, over.workspaceId)
        }

        const onDragEnd = () => {
          resetDrag()
        }

        const onDragLeave = (event) => {
          if (event.relatedTarget !== null) return
          overRef.current = null
          clearMarkers()
        }

        window.addEventListener('dragstart', onDragStart, true)
        window.addEventListener('dragover', onDragOver, true)
        window.addEventListener('drop', onDrop, true)
        window.addEventListener('dragend', onDragEnd, true)
        document.addEventListener('dragleave', onDragLeave)
        return () => {
          window.removeEventListener('dragstart', onDragStart, true)
          window.removeEventListener('dragover', onDragOver, true)
          window.removeEventListener('drop', onDrop, true)
          window.removeEventListener('dragend', onDragEnd, true)
          document.removeEventListener('dragleave', onDragLeave)
          resetDrag()
        }
      }, [ctx, handoffTo, moveTo])

      const toast =
        note === null
          ? null
          : h(
              'div',
              {
                style: {
                  ...S.toast,
                  ...(note.tone === 'error' ? S.toastError : null),
                  ...(note.tone === 'ok' ? S.toastOk : null),
                },
              },
              note.message,
            )

      return h(React.Fragment, null, h('style', null, HIGHLIGHT_CSS), toast)
    }

    return {
      inject: ['slots', 'workspaces', 'sessions', 'locale'],
      apply(ctx) {
        hostContext = ctx
        ctx.slots.inject('shell.overlay', () =>
          ctx.slots.register({ name: 'shell.overlay', id: 'yg-session-mover-drop', order: 900 }, Mover),
        )
        return () => {
          hostContext = null
          itemsRefForGeometry = []
        }
      },
    }
  },
})
