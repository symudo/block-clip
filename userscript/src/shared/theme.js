/**
 * Host page dark/light theme detection and low-overhead theme observer.
 */

export function parseBgLuma(el) {
  if (!el) return null
  try {
    const bg = getComputedStyle(el).backgroundColor
    const m = bg?.match(/rgba?\(\s*(\d+)[,\s]+(\d+)[,\s]+(\d+)(?:[,\s/]+([\d.]+%?))?\s*\)/)
    if (!m) return null
    const alpha = m[4] === undefined ? 1 : m[4].endsWith('%') ? parseFloat(m[4]) / 100 : parseFloat(m[4])
    if (alpha < 0.08) return null
    return 0.299 * +m[1] + 0.587 * +m[2] + 0.114 * +m[3]
  } catch {
    return null
  }
}

export function isPageDark(extraSelectors = ['main']) {
  const html = document.documentElement
  const body = document.body
  const themeAttr = (html.getAttribute('data-theme') || body?.getAttribute('data-theme') || '').toLowerCase()
  if (themeAttr.includes('dark')) return true
  if (themeAttr.includes('light')) return false

  const cls = `${html.className || ''} ${body?.className || ''}`.toLowerCase()
  if (/\b(dark|dark-theme|theme-dark|dark-mode)\b/.test(cls)) return true
  if (/\b(light|light-theme|theme-light|light-mode)\b/.test(cls)) return false

  const candidates = [body, html]
  for (const sel of extraSelectors) {
    try {
      const node = document.querySelector(sel)
      if (node) candidates.push(node)
    } catch {}
  }
  for (const el of candidates) {
    const luma = parseBgLuma(el)
    if (luma !== null) return luma < 128
  }
  return Boolean(window.matchMedia?.('(prefers-color-scheme: dark)').matches)
}

export function createThemeWatcher(onChange) {
  let observer = null
  let active = false
  let rafId = 0

  const schedule = () => {
    if (rafId) return
    rafId = requestAnimationFrame(() => {
      rafId = 0
      onChange()
    })
  }

  function start() {
    if (active) return
    if (!observer) observer = new MutationObserver(schedule)
    active = true
    try {
      observer.observe(document.documentElement, {
        attributes: true,
        attributeFilter: ['class', 'data-theme', 'data-color-scheme']
      })
      if (document.body) {
        observer.observe(document.body, {
          attributes: true,
          attributeFilter: ['class', 'data-theme', 'data-color-scheme']
        })
      }
    } catch {}
  }

  function stop() {
    if (!active) return
    active = false
    if (observer) observer.disconnect()
  }

  try {
    const mq = window.matchMedia('(prefers-color-scheme: dark)')
    if (mq.addEventListener) mq.addEventListener('change', schedule)
    else if (mq.addListener) mq.addListener(schedule)
  } catch {}

  return { start, stop, schedule }
}
