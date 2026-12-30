export const BC_HEADER_RE = /^File:\s*(.+?)(?:\s*\((lines?\s*[\d\s,-]+)\))?\s*$/i
export const BC_FENCE_START_RE = /^ {0,3}(`{3,}|~{3,})([^\r\n]*)$/
export const SINGLE_FILE_INTERCEPT_MIN_CHARS = 4096

export function matchFenceStart(line) {
  if (!line) return null
  const m = line.match(BC_FENCE_START_RE)
  if (!m) return null
  const fenceStr = m[1]
  const infoStr = (m[2] || '').trim()
  if (fenceStr[0] === '`' && infoStr.includes('`')) return null
  return { fenceChar: fenceStr[0], fenceLen: fenceStr.length, infoStr }
}

export function buildFenceEndRegex(fenceChar, fenceLen) {
  return new RegExp(`^ {0,3}${fenceChar}{${fenceLen},}\\s*$`)
}

export function normalizePath(filePath) {
  if (!filePath) return ''
  let normalized = String(filePath).trim()
  if (
    normalized.length >= 2 &&
    normalized[0] === normalized[normalized.length - 1] &&
    (normalized[0] === '`' || normalized[0] === '"' || normalized[0] === "'")
  ) {
    normalized = normalized.slice(1, -1).trim()
  }
  normalized = normalized.replace(/\\/g, '/').replace(/^[a-zA-Z]:\/+/, '')
  const segments = []
  for (const rawSeg of normalized.split('/')) {
    const seg = rawSeg.trim()
    if (!seg || seg === '.') continue
    if (seg === '..') {
      if (segments.length > 0) segments.pop()
      continue
    }
    const cleaned = seg.replace(/[\p{Cc}<>:"|?*]/gu, '_')
    if (cleaned && cleaned !== '.' && cleaned !== '..') segments.push(cleaned)
  }
  return segments.join('/')
}

export function estimateBlockClipForChat(text) {
  if (!text || text.length < 24) return { match: false, estimatedFiles: 0 }
  const sample = text.length > 65536 ? text.slice(0, 65536) : text
  if (!/file:/i.test(sample)) return { match: false, estimatedFiles: 0 }
  const clean = (sample.charCodeAt(0) === 0xfeff ? sample.slice(1) : sample).replace(/\r\n?/g, '\n')
  if (!/^ {0,3}(`{3,}|~{3,})/m.test(clean)) return { match: false, estimatedFiles: 0 }

  const lines = clean.split('\n')
  const uniquePaths = new Set()
  let headerCount = 0
  let fencedHeaderCount = 0
  let hasPendingHeader = false
  let inFence = false
  let fenceEndRe = null
  let firstNonEmptyLine = null

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]
    if (firstNonEmptyLine === null && line.trim() !== '') firstNonEmptyLine = line

    if (inFence) {
      if (fenceEndRe?.test(line)) {
        inFence = false
        fenceEndRe = null
      }
      continue
    }

    const fileMatch = line.match(BC_HEADER_RE)
    if (fileMatch) {
      headerCount++
      hasPendingHeader = true
      const p = normalizePath(fileMatch[1])
      if (p) uniquePaths.add(p)
      continue
    }

    const fence = matchFenceStart(line)
    if (fence) {
      if (hasPendingHeader) {
        fencedHeaderCount++
        hasPendingHeader = false
      }
      inFence = true
      fenceEndRe = buildFenceEndRegex(fence.fenceChar, fence.fenceLen)
      continue
    }

    if (hasPendingHeader && line.trim() === '---') {
      let upcoming = null
      for (let j = i + 1; j < lines.length; j++) {
        if (lines[j].trim() !== '') {
          upcoming = lines[j]
          break
        }
      }
      if (!matchFenceStart(upcoming)) hasPendingHeader = false
    }
  }

  if (headerCount >= 2 && uniquePaths.size >= 1 && fencedHeaderCount >= 1) {
    return { match: true, estimatedFiles: uniquePaths.size }
  }

  if (
    headerCount === 1 &&
    uniquePaths.size === 1 &&
    fencedHeaderCount === 1 &&
    text.length >= SINGLE_FILE_INTERCEPT_MIN_CHARS &&
    firstNonEmptyLine &&
    BC_HEADER_RE.test(firstNonEmptyLine)
  ) {
    return { match: true, estimatedFiles: 1 }
  }

  return { match: false, estimatedFiles: 0 }
}

export function looksLikeBlockClipText(text) {
  return estimateBlockClipForChat(text).match
}
