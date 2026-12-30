const ILLEGAL_NAME_CHARS = /[\\/:*?"<>|\p{Cc}]/gu
const PURE_EXT_RE = /^\s*\.([A-Za-z][A-Za-z0-9]{0,7})\s*$/

export function sanitizeBaseName(raw) {
  const cleaned = String(raw || '')
    .replace(ILLEGAL_NAME_CHARS, '_')
    .replace(/\s+/g, ' ')
    .replace(/^[.\s_]+|[.\s_]+$/g, '')
  return Array.from(cleaned).slice(0, 80).join('')
}

export function hasRealExtension(name) {
  return /\.[A-Za-z][A-Za-z0-9]{0,7}$/.test(name)
}

export function countLinesFast(str) {
  if (!str) return 0
  let count = 1
  for (let i = 0; i < str.length; i++) {
    if (str.charCodeAt(i) === 10) count++
  }
  return count
}

export function getMimeType(fileName) {
  const lower = String(fileName || '').toLowerCase()
  if (lower.endsWith('.md')) return 'text/markdown'
  if (lower.endsWith('.json')) return 'application/json'
  if (lower.endsWith('.csv')) return 'text/csv'
  if (lower.endsWith('.py')) return 'text/x-python'
  if (lower.endsWith('.html')) return 'text/html'
  return 'text/plain'
}

export function createFileNameGenerator({ stripHashInTitle = false } = {}) {
  let lastStamp = ''
  let sameSecondSeq = 0

  return function makeFileName(text = '', customName = '', ext = '.txt', options = {}) {
    const { smartName = true, now = new Date() } = options
    const d = now instanceof Date ? now : new Date(now)
    const p = (n) => String(n).padStart(2, '0')
    const shortStamp = `${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`
    const stamp = `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}_${shortStamp}`
    if (stamp === lastStamp) {
      sameSecondSeq++
    } else {
      lastStamp = stamp
      sameSecondSeq = 1
    }
    const suffix = sameSecondSeq > 1 ? `_${sameSecondSeq}` : ''
    const timeStem = `${shortStamp}${suffix}`

    const rawName = String(customName || '')
    const pureExtMatch = rawName.match(PURE_EXT_RE)
    let effectiveExt = ext
    if (pureExtMatch) effectiveExt = `.${pureExtMatch[1].toLowerCase()}`

    let base = pureExtMatch ? '' : sanitizeBaseName(rawName)
    if (!base && smartName && text) {
      const headChunk = text.slice(0, 1024)
      const firstLineMatch = headChunk.match(/[^\r\n\s][^\r\n]*/)
      const firstLine = firstLineMatch ? firstLineMatch[0].trim() : ''
      const normalizedLine = stripHashInTitle ? firstLine.replace(/[#\s]+/g, '_') : firstLine.replace(/\s+/g, '_')
      const cleanTitle = sanitizeBaseName(normalizedLine)
      const safeTitle = Array.from(cleanTitle).slice(0, 12).join('')
      if (safeTitle) base = `${safeTitle}_${timeStem}`
    }

    if (!base) base = `剪贴板文本_${stamp}${suffix}`
    if (!hasRealExtension(base)) base += effectiveExt

    return { fileName: base, timeStem }
  }
}

export function makeFileName(text = '', customName = '', ext = '.txt', options = {}) {
  const gen = createFileNameGenerator({ stripHashInTitle: Boolean(options.stripHashInTitle) })
  return gen(text, customName, ext, options)
}
