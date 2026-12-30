/**
 * Shared Shadow DOM edge-docking, panel dragging, composer ResizeObserver tracking,
 * and dual-script coordination (DOCK_SYNC_EVENT & data-bc-auto-intercept).
 */

export const VALID_DOCK_EDGES = new Set(['left', 'right', 'top', 'bottom'])

export function clampNumber(value, min, max, fallback) {
  const n = Number(value)
  if (!Number.isFinite(n)) return fallback
  return Math.min(max, Math.max(min, n))
}

export function clampPct(val, fallback) {
  const n = Number(val)
  if (!Number.isFinite(n)) return fallback
  return Number(Math.min(95, Math.max(5, n)).toFixed(2))
}

export function migrateLegacyBtnTop(rawTop, fallback) {
  if (typeof rawTop === 'number' && Number.isFinite(rawTop)) {
    const vh = window.innerHeight || document.documentElement.clientHeight || 800
    return clampPct((rawTop / vh) * 100, fallback)
  }
  if (typeof rawTop !== 'string') return fallback
  const s = rawTop.trim()
  if (s.endsWith('%')) return clampPct(parseFloat(s), fallback)
  if (s.endsWith('px')) {
    const vh = window.innerHeight || document.documentElement.clientHeight || 800
    return clampPct((parseFloat(s) / vh) * 100, fallback)
  }
  return fallback
}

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

export function positionPanelNearDock(
  panelEl,
  { edge, pct, manuallyDragged = false, marginPx = 14, defaultWidth = 445, defaultHeight = 360 }
) {
  if (!panelEl) return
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
    top = (pct / 100) * vh - h / 2
  } else if (edge === 'right') {
    left = vw - w - marginPx
    top = (pct / 100) * vh - h / 2
  } else if (edge === 'top') {
    left = (pct / 100) * vw - w / 2
    top = marginPx
  } else {
    left = (pct / 100) * vw - w / 2
    top = vh - h - marginPx
  }
  const clampedLeft = Math.min(Math.max(marginPx, left), Math.max(marginPx, vw - w - marginPx))
  const clampedTop = Math.min(Math.max(marginPx, top), Math.max(marginPx, vh - h - marginPx))
  panelEl.style.left = `${Math.round(clampedLeft)}px`
  panelEl.style.top = `${Math.round(clampedTop)}px`
  panelEl.style.right = 'auto'
  panelEl.style.bottom = 'auto'
  panelEl.style.transform = 'none'
}

export function attachEdgeDockDrag(tabEl, { thresholdPx = 5, getPct, onSnap }) {
  let pointerId = null
  let startX = 0
  let startY = 0
  let startCenterX = 0
  let startCenterY = 0
  let curCenterX = 0
  let curCenterY = 0
  let dragged = false
  let suppressClickUntil = 0

  tabEl.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 && e.pointerType === 'mouse') return
    pointerId = e.pointerId
    startX = e.clientX
    startY = e.clientY
    const rect = tabEl.getBoundingClientRect()
    startCenterX = rect.left + rect.width / 2
    startCenterY = rect.top + rect.height / 2
    curCenterX = startCenterX
    curCenterY = startCenterY
    dragged = false
    try {
      tabEl.setPointerCapture(pointerId)
    } catch {}
  })

  tabEl.addEventListener('pointermove', (e) => {
    if (pointerId === null || e.pointerId !== pointerId) return
    const dx = e.clientX - startX
    const dy = e.clientY - startY
    if (!dragged && Math.max(Math.abs(dx), Math.abs(dy)) >= thresholdPx) {
      dragged = true
      tabEl.classList.add('dragging')
    }
    if (!dragged) return
    e.preventDefault()
    const vw = window.innerWidth || document.documentElement.clientWidth || 1280
    const vh = window.innerHeight || document.documentElement.clientHeight || 800
    curCenterX = Math.min(vw - 12, Math.max(12, startCenterX + dx))
    curCenterY = Math.min(vh - 12, Math.max(12, startCenterY + dy))
    tabEl.style.left = `${Math.round(curCenterX)}px`
    tabEl.style.top = `${Math.round(curCenterY)}px`
    tabEl.style.right = 'auto'
    tabEl.style.bottom = 'auto'
  })

  const finishDrag = (e) => {
    if (pointerId === null || (e?.pointerId !== undefined && e.pointerId !== pointerId)) return
    try {
      if (tabEl.hasPointerCapture?.(pointerId)) tabEl.releasePointerCapture(pointerId)
    } catch {}
    pointerId = null
    if (dragged) {
      tabEl.classList.remove('dragging')
      suppressClickUntil = performance.now() + 380
      tabEl.dataset.bcSuppressUntil = String(suppressClickUntil)
      const vw = window.innerWidth || document.documentElement.clientWidth || 1280
      const vh = window.innerHeight || document.documentElement.clientHeight || 800
      const dists = [
        ['left', curCenterX],
        ['right', vw - curCenterX],
        ['top', curCenterY],
        ['bottom', vh - curCenterY]
      ]
      dists.sort((a, b) => a[1] - b[1])
      const nextEdge = dists[0][0]
      const fallbackPct = getPct()
      const nextPct =
        nextEdge === 'left' || nextEdge === 'right'
          ? clampPct((curCenterY / vh) * 100, fallbackPct)
          : clampPct((curCenterX / vw) * 100, fallbackPct)
      onSnap(nextEdge, nextPct)
    }
    dragged = false
  }

  tabEl.addEventListener('pointerup', finishDrag)
  tabEl.addEventListener('pointercancel', finishDrag)
  tabEl.addEventListener('lostpointercapture', finishDrag)
  tabEl.addEventListener(
    'click',
    (e) => {
      if (performance.now() < suppressClickUntil) {
        suppressClickUntil = 0
        delete tabEl.dataset.bcSuppressUntil
        e.preventDefault()
        e.stopPropagation()
        e.stopImmediatePropagation()
      }
    },
    true
  )
}

export function attachPanelDrag(handleEl, targetEl, options = {}) {
  const {
    ignoreSelector = 'button, input, textarea, select, a, label',
    marginPx = 14,
    thresholdPx = 5,
    onDragStart
  } = options
  let pointerId = null
  let startX = 0
  let startY = 0
  let startLeft = 0
  let startTop = 0
  let dragged = false

  handleEl.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 && e.pointerType === 'mouse') return
    if (ignoreSelector && e.target?.closest?.(ignoreSelector)) return
    pointerId = e.pointerId
    startX = e.clientX
    startY = e.clientY
    const rect = targetEl.getBoundingClientRect()
    startLeft = rect.left
    startTop = rect.top
    dragged = false
    try {
      handleEl.setPointerCapture(pointerId)
    } catch {}
  })

  handleEl.addEventListener('pointermove', (e) => {
    if (pointerId === null || e.pointerId !== pointerId) return
    const dx = e.clientX - startX
    const dy = e.clientY - startY
    if (!dragged && Math.max(Math.abs(dx), Math.abs(dy)) >= thresholdPx) {
      dragged = true
      if (onDragStart) onDragStart()
      targetEl.classList.add('dragging')
    }
    if (!dragged) return
    e.preventDefault()
    const vw = window.innerWidth || document.documentElement.clientWidth || 1280
    const vh = window.innerHeight || document.documentElement.clientHeight || 800
    const w = targetEl.offsetWidth || targetEl.getBoundingClientRect().width
    const h = targetEl.offsetHeight || targetEl.getBoundingClientRect().height
    const nextLeft = Math.min(Math.max(marginPx, startLeft + dx), Math.max(marginPx, vw - w - marginPx))
    const nextTop = Math.min(Math.max(marginPx, startTop + dy), Math.max(marginPx, vh - h - marginPx))
    targetEl.style.left = `${Math.round(nextLeft)}px`
    targetEl.style.top = `${Math.round(nextTop)}px`
    targetEl.style.right = 'auto'
    targetEl.style.bottom = 'auto'
    targetEl.style.transform = 'none'
  })

  const finishDrag = (e) => {
    if (pointerId === null || (e?.pointerId !== undefined && e.pointerId !== pointerId)) return
    try {
      if (handleEl.hasPointerCapture?.(pointerId)) handleEl.releasePointerCapture(pointerId)
    } catch {}
    pointerId = null
    if (dragged) targetEl.classList.remove('dragging')
    dragged = false
  }

  handleEl.addEventListener('pointerup', finishDrag)
  handleEl.addEventListener('pointercancel', finishDrag)
  handleEl.addEventListener('lostpointercapture', finishDrag)
}

export function hasVisualCardBox(el) {
  if (!el || !el.isConnected) return false
  try {
    const cs = getComputedStyle(el)
    const radius = parseFloat(cs.borderTopLeftRadius) || 0
    if (radius < 8) return false
    const hasBorder = (parseFloat(cs.borderLeftWidth) || 0) > 0 || (parseFloat(cs.borderTopWidth) || 0) > 0
    const hasShadow = Boolean(cs.boxShadow && cs.boxShadow !== 'none')
    const bg = cs.backgroundColor || ''
    const m = bg.match(/rgba?\(\s*[\d.]+[,\s]+[\d.]+[,\s]+[\d.]+(?:\s*[,/]\s*([\d.]+%?))?\s*\)/i)
    const alpha = m ? (m[1] === undefined ? 1 : m[1].endsWith('%') ? parseFloat(m[1]) / 100 : parseFloat(m[1])) : 0
    return hasBorder || hasShadow || alpha > 0.05
  } catch {
    return false
  }
}

export function resolveCompactComposerBox(editor, candidateSelectors, options = {}) {
  if (!editor || !editor.isConnected) return null
  const { preferVisualCard = false } = options
  const vw = window.innerWidth || document.documentElement.clientWidth || 1280
  const vh = window.innerHeight || document.documentElement.clientHeight || 800
  const isReasonable = (el) => {
    if (!el || !el.isConnected) return false
    const r = el.getBoundingClientRect()
    return r.width >= 180 && r.height >= 36 && r.height <= vh * 0.72
  }
  let outer = null
  for (const sel of candidateSelectors) {
    const hit = editor.closest(sel)
    if (hit && isReasonable(hit)) {
      outer = hit
      break
    }
  }
  if (outer) {
    if (preferVisualCard) {
      let cur = editor
      let visualCard = null
      for (let depth = 0; depth < 8 && cur && cur !== document.body && cur.tagName !== 'MAIN'; depth++) {
        if (cur !== editor && isReasonable(cur) && hasVisualCardBox(cur)) {
          visualCard = cur
        }
        if (cur === outer) break
        cur = cur.parentElement
      }
      if (visualCard) return visualCard
    }
    const outerRect = outer.getBoundingClientRect()
    if (outerRect.width <= vw * 0.88) return outer
    let cur = editor.parentElement
    let best = outer
    while (cur && cur !== outer) {
      if (isReasonable(cur)) {
        const cr = cur.getBoundingClientRect()
        if (cr.width >= 240 && cr.width < outerRect.width - 24 && cr.height >= outerRect.height * 0.7) {
          best = cur
        }
      }
      cur = cur.parentElement
    }
    return best
  }
  let cur = editor.parentElement
  let best = editor
  for (let depth = 0; depth < 6 && cur && cur !== document.body && cur.tagName !== 'MAIN'; depth++) {
    if (isReasonable(cur)) {
      const cr = cur.getBoundingClientRect()
      if (cr.width <= vw * 0.88) best = cur
    }
    cur = cur.parentElement
  }
  return best
}

export function createComposerBoxWatcher(shellSelectors, onResize) {
  let observedBox = null
  let observer = null
  if (typeof ResizeObserver === 'function') {
    observer = new ResizeObserver(() => onResize())
  }

  function watch(box) {
    if (observedBox === box) return
    if (observer) {
      observer.disconnect()
      if (box?.isConnected) {
        try {
          observer.observe(box)
          let p = box.parentElement
          for (let i = 0; i < 4 && p && p !== document.body; i++) {
            const pr = p.getBoundingClientRect()
            if (pr.width > 0 && pr.height > 0) {
              observer.observe(p)
              break
            }
            p = p.parentElement
          }
          if (shellSelectors) {
            for (const shell of document.querySelectorAll(shellSelectors)) {
              if (shell && shell !== box) observer.observe(shell)
            }
          }
        } catch {}
      }
    }
    observedBox = box || null
  }

  function disconnect() {
    if (observer) observer.disconnect()
    observedBox = null
  }

  return { watch, disconnect }
}

export function dispatchDockSyncEvent(eventName) {
  try {
    window.dispatchEvent(new Event(eventName))
  } catch {}
}

export function isBlockClipAutoInterceptActive(blockClipHostId) {
  const bcHost = document.getElementById(blockClipHostId)
  if (!bcHost) return false
  return bcHost.dataset.bcAutoIntercept === '1'
}
