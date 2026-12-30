import { isElement, isNode, unwrap } from './env.js'

export function h(tag, attrs = {}, children = []) {
  const node = document.createElement(tag)
  for (const [k, v] of Object.entries(attrs)) {
    if (v === undefined || v === null) continue
    if (k === 'style' && typeof v === 'object') Object.assign(node.style, v)
    else if (k === 'text') node.textContent = String(v)
    else if (k === 'className') node.className = v
    else if (k === 'checked' || k === 'disabled' || k === 'value') node[k] = v
    else node.setAttribute(k, String(v))
  }
  for (const c of children) {
    if (c === null || c === undefined || c === false) continue
    node.appendChild(typeof c === 'string' ? document.createTextNode(c) : c)
  }
  return node
}

export function isEditableElement(el) {
  if (!isElement(el)) return false
  const tag = el.tagName
  if (tag === 'TEXTAREA') return !el.disabled && !el.readOnly
  if (tag === 'INPUT') {
    const type = (el.type || 'text').toLowerCase()
    if (['button', 'submit', 'reset', 'checkbox', 'radio', 'file', 'range', 'color'].includes(type)) return false
    return !el.disabled && !el.readOnly
  }
  return Boolean(el.isContentEditable)
}

export function clipboardHasFile(cd) {
  if (!cd) return false
  try {
    if (cd.files && cd.files.length > 0) return true
    if (cd.items) {
      for (const item of Array.from(cd.items)) {
        if (item && item.kind === 'file') return true
      }
    }
  } catch {}
  return false
}

export function deepActiveElement() {
  let active = document.activeElement
  while (active?.shadowRoot?.activeElement) {
    active = active.shadowRoot.activeElement
  }
  return active
}

export function isVisibleOnce(el) {
  if (!el || !el.isConnected) return false
  const r = el.getBoundingClientRect()
  if (r.width <= 0 || r.height <= 0) return false
  try {
    const cs = getComputedStyle(el)
    if (cs.display === 'none' || cs.visibility === 'hidden' || cs.visibility === 'collapse') return false
    if (parseFloat(cs.opacity) <= 0.01) return false
  } catch {}
  return true
}

export function firstVisible(selectors, excludeSelector = null, root = document) {
  for (const sel of selectors) {
    let nodes
    try {
      nodes = root.querySelectorAll(sel)
    } catch {
      continue
    }
    for (const node of nodes) {
      if (excludeSelector && node.closest?.(excludeSelector)) continue
      if (isVisibleOnce(node)) return node
    }
  }
  return null
}

export function lastVisible(selectors, excludeSelector = null, root = document) {
  for (const sel of selectors) {
    let nodes
    try {
      nodes = root.querySelectorAll(sel)
    } catch {
      continue
    }
    for (let i = nodes.length - 1; i >= 0; i--) {
      const node = nodes[i]
      if (excludeSelector && node.closest?.(excludeSelector)) continue
      if (isVisibleOnce(node)) return node
    }
  }
  return null
}

export function querySelectorAllDeep(selector, root = document, results = [], budget = { remaining: 4000 }) {
  if (!root || budget.remaining <= 0) return results
  try {
    const matched = root.querySelectorAll(selector)
    for (const el of matched) results.push(el)
    const all = root.querySelectorAll('*')
    for (let i = 0; i < all.length && budget.remaining > 0; i++) {
      budget.remaining--
      const el = all[i]
      if (el.shadowRoot) querySelectorAllDeep(selector, el.shadowRoot, results, budget)
    }
  } catch {}
  return results
}

export function escapeCssAttrValue(str) {
  return String(str)
    .replace(/\\/g, '\\\\')
    .replace(/"/g, '\\"')
    .replace(/[\r\n\f]/g, ' ')
}

export function buildFileAttrSelector(primaryValue, secondaryValue) {
  const parts = []
  if (primaryValue) {
    const esc = escapeCssAttrValue(primaryValue)
    parts.push(`[title*="${esc}"]`, `[aria-label*="${esc}"]`)
  }
  if (secondaryValue) {
    const esc = escapeCssAttrValue(secondaryValue)
    parts.push(`[title*="${esc}"]`, `[aria-label*="${esc}"]`)
  }
  return parts.join(', ')
}

export function isEventFromHost(e, hostEl) {
  if (!hostEl) return false
  if (e.target === hostEl || e.target === unwrap(hostEl)) return true
  try {
    if (e.composedPath) {
      const path = e.composedPath()
      if (path.includes(hostEl) || path.includes(unwrap(hostEl))) return true
    }
  } catch {}
  return isNode(e.target) && hostEl.contains(e.target)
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
  if (isReasonable(editor.parentElement)) return editor.parentElement
  return isReasonable(editor) ? editor : null
}

export function injectShadowStyles(shadow, cssText) {
  let injected = false
  try {
    if (typeof CSSStyleSheet === 'function' && 'adoptedStyleSheets' in shadow) {
      const sheet = new CSSStyleSheet()
      sheet.replaceSync(cssText)
      shadow.adoptedStyleSheets = [sheet]
      injected = true
    }
  } catch {}
  if (!injected) {
    const styleEl = document.createElement('style')
    styleEl.textContent = cssText
    shadow.appendChild(styleEl)
  }
}
