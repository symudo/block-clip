/**
 * Cross-realm safe DOM utilities and Trusted-Types-safe element builders
 * shared across all BlockClip companion userscripts.
 */

export function unwrap(obj) {
  if (!obj) return obj
  try {
    return obj.wrappedJSObject || obj
  } catch {
    return obj
  }
}

export function isNode(obj) {
  return Boolean(obj && typeof obj === 'object' && typeof obj.nodeType === 'number')
}

export function safeEl(tag, attrs = {}, ...children) {
  const el = document.createElement(tag)
  for (const [k, v] of Object.entries(attrs)) {
    if (v === undefined || v === null) continue
    if (k === 'className') el.className = v
    else if (k === 'textContent' || k === 'text') el.textContent = v
    else if (k === 'style' && typeof v === 'object') Object.assign(el.style, v)
    else if (k === 'dataset' && typeof v === 'object') {
      for (const [dk, dv] of Object.entries(v)) el.dataset[dk] = dv
    } else if (k.startsWith('on') && typeof v === 'function') {
      el.addEventListener(k.slice(2).toLowerCase(), v)
    } else if (k in el && k !== 'list' && !k.startsWith('aria-') && !k.startsWith('data-')) {
      el[k] = v
    } else {
      el.setAttribute(k, String(v))
    }
  }
  for (const ch of children.flat()) {
    if (ch === null || ch === undefined || ch === false) continue
    el.appendChild(isNode(ch) ? ch : document.createTextNode(String(ch)))
  }
  return el
}

export function h(tag, props = {}, children = []) {
  const el = document.createElement(tag)
  for (const [k, v] of Object.entries(props)) {
    if (v === undefined || v === null) continue
    if (k === 'style' && typeof v === 'object') {
      Object.assign(el.style, v)
    } else if (k === 'text' || k === 'textContent') {
      el.textContent = v
    } else if (k === 'className') {
      el.className = v
    } else if (k === 'dataset' && typeof v === 'object') {
      for (const [dk, dv] of Object.entries(v)) el.dataset[dk] = dv
    } else if (k.startsWith('on') && typeof v === 'function') {
      el.addEventListener(k.slice(2).toLowerCase(), v)
    } else if (k in el && !k.startsWith('aria-') && !k.startsWith('data-')) {
      el[k] = v
    } else {
      el.setAttribute(k, String(v))
    }
  }
  for (const child of Array.isArray(children) ? children : [children]) {
    if (child === null || child === undefined || child === false) continue
    el.appendChild(isNode(child) ? child : document.createTextNode(String(child)))
  }
  return el
}

export function deepActiveElement(rootDoc = document) {
  let active = rootDoc.activeElement
  while (active?.shadowRoot?.activeElement) {
    active = active.shadowRoot.activeElement
  }
  return active
}

export function isVisibleOnce(el, checkComputed = true) {
  if (!el || !el.isConnected) return false
  const r = el.getBoundingClientRect()
  if (r.width <= 0 || r.height <= 0) return false
  if (!checkComputed) return true
  try {
    const cs = getComputedStyle(el)
    if (cs.display === 'none' || cs.visibility === 'hidden' || cs.visibility === 'collapse') return false
    if (parseFloat(cs.opacity) <= 0.01) return false
  } catch {}
  return true
}

export function lastVisible(selectors, excludeSelector = null, root = document, checkComputed = true) {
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
      if (isVisibleOnce(node, checkComputed)) return node
    }
  }
  return null
}

export function querySelectorAllDeep(selector, root = document, results = [], budget = { remaining: 4000 }) {
  if (!root || budget.remaining <= 0) return results
  try {
    for (const el of root.querySelectorAll(selector)) results.push(el)
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT)
    let cur = walker.nextNode()
    while (cur && budget.remaining > 0) {
      budget.remaining--
      if (cur.shadowRoot) querySelectorAllDeep(selector, cur.shadowRoot, results, budget)
      cur = walker.nextNode()
    }
  } catch {}
  return results
}

export function injectShadowStyles(shadow, cssText) {
  try {
    if ('adoptedStyleSheets' in shadow && typeof CSSStyleSheet === 'function') {
      const sheet = new CSSStyleSheet()
      sheet.replaceSync(cssText)
      shadow.adoptedStyleSheets = [sheet]
      return true
    }
  } catch {}
  try {
    const styleEl = document.createElement('style')
    styleEl.textContent = cssText
    shadow.appendChild(styleEl)
    return true
  } catch {
    return false
  }
}
