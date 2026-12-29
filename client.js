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

    function sessionIdFromRowKey(key) {
      return typeof key === 'string' && key.startsWith(SESSION_ROW_PREFIX) ? key.slice(SESSION_ROW_PREFIX.length) : null
    }

    function clearMarkers() {
      for (const element of document.querySelectorAll(`[${OVER_ATTRIBUTE}="true"]`)) {
        element.removeAttribute(OVER_ATTRIBUTE)
      }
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
      if (over === null || over.kind !== 'workspace') return
      const seen = new Set()
      for (const row of document.querySelectorAll('[data-row-key]')) {
        if (workspaceIdFromRowKey(row.getAttribute('data-row-key')) !== over.workspaceId) continue
        const section = groupSectionOf(row)
        if (seen.has(section)) continue
        seen.add(section)
        section.setAttribute(OVER_ATTRIBUTE, 'true')
      }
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

      React.useEffect(() => {
        if (ctx === null) return undefined

        const resetDrag = () => {
          dragRef.current = null
          overRef.current = null
          clearMarkers()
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
          }
        }

        const onDragOver = (event) => {
          const current = dragRef.current
          if (current === null) return
          const over = workspaceUnder(event, current)
          if (over === null) {
            if (overRef.current !== null) {
              overRef.current = null
              clearMarkers()
            }
            return
          }
          event.preventDefault()
          event.stopPropagation()
          if (event.dataTransfer !== null) event.dataTransfer.dropEffect = 'move'
          const previous = overRef.current
          const same = previous !== null && previous.workspaceId === over.workspaceId
          if (!same) {
            overRef.current = over
            markOver(over)
          }
        }

        const onDrop = (event) => {
          const current = dragRef.current
          if (current === null) return
          const over = workspaceUnder(event, current)
          if (over === null) return
          event.preventDefault()
          event.stopPropagation()
          // Claim the drop as a move so the row's native dragend does not
          // commit a stale within-workspace reorder after this cross-workspace move.
          if (event.dataTransfer !== null) event.dataTransfer.dropEffect = 'move'
          resetDrag()
          moveTo(current.sessionId, over.workspaceId)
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
          itemsRefForGeometry = []
        }
      },
    }
  },
})
