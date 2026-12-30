/**
 * Fence-aware BlockClip Markdown parser, path sanitizer, sensitive-file detector,
 * slice merger, and smart archive filename inference.
 */

import { utf8ByteLength } from '../shared/files.js'

export const SINGLE_FILE_INTERCEPT_MIN_CHARS = 1500
export const FILE_HEADER_REGEX = /^File:\s*(.+?)(?:\s*\((lines?\s*[\d\s,-]+)\))?\s*$/i
export const FENCE_START_REGEX = /^ {0,3}(`{3,}|~{3,})([^\r\n]*)$/

export function matchFenceStart(line) {
  if (!line) return null
  const m = line.match(FENCE_START_REGEX)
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

export function estimateBlockClipForChat(text, singleFileMinChars = SINGLE_FILE_INTERCEPT_MIN_CHARS) {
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

    const fileMatch = line.match(FILE_HEADER_REGEX)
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
    text.length >= singleFileMinChars &&
    firstNonEmptyLine &&
    FILE_HEADER_REGEX.test(firstNonEmptyLine)
  ) {
    return { match: true, estimatedFiles: 1 }
  }

  return { match: false, estimatedFiles: 0 }
}

export function parseBlockClipText(rawText) {
  if (!rawText || !rawText.trim()) return []
  const normalizedText = rawText.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n')
  const lines = normalizedText.split('\n')
  const results = []
  let currentFile = null
  let inCodeBlock = false
  let fenceEndRegex = null
  let codeLines = []

  function finalizeCurrentFile() {
    if (!currentFile || !currentFile.relativePath) {
      currentFile = null
      inCodeBlock = false
      fenceEndRegex = null
      codeLines = []
      return
    }
    const cleanPath = normalizePath(currentFile.relativePath)
    if (cleanPath) {
      results.push({
        relativePath: cleanPath,
        lineRange: currentFile.lineRange,
        language: currentFile.language || 'plaintext',
        content: codeLines.join('\n'),
        isBinary: Boolean(currentFile.isBinary)
      })
    }
    currentFile = null
    inCodeBlock = false
    fenceEndRegex = null
    codeLines = []
  }

  function nextNonEmptyLine(startIdx) {
    for (let j = startIdx; j < lines.length; j++) {
      if (lines[j].trim() !== '') return lines[j]
    }
    return null
  }

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]
    if (inCodeBlock) {
      if (fenceEndRegex?.test(line)) finalizeCurrentFile()
      else codeLines.push(line)
      continue
    }
    const fileMatch = line.match(FILE_HEADER_REGEX)
    if (fileMatch) {
      if (currentFile) {
        if (!currentFile.hasCodeBlock) currentFile.isBinary = true
        finalizeCurrentFile()
      }
      currentFile = {
        relativePath: fileMatch[1].trim(),
        lineRange: fileMatch[2] ? fileMatch[2].trim() : undefined,
        language: 'plaintext',
        isBinary: false,
        hasCodeBlock: false
      }
      continue
    }
    if (currentFile) {
      const fence = matchFenceStart(line)
      if (fence) {
        fenceEndRegex = buildFenceEndRegex(fence.fenceChar, fence.fenceLen)
        const langToken = fence.infoStr ? fence.infoStr.split(/\s+/)[0] : 'plaintext'
        currentFile.language = langToken || 'plaintext'
        currentFile.hasCodeBlock = true
        inCodeBlock = true
        codeLines = []
        continue
      }
      if (line.trim() === '---') {
        const upcoming = nextNonEmptyLine(i + 1)
        if (matchFenceStart(upcoming)) continue
        currentFile.isBinary = true
        finalizeCurrentFile()
      }
    } else {
      const strayFence = matchFenceStart(line)
      if (strayFence) {
        const endRe = buildFenceEndRegex(strayFence.fenceChar, strayFence.fenceLen)
        let closedAt = lines.length - 1
        for (let j = i + 1; j < lines.length; j++) {
          if (endRe.test(lines[j])) {
            closedAt = j
            break
          }
        }
        i = closedAt
      }
    }
  }
  if (currentFile) {
    if (!inCodeBlock && !currentFile.hasCodeBlock) currentFile.isBinary = true
    finalizeCurrentFile()
  }
  return results
}

const HASH_COMMENT_EXACT = new Set([
  'dockerfile',
  'makefile',
  'gnumakefile',
  'jenkinsfile',
  '.gitignore',
  '.dockerignore',
  '.env'
])
const HASH_COMMENT_LANGS = new Set([
  'py',
  'pyi',
  'python',
  'sh',
  'bash',
  'zsh',
  'fish',
  'shell',
  'yaml',
  'yml',
  'rb',
  'ruby',
  'pl',
  'perl',
  'r',
  'toml',
  'ini',
  'conf',
  'cfg',
  'properties',
  'ps1',
  'powershell',
  'tf',
  'hcl',
  'dockerfile',
  'makefile'
])
const HTML_COMMENT_LANGS = new Set(['html', 'htm', 'xml', 'svg', 'vue', 'svelte', 'md', 'markdown'])
const DASH_COMMENT_LANGS = new Set(['sql', 'lua', 'hs', 'haskell', 'elm'])
const BLOCK_COMMENT_LANGS = new Set(['css', 'scss', 'less'])

export function getCommentBlock(relativePath, language, commentText) {
  const baseName = (relativePath.split('/').pop() || '').toLowerCase()
  const dotIdx = baseName.lastIndexOf('.')
  const ext = dotIdx > 0 ? baseName.slice(dotIdx + 1) : ''
  const key = ext || (language || '').toLowerCase()

  if (
    HASH_COMMENT_EXACT.has(baseName) ||
    baseName.startsWith('dockerfile.') ||
    baseName.startsWith('.env.') ||
    HASH_COMMENT_LANGS.has(key)
  ) {
    return `# ==================== ${commentText} ====================`
  }
  if (HTML_COMMENT_LANGS.has(key)) return `<!-- ==================== ${commentText} ==================== -->`
  if (DASH_COMMENT_LANGS.has(key)) return `-- ==================== ${commentText} ====================`
  if (BLOCK_COMMENT_LANGS.has(key)) return `/* ==================== ${commentText} ==================== */`
  if (key === 'bat' || key === 'cmd') return `REM ==================== ${commentText} ====================`
  return `// ==================== ${commentText} ====================`
}

const CODE_SOURCE_EXTS = new Set([
  'ts',
  'tsx',
  'js',
  'jsx',
  'mjs',
  'cjs',
  'py',
  'pyi',
  'java',
  'kt',
  'kts',
  'go',
  'rs',
  'c',
  'cc',
  'cpp',
  'cxx',
  'h',
  'hh',
  'hpp',
  'cs',
  'php',
  'rb',
  'swift',
  'scala',
  'dart',
  'vue',
  'svelte',
  'astro',
  'css',
  'scss',
  'sass',
  'less',
  'html',
  'htm',
  'md',
  'markdown',
  'sql'
])

export function isSensitiveFile(relativePath) {
  const lower = relativePath.toLowerCase()
  const base = lower.split('/').pop() || ''
  if (/^\.env(\..+)?$/.test(base)) return !/\.(example|sample|template|dist)$/.test(base)
  if (/\.(pem|key|p12|pfx|jks|keystore|kdbx)$/.test(base)) return true
  if (/^(id_rsa|id_ed25519|id_ecdsa|id_dsa|\.npmrc|\.pypirc|\.netrc|\.htpasswd)$/.test(base)) return true
  if (
    /(secret|credential|private[_-]?key)/.test(base) &&
    !/(\.example|\.sample|\.template|\.mock|\.test\.|\.spec\.)/.test(base)
  ) {
    const dotIdx = base.lastIndexOf('.')
    const ext = dotIdx > 0 ? base.slice(dotIdx + 1) : ''
    if (!ext || !CODE_SOURCE_EXTS.has(ext)) return true
  }
  return false
}

export function mergeParsedFiles(files) {
  const fileMap = new Map()
  for (const file of files) {
    if (!file.relativePath) continue
    const existing = fileMap.get(file.relativePath)
    if (!existing) {
      fileMap.set(file.relativePath, {
        language: file.language || 'plaintext',
        snippets: [{ lineRange: file.lineRange, content: file.content }],
        isBinary: file.isBinary
      })
    } else {
      const isIncomingEmptyPlaceholder = file.isBinary && !file.content
      const isExistingEmptyPlaceholder = existing.isBinary && existing.snippets.every((s) => !s.content)
      if (isIncomingEmptyPlaceholder && !isExistingEmptyPlaceholder) {
        continue
      }
      if (isExistingEmptyPlaceholder && !isIncomingEmptyPlaceholder) {
        existing.snippets = [{ lineRange: file.lineRange, content: file.content }]
        existing.isBinary = false
      } else {
        existing.snippets.push({ lineRange: file.lineRange, content: file.content })
        if (!file.isBinary) existing.isBinary = false
      }
      if (existing.language === 'plaintext' && file.language && file.language !== 'plaintext') {
        existing.language = file.language
      }
    }
  }

  const mergedList = []
  for (const [relativePath, data] of fileMap.entries()) {
    if (data.isBinary && data.snippets.every((s) => !s.content)) {
      mergedList.push({
        relativePath,
        language: data.language,
        content: '',
        byteSize: 0,
        isBinary: true,
        isSensitive: isSensitiveFile(relativePath),
        snippetsCount: data.snippets.length,
        selected: true
      })
      continue
    }

    let content = ''
    if (data.snippets.length === 1 && !data.snippets[0].lineRange) {
      content = data.snippets[0].content
    } else {
      const sections = []
      for (const snippet of data.snippets) {
        if (snippet.lineRange) {
          sections.push(
            `${getCommentBlock(relativePath, data.language, `BlockClip Snippet (${snippet.lineRange})`)}\n${snippet.content}`
          )
        } else {
          sections.push(snippet.content)
        }
      }
      content = sections.join('\n\n')
    }

    mergedList.push({
      relativePath,
      language: data.language,
      content,
      byteSize: utf8ByteLength(content),
      isBinary: false,
      isSensitive: isSensitiveFile(relativePath),
      snippetsCount: data.snippets.length,
      selected: true
    })
  }

  const dirPrefixes = new Set()
  const usedPaths = new Set()
  for (const item of mergedList) {
    usedPaths.add(item.relativePath)
    const parts = item.relativePath.split('/')
    for (let i = 1; i < parts.length; i++) dirPrefixes.add(parts.slice(0, i).join('/'))
  }
  for (const item of mergedList) {
    if (dirPrefixes.has(item.relativePath)) {
      usedPaths.delete(item.relativePath)
      let candidate = `${item.relativePath}_file`
      let seq = 2
      while (dirPrefixes.has(candidate) || usedPaths.has(candidate)) {
        candidate = `${item.relativePath}_file_${seq++}`
      }
      item.relativePath = candidate
      usedPaths.add(candidate)
    }
  }

  mergedList.sort((a, b) => {
    const aParts = a.relativePath.split('/')
    const bParts = b.relativePath.split('/')
    const minLen = Math.min(aParts.length, bParts.length)
    for (let i = 0; i < minLen; i++) {
      const aIsDir = i < aParts.length - 1
      const bIsDir = i < bParts.length - 1
      if (aIsDir !== bIsDir) return aIsDir ? -1 : 1
      const cmp = aParts[i].localeCompare(bParts[i], undefined, { numeric: true, sensitivity: 'base' })
      if (cmp !== 0) return cmp
    }
    return aParts.length - bParts.length
  })

  return mergedList
}

let lastStamp = ''
let sameSecondSeq = 0

export function inferSmartFilename(files, ext, customName = '') {
  const now = new Date()
  const pad = (n) => String(n).padStart(2, '0')
  const datePart = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}`
  const timePart = `${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`
  const stamp = `${datePart}_${timePart}`

  if (stamp === lastStamp) sameSecondSeq += 1
  else {
    lastStamp = stamp
    sameSecondSeq = 1
  }
  const timeStem = `${timePart}${sameSecondSeq > 1 ? `_${sameSecondSeq}` : ''}`

  const cleanedCustom = String(customName || '')
    .trim()
    .replace(/[\\/:*?"<>|]/g, '_')
    .replace(/\.(zip|md|txt)$/i, '')
  if (cleanedCustom) return { name: `${cleanedCustom}.${ext}`, timeStem: '' }

  if (files.length > 0) {
    const topDirs = new Set()
    let allInSubdir = true
    for (const f of files) {
      const slashIdx = f.relativePath.indexOf('/')
      if (slashIdx === -1) {
        allInSubdir = false
        break
      }
      topDirs.add(f.relativePath.slice(0, slashIdx))
    }
    if (allInSubdir && topDirs.size === 1) {
      const rootName = Array.from(topDirs)[0].replace(/[^a-zA-Z0-9._\u4e00-\u9fa5-]/g, '_')
      if (rootName && rootName.length <= 40) return { name: `${rootName}_${timeStem}.${ext}`, timeStem }
    }
  }
  return { name: `blockclip_${datePart}_${timeStem}.${ext}`, timeStem }
}
