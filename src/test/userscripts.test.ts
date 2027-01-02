import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { describe, it } from 'node:test'
import vm from 'node:vm'
import zlib from 'node:zlib'

interface FenceMatch {
  fenceChar: string
  fenceLen: number
  infoStr: string
}

interface ParsedBlockClipFile {
  relativePath: string
  lineRange?: string
  language: string
  content: string
  isBinary: boolean
}

interface MergedBlockClipFile {
  relativePath: string
  language: string
  content: string
  byteSize: number
  isBinary: boolean
  isSensitive: boolean
  snippetsCount: number
  selected: boolean
}

interface NativeZipResult {
  blob: Blob
  engine: string
}

interface BlockClipZipExports {
  matchFenceStart: (line: string | null | undefined) => FenceMatch | null
  buildFenceEndRegex: (fenceChar: string, fenceLen: number) => RegExp
  normalizePath: (filePath: string) => string
  estimateBlockClipForChat: (text: string) => { match: boolean; estimatedFiles: number }
  parseBlockClipText: (rawText: string) => ParsedBlockClipFile[]
  mergeParsedFiles: (files: ParsedBlockClipFile[]) => MergedBlockClipFile[]
  filterParsedFiles: (files: MergedBlockClipFile[], query: string) => MergedBlockClipFile[]
  applyBatchSelection: (visibleFiles: MergedBlockClipFile[], action: 'selectAll' | 'deselectAll' | 'invert') => boolean
  computeCrc32: (bytes: Uint8Array) => number
  tryDeflateRaw: (bytes: Uint8Array) => Promise<Uint8Array | null>
  createNativeZipBlob: (
    items: Array<{ relativePath: string; content: string; isBinary?: boolean }>,
    onProgress?: (pct: number, filePath: string) => void,
    shouldAbort?: () => boolean
  ) => Promise<NativeZipResult | null>
}

interface StubHostElement {
  dataset: Record<string, string | undefined>
}

interface PasteEventStub {
  isTrusted: boolean
  target: unknown
  clipboardData: {
    getData: (type: string) => string
    files: unknown[]
    items: unknown[]
  }
  composedPath: () => unknown[]
  preventDefault: () => void
  stopPropagation: () => void
  stopImmediatePropagation: () => void
}

type PasteListener = (e: PasteEventStub) => void

const USERSCRIPT_DIR = path.resolve(__dirname, '..', '..', 'userscript')
const BOOT_GUARD_RE =
  /if \(document\.body\) boot\(\)\r?\n\s*else document\.addEventListener\('DOMContentLoaded', boot, \{ once: true \}\)/
const PASTE_BOOT_GUARD_RE =
  /if \(document\.body\) \{\r?\n\s*boot\(\)\r?\n\s*\} else \{\r?\n\s*document\.addEventListener\('DOMContentLoaded', boot, \{ once: true \}\)\r?\n\s*\}/

function referenceCrc32(bytes: Uint8Array): number {
  let crc = 0xffffffff
  for (let i = 0; i < bytes.length; i++) {
    crc ^= bytes[i]
    for (let j = 0; j < 8; j++) {
      crc = crc & 1 ? 0xedb88320 ^ (crc >>> 1) : crc >>> 1
    }
  }
  return (crc ^ 0xffffffff) >>> 0
}

function createZipSandbox(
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

function createPasteAsFileHarness(
  scriptFileName: string,
  hostname: string
): {
  pasteListeners: PasteListener[]
  attachedTexts: string[]
  editor: { contains: (node: unknown) => boolean }
  setElementById: (id: string, el: StubHostElement | null) => void
  setConfig: (patch: { threshold?: number; autoIntercept?: boolean }) => void
} {
  const scriptPath = path.join(USERSCRIPT_DIR, scriptFileName)
  const rawSource = fs.readFileSync(scriptPath, 'utf8')
  assert.ok(PASTE_BOOT_GUARD_RE.test(rawSource), `Expected boot guard in ${scriptFileName}`)

  const editor = {
    contains: (node: unknown) => node === editor
  }
  const attachedTexts: string[] = []
  const pasteListeners: PasteListener[] = []
  const elementsById = new Map<string, StubHostElement>()
  let configHook: { threshold: number; autoIntercept: boolean } | null = null

  // 仅在内存测试副本中拦截 attachTextAsFile 与 SITE.findEditor，直接运行真实 boot() 注册并触发 paste 监听器
  const instrumentedSource = rawSource.replace(
    PASTE_BOOT_GUARD_RE,
    `globalThis.__BLOCKCLIP_PASTE_SETUP__({
      setConfigRef: (cfg) => cfg,
      config,
      site: SITE
    })
    attachTextAsFile = (text) => {
      globalThis.__BLOCKCLIP_RECORD_ATTACH__(text)
      return Promise.resolve(true)
    }
    buildSidePanel = () => {
      throw new Error('skip UI panel in node vm test')
    }
    boot()`
  )

  const noop = () => {}
  const documentStub = {
    body: {
      appendChild: noop,
      contains: () => false
    },
    documentElement: { clientHeight: 800, appendChild: noop },
    activeElement: editor,
    visibilityState: 'hidden',
    getElementById(id: string): StubHostElement | null {
      return elementsById.get(id) ?? null
    },
    querySelector: () => null,
    querySelectorAll: () => [],
    addEventListener: noop,
    removeEventListener: noop
  }

  const windowStub: Record<string, unknown> = {
    innerHeight: 800,
    innerWidth: 1280,
    addEventListener(event: string, listener: unknown): void {
      if (event === 'paste' && typeof listener === 'function') {
        pasteListeners.push(listener as PasteListener)
      }
    },
    removeEventListener: noop,
    matchMedia: () => ({ matches: false, addEventListener: noop, addListener: noop }),
    getSelection: () => null
  }
  windowStub.top = windowStub
  windowStub.self = windowStub

  const silentConsole = {
    log: noop,
    info: noop,
    warn: noop,
    error: noop,
    debug: noop
  }

  const sandbox: Record<string, unknown> = {
    window: windowStub,
    document: documentStub,
    location: { hostname, href: `https://${hostname}/` },
    navigator: { userAgent: 'Mozilla/5.0 Chrome/120.0.0.0', platform: 'Linux x86_64' },
    localStorage: {
      getItem: () => null,
      setItem: noop
    },
    Node: function StubNode() {},
    Element: function StubElement() {},
    HTMLElement: function StubHTMLElement() {},
    MutationObserver: undefined,
    ResizeObserver: undefined,
    TextEncoder,
    Blob,
    DataView,
    Uint8Array,
    Uint32Array,
    Response,
    performance,
    requestAnimationFrame: () => 1,
    cancelAnimationFrame: noop,
    Date,
    console: silentConsole,
    setTimeout: () => 1,
    clearTimeout: noop,
    setInterval: () => 1,
    clearInterval: noop,
    __BLOCKCLIP_RECORD_ATTACH__: (text: string) => {
      attachedTexts.push(text)
    },
    __BLOCKCLIP_PASTE_SETUP__: (ctx: {
      config: { threshold: number; autoIntercept: boolean }
      site: { findEditor: () => unknown }
    }) => {
      configHook = ctx.config
      ctx.site.findEditor = () => editor
    }
  }

  const context = vm.createContext(sandbox)
  vm.runInContext(instrumentedSource, context, { filename: scriptPath })
  assert.ok(pasteListeners.length >= 1, `Expected ${scriptFileName} boot() to register a paste listener`)

  return {
    pasteListeners,
    attachedTexts,
    editor,
    setElementById: (id: string, el: StubHostElement | null) => {
      if (el === null) {
        elementsById.delete(id)
      } else {
        elementsById.set(id, el)
      }
    },
    setConfig: (patch: { threshold?: number; autoIntercept?: boolean }) => {
      if (!configHook) return
      if (patch.threshold !== undefined) configHook.threshold = patch.threshold
      if (patch.autoIntercept !== undefined) configHook.autoIntercept = patch.autoIntercept
    }
  }
}

function dispatchPaste(
  listeners: PasteListener[],
  editor: unknown,
  text: string,
  isTrusted: boolean
): { prevented: boolean; stopped: boolean; stoppedImmediate: boolean } {
  let prevented = false
  let stopped = false
  let stoppedImmediate = false
  const event: PasteEventStub = {
    isTrusted,
    target: editor,
    clipboardData: {
      getData: (type: string) => (type === 'text/plain' ? text : ''),
      files: [],
      items: []
    },
    composedPath: () => [editor],
    preventDefault: () => {
      prevented = true
    },
    stopPropagation: () => {
      stopped = true
    },
    stopImmediatePropagation: () => {
      stoppedImmediate = true
    }
  }
  for (const listener of listeners) {
    listener(event)
  }
  return { prevented, stopped, stoppedImmediate }
}

interface ParsedSingleZipEntry {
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

function parseSingleEntryZip(bytes: Uint8Array): ParsedSingleZipEntry {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const decoder = new TextDecoder('utf-8')

  const localSignature = view.getUint32(0, true)
  const localFlag = view.getUint16(6, true)
  const localMethod = view.getUint16(8, true)
  const localDosDate = view.getUint16(12, true)
  const localCrc32 = view.getUint32(14, true)
  const localCompressedSize = view.getUint32(18, true)
  const localUncompressedSize = view.getUint32(22, true)
  const localNameLen = view.getUint16(26, true)
  const localExtraLen = view.getUint16(28, true)

  const localNameStart = 30
  const localNameEnd = localNameStart + localNameLen
  const localFileName = decoder.decode(bytes.subarray(localNameStart, localNameEnd))

  const payloadStart = localNameEnd + localExtraLen
  const payloadEnd = payloadStart + localCompressedSize
  const payload = bytes.subarray(payloadStart, payloadEnd)

  const cdStart = payloadEnd
  const centralSignature = view.getUint32(cdStart, true)
  const centralFlag = view.getUint16(cdStart + 8, true)
  const centralMethod = view.getUint16(cdStart + 10, true)
  const centralDosDate = view.getUint16(cdStart + 14, true)
  const centralCrc32 = view.getUint32(cdStart + 16, true)
  const centralNameLen = view.getUint16(cdStart + 28, true)
  const centralExtraLen = view.getUint16(cdStart + 30, true)
  const centralCommentLen = view.getUint16(cdStart + 32, true)
  const centralFileName = decoder.decode(bytes.subarray(cdStart + 46, cdStart + 46 + centralNameLen))

  const eocdStart = cdStart + 46 + centralNameLen + centralExtraLen + centralCommentLen
  assert.strictEqual(bytes.length - eocdStart, 22, 'EOCD record must occupy the final 22 bytes')
  const eocdSignature = view.getUint32(eocdStart, true)
  const eocdEntries = view.getUint16(eocdStart + 10, true)

  return {
    localSignature,
    localFlag,
    localMethod,
    localDosDate,
    localCrc32,
    localCompressedSize,
    localUncompressedSize,
    localFileName,
    payload,
    centralSignature,
    centralFlag,
    centralMethod,
    centralDosDate,
    centralCrc32,
    centralFileName,
    eocdSignature,
    eocdEntries
  }
}

const BLOCKCLIP_ZIP_SCRIPTS: ReadonlyArray<{ name: string; hostname: string }> = [
  { name: 'blockclip-to-zip.user.js', hostname: 'gemini.google.com' },
  { name: 'blockclip-to-zip-chatgpt.user.js', hostname: 'chatgpt.com' }
]

const PASTE_AS_FILE_SCRIPTS: ReadonlyArray<{ name: string; hostname: string; expectedHostId: string }> = [
  { name: 'paste-as-file-gemini.user.js', hostname: 'gemini.google.com', expectedHostId: 'blockclip-to-zip-root' },
  {
    name: 'paste-as-file-chatgpt.user.js',
    hostname: 'chatgpt.com',
    expectedHostId: 'blockclip-to-zip-chatgpt-root'
  }
]

describe('Userscript vm regression tests', () => {
  for (const script of BLOCKCLIP_ZIP_SCRIPTS) {
    describe(script.name, () => {
      it('defers UI boot when document.body is null and exposes pure helpers', () => {
        const harness = createZipSandbox(script.name, script.hostname)
        assert.strictEqual(harness.domContentLoadedListeners, 1)
        assert.strictEqual(typeof harness.exports.matchFenceStart, 'function')
        assert.strictEqual(typeof harness.exports.buildFenceEndRegex, 'function')
        assert.strictEqual(typeof harness.exports.normalizePath, 'function')
        assert.strictEqual(typeof harness.exports.estimateBlockClipForChat, 'function')
        assert.strictEqual(typeof harness.exports.parseBlockClipText, 'function')
        assert.strictEqual(typeof harness.exports.mergeParsedFiles, 'function')
        assert.strictEqual(typeof harness.exports.computeCrc32, 'function')
        assert.strictEqual(typeof harness.exports.createNativeZipBlob, 'function')
      })

      it('ignores fenced example File: lines in estimateBlockClipForChat and parseBlockClipText (commit 7313159)', () => {
        const { exports: api } = createZipSandbox(script.name, script.hostname)

        const fenceMatch = api.matchFenceStart('````markdown')
        assert.ok(fenceMatch)
        assert.deepStrictEqual(
          { ...fenceMatch },
          {
            fenceChar: '`',
            fenceLen: 4,
            infoStr: 'markdown'
          }
        )
        assert.strictEqual(api.matchFenceStart('```js `inline`'), null)
        assert.strictEqual(api.buildFenceEndRegex('`', 4).test('```'), false)
        assert.strictEqual(api.buildFenceEndRegex('`', 4).test('````'), true)

        const fencedExamples = [
          'Here is an example of BlockClip format:',
          '',
          '```markdown',
          'File: fake/a.ts',
          '',
          'const a = 1',
          '',
          'File: fake/b.ts',
          '',
          'const b = 2',
          '```'
        ].join('\n')

        assert.strictEqual(api.estimateBlockClipForChat(fencedExamples).match, false)
        assert.deepStrictEqual(Array.from(api.parseBlockClipText(fencedExamples)), [])
      })

      it('preserves nested triple backticks and File: lines inside 4-backtick fenced blocks (commit 7313159)', () => {
        const { exports: api } = createZipSandbox(script.name, script.hostname)

        const nestedInput = [
          'File: README.md',
          '',
          '````markdown',
          '# Example',
          '',
          '```ts',
          'File: inner.ts',
          'export const x = 42',
          '```',
          '````'
        ].join('\n')

        const parsed = api.parseBlockClipText(nestedInput)
        assert.strictEqual(parsed.length, 1)
        assert.strictEqual(parsed[0].relativePath, 'README.md')
        assert.strictEqual(parsed[0].language, 'markdown')
        assert.strictEqual(parsed[0].isBinary, false)
        assert.ok(parsed[0].content.includes('File: inner.ts'))
        assert.ok(parsed[0].content.includes('```ts'))
      })

      it('deduplicates duplicate paths combining real code and empty binary placeholders (commit 7313159)', () => {
        const { exports: api } = createZipSandbox(script.name, script.hostname)

        const realEntry: ParsedBlockClipFile = {
          relativePath: 'src/app.ts',
          language: 'typescript',
          content: 'export const ok = true',
          isBinary: false
        }
        const emptyPlaceholder: ParsedBlockClipFile = {
          relativePath: 'src/app.ts',
          language: 'plaintext',
          content: '',
          isBinary: true
        }

        const realFirst = api.mergeParsedFiles([realEntry, emptyPlaceholder])
        assert.strictEqual(realFirst.length, 1)
        assert.strictEqual(realFirst[0].content, 'export const ok = true')
        assert.strictEqual(realFirst[0].isBinary, false)

        const placeholderFirst = api.mergeParsedFiles([emptyPlaceholder, realEntry])
        assert.strictEqual(placeholderFirst.length, 1)
        assert.strictEqual(placeholderFirst[0].content, 'export const ok = true')
        assert.strictEqual(placeholderFirst[0].isBinary, false)
        assert.strictEqual(placeholderFirst[0].language, 'typescript')
      })

      it('clamps 7-bit DOS year field to [0, 127] for years 1970 and 2150 (commit 7313159)', async () => {
        const harness = createZipSandbox(script.name, script.hostname)

        harness.setFixedDate(new Date(1970, 0, 15, 12, 30, 0))
        const zip1970 = await harness.exports.createNativeZipBlob([{ relativePath: 'a.txt', content: 'hello' }])
        assert.ok(zip1970)
        const parsed1970 = parseSingleEntryZip(new Uint8Array(await zip1970.blob.arrayBuffer()))
        assert.strictEqual((parsed1970.localDosDate >> 9) & 0x7f, 0)
        assert.strictEqual((parsed1970.centralDosDate >> 9) & 0x7f, 0)

        harness.setFixedDate(new Date(2150, 5, 20, 8, 15, 0))
        const zip2150 = await harness.exports.createNativeZipBlob([{ relativePath: 'a.txt', content: 'hello' }])
        assert.ok(zip2150)
        const parsed2150 = parseSingleEntryZip(new Uint8Array(await zip2150.blob.arrayBuffer()))
        assert.strictEqual((parsed2150.localDosDate >> 9) & 0x7f, 127)
        assert.strictEqual((parsed2150.centralDosDate >> 9) & 0x7f, 127)
      })

      it('sanitizes traversal segments, drive prefixes, and backtick wrappers in normalizePath (commit 50911d2)', () => {
        const { exports: api } = createZipSandbox(script.name, script.hostname)

        assert.strictEqual(api.normalizePath('C:\\repo\\..\\..\\etc\\passwd'), 'etc/passwd')
        assert.strictEqual(api.normalizePath('src/./app/..\\index.ts'), 'src/index.ts')
        assert.strictEqual(api.normalizePath('`src/a.ts`'), 'src/a.ts')
      })

      it('builds valid UTF-8 PKZIP with IEEE 802.3 CRC32 and lossless DEFLATE decompression (commit 50911d2)', async () => {
        const { exports: api } = createZipSandbox(script.name, script.hostname)
        const encoder = new TextEncoder()

        assert.strictEqual(api.computeCrc32(new Uint8Array(0)), 0x00000000)
        assert.strictEqual(api.computeCrc32(encoder.encode('123456789')), 0xcbf43926)

        const utf8Path = 'src/你好.ts'
        const content = 'export const greeting = "你好世界";\n'.repeat(40)
        const rawBytes = encoder.encode(content)
        const expectedCrc = referenceCrc32(rawBytes)
        assert.strictEqual(api.computeCrc32(rawBytes), expectedCrc)

        const result = await api.createNativeZipBlob([{ relativePath: utf8Path, content }])
        assert.ok(result)
        assert.strictEqual(result.engine, 'Native DEFLATE')

        const bytes = new Uint8Array(await result.blob.arrayBuffer())
        assert.deepStrictEqual(Array.from(bytes.subarray(0, 4)), [0x50, 0x4b, 0x03, 0x04])
        assert.deepStrictEqual(
          Array.from(bytes.subarray(bytes.length - 22, bytes.length - 18)),
          [0x50, 0x4b, 0x05, 0x06]
        )

        const entry = parseSingleEntryZip(bytes)
        assert.strictEqual(entry.localSignature, 0x04034b50)
        assert.strictEqual(entry.centralSignature, 0x02014b50)
        assert.strictEqual(entry.eocdSignature, 0x06054b50)
        assert.strictEqual(entry.eocdEntries, 1)
        assert.strictEqual(entry.localFlag & 0x0800, 0x0800)
        assert.strictEqual(entry.centralFlag & 0x0800, 0x0800)
        assert.strictEqual(entry.localFileName, utf8Path)
        assert.strictEqual(entry.centralFileName, utf8Path)
        assert.strictEqual(entry.localCrc32, expectedCrc)
        assert.strictEqual(entry.centralCrc32, expectedCrc)
        assert.strictEqual(entry.localUncompressedSize, rawBytes.length)
        assert.strictEqual(entry.localMethod, 8)
        assert.strictEqual(entry.centralMethod, 8)
        const inflated = zlib.inflateRawSync(entry.payload)
        assert.strictEqual(inflated.toString('utf8'), content)
      })

      it('returns null from tryDeflateRaw and falls back to stored ZIP when CompressionStream is absent', async () => {
        const { exports: api } = createZipSandbox(script.name, script.hostname, { compressionStream: undefined })
        const rawBytes = new TextEncoder().encode('stored fallback payload'.repeat(20))
        assert.strictEqual(await api.tryDeflateRaw(rawBytes), null)

        const result = await api.createNativeZipBlob([{ relativePath: 'plain.txt', content: 'hello stored' }])
        assert.ok(result)
        const entry = parseSingleEntryZip(new Uint8Array(await result.blob.arrayBuffer()))
        assert.strictEqual(entry.localMethod, 0)
        assert.strictEqual(entry.centralMethod, 0)
        assert.strictEqual(new TextDecoder('utf-8').decode(entry.payload), 'hello stored')
      })

      it('filters parsed files case-insensitively by relativePath and scopes batch selection to visible rows', () => {
        const { exports: api } = createZipSandbox(script.name, script.hostname)
        const files = api.mergeParsedFiles([
          { relativePath: 'src/app.ts', language: 'typescript', content: 'export const a = 1', isBinary: false },
          {
            relativePath: 'src/utils/helper.ts',
            language: 'typescript',
            content: 'export const b = 2',
            isBinary: false
          },
          { relativePath: 'tests/app.test.ts', language: 'typescript', content: 'test()', isBinary: false },
          { relativePath: 'README.md', language: 'markdown', content: '# Readme', isBinary: false }
        ])

        assert.strictEqual(api.filterParsedFiles(files, '').length, 4)
        assert.strictEqual(api.filterParsedFiles(files, '   ').length, 4)

        const srcMatches = api.filterParsedFiles(files, 'SRC/')
        assert.deepStrictEqual(
          Array.from(srcMatches, (f) => f.relativePath),
          ['src/utils/helper.ts', 'src/app.ts']
        )

        const testMatches = api.filterParsedFiles(files, '.TEST.')
        assert.deepStrictEqual(
          Array.from(testMatches, (f) => f.relativePath),
          ['tests/app.test.ts']
        )
        assert.deepStrictEqual(Array.from(api.filterParsedFiles(files, 'nonexistent')), [])

        // Deselect only matching test files; hidden rows stay selected
        assert.strictEqual(api.applyBatchSelection(testMatches, 'deselectAll'), true)
        assert.strictEqual(api.applyBatchSelection(testMatches, 'deselectAll'), false)
        assert.deepStrictEqual(
          Array.from(files, (f) => [f.relativePath, f.selected]),
          [
            ['src/utils/helper.ts', true],
            ['src/app.ts', true],
            ['tests/app.test.ts', false],
            ['README.md', true]
          ]
        )

        // Invert only src/ rows; hidden test & README rows stay untouched
        assert.strictEqual(api.applyBatchSelection(srcMatches, 'invert'), true)
        assert.deepStrictEqual(
          Array.from(files, (f) => [f.relativePath, f.selected]),
          [
            ['src/utils/helper.ts', false],
            ['src/app.ts', false],
            ['tests/app.test.ts', false],
            ['README.md', true]
          ]
        )

        // Select All on src/ rows re-selects only src/ rows
        assert.strictEqual(api.applyBatchSelection(srcMatches, 'selectAll'), true)
        assert.strictEqual(api.applyBatchSelection(srcMatches, 'selectAll'), false)
        assert.deepStrictEqual(
          Array.from(files, (f) => [f.relativePath, f.selected]),
          [
            ['src/utils/helper.ts', true],
            ['src/app.ts', true],
            ['tests/app.test.ts', false],
            ['README.md', true]
          ]
        )
      })
    })
  }

  for (const script of PASTE_AS_FILE_SCRIPTS) {
    describe(script.name, () => {
      it('handles real paste events for auto-intercept handoff, fenced examples, and untrusted events', () => {
        const harness = createPasteAsFileHarness(script.name, script.hostname)
        harness.setConfig({ threshold: 1000, autoIntercept: true })

        const bigBody = 'export const line = "blockclip payload content";\n'.repeat(420)
        const payload = [
          'File: src/alpha.ts',
          '',
          '```ts',
          bigBody,
          '```',
          '',
          'File: src/beta.ts',
          '',
          '```ts',
          'export const beta = true',
          '```'
        ].join('\n')
        assert.ok(payload.length > 20 * 1024)

        // 1. Untrusted synthetic paste event must be ignored
        const untrusted = dispatchPaste(harness.pasteListeners, harness.editor, payload, false)
        assert.strictEqual(untrusted.prevented, false)
        assert.strictEqual(harness.attachedTexts.length, 0)

        // 2. Host absent -> paste-as-file intercepts and attaches
        const noHost = dispatchPaste(harness.pasteListeners, harness.editor, payload, true)
        assert.strictEqual(noHost.prevented, true)
        assert.strictEqual(noHost.stoppedImmediate, true)
        assert.strictEqual(harness.attachedTexts.length, 1)

        // 3. Host present with bcAutoIntercept = '0' -> paste-as-file still intercepts
        const hostEl: StubHostElement = { dataset: { bcAutoIntercept: '0' } }
        harness.setElementById(script.expectedHostId, hostEl)
        const disabledHandoff = dispatchPaste(harness.pasteListeners, harness.editor, payload, true)
        assert.strictEqual(disabledHandoff.prevented, true)
        assert.strictEqual(harness.attachedTexts.length, 2)

        // 4. Host present with bcAutoIntercept = '1' -> paste-as-file yields to blockclip-to-zip
        hostEl.dataset.bcAutoIntercept = '1'
        const yielded = dispatchPaste(harness.pasteListeners, harness.editor, payload, true)
        assert.strictEqual(yielded.prevented, false)
        assert.strictEqual(harness.attachedTexts.length, 2)

        // 5. Fenced example File: lines must not be misclassified as BlockClip even when handoff is enabled
        const fencedExample = ['```md', 'File: fake/a.ts', 'File: fake/b.ts', bigBody, '```'].join('\n')
        const fencedRes = dispatchPaste(harness.pasteListeners, harness.editor, fencedExample, true)
        assert.strictEqual(fencedRes.prevented, true)
        assert.strictEqual(harness.attachedTexts.length, 3)
      })
    })
  }
})
