/**
 * Smart filename generator and MIME resolver for Paste-as-File companion userscripts.
 */

const ILLEGAL_NAME_CHARS = /[\\/:*?"<>|\p{Cc}]/gu
const PURE_EXT_RE = /^\s*\.([A-Za-z][A-Za-z0-9]{0,7})\s*$/

export const SUPPORTED_EXTS = ['.txt', '.md', '.json', '.csv', '.py', '.log']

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

export function getMimeType(fileName) {
  const lower = String(fileName || '').toLowerCase()
  if (lower.endsWith('.md') || lower.endsWith('.markdown')) return 'text/markdown'
  if (lower.endsWith('.json')) return 'application/json'
  if (lower.endsWith('.csv')) return 'text/csv'
  if (lower.endsWith('.py')) return 'text/x-python'
  if (lower.endsWith('.html')) return 'text/html'
  return 'text/plain'
}

let lastStamp = ''
let sameSecondSeq = 0

export function makeFileName(text = '', customName = '', ext = '.txt', options = {}) {
  const { smartName = true, defaultPrefix = 'clipboard_text' } = options
  const d = new Date()
  const p = (n) => String(n).padStart(2, '0')
  const stamp = `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}_${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`
  const shortStamp = `${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`

  if (stamp === lastStamp) {
    sameSecondSeq += 1
  } else {
    lastStamp = stamp
    sameSecondSeq = 1
  }
  const suffix = sameSecondSeq > 1 ? `_${sameSecondSeq}` : ''
  const timeStem = `${shortStamp}${suffix}`

  const rawName = String(customName || '')
  const pureExtMatch = rawName.match(PURE_EXT_RE)
  let effectiveExt = ext || '.txt'
  if (pureExtMatch) effectiveExt = `.${pureExtMatch[1].toLowerCase()}`

  let base = pureExtMatch ? '' : sanitizeBaseName(rawName)

  if (!base && smartName && text) {
    const headChunk = text.slice(0, 1024)
    const firstLineMatch = headChunk.match(/[^\r\n\s][^\r\n]*/)
    const firstLine = firstLineMatch ? firstLineMatch[0].trim() : ''
    const cleanTitle = sanitizeBaseName(firstLine.replace(/\s+/g, '_'))
    const safeTitle = Array.from(cleanTitle).slice(0, 12).join('')
    if (safeTitle) base = `${safeTitle}_${timeStem}`
  }

  if (!base) base = `${defaultPrefix}_${stamp}${suffix}`
  if (!hasRealExtension(base)) base += effectiveExt

  return { fileName: base, timeStem }
}
