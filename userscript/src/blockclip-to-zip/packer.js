/**
 * Zero-dependency native PKZIP builder (CompressionStream 'deflate-raw' with STORE fallback)
 * and single-Markdown bundle exporter.
 */

import { inferSmartFilename } from './parser.js'

export const ZIP_MAX_ENTRIES = 0xffff
export const ZIP_MAX_UINT32 = 0xffffffff

const utf8Encoder = new TextEncoder()

export function encodeUtf8(str) {
  return utf8Encoder.encode(str || '')
}

function nextPaint() {
  if (typeof requestAnimationFrame === 'function') {
    return new Promise((resolve) => {
      let done = false
      const finish = () => {
        if (done) return
        done = true
        resolve()
      }
      requestAnimationFrame(finish)
      setTimeout(finish, 32)
    })
  }
  return new Promise((resolve) => setTimeout(resolve, 0))
}

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256)
  for (let i = 0; i < 256; i++) {
    let c = i
    for (let j = 0; j < 8; j++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    table[i] = c >>> 0
  }
  return table
})()

export function computeCrc32(bytes) {
  let crc = 0xffffffff
  for (let i = 0; i < bytes.length; i++) crc = CRC32_TABLE[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8)
  return (crc ^ 0xffffffff) >>> 0
}

let deflateRawAvailable = typeof CompressionStream === 'function' && typeof Response === 'function'
let deflateEverSucceeded = false
let deflateConsecutiveFailures = 0

export async function tryDeflateRaw(bytes) {
  if (!deflateRawAvailable || bytes.length < 64) return null
  let cs
  try {
    cs = new CompressionStream('deflate-raw')
  } catch {
    deflateRawAvailable = false
    return null
  }
  try {
    const stream = new Blob([bytes]).stream().pipeThrough(cs)
    const buf = await new Response(stream).arrayBuffer()
    const out = new Uint8Array(buf)
    deflateEverSucceeded = true
    deflateConsecutiveFailures = 0
    return out.length > 0 && out.length < bytes.length ? out : null
  } catch {
    deflateConsecutiveFailures += 1
    if (!deflateEverSucceeded && deflateConsecutiveFailures >= 3) deflateRawAvailable = false
    return null
  }
}

export async function createNativeZipBlob(items, onProgress, shouldAbort, t = null) {
  const msg = (key, fallback, params) => (typeof t === 'function' ? t(key, params) : fallback)
  if (items.length > ZIP_MAX_ENTRIES) {
    throw new Error(
      msg(
        'errZipMaxEntries',
        `File count exceeds standard ZIP limit (${ZIP_MAX_ENTRIES}). Split into batches or switch to single .md mode.`,
        { max: ZIP_MAX_ENTRIES }
      )
    )
  }

  const now = new Date()
  const dosTime = (now.getHours() << 11) | (now.getMinutes() << 5) | (now.getSeconds() >> 1)
  const dosYear = Math.min(127, Math.max(0, now.getFullYear() - 1980))
  const dosDate = (dosYear << 9) | ((now.getMonth() + 1) << 5) | now.getDate()

  const localChunks = []
  const centralChunks = []
  let offset = 0
  let usedDeflate = false
  const total = items.length || 1
  let lastReportTs = 0

  for (let idx = 0; idx < items.length; idx++) {
    if (shouldAbort?.()) return null
    const item = items[idx]
    const nameBytes = encodeUtf8(item.relativePath)
    if (nameBytes.length > 0xffff) {
      throw new Error(
        msg('errZipPathTooLong', `File path exceeds ZIP specification limit: ${item.relativePath.slice(0, 60)}...`, {
          path: item.relativePath.slice(0, 60)
        })
      )
    }
    const rawBytes = encodeUtf8(item.isBinary && !item.content ? '' : item.content)
    const crc = computeCrc32(rawBytes)
    const uncompressedSize = rawBytes.length

    const compressed = await tryDeflateRaw(rawBytes)
    if (shouldAbort?.()) return null
    const method = compressed ? 8 : 0
    const payloadBytes = compressed || rawBytes
    const compressedSize = payloadBytes.length
    if (compressed) usedDeflate = true
    const nameLen = nameBytes.length

    if (
      uncompressedSize > ZIP_MAX_UINT32 ||
      compressedSize > ZIP_MAX_UINT32 ||
      offset > ZIP_MAX_UINT32 ||
      offset + 30 + nameLen + compressedSize > ZIP_MAX_UINT32
    ) {
      throw new Error(msg('errZipMaxSize', 'Archive size exceeds standard ZIP 4 GB limit.'))
    }

    const localHdr = new Uint8Array(30)
    const lv = new DataView(localHdr.buffer)
    lv.setUint32(0, 0x04034b50, true)
    lv.setUint16(4, 20, true)
    lv.setUint16(6, 0x0800, true)
    lv.setUint16(8, method, true)
    lv.setUint16(10, dosTime, true)
    lv.setUint16(12, dosDate, true)
    lv.setUint32(14, crc, true)
    lv.setUint32(18, compressedSize, true)
    lv.setUint32(22, uncompressedSize, true)
    lv.setUint16(26, nameLen, true)
    lv.setUint16(28, 0, true)
    localChunks.push(localHdr, nameBytes, payloadBytes)

    const centralHdr = new Uint8Array(46)
    const cv = new DataView(centralHdr.buffer)
    cv.setUint32(0, 0x02014b50, true)
    cv.setUint16(4, 20, true)
    cv.setUint16(6, 20, true)
    cv.setUint16(8, 0x0800, true)
    cv.setUint16(10, method, true)
    cv.setUint16(12, dosTime, true)
    cv.setUint16(14, dosDate, true)
    cv.setUint32(16, crc, true)
    cv.setUint32(20, compressedSize, true)
    cv.setUint32(24, uncompressedSize, true)
    cv.setUint16(28, nameLen, true)
    cv.setUint16(30, 0, true)
    cv.setUint16(32, 0, true)
    cv.setUint16(34, 0, true)
    cv.setUint16(36, 0, true)
    cv.setUint32(38, 0, true)
    cv.setUint32(42, offset, true)
    centralChunks.push(centralHdr, nameBytes)

    offset += 30 + nameLen + compressedSize

    const nowTs = typeof performance !== 'undefined' ? performance.now() : Date.now()
    if (idx === items.length - 1 || nowTs - lastReportTs >= 35) {
      lastReportTs = nowTs
      if (typeof onProgress === 'function') onProgress(Math.round(((idx + 1) / total) * 100), item.relativePath)
      if (idx < items.length - 1) await nextPaint()
    }
  }

  if (shouldAbort?.()) return null

  let centralSize = 0
  for (const chunk of centralChunks) centralSize += chunk.length
  if (centralSize > ZIP_MAX_UINT32) {
    throw new Error(msg('errZipCentralDir', 'ZIP central directory exceeds specification limit.'))
  }

  const eocd = new Uint8Array(22)
  const ev = new DataView(eocd.buffer)
  ev.setUint32(0, 0x06054b50, true)
  ev.setUint16(4, 0, true)
  ev.setUint16(6, 0, true)
  ev.setUint16(8, items.length, true)
  ev.setUint16(10, items.length, true)
  ev.setUint32(12, centralSize, true)
  ev.setUint32(16, offset, true)
  ev.setUint16(20, 0, true)

  return {
    blob: new Blob([...localChunks, ...centralChunks, eocd], { type: 'application/zip' }),
    engine: usedDeflate ? 'Native DEFLATE' : 'Native STORE'
  }
}

export function buildDirectoryTreeText(items) {
  const root = new Map()
  for (const item of items) {
    const parts = item.relativePath.split('/')
    let node = root
    for (let i = 0; i < parts.length; i++) {
      const part = parts[i]
      const isFile = i === parts.length - 1
      if (!node.has(part)) node.set(part, isFile ? null : new Map())
      if (!isFile) {
        const next = node.get(part)
        if (next instanceof Map) node = next
      }
    }
  }
  const lines = []
  function walk(map, prefix) {
    const entries = Array.from(map.entries())
    entries.forEach(([name, child], idx) => {
      const isLast = idx === entries.length - 1
      lines.push(`${prefix}${isLast ? '└── ' : '├── '}${name}${child ? '/' : ''}`)
      if (child) walk(child, prefix + (isLast ? '    ' : '│   '))
    })
  }
  walk(root, '')
  return lines.join('\n')
}

export function buildBacktickFence(text) {
  const matches = text ? text.match(/`{3,}/g) : null
  let fenceLen = 3
  if (matches) {
    for (const m of matches) if (m.length >= fenceLen) fenceLen = m.length + 1
  }
  return '`'.repeat(fenceLen)
}

export async function createSingleMarkdownBlob(items, onProgress, shouldAbort) {
  const treeText = buildDirectoryTreeText(items)
  const treeFence = buildBacktickFence(treeText)
  const parts = [
    '# BlockClip Project Bundle',
    '',
    `> Total Files: ${items.length}`,
    '',
    '## Directory Structure',
    `${treeFence}text`,
    treeText,
    treeFence,
    '',
    '## Files',
    ''
  ]
  const total = items.length || 1
  let lastReportTs = 0
  for (let idx = 0; idx < items.length; idx++) {
    if (shouldAbort?.()) return null
    const item = items[idx]
    const pathBackticks = item.relativePath.match(/`+/g)
    let inlineTickLen = 1
    if (pathBackticks) {
      for (const m of pathBackticks) if (m.length >= inlineTickLen) inlineTickLen = m.length + 1
    }
    const inlineTicks = '`'.repeat(inlineTickLen)
    const needsPad = item.relativePath.startsWith('`') || item.relativePath.endsWith('`')
    const wrappedPath = needsPad ? ` ${item.relativePath} ` : item.relativePath
    parts.push(`### File: ${inlineTicks}${wrappedPath}${inlineTicks}`)
    if (item.isBinary && !item.content) {
      parts.push('_Binary file placeholder (empty)_', '')
    } else {
      const fence = buildBacktickFence(item.content)
      const lang = item.language && item.language !== 'plaintext' ? item.language : ''
      parts.push(`${fence}${lang}`, item.content, fence, '')
    }
    const nowTs = typeof performance !== 'undefined' ? performance.now() : Date.now()
    if (idx === items.length - 1 || nowTs - lastReportTs >= 35) {
      lastReportTs = nowTs
      if (typeof onProgress === 'function') onProgress(Math.round(((idx + 1) / total) * 100), item.relativePath)
      if (idx < items.length - 1) await nextPaint()
    }
  }
  if (shouldAbort?.()) return null
  return new Blob([parts.join('\n')], { type: 'text/markdown;charset=utf-8' })
}

export async function buildArtifact(items, exportMode, customName, onProgress, shouldAbort, t = null) {
  if (exportMode === 'single_md') {
    const { name, timeStem } = inferSmartFilename(items, 'md', customName)
    const blob = await createSingleMarkdownBlob(items, onProgress, shouldAbort)
    if (!blob) return null
    const file = new File([blob], name, { type: 'text/markdown' })
    return { blob, file, name, timeStem, mime: 'text/markdown', engine: 'Markdown' }
  }
  const { name, timeStem } = inferSmartFilename(items, 'zip', customName)
  const zipRes = await createNativeZipBlob(items, onProgress, shouldAbort, t)
  if (!zipRes) return null
  const { blob, engine } = zipRes
  const file = new File([blob], name, { type: 'application/zip' })
  return { blob, file, name, timeStem, mime: 'application/zip', engine }
}
