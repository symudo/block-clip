export function parseBgLuma(el) {
  if (!el) return null
  try {
    const bg = getComputedStyle(el).backgroundColor || ''
    const m = bg.match(/rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)(?:\s*[,/]\s*([\d.]+%?))?\s*\)/i)
    if (!m) return null
    const alphaRaw = m[4]
    if (alphaRaw !== undefined) {
      const a = alphaRaw.endsWith('%') ? parseFloat(alphaRaw) / 100 : parseFloat(alphaRaw)
      if (a <= 0.05) return null
    }
    return 0.299 * parseFloat(m[1]) + 0.587 * parseFloat(m[2]) + 0.114 * parseFloat(m[3])
  } catch {
    return null
  }
}

export function isPageDark(options = {}) {
  const { rootFirst = false, fallbackSelector = 'chat-app, ms-app, main', checkLightToken = false } = options
  const root = document.documentElement
  const body = document.body
  const order = rootFirst ? [root, body] : [body, root]

  for (const el of order) {
    if (!el) continue
    const cls = typeof el.className === 'string' ? el.className.toLowerCase().trim() : ''
    if (cls) {
      const tokens = cls.split(/\s+/)
      if (tokens.includes('dark') || tokens.includes('dark-theme') || tokens.includes('theme-dark')) return true
      if (
        (checkLightToken && tokens.includes('light')) ||
        tokens.includes('light-theme') ||
        tokens.includes('theme-light')
      ) {
        return false
      }
    }
    const dataTheme = (el.getAttribute('data-theme') || el.getAttribute('data-color-scheme') || '').toLowerCase()
    if (dataTheme === 'dark') return true
    if (dataTheme === 'light') return false
  }
  for (const el of order) {
    if (!el) continue
    try {
      const cs = (getComputedStyle(el).colorScheme || '').trim().toLowerCase()
      if (cs === 'dark') return true
      if (cs === 'light') return false
    } catch {}
  }
  for (const el of [body, root, document.querySelector(fallbackSelector)]) {
    const luma = parseBgLuma(el)
    if (luma !== null) return luma < 128
  }
  return Boolean(window.matchMedia?.('(prefers-color-scheme: dark)').matches)
}
