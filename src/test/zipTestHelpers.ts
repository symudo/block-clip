import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import vm from 'node:vm'
import zlib from 'node:zlib'

export interface FenceMatch {
  fenceChar: string
  fenceLen: number
  infoStr: string
}

export interface ParsedBlockClipFile {
  relativePath: string
  lineRange?: string
  language: string
  content: string
  isBinary: boolean
}

export interface MergedBlockClipFile {
  relativePath: string
  language: string
  content: string
  byteSize: number
  isBinary: boolean
  isSensitive: boolean
  snippetsCount: number
  selected: boolean
}

export interface NativeZipResult {
  blob: Blob
  engine: string
}

export interface BlockClipZipExports {
  matchFenceStart: (line: string | null | undefined) => FenceMatch | null
  buildFenceEndRegex: (fenceChar: string, fenceLen: number) => RegExp
  normalizePath: (filePath: string) => string
  estimateBlockClipForChat: (text: string) => { match: boolean; estimatedFiles: number }
  parseBlockClipText: (rawText: string) => ParsedBlockClipFile[]
  mergeParsedFiles: (files: ParsedBlockClipFile[]) => MergedBlockClipFile[]
  filterParsedFiles: (files: MergedBlockClipFile[], query: string) => MergedBlockClipFile[]
  applyBatchSelection: (visibleFiles: MergedBlockClipFile[], action: 'selectAll' | 'deselectAll' | 'invert') => boolean
  isSensitiveFile: (relativePath: string) => boolean
  computeCrc32: (bytes: Uint8Array) => number
  tryDeflateRaw: (bytes: Uint8Array) => Promise<Uint8Array | null>
  createNativeZipBlob: (
    items: Array<{ relativePath: string; content: string; isBinary?: boolean }>,
    onProgress?: (pct: number, filePath: string) => void,
    shouldAbort?: () => boolean
  ) => Promise<NativeZipResult | null>
}

export interface ParsedSingleZipEntry {
  localSignature: number
  localFlag: number
  localMethod: number
  localDosDate: number
  localCrc32: number
  localCompressedSize: number
  localUncompressedSize: number
  localFileName: string
  payload: Uint8Array
  centralSignature: number
  centralFlag: number
  centralMethod: number
  centralDosDate: number
  centralCrc32: number
  centralFileName: string
  eocdSignature: number
  eocdEntries: number
}

export interface UnpackedZipEntry {
  relativePath: string
  content: string
}

interface ParsedZipArchiveEntry {
  localOffset: number
  localSignature: number
  localFlag: number
  localMethod: number
  localDosDate: number
  localCrc32: number
  localCompressedSize: number
  localUncompressedSize: number
  localFileName: string
  payload: Uint8Array
  centralSignature: number
  centralFlag: number
  centralMethod: number
  centralDosDate: number
  centralCrc32: number
  centralCompressedSize: number
  centralUncompressedSize: number
  centralLocalHeaderOffset: number
  centralFileName: string
}

export const USERSCRIPT_DIR = path.resolve(__dirname, '..', '..', 'userscript')
export const BOOT_GUARD_RE =
  /if \(document\.body\) boot\(\)\r?\n\s*else document\.addEventListener\('DOMContentLoaded', boot, \{ once: true \}\)/

export const BLOCKCLIP_ZIP_SCRIPTS: ReadonlyArray<{ name: string; hostname: string }> = [
  { name: 'blockclip-to-zip.user.js', hostname: 'gemini.google.com' },
  { name: 'blockclip-to-zip-chatgpt.user.js', hostname: 'chatgpt.com' }
]

export function referenceCrc32(bytes: Uint8Array): number {
  let crc = 0xffffffff
  for (let i = 0; i < bytes.length; i++) {
    crc ^= bytes[i]
    for (let j = 0; j < 8; j++) {
      crc = crc & 1 ? 0xedb88320 ^ (crc >>> 1) : crc >>> 1
    }
  }
  return (crc ^ 0xffffffff) >>> 0
}

export function createZipSandbox(
  scriptFileName: string,
  hostname: string,
  options: { compressionStream?: unknown } = {}
): {
  exports: BlockClipZipExports
  domContentLoadedListeners: number
  setFixedDate: (date: Date | null) => void
} {
  const scriptPath = path.join(USERSCRIPT_DIR, scriptFileName)
  const rawSource = fs.readFileSync(scriptPath, 'utf8')
  assert.ok(BOOT_GUARD_RE.test(rawSource), `Expected boot guard in ${scriptFileName}`)

  // 仅在测试内存副本末尾注入导出语句，保持生产单文件零测试钩子污染
  const instrumentedSource = rawSource.replace(
    BOOT_GUARD_RE,
    `globalThis.__BLOCKCLIP_TEST_EXPORT__({
      matchFenceStart,
      buildFenceEndRegex,
      normalizePath,
      estimateBlockClipForChat,
      parseBlockClipText,
      mergeParsedFiles,
      filterParsedFiles,
      applyBatchSelection,
      isSensitiveFile,
      computeCrc32,
      tryDeflateRaw,
      createNativeZipBlob
    })
    $&`
  )

  let exported: BlockClipZipExports | null = null
  let domContentLoadedListeners = 0
  let fixedDate: Date | null = null

  const RealDate = Date
  class SandboxDate extends RealDate {
    constructor(value?: string | number | Date) {
      if (value === undefined) {
        super(fixedDate !== null ? fixedDate.getTime() : RealDate.now())
      } else {
        super(value)
      }
    }

    static override now(): number {
      return fixedDate !== null ? fixedDate.getTime() : RealDate.now()
    }
  }

  const documentStub = {
    body: null,
    documentElement: { clientHeight: 800 },
    getElementById: () => null,
    addEventListener(event: string): void {
      if (event === 'DOMContentLoaded') {
        domContentLoadedListeners += 1
      }
    }
  }

  const windowStub: Record<string, unknown> = {
    innerHeight: 800,
    addEventListener: () => {}
  }
  windowStub.top = windowStub
  windowStub.self = windowStub

  const sandbox: Record<string, unknown> = {
    window: windowStub,
    document: documentStub,
    location: { hostname, href: `https://${hostname}/` },
    navigator: { userAgent: 'Mozilla/5.0 Chrome/120.0.0.0', platform: 'Linux x86_64' },
    localStorage: {
      getItem: () => null,
      setItem: () => {}
    },
    TextEncoder,
    Blob,
    DataView,
    Uint8Array,
    Uint32Array,
    CompressionStream:
      'compressionStream' in options
        ? options.compressionStream
        : (globalThis as Record<string, unknown>).CompressionStream,
    Response,
    performance,
    requestAnimationFrame: (cb: (ts: number) => void) => {
      cb(performance.now())
      return 1
    },
    Date: SandboxDate,
    console,
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    __BLOCKCLIP_TEST_EXPORT__: (api: BlockClipZipExports) => {
      exported = api
    }
  }

  const context = vm.createContext(sandbox)
  vm.runInContext(instrumentedSource, context, { filename: scriptPath })

  if (exported === null) {
    throw new Error(`Userscript ${scriptFileName} did not export test API`)
  }

  return {
    exports: exported,
    domContentLoadedListeners,
    setFixedDate: (date: Date | null) => {
      fixedDate = date
    }
  }
}

function parseZipArchive(bytes: Uint8Array): {
  entries: ParsedZipArchiveEntry[]
  eocdSignature: number
  eocdEntries: number
} {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const decoder = new TextDecoder('utf-8')
  const localEntries: Array<{
    localOffset: number
    localSignature: number
    localFlag: number
    localMethod: number
    localDosDate: number
    localCrc32: number
    localCompressedSize: number
    localUncompressedSize: number
    localFileName: string
    payload: Uint8Array
  }> = []

  let cursor = 0
  while (cursor + 4 <= bytes.length && view.getUint32(cursor, true) === 0x04034b50) {
    const localOffset = cursor
    const localSignature = view.getUint32(cursor, true)
    const localFlag = view.getUint16(cursor + 6, true)
    const localMethod = view.getUint16(cursor + 8, true)
    const localDosDate = view.getUint16(cursor + 12, true)
    const localCrc32 = view.getUint32(cursor + 14, true)
    const localCompressedSize = view.getUint32(cursor + 18, true)
    const localUncompressedSize = view.getUint32(cursor + 22, true)
    const localNameLen = view.getUint16(cursor + 26, true)
    const localExtraLen = view.getUint16(cursor + 28, true)

    const localNameStart = cursor + 30
    const localNameEnd = localNameStart + localNameLen
    const localFileName = decoder.decode(bytes.subarray(localNameStart, localNameEnd))

    const payloadStart = localNameEnd + localExtraLen
    const payloadEnd = payloadStart + localCompressedSize
    const payload = bytes.subarray(payloadStart, payloadEnd)

    localEntries.push({
      localOffset,
      localSignature,
      localFlag,
      localMethod,
      localDosDate,
      localCrc32,
      localCompressedSize,
      localUncompressedSize,
      localFileName,
      payload
    })
    cursor = payloadEnd
  }

  const entries: ParsedZipArchiveEntry[] = []
  let cdIndex = 0
  while (cursor + 4 <= bytes.length && view.getUint32(cursor, true) === 0x02014b50) {
    const centralSignature = view.getUint32(cursor, true)
    const centralFlag = view.getUint16(cursor + 8, true)
    const centralMethod = view.getUint16(cursor + 10, true)
    const centralDosDate = view.getUint16(cursor + 14, true)
    const centralCrc32 = view.getUint32(cursor + 16, true)
    const centralCompressedSize = view.getUint32(cursor + 20, true)
    const centralUncompressedSize = view.getUint32(cursor + 24, true)
    const centralNameLen = view.getUint16(cursor + 28, true)
    const centralExtraLen = view.getUint16(cursor + 30, true)
    const centralCommentLen = view.getUint16(cursor + 32, true)
    const centralLocalHeaderOffset = view.getUint32(cursor + 42, true)
    const centralNameStart = cursor + 46
    const centralFileName = decoder.decode(bytes.subarray(centralNameStart, centralNameStart + centralNameLen))

    const local = localEntries[cdIndex]
    assert.ok(local, 'Central directory has more entries than local headers')
    entries.push({
      ...local,
      centralSignature,
      centralFlag,
      centralMethod,
      centralDosDate,
      centralCrc32,
      centralCompressedSize,
      centralUncompressedSize,
      centralLocalHeaderOffset,
      centralFileName
    })

    cdIndex += 1
    cursor = centralNameStart + centralNameLen + centralExtraLen + centralCommentLen
  }

  assert.strictEqual(cdIndex, localEntries.length, 'Central directory count must match local header count')
  assert.strictEqual(bytes.length - cursor, 22, 'EOCD record must occupy the final 22 bytes')
  const eocdSignature = view.getUint32(cursor, true)
  const eocdEntries = view.getUint16(cursor + 10, true)

  return { entries, eocdSignature, eocdEntries }
}

export function parseSingleEntryZip(bytes: Uint8Array): ParsedSingleZipEntry {
  const { entries, eocdSignature, eocdEntries } = parseZipArchive(bytes)
  assert.strictEqual(entries.length, 1, 'Expected a single-entry ZIP archive')
  const entry = entries[0]
  return {
    localSignature: entry.localSignature,
    localFlag: entry.localFlag,
    localMethod: entry.localMethod,
    localDosDate: entry.localDosDate,
    localCrc32: entry.localCrc32,
    localCompressedSize: entry.localCompressedSize,
    localUncompressedSize: entry.localUncompressedSize,
    localFileName: entry.localFileName,
    payload: entry.payload,
    centralSignature: entry.centralSignature,
    centralFlag: entry.centralFlag,
    centralMethod: entry.centralMethod,
    centralDosDate: entry.centralDosDate,
    centralCrc32: entry.centralCrc32,
    centralFileName: entry.centralFileName,
    eocdSignature,
    eocdEntries
  }
}

export function unpackZipEntries(bytes: Uint8Array): UnpackedZipEntry[] {
  const { entries, eocdSignature, eocdEntries } = parseZipArchive(bytes)
  const decoder = new TextDecoder('utf-8')

  assert.strictEqual(eocdSignature, 0x06054b50, 'Invalid EOCD signature')
  assert.strictEqual(eocdEntries, entries.length, 'EOCD entry count mismatch')

  return entries.map((entry) => {
    assert.strictEqual(entry.localFlag & 0x0800, 0x0800, 'Local header must set UTF-8 flag')
    assert.strictEqual(entry.centralFlag & 0x0800, 0x0800, 'Central header must set UTF-8 flag')
    assert.strictEqual(entry.centralFileName, entry.localFileName)
    assert.strictEqual(entry.centralMethod, entry.localMethod)
    assert.strictEqual(entry.centralCrc32, entry.localCrc32)
    assert.strictEqual(entry.centralCompressedSize, entry.localCompressedSize)
    assert.strictEqual(entry.centralUncompressedSize, entry.localUncompressedSize)
    assert.strictEqual(entry.centralLocalHeaderOffset, entry.localOffset)

    let rawBytes: Uint8Array
    if (entry.localMethod === 0) {
      rawBytes = entry.payload
    } else if (entry.localMethod === 8) {
      rawBytes = zlib.inflateRawSync(entry.payload)
    } else {
      throw new Error(`Unsupported ZIP compression method: ${entry.localMethod}`)
    }

    assert.strictEqual(
      rawBytes.length,
      entry.localUncompressedSize,
      `Uncompressed size mismatch for ${entry.localFileName}`
    )
    assert.strictEqual(referenceCrc32(rawBytes), entry.localCrc32, `CRC32 mismatch for ${entry.localFileName}`)

    return {
      relativePath: entry.localFileName,
      content: decoder.decode(rawBytes)
    }
  })
}
