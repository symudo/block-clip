/**
 * Shared Shadow DOM accessibility helpers:
 * - Two-color :focus-visible ring CSS (WCAG 2.2 SC 2.4.7)
 * - Persistent live-region announcer (WCAG 2.2 SC 4.1.3)
 * - Non-modal dialog lifecycle & focus restoration (WCAG 2.2 SC 4.1.2)
 * - Native <button type="button"> disclosure helper (WCAG 2.2 SC 2.1.1 / 4.1.2)
 * - Segmented control group & aria-pressed sync (WCAG 2.2 SC 1.3.1 / 4.1.2)
 * - Single-pointer placement bar & keyboard arrow nudging (WCAG 2.2 SC 2.5.7 / 2.1.1)
 */

import { deepActiveElement, safeEl } from './dom.js'

export function buildA11yFocusCss({
  darkInner = '#181b22',
  darkOuter = '#93c5fd',
  lightInner = '#ffffff',
  lightOuter = '#1d4ed8'
} = {}) {
  return `
    :host {
      --a11y-focus-inner: ${darkInner};
      --a11y-focus-outer: ${darkOuter};
    }
    :host([data-theme="light"]) {
      --a11y-focus-inner: ${lightInner};
      --a11y-focus-outer: ${lightOuter};
    }
    .bc-sr-only, .txt-sr-only {
      position: fixed;
      width: 1px;
      height: 1px;
      padding: 0;
      margin: -1px;
      overflow: hidden;
      clip: rect(0, 0, 0, 0);
      white-space: nowrap;
      border: 0;
      pointer-events: none;
    }
    button:focus-visible,
    input:focus-visible,
    select:focus-visible,
    textarea:focus-visible,
    [tabindex]:focus-visible {
      outline: 2px solid var(--a11y-focus-outer);
      outline-offset: 2px;
      box-shadow: 0 0 0 4px var(--a11y-focus-inner), 0 0 0 6px var(--a11y-focus-outer);
    }
    .bc-place-bar, .txt-place-bar {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 6px;
      flex-wrap: wrap;
    }
    .bc-place-controls, .txt-place-controls {
      display: inline-flex;
      align-items: center;
      gap: 3px;
      flex-wrap: wrap;
    }
    .bc-place-btn, .txt-place-btn {
      min-width: 24px;
      min-height: 24px;
      padding: 2px 6px;
      border-radius: 5px;
      font-size: 11px;
      font-weight: 500;
      line-height: 1.2;
      cursor: pointer;
      display: inline-flex;
      align-items: center;
      justify-content: center;
    }
    @media (prefers-contrast: more) {
      button, input, select, textarea, .bc-panel, .bc-hud, .bc-paste-pill {
        border-width: 2px !important;
      }
    }
    @media (forced-colors: active) {
      button, input, select, textarea, .bc-panel, .bc-hud, .bc-side-tab, .txt-dock-tab {
        border: 1px solid CanvasText !important;
      }
      button:focus-visible,
      input:focus-visible,
      select:focus-visible,
      textarea:focus-visible,
      [tabindex]:focus-visible {
        outline: 2px solid Highlight !important;
        outline-offset: 2px;
        box-shadow: none !important;
      }
    }
  `
}

export function createLiveRegionManager(shadowRoot) {
  const politeEl = safeEl('div', {
    className: 'bc-sr-only',
    role: 'status',
    'aria-live': 'polite',
    'aria-atomic': 'true'
  })
  const assertiveEl = safeEl('div', {
    className: 'bc-sr-only',
    role: 'alert',
    'aria-live': 'assertive',
    'aria-atomic': 'true'
  })
  shadowRoot.appendChild(politeEl)
  shadowRoot.appendChild(assertiveEl)

  let politeTimer = 0
  let assertiveTimer = 0

  function announce(message, priority = 'polite') {
    const text = String(message || '').trim()
    if (!text) return
    const target = priority === 'assertive' ? assertiveEl : politeEl
    if (priority === 'assertive') {
      clearTimeout(assertiveTimer)
      target.textContent = ''
      assertiveTimer = setTimeout(() => {
        target.textContent = text
      }, 20)
    } else {
      clearTimeout(politeTimer)
      target.textContent = ''
      politeTimer = setTimeout(() => {
        target.textContent = text
      }, 20)
    }
  }

  return {
    politeEl,
    assertiveEl,
    announce,
    announcePolite: (msg) => announce(msg, 'polite'),
    announceAssertive: (msg) => announce(msg, 'assertive')
  }
}

export function createDialogController({ panelEl, fallbackTriggerEl, titleId, ariaLabel }) {
  panelEl.setAttribute('role', 'dialog')
  panelEl.setAttribute('aria-modal', 'false')
  if (titleId) panelEl.setAttribute('aria-labelledby', titleId)
  else if (ariaLabel) panelEl.setAttribute('aria-label', ariaLabel)

  let lastTriggerEl = null

  function recordTrigger(explicitTrigger = null) {
    const candidate = explicitTrigger || deepActiveElement() || fallbackTriggerEl
    if (candidate && candidate !== document.body && candidate !== document.documentElement) {
      lastTriggerEl = candidate
    } else {
      lastTriggerEl = fallbackTriggerEl || null
    }
  }

  function restoreFocus(skipRestore = false) {
    if (skipRestore) return
    const target =
      lastTriggerEl?.isConnected && typeof lastTriggerEl.focus === 'function' ? lastTriggerEl : fallbackTriggerEl
    if (target?.isConnected && typeof target.focus === 'function') {
      try {
        target.focus({ preventScroll: true })
      } catch {}
    }
  }

  function updateAriaLabel(nextLabel) {
    if (!titleId && nextLabel) panelEl.setAttribute('aria-label', nextLabel)
  }

  return { recordTrigger, restoreFocus, updateAriaLabel }
}

export function createDisclosureButton({ className, labelEl, arrowEl, controlsId, initialExpanded = false, onToggle }) {
  let expanded = Boolean(initialExpanded)
  const btn = safeEl(
    'button',
    {
      type: 'button',
      className,
      'aria-expanded': String(expanded),
      'aria-controls': controlsId
    },
    labelEl,
    arrowEl
  )

  function setExpanded(next) {
    expanded = Boolean(next)
    btn.setAttribute('aria-expanded', String(expanded))
    if (onToggle) onToggle(expanded)
  }

  btn.addEventListener('click', () => {
    setExpanded(!expanded)
  })

  return {
    button: btn,
    isExpanded: () => expanded,
    setExpanded
  }
}

export function setupSegmentedGroup(containerEl, buttons, ariaLabel) {
  containerEl.setAttribute('role', 'group')
  if (ariaLabel) containerEl.setAttribute('aria-label', ariaLabel)

  function syncPressed(activeValue, getValue = (btn) => btn.dataset.mode) {
    for (const btn of buttons) {
      const pressed = getValue(btn) === activeValue
      btn.setAttribute('aria-pressed', String(pressed))
    }
  }

  return {
    syncPressed,
    setAriaLabel: (label) => containerEl.setAttribute('aria-label', label)
  }
}

export function attachTabKeyboardNudge(tabEl, { getState, setState, stepPct = 5, onAnnounce }) {
  tabEl.addEventListener('keydown', (e) => {
    const key = e.key
    if (key !== 'ArrowUp' && key !== 'ArrowDown' && key !== 'ArrowLeft' && key !== 'ArrowRight') return
    if (e.altKey || e.ctrlKey || e.metaKey) return
    e.preventDefault()
    e.stopPropagation()

    const { edge, pct } = getState()
    const delta = e.shiftKey ? stepPct * 2 : stepPct
    let nextEdge = edge
    let nextPct = pct

    if (edge === 'left' || edge === 'right') {
      if (key === 'ArrowUp') nextPct = Math.max(5, Math.min(95, Math.round(pct - delta)))
      else if (key === 'ArrowDown') nextPct = Math.max(5, Math.min(95, Math.round(pct + delta)))
      else if (key === 'ArrowLeft') nextEdge = 'left'
      else if (key === 'ArrowRight') nextEdge = 'right'
    } else {
      if (key === 'ArrowLeft') nextPct = Math.max(5, Math.min(95, Math.round(pct - delta)))
      else if (key === 'ArrowRight') nextPct = Math.max(5, Math.min(95, Math.round(pct + delta)))
      else if (key === 'ArrowUp') nextEdge = 'top'
      else if (key === 'ArrowDown') nextEdge = 'bottom'
    }

    setState(nextEdge, nextPct)
    if (onAnnounce) onAnnounce(nextEdge, nextPct)
  })
}

export function attachPanelKeyboardNudge(handleEl, panelEl, { marginPx = 14, stepPx = 24, onMoved } = {}) {
  if (!handleEl.hasAttribute('tabindex')) handleEl.setAttribute('tabindex', '0')
  handleEl.addEventListener('keydown', (e) => {
    if (e.target !== handleEl) return
    const key = e.key
    if (key !== 'ArrowUp' && key !== 'ArrowDown' && key !== 'ArrowLeft' && key !== 'ArrowRight') return
    if (e.altKey || e.ctrlKey || e.metaKey) return
    e.preventDefault()
    e.stopPropagation()

    const delta = e.shiftKey ? stepPx * 2 : stepPx
    const vw = window.innerWidth || document.documentElement.clientWidth || 1280
    const vh = window.innerHeight || document.documentElement.clientHeight || 800
    const rect = panelEl.getBoundingClientRect()
    const w = panelEl.offsetWidth || rect.width || 400
    const h = panelEl.offsetHeight || rect.height || 360
    let left = rect.left
    let top = rect.top

    if (key === 'ArrowLeft') left -= delta
    else if (key === 'ArrowRight') left += delta
    else if (key === 'ArrowUp') top -= delta
    else if (key === 'ArrowDown') top += delta

    const clampedLeft = Math.round(Math.min(Math.max(marginPx, left), Math.max(marginPx, vw - w - marginPx)))
    const clampedTop = Math.round(Math.min(Math.max(marginPx, top), Math.max(marginPx, vh - h - marginPx)))
    panelEl.style.left = `${clampedLeft}px`
    panelEl.style.top = `${clampedTop}px`
    panelEl.style.right = 'auto'
    panelEl.style.bottom = 'auto'
    panelEl.style.transform = 'none'
    if (onMoved) onMoved(clampedLeft, clampedTop)
  })
}

export function createPlacementBar({
  prefix = 'bc',
  getEdge,
  getPct,
  onSelectEdge,
  onStepPct,
  onResetPanel = null,
  t
}) {
  const edges = ['left', 'right', 'top', 'bottom']
  const labelEl = safeEl('span', {}, t('placementLabel'))
  const edgeBtns = edges.map((edge) => {
    const cap = edge.charAt(0).toUpperCase() + edge.slice(1)
    const btn = safeEl(
      'button',
      {
        type: 'button',
        className: `${prefix}-place-btn ${prefix}-seg-btn`,
        dataset: { edge },
        'aria-label': t(`edge${cap}Aria`),
        title: t(`edge${cap}Aria`),
        onClick: () => onSelectEdge(edge)
      },
      t(`edge${cap}`)
    )
    return btn
  })

  const stepPrevBtn = safeEl(
    'button',
    {
      type: 'button',
      className: `${prefix}-place-btn ${prefix}-seg-btn`,
      'aria-label': t('stepPrevAria'),
      title: t('stepPrevAria'),
      onClick: () => onStepPct(-10)
    },
    t('stepPrev')
  )

  const stepNextBtn = safeEl(
    'button',
    {
      type: 'button',
      className: `${prefix}-place-btn ${prefix}-seg-btn`,
      'aria-label': t('stepNextAria'),
      title: t('stepNextAria'),
      onClick: () => onStepPct(10)
    },
    t('stepNext')
  )

  const controls = [...edgeBtns, stepPrevBtn, stepNextBtn]
  let resetBtn = null
  if (typeof onResetPanel === 'function') {
    resetBtn = safeEl(
      'button',
      {
        type: 'button',
        className: `${prefix}-place-btn ${prefix}-seg-btn`,
        'aria-label': t('resetPanelAria'),
        title: t('resetPanelAria'),
        onClick: () => onResetPanel()
      },
      t('resetPanel')
    )
    controls.push(resetBtn)
  }

  const controlsEl = safeEl('div', { className: `${prefix}-place-controls`, role: 'group' }, controls)
  const containerEl = safeEl('div', { className: `${prefix}-place-bar` }, labelEl, controlsEl)

  function syncState() {
    const curEdge = getEdge()
    for (const btn of edgeBtns) {
      const active = btn.dataset.edge === curEdge
      btn.setAttribute('aria-pressed', String(active))
      btn.classList.toggle('active', active)
    }
    const pct = getPct()
    stepPrevBtn.disabled = pct <= 5
    stepNextBtn.disabled = pct >= 95
  }

  function updateLocale() {
    labelEl.textContent = t('placementLabel')
    controlsEl.setAttribute('aria-label', t('placementGroupAria'))
    for (const btn of edgeBtns) {
      const edge = btn.dataset.edge
      const cap = edge.charAt(0).toUpperCase() + edge.slice(1)
      btn.textContent = t(`edge${cap}`)
      btn.setAttribute('aria-label', t(`edge${cap}Aria`))
      btn.title = t(`edge${cap}Aria`)
    }
    stepPrevBtn.textContent = t('stepPrev')
    stepPrevBtn.setAttribute('aria-label', t('stepPrevAria'))
    stepPrevBtn.title = t('stepPrevAria')
    stepNextBtn.textContent = t('stepNext')
    stepNextBtn.setAttribute('aria-label', t('stepNextAria'))
    stepNextBtn.title = t('stepNextAria')
    if (resetBtn) {
      resetBtn.textContent = t('resetPanel')
      resetBtn.setAttribute('aria-label', t('resetPanelAria'))
      resetBtn.title = t('resetPanelAria')
    }
  }

  updateLocale()
  syncState()

  return {
    containerEl,
    controlsEl,
    edgeBtns,
    stepPrevBtn,
    stepNextBtn,
    resetBtn,
    allButtons: controls,
    syncState,
    updateLocale
  }
}
