export function applyDockTabPosition(el, edge, posPct, marginPx = 12) {
  if (!el) return
  const vw = window.innerWidth || document.documentElement.clientWidth || 1280
  const vh = window.innerHeight || document.documentElement.clientHeight || 800
  el.dataset.edge = edge
  el.style.left = 'auto'
  el.style.right = 'auto'
  el.style.top = 'auto'
  el.style.bottom = 'auto'
  if (edge === 'left' || edge === 'right') {
    const halfH = (el.offsetHeight || 44) / 2
    const minY = Math.min(vh / 2, halfH + marginPx)
    const maxY = Math.max(vh / 2, vh - halfH - marginPx)
    const y = Math.min(maxY, Math.max(minY, (posPct / 100) * vh))
    el.style.top = `${Math.round(y)}px`
    el.style[edge] = '0'
  } else {
    const halfW = (el.offsetWidth || 44) / 2
    const minX = Math.min(vw / 2, halfW + marginPx)
    const maxX = Math.max(vw / 2, vw - halfW - marginPx)
    const x = Math.min(maxX, Math.max(minX, (posPct / 100) * vw))
    el.style.left = `${Math.round(x)}px`
    el.style[edge] = '0'
  }
}

export function positionPanelNearDock(panelEl, options = {}) {
  if (!panelEl) return
  const {
    edge = 'right',
    posPct = 50,
    marginPx = 14,
    defaultWidth = 445,
    defaultHeight = 360,
    manuallyDragged = false
  } = options
  const vw = window.innerWidth || document.documentElement.clientWidth || 1280
  const vh = window.innerHeight || document.documentElement.clientHeight || 800
  const rect = panelEl.getBoundingClientRect()
  const w = panelEl.offsetWidth || rect.width || defaultWidth
  const h = panelEl.offsetHeight || rect.height || defaultHeight
  let left
  let top

  if (manuallyDragged && panelEl.style.left && panelEl.style.top) {
    left = parseFloat(panelEl.style.left)
    top = parseFloat(panelEl.style.top)
    if (!Number.isFinite(left)) left = vw - w - marginPx
    if (!Number.isFinite(top)) top = (vh - h) / 2
  } else if (edge === 'left') {
    left = marginPx
    top = (posPct / 100) * vh - h / 2
  } else if (edge === 'right') {
    left = vw - w - marginPx
    top = (posPct / 100) * vh - h / 2
  } else if (edge === 'top') {
    left = (posPct / 100) * vw - w / 2
    top = marginPx
  } else {
    left = (posPct / 100) * vw - w / 2
    top = vh - h - marginPx
  }

  const clampedLeft = Math.min(Math.max(marginPx, left), Math.max(marginPx, vw - w - marginPx))
  const clampedTop = Math.min(Math.max(marginPx, top), Math.max(marginPx, vh - h - marginPx))
  panelEl.style.left = `${Math.round(clampedLeft)}px`
  panelEl.style.top = `${Math.round(clampedTop)}px`
  panelEl.style.right = 'auto'
  panelEl.style.bottom = 'auto'
}

export function createComposerDockController(options) {
  const {
    getHost,
    getDockBtn,
    findEditor,
    findComposerBox,
    computeDockPosition,
    shellSelectors = 'main, aside, nav',
    parentDepth = 4,
    missingEditorGraceMs = 350,
    defaultBtnWidth = 104,
    defaultBtnHeight = 26,
    onDockHidden = null,
    onDocked = null
  } = options

  let boxResizeObserver = null
  let observedComposerBox = null
  let missingEditorSince = 0
  let lastDockKey = ''
  let dockSyncRafId = 0

  if (typeof ResizeObserver === 'function') {
    boxResizeObserver = new ResizeObserver(() => {
      scheduleDockSync()
    })
  }

  function hideDockBtn() {
    const dockBtn = getDockBtn()
    if (!dockBtn) return
    if (!dockBtn.classList.contains('hidden')) dockBtn.classList.add('hidden')
    lastDockKey = 'hidden'
    onDockHidden?.()
  }

  function watchComposerBox(box) {
    if (observedComposerBox === box) return
    if (boxResizeObserver) {
      boxResizeObserver.disconnect()
      if (box?.isConnected) {
        try {
          boxResizeObserver.observe(box)
          let p = box.parentElement
          for (let i = 0; i < parentDepth && p && p !== document.body; i++) {
            const pr = p.getBoundingClientRect()
            if (pr.width > 0 && pr.height > 0) {
              boxResizeObserver.observe(p)
              break
            }
            p = p.parentElement
          }
          for (const shell of document.querySelectorAll(shellSelectors)) {
            if (shell && shell !== box) boxResizeObserver.observe(shell)
          }
        } catch {}
      }
    }
    observedComposerBox = box || null
  }

  function syncComposerDock(forceNotify = false) {
    const hostEl = getHost()
    const mountParent = document.body || document.documentElement
    if (hostEl && mountParent && !hostEl.isConnected) mountParent.appendChild(hostEl)
    const dockBtn = getDockBtn()
    if (!dockBtn) return 'none'

    const editor = findEditor()
    const box = editor ? findComposerBox(editor) : null
    if (!editor || !box) {
      watchComposerBox(null)
      const now = performance.now()
      if (!missingEditorSince) missingEditorSince = now
      if (now - missingEditorSince >= missingEditorGraceMs) hideDockBtn()
      return 'none'
    }

    missingEditorSince = 0
    watchComposerBox(box)

    const rect = box.getBoundingClientRect()
    if (rect.width <= 0 || rect.height <= 0) {
      hideDockBtn()
      return 'none'
    }

    const vw = window.innerWidth || document.documentElement.clientWidth || 1280
    const vh = window.innerHeight || document.documentElement.clientHeight || 800
    const btnW = dockBtn.offsetWidth || Math.round(dockBtn.getBoundingClientRect().width) || defaultBtnWidth
    const btnH = dockBtn.offsetHeight || Math.round(dockBtn.getBoundingClientRect().height) || defaultBtnHeight

    const { x, y, key } = computeDockPosition({ box, rect, vw, vh, btnW, btnH })

    if (dockBtn.classList.contains('hidden')) dockBtn.classList.remove('hidden')
    if (key !== lastDockKey) {
      dockBtn.style.transform = `translate3d(${x}px, ${y}px, 0)`
      lastDockKey = key
    }
    onDocked?.(btnW, forceNotify)
    return 'docked'
  }

  function scheduleDockSync() {
    if (dockSyncRafId) return
    dockSyncRafId = requestAnimationFrame(() => {
      dockSyncRafId = 0
      syncComposerDock()
    })
  }

  function cancelDockSyncRaf() {
    if (dockSyncRafId) {
      cancelAnimationFrame(dockSyncRafId)
      dockSyncRafId = 0
    }
  }

  function isDockHealthy() {
    const hostEl = getHost()
    const dockBtn = getDockBtn()
    return Boolean(
      observedComposerBox?.isConnected && (!hostEl || hostEl.isConnected) && !dockBtn?.classList.contains('hidden')
    )
  }

  function getObservedBox() {
    return observedComposerBox
  }

  return {
    hideDockBtn,
    watchComposerBox,
    syncComposerDock,
    scheduleDockSync,
    cancelDockSyncRaf,
    isDockHealthy,
    getObservedBox
  }
}
