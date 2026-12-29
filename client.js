window.__ModuleLoader__.load({
  id: '@yg/dsh-session-mover',
  factory(require) {
    const React = require('react')
    const h = React.createElement

    const SESSION_ROW_PREFIX = 'session:'
    const WORKSPACE_ROW_PREFIX = 'workspace:'
    const OVER_ATTRIBUTE = 'data-yg-mover-over'

    let hostContext = null

    const TEXT = {
      zh: {
        moving: '正在移动到',
        moved: '已移动到',
        failed: '移动失败',
      },
      en: {
        moving: 'Moving to',
        moved: 'Moved to',
        failed: 'Move failed',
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
[${OVER_ATTRIBUTE}="true"] {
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

    function clearMarker() {
      for (const element of document.querySelectorAll(`[${OVER_ATTRIBUTE}="true"]`)) {
        element.removeAttribute(OVER_ATTRIBUTE)
      }
    }

    function markWorkspace(workspaceId) {
      if (workspaceId === null) {
        clearMarker()
        return
      }
      for (const element of document.querySelectorAll('[data-row-key]')) {
        if (workspaceIdFromRowKey(element.getAttribute('data-row-key')) === workspaceId) {
          element.setAttribute(OVER_ATTRIBUTE, 'true')
        } else if (element.hasAttribute(OVER_ATTRIBUTE)) {
          element.removeAttribute(OVER_ATTRIBUTE)
        }
      }
    }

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

      React.useEffect(() => {
        if (ctx === null) return undefined

        const resetDrag = () => {
          dragRef.current = null
          overRef.current = null
          clearMarker()
        }

        const targetUnder = (event) => {
          const current = dragRef.current
          if (current === null) return null
          const target = event.target
          if (!(target instanceof Element)) return null
          const row = target.closest('[data-row-key]')
          if (row === null) return null
          const workspaceId = workspaceIdFromRowKey(row.getAttribute('data-row-key'))
          if (workspaceId === null || workspaceId === '') return null
          if (!itemsRef.current.some((item) => item.workspaceId === workspaceId)) return null
          if (workspaceId === current.sourceWorkspaceId) return null
          return workspaceId
        }

        const onDragStart = (event) => {
          resetDrag()
          const target = event.target
          if (!(target instanceof Element)) return
          const row = target.closest('[data-row-key]')
          if (row === null) return
          const key = row.getAttribute('data-row-key')
          if (typeof key !== 'string' || !key.startsWith(SESSION_ROW_PREFIX)) return
          const sessionId = key.slice(SESSION_ROW_PREFIX.length)
          if (sessionId === '') return
          const owner = itemsRef.current.find(
            (item) => Array.isArray(item.sessionIds) && item.sessionIds.includes(sessionId),
          )
          dragRef.current = {
            sessionId,
            sourceWorkspaceId: owner?.workspaceId ?? null,
          }
        }

        const onDragOver = (event) => {
          const targetWorkspaceId = targetUnder(event)
          if (targetWorkspaceId === null) {
            if (overRef.current !== null) {
              overRef.current = null
              clearMarker()
            }
            return
          }
          event.preventDefault()
          if (event.dataTransfer !== null) event.dataTransfer.dropEffect = 'move'
          if (overRef.current !== targetWorkspaceId) {
            overRef.current = targetWorkspaceId
            markWorkspace(targetWorkspaceId)
          }
        }

        const onDrop = (event) => {
          const current = dragRef.current
          if (current === null) return
          const targetWorkspaceId = targetUnder(event)
          if (targetWorkspaceId === null) return
          event.preventDefault()
          // Claim the drop as a copy so the row's native dragend does not
          // commit a stale within-workspace reorder after this cross-workspace move.
          if (event.dataTransfer !== null) event.dataTransfer.dropEffect = 'copy'
          const { sessionId } = current
          resetDrag()
          moveTo(sessionId, targetWorkspaceId)
        }

        const onDragEnd = () => {
          resetDrag()
        }

        const onDragLeave = (event) => {
          if (event.relatedTarget !== null) return
          overRef.current = null
          clearMarker()
        }

        window.addEventListener('dragstart', onDragStart, true)
        window.addEventListener('dragover', onDragOver, false)
        window.addEventListener('drop', onDrop, false)
        window.addEventListener('dragend', onDragEnd, true)
        document.addEventListener('dragleave', onDragLeave)
        return () => {
          window.removeEventListener('dragstart', onDragStart, true)
          window.removeEventListener('dragover', onDragOver, false)
          window.removeEventListener('drop', onDrop, false)
          window.removeEventListener('dragend', onDragEnd, true)
          document.removeEventListener('dragleave', onDragLeave)
          resetDrag()
        }
      }, [ctx, moveTo])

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
      inject: ['slots', 'workspaces', 'locale'],
      apply(ctx) {
        hostContext = ctx
        ctx.slots.inject('shell.overlay', () =>
          ctx.slots.register({ name: 'shell.overlay', id: 'yg-session-mover-drop', order: 900 }, Mover),
        )
        return () => {
          hostContext = null
        }
      },
    }
  },
})
