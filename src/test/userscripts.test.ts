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

// ---------------------------------------------------------------------------
// WCAG 2.2 Parity VM Regression Tests (SC 2.5.7, 2.1.1, 2.2.1, 2.5.8, 1.4.3)
// ---------------------------------------------------------------------------

interface FakeEvent {
  type: string
  key?: string
  code?: string
  shiftKey?: boolean
  ctrlKey?: boolean
  metaKey?: boolean
  altKey?: boolean
  isComposing?: boolean
  isTrusted?: boolean
  repeat?: boolean
  target?: unknown
  relatedTarget?: unknown
  clipboardData?: { getData: (t: string) => string; files: unknown[]; items: unknown[] }
  composedPath?: () => unknown[]
  preventDefault: () => void
  stopPropagation: () => void
  stopImmediatePropagation: () => void
}

type FakeListener = (e: FakeEvent) => void

class FakeClassList {
  private readonly set = new Set<string>()
  private readonly owner: FakeElement

  constructor(owner: FakeElement) {
    this.owner = owner
  }

  setFromString(str: string): void {
    this.set.clear()
    for (const token of str.split(/\s+/).filter(Boolean)) {
      this.set.add(token)
    }
  }

  toString(): string {
    return Array.from(this.set).join(' ')
  }

  add(...tokens: string[]): void {
    for (const t of tokens) if (t) this.set.add(t)
    this.owner._syncClassAttr()
  }

  remove(...tokens: string[]): void {
    for (const t of tokens) this.set.delete(t)
    this.owner._syncClassAttr()
  }

  toggle(token: string, force?: boolean): boolean {
    const next = force !== undefined ? force : !this.set.has(token)
    if (next) this.set.add(token)
    else this.set.delete(token)
    this.owner._syncClassAttr()
    return next
  }

  contains(token: string): boolean {
    return this.set.has(token)
  }
}

class FakeElement {
  readonly nodeType = 1
  readonly tagName: string
  id = ''
  type = ''
  value = ''
  checked = false
  disabled = false
  textContent = ''
  isConnected = true
  offsetWidth = 0
  offsetHeight = 0
  parentNode: FakeElement | FakeShadowRoot | null = null
  parentElement: FakeElement | null = null
  readonly children: FakeElement[] = []
  readonly childNodes: Array<FakeElement | { nodeType: number; textContent: string }> = []
  readonly style: Record<string, string> = {}
  readonly dataset: Record<string, string> = {}
  readonly attributes = new Map<string, string>()
  readonly classList: FakeClassList
  private readonly listeners = new Map<string, FakeListener[]>()
  shadowRoot: FakeShadowRoot | null = null

  constructor(tag: string) {
    this.tagName = tag.toUpperCase()
    this.classList = new FakeClassList(this)
  }

  get className(): string {
    return this.classList.toString()
  }

  set className(val: string) {
    this.classList.setFromString(String(val))
    this.attributes.set('class', this.classList.toString())
  }

  _syncClassAttr(): void {
    this.attributes.set('class', this.classList.toString())
  }

  get firstChild(): FakeElement | { nodeType: number; textContent: string } | null {
    return this.childNodes[0] ?? null
  }

  setAttribute(name: string, value: string): void {
    this.attributes.set(name, String(value))
    if (name === 'id') this.id = String(value)
    if (name === 'class') this.className = String(value)
  }

  getAttribute(name: string): string | null {
    return this.attributes.get(name) ?? null
  }

  appendChild<T extends FakeElement | { nodeType: number; textContent: string }>(child: T): T {
    this.childNodes.push(child)
    if (child instanceof FakeElement) {
      child.parentNode = this
      child.parentElement = this
      this.children.push(child)
    }
    return child
  }

  removeChild<T extends FakeElement | { nodeType: number; textContent: string }>(child: T): T {
    const idx = this.childNodes.indexOf(child)
    if (idx >= 0) this.childNodes.splice(idx, 1)
    if (child instanceof FakeElement) {
      const cIdx = this.children.indexOf(child)
      if (cIdx >= 0) this.children.splice(cIdx, 1)
      child.parentNode = null
      child.parentElement = null
    }
    return child
  }

  contains(node: unknown): boolean {
    if (node === this) return true
    for (const child of this.children) {
      if (child.contains(node)) return true
    }
    return false
  }

  attachShadow(): FakeShadowRoot {
    const root = new FakeShadowRoot(this)
    this.shadowRoot = root
    return root
  }

  addEventListener(type: string, listener: FakeListener): void {
    const list = this.listeners.get(type) ?? []
    list.push(listener)
    this.listeners.set(type, list)
  }

  removeEventListener(type: string, listener: FakeListener): void {
    const list = this.listeners.get(type)
    if (!list) return
    const idx = list.indexOf(listener)
    if (idx >= 0) list.splice(idx, 1)
  }

  dispatch(type: string, init: Partial<FakeEvent> = {}): { prevented: boolean; stopped: boolean } {
    let prevented = false
    let stopped = false
    const evt: FakeEvent = {
      type,
      target: this,
      isTrusted: true,
      ...init,
      preventDefault: () => {
        prevented = true
      },
      stopPropagation: () => {
        stopped = true
      },
      stopImmediatePropagation: () => {
        stopped = true
      }
    }
    const list = this.listeners.get(type) ?? []
    for (const fn of list) {
      fn(evt)
    }
    return { prevented, stopped }
  }

  click(): void {
    this.dispatch('click')
  }

  focus(): void {}
  blur(): void {}

  getBoundingClientRect(): { left: number; top: number; right: number; bottom: number; width: number; height: number } {
    const left = Number.isFinite(Number.parseFloat(this.style.left)) ? Number.parseFloat(this.style.left) : 800
    const top = Number.isFinite(Number.parseFloat(this.style.top)) ? Number.parseFloat(this.style.top) : 200
    const width = this.offsetWidth || 445
    const height = this.offsetHeight || 360
    return { left, top, right: left + width, bottom: top + height, width, height }
  }

  matchesSelector(sel: string): boolean {
    const attrMatch = sel.match(/^(\.[\w-]+)?\[data-([\w-]+)="([^"]+)"\]$/)
    if (attrMatch) {
      const cls = attrMatch[1]
      const dataKey = attrMatch[2]
      const dataVal = attrMatch[3]
      if (cls && !this.classList.contains(cls.slice(1))) return false
      return this.dataset[dataKey] === dataVal
    }
    if (sel.startsWith('.')) return this.classList.contains(sel.slice(1))
    if (sel.startsWith('#')) return this.id === sel.slice(1)
    return this.tagName.toLowerCase() === sel.toLowerCase()
  }

  matches(sel: string): boolean {
    return sel.split(',').some((part) => this.matchesSelector(part.trim()))
  }

  closest(sel: string): FakeElement | null {
    let cur: FakeElement | FakeShadowRoot | null = this
    while (cur instanceof FakeElement) {
      if (cur.matches(sel)) return cur
      cur = cur.parentNode
    }
    return null
  }

  querySelectorAll(sel: string): FakeElement[] {
    const out: FakeElement[] = []
    const walk = (el: FakeElement): void => {
      for (const child of el.children) {
        if (child.matchesSelector(sel)) out.push(child)
        walk(child)
      }
    }
    walk(this)
    return out
  }

  querySelector(sel: string): FakeElement | null {
    return this.querySelectorAll(sel)[0] ?? null
  }
}

class FakeShadowRoot {
  readonly host: FakeElement
  readonly children: FakeElement[] = []
  adoptedStyleSheets: Array<{ cssText: string }> = []
  activeElement: FakeElement | null = null

  constructor(host: FakeElement) {
    this.host = host
  }

  appendChild(child: FakeElement): FakeElement {
    child.parentNode = this
    this.children.push(child)
    return child
  }

  querySelectorAll(sel: string): FakeElement[] {
    const out: FakeElement[] = []
    for (const child of this.children) {
      if (child.matchesSelector(sel)) out.push(child)
      out.push(...child.querySelectorAll(sel))
    }
    return out
  }

  querySelector(sel: string): FakeElement | null {
    return this.querySelectorAll(sel)[0] ?? null
  }

  getCssText(): string {
    if (this.adoptedStyleSheets.length > 0) {
      return this.adoptedStyleSheets.map((s) => s.cssText).join('\n')
    }
    const styleEl = this.children.find((c) => c.tagName === 'STYLE')
    return styleEl ? styleEl.textContent : ''
  }
}

interface FakeTimerEntry {
  id: number
  cb: () => void
  delay: number
  cleared: boolean
}

function createFakeTimers() {
  let nextId = 1
  const timers = new Map<number, FakeTimerEntry>()
  return {
    setTimeout(cb: () => void, delay = 0): number {
      const id = nextId++
      timers.set(id, { id, cb, delay, cleared: false })
      return id
    },
    clearTimeout(id: number | null | undefined): void {
      if (id === null || id === undefined) return
      const entry = timers.get(id)
      if (entry) {
        entry.cleared = true
        timers.delete(id)
      }
    },
    getPendingByDelay(delay: number): FakeTimerEntry[] {
      return Array.from(timers.values()).filter((t) => !t.cleared && t.delay === delay)
    },
    fireByDelay(delay: number): number {
      const list = Array.from(timers.values()).filter((t) => !t.cleared && t.delay === delay)
      for (const entry of list) {
        timers.delete(entry.id)
        entry.cb()
      }
      return list.length
    }
  }
}

function hexToRgb(hex: string): [number, number, number] {
  const clean = hex.replace('#', '')
  const full =
    clean.length === 3
      ? clean
          .split('')
          .map((c) => c + c)
          .join('')
      : clean
  return [
    Number.parseInt(full.slice(0, 2), 16),
    Number.parseInt(full.slice(2, 4), 16),
    Number.parseInt(full.slice(4, 6), 16)
  ]
}

function blendRgbaOverRgb(
  rgba: [number, number, number, number],
  bg: [number, number, number]
): [number, number, number] {
  const a = rgba[3]
  return [
    Math.round(rgba[0] * a + bg[0] * (1 - a)),
    Math.round(rgba[1] * a + bg[1] * (1 - a)),
    Math.round(rgba[2] * a + bg[2] * (1 - a))
  ]
}

function relativeLuminance([r, g, b]: [number, number, number]): number {
  const channel = (v: number): number => {
    const s = v / 255
    return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4
  }
  return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b)
}

function contrastRatio(fg: [number, number, number], bg: [number, number, number]): number {
  const l1 = relativeLuminance(fg)
  const l2 = relativeLuminance(bg)
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05)
}

function extractCssVar(cssText: string, blockSelector: string, varName: string): string {
  const idx = cssText.indexOf(blockSelector)
  assert.ok(idx >= 0, `Expected CSS block ${blockSelector}`)
  const blockEnd = cssText.indexOf('}', idx)
  const block = cssText.slice(idx, blockEnd)
  const re = new RegExp(`${varName}:\\s*([^;]+);`)
  const m = block.match(re)
  assert.ok(m, `Expected CSS variable ${varName} inside ${blockSelector}`)
  return m[1].trim()
}

function bootBlockClipUiInVm(scriptFileName: string, hostname: string) {
  const scriptPath = path.join(USERSCRIPT_DIR, scriptFileName)
  const rawSource = fs.readFileSync(scriptPath, 'utf8')
  const timers = createFakeTimers()
  const storage = new Map<string, string>()
  const windowListeners = new Map<string, FakeListener[]>()
  const body = new FakeElement('body')
  const editor = new FakeElement('textarea')
  editor.offsetWidth = 600
  editor.offsetHeight = 80
  body.appendChild(editor)

  class FakeCSSStyleSheet {
    cssText = ''
    replaceSync(text: string): void {
      this.cssText = text
    }
  }

  class FakeMutationObserver {
    observe(): void {}
    disconnect(): void {}
  }

  const documentStub = {
    body,
    documentElement: new FakeElement('html'),
    activeElement: editor,
    visibilityState: 'hidden',
    createElement: (tag: string) => new FakeElement(tag),
    createTextNode: (text: string) => ({ nodeType: 3, textContent: String(text) }),
    createDocumentFragment: () => new FakeElement('fragment'),
    getElementById: (id: string) => body.children.find((c) => c.id === id) ?? null,
    querySelector: () => editor,
    querySelectorAll: () => [editor],
    addEventListener: () => {},
    removeEventListener: () => {}
  }

  const windowStub: Record<string, unknown> = {
    innerWidth: 1280,
    innerHeight: 800,
    addEventListener(type: string, listener: FakeListener): void {
      const list = windowListeners.get(type) ?? []
      list.push(listener)
      windowListeners.set(type, list)
    },
    removeEventListener: () => {},
    dispatchEvent: () => true,
    matchMedia: () => ({ matches: false, addEventListener: () => {} }),
    getComputedStyle: () => ({
      backgroundColor: 'rgb(255, 255, 255)',
      paddingLeft: '0px',
      display: 'block',
      visibility: 'visible',
      opacity: '1'
    })
  }
  windowStub.top = windowStub
  windowStub.self = windowStub

  const sandbox: Record<string, unknown> = {
    window: windowStub,
    document: documentStub,
    location: { hostname, href: `https://${hostname}/` },
    navigator: { userAgent: 'Mozilla/5.0 Chrome/120.0.0.0', platform: 'Linux x86_64' },
    localStorage: {
      getItem: (k: string) => storage.get(k) ?? null,
      setItem: (k: string, v: string) => {
        storage.set(k, String(v))
      }
    },
    CSSStyleSheet: FakeCSSStyleSheet,
    MutationObserver: FakeMutationObserver,
    ResizeObserver: undefined,
    Event: function FakeDomEvent(type: string) {
      return { type }
    },
    TextEncoder,
    Blob,
    DataView,
    Uint8Array,
    Uint32Array,
    Response,
    performance,
    requestAnimationFrame: (cb: (ts: number) => void) => {
      cb(performance.now())
      return 1
    },
    cancelAnimationFrame: () => {},
    Date,
    console: { log: () => {}, info: () => {}, warn: () => {}, error: () => {}, debug: () => {} },
    setTimeout: timers.setTimeout,
    clearTimeout: timers.clearTimeout,
    setInterval: () => 1,
    clearInterval: () => {}
  }

  const context = vm.createContext(sandbox)
  vm.runInContext(rawSource, context, { filename: scriptPath })

  const hostEl = body.children.find((c) => c.shadowRoot !== null)
  assert.ok(hostEl?.shadowRoot, `Expected ${scriptFileName} to mount Shadow DOM host`)

  return {
    hostEl,
    shadow: hostEl.shadowRoot,
    editor,
    storage,
    timers,
    dispatchWindow(type: string, init: Partial<FakeEvent> = {}): { prevented: boolean; stopped: boolean } {
      let prevented = false
      let stopped = false
      const evt: FakeEvent = {
        type,
        target: editor,
        isTrusted: true,
        composedPath: () => [editor],
        ...init,
        preventDefault: () => {
          prevented = true
        },
        stopPropagation: () => {
          stopped = true
        },
        stopImmediatePropagation: () => {
          stopped = true
        }
      }
      for (const fn of windowListeners.get(type) ?? []) {
        fn(evt)
      }
      return { prevented, stopped }
    }
  }
}

function bootPasteAsFileUiInVm(scriptFileName: string, hostname: string) {
  const scriptPath = path.join(USERSCRIPT_DIR, scriptFileName)
  const rawSource = fs.readFileSync(scriptPath, 'utf8')
  const timers = createFakeTimers()
  const storage = new Map<string, string>()
  const body = new FakeElement('body')
  let isDark = false

  class FakeCSSStyleSheet {
    cssText = ''
    replaceSync(text: string): void {
      this.cssText = text
    }
  }

  const documentStub = {
    body,
    documentElement: new FakeElement('html'),
    activeElement: null,
    visibilityState: 'hidden',
    createElement: (tag: string) => new FakeElement(tag),
    createTextNode: (text: string) => ({ nodeType: 3, textContent: String(text) }),
    getElementById: (id: string) => body.children.find((c) => c.id === id) ?? null,
    querySelector: () => null,
    querySelectorAll: () => [],
    addEventListener: () => {},
    removeEventListener: () => {}
  }

  const windowStub: Record<string, unknown> = {
    innerWidth: 1280,
    innerHeight: 800,
    addEventListener: () => {},
    removeEventListener: () => {},
    matchMedia: () => ({ matches: isDark, addEventListener: () => {}, addListener: () => {} }),
    getComputedStyle: () => ({ backgroundColor: isDark ? 'rgb(33, 33, 33)' : 'rgb(255, 255, 255)' }),
    getSelection: () => null
  }
  windowStub.top = windowStub
  windowStub.self = windowStub

  const sandbox: Record<string, unknown> = {
    window: windowStub,
    document: documentStub,
    location: { hostname, href: `https://${hostname}/` },
    navigator: { userAgent: 'Mozilla/5.0 Chrome/120.0.0.0', platform: 'Linux x86_64' },
    localStorage: {
      getItem: (k: string) => storage.get(k) ?? null,
      setItem: (k: string, v: string) => {
        storage.set(k, String(v))
      }
    },
    CSSStyleSheet: FakeCSSStyleSheet,
    MutationObserver: undefined,
    ResizeObserver: undefined,
    TextEncoder,
    Blob,
    DataView,
    Uint8Array,
    Uint32Array,
    Response,
    performance,
    requestAnimationFrame: (cb: (ts: number) => void) => {
      cb(performance.now())
      return 1
    },
    cancelAnimationFrame: () => {},
    Date,
    console: { log: () => {}, info: () => {}, warn: () => {}, error: () => {}, debug: () => {} },
    setTimeout: timers.setTimeout,
    clearTimeout: timers.clearTimeout,
    setInterval: () => 1,
    clearInterval: () => {}
  }

  const context = vm.createContext(sandbox)
  vm.runInContext(rawSource, context, { filename: scriptPath })

  const hostEl = body.children.find((c) => c.shadowRoot !== null)
  assert.ok(hostEl?.shadowRoot, `Expected ${scriptFileName} to mount Shadow DOM host`)

  return {
    hostEl,
    shadow: hostEl.shadowRoot,
    storage,
    setDark: (next: boolean) => {
      isDark = next
    }
  }
}

describe('Userscript WCAG 2.2 parity regression tests', () => {
  for (const script of BLOCKCLIP_ZIP_SCRIPTS) {
    describe(`${script.name} WCAG 2.2`, () => {
      it('supports keyboard Arrow-key and single-pointer dock/panel repositioning without intercepting non-Arrow keys', () => {
        const ui = bootBlockClipUiInVm(script.name, script.hostname)
        const sideTab = ui.shadow.querySelector('.bc-side-tab')
        const panel = ui.shadow.querySelector('.bc-panel')
        const moveBtn = ui.shadow.querySelector('.bc-move-btn')
        const posBar = ui.shadow.querySelector('.bc-pos-bar')
        const cycleBtn = ui.shadow.querySelector('.bc-dock-cycle-btn')
        const stepLeftBtn = ui.shadow.querySelector('.bc-step-btn[data-step="left"]')
        const stepUpBtn = ui.shadow.querySelector('.bc-step-btn[data-step="up"]')
        const edgeTopBtn = ui.shadow.querySelector('.bc-edge-btn[data-edge="top"]')

        assert.ok(sideTab && panel && moveBtn && posBar && cycleBtn && stepLeftBtn && stepUpBtn && edgeTopBtn)
        assert.strictEqual(sideTab.dataset.edge, 'right')

        // Non-arrow keys on dock tab must NOT call preventDefault()
        const tabKey = sideTab.dispatch('keydown', { key: 'Tab' })
        assert.strictEqual(tabKey.prevented, false)
        const charKey = sideTab.dispatch('keydown', { key: 'a' })
        assert.strictEqual(charKey.prevented, false)

        // ArrowUp steps position along right edge; ArrowLeft switches to left edge
        const topBefore = Number.parseFloat(sideTab.style.top)
        const upRes = sideTab.dispatch('keydown', { key: 'ArrowUp' })
        assert.strictEqual(upRes.prevented, true)
        assert.ok(Number.parseFloat(sideTab.style.top) < topBefore)

        const leftRes = sideTab.dispatch('keydown', { key: 'ArrowLeft' })
        assert.strictEqual(leftRes.prevented, true)
        assert.strictEqual(sideTab.dataset.edge, 'left')

        // Open panel and verify single-pointer move controls + keyboard Arrow keys on move handle
        sideTab.click()
        assert.strictEqual(panel.classList.contains('hidden'), false)
        moveBtn.click()
        assert.strictEqual(posBar.classList.contains('open'), true)
        assert.strictEqual(moveBtn.getAttribute('aria-expanded'), 'true')

        const leftStart = Number.parseFloat(panel.style.left)
        const topStart = Number.parseFloat(panel.style.top)
        moveBtn.dispatch('keydown', { key: 'ArrowRight' })
        assert.ok(Number.parseFloat(panel.style.left) > leftStart)

        const afterRight = Number.parseFloat(panel.style.left)
        stepLeftBtn.click()
        assert.strictEqual(Number.parseFloat(panel.style.left), afterRight - 24)

        stepUpBtn.click()
        assert.ok(Number.parseFloat(panel.style.top) < topStart)

        edgeTopBtn.click()
        assert.strictEqual(sideTab.dataset.edge, 'top')

        cycleBtn.click()
        assert.strictEqual(sideTab.dataset.edge, 'right')
      })

      it('pauses .bc-paste-pill timer on hover/focus, honors autoDismissPastePill setting, and supports close/Escape', () => {
        const ui = bootBlockClipUiInVm(script.name, script.hostname)
        const pill = ui.shadow.querySelector('.bc-paste-pill')
        const closeBtn = ui.shadow.querySelector('.bc-pill-close')
        const settingsEl = ui.shadow.querySelector('.bc-settings')
        assert.ok(pill && closeBtn && settingsEl)

        const sampleBlockClip = [
          'File: src/a.ts',
          '',
          '```ts',
          'export const a = 1',
          '```',
          '',
          'File: src/b.ts',
          '',
          '```ts',
          'export const b = 2',
          '```'
        ].join('\n')

        ui.dispatchWindow('paste', {
          clipboardData: {
            getData: (t: string) => (t === 'text/plain' ? sampleBlockClip : ''),
            files: [],
            items: []
          }
        })
        assert.strictEqual(pill.classList.contains('show'), true)
        assert.strictEqual(ui.timers.getPendingByDelay(7500).length, 1)

        // Hover pauses timer
        pill.dispatch('pointerenter')
        assert.strictEqual(ui.timers.getPendingByDelay(7500).length, 0)

        // Leaving resumes timer
        pill.dispatch('pointerleave')
        assert.strictEqual(ui.timers.getPendingByDelay(7500).length, 1)

        // Keyboard focus pauses timer; focusout resumes it
        pill.dispatch('focusin')
        assert.strictEqual(ui.timers.getPendingByDelay(7500).length, 0)
        pill.dispatch('focusout', { relatedTarget: null })
        assert.strictEqual(ui.timers.getPendingByDelay(7500).length, 1)

        // Firing the 7500ms timer hides the pill when auto-dismiss is enabled
        ui.timers.fireByDelay(7500)
        assert.strictEqual(pill.classList.contains('show'), false)

        // Disable auto-dismiss in settings
        const checkboxes = settingsEl.querySelectorAll('input')
        const autoDismissCb = checkboxes[checkboxes.length - 1]
        assert.ok(autoDismissCb)
        autoDismissCb.checked = false
        autoDismissCb.dispatch('change')

        // Show pill again: no 7500ms timer should be scheduled even after hover/leave
        ui.dispatchWindow('paste', {
          clipboardData: {
            getData: (t: string) => (t === 'text/plain' ? sampleBlockClip : ''),
            files: [],
            items: []
          }
        })
        assert.strictEqual(pill.classList.contains('show'), true)
        assert.strictEqual(ui.timers.getPendingByDelay(7500).length, 0)
        pill.dispatch('pointerenter')
        pill.dispatch('pointerleave')
        assert.strictEqual(ui.timers.getPendingByDelay(7500).length, 0)

        // Explicit Escape dismissal works
        pill.dispatch('keydown', { key: 'Escape' })
        assert.strictEqual(pill.classList.contains('show'), false)

        // Explicit close button dismissal works
        ui.dispatchWindow('paste', {
          clipboardData: {
            getData: (t: string) => (t === 'text/plain' ? sampleBlockClip : ''),
            files: [],
            items: []
          }
        })
        assert.strictEqual(pill.classList.contains('show'), true)
        closeBtn.click()
        assert.strictEqual(pill.classList.contains('show'), false)
      })

      it('enforces >= 24x24 CSS px target sizes and >= 4.5:1 AA contrast across light and dark themes', () => {
        const ui = bootBlockClipUiInVm(script.name, script.hostname)
        const css = ui.shadow.getCssText()

        // SC 2.5.8: No 7px collapsed dock strip; 24px minimum target sizes declared
        assert.ok(!css.includes('calc(100% - 7px)'), 'Collapsed dock tab must not expose only 7px')
        assert.ok(!css.includes('calc(-100% + 7px)'), 'Collapsed dock tab must not expose only 7px')
        assert.ok(css.includes('calc(100% - 24px)'), 'Collapsed dock tab must expose at least 24px')
        for (const selector of ['.bc-side-tab', '.bc-seg-btn', '.bc-icon-btn', '.bc-alert-btn', '.bc-pill-close']) {
          const idx = css.indexOf(`${selector} {`)
          assert.ok(idx >= 0, `Expected rule for ${selector}`)
          const rule = css.slice(idx, css.indexOf('}', idx))
          assert.ok(rule.includes('min-width: 24px'), `${selector} must declare min-width: 24px`)
          assert.ok(rule.includes('min-height: 24px'), `${selector} must declare min-height: 24px`)
        }

        // SC 1.4.3: Verify >= 4.5:1 contrast ratios across dark and light themes
        const white: [number, number, number] = [255, 255, 255]
        const darkBg: [number, number, number] = [24, 27, 34]
        const darkSurface: [number, number, number] = [38, 43, 54]
        const lightBg: [number, number, number] = [255, 255, 255]
        const lightSurface: [number, number, number] = [243, 246, 250]
        const lightGreenBadge = blendRgbaOverRgb([16, 185, 129, 0.14], lightSurface)
        const darkGreenBadge = blendRgbaOverRgb([16, 185, 129, 0.18], darkSurface)
        const lightWarnBg = blendRgbaOverRgb([245, 158, 11, 0.12], lightSurface)

        const primary = hexToRgb(extractCssVar(css, ':host {', '--bc-primary'))
        const primaryHover = hexToRgb(extractCssVar(css, ':host {', '--bc-primary-hover'))
        const darkDim = hexToRgb(extractCssVar(css, ':host {', '--bc-text-dim'))
        const darkAccentText = hexToRgb(extractCssVar(css, ':host {', '--bc-accent-text'))
        const darkSuccessText = hexToRgb(extractCssVar(css, ':host {', '--bc-success-text'))
        const darkErrorText = hexToRgb(extractCssVar(css, ':host {', '--bc-error-text'))
        const darkWarnText = hexToRgb(extractCssVar(css, ':host {', '--bc-warn-text'))

        const lightDim = hexToRgb(extractCssVar(css, ':host([data-theme="light"]) {', '--bc-text-dim'))
        const lightAccentText = hexToRgb(extractCssVar(css, ':host([data-theme="light"]) {', '--bc-accent-text'))
        const lightSuccessText = hexToRgb(extractCssVar(css, ':host([data-theme="light"]) {', '--bc-success-text'))
        const lightErrorText = hexToRgb(extractCssVar(css, ':host([data-theme="light"]) {', '--bc-error-text'))
        const lightWarnText = hexToRgb(extractCssVar(css, ':host([data-theme="light"]) {', '--bc-warn-text'))

        assert.ok(contrastRatio(white, primary) >= 4.5, 'Primary button contrast must be >= 4.5:1')
        assert.ok(contrastRatio(white, primaryHover) >= 4.5, 'Primary hover contrast must be >= 4.5:1')
        assert.ok(contrastRatio(darkDim, darkSurface) >= 4.5, 'Dark muted text contrast must be >= 4.5:1')
        assert.ok(contrastRatio(darkAccentText, darkSurface) >= 4.5, 'Dark accent text contrast must be >= 4.5:1')
        assert.ok(contrastRatio(darkSuccessText, darkGreenBadge) >= 4.5, 'Dark success badge contrast must be >= 4.5:1')
        assert.ok(contrastRatio(darkErrorText, darkBg) >= 4.5, 'Dark error text contrast must be >= 4.5:1')
        assert.ok(contrastRatio(darkWarnText, darkSurface) >= 4.5, 'Dark warn text contrast must be >= 4.5:1')

        assert.ok(contrastRatio(lightDim, lightSurface) >= 4.5, 'Light muted text contrast must be >= 4.5:1')
        assert.ok(contrastRatio(lightAccentText, lightSurface) >= 4.5, 'Light accent text contrast must be >= 4.5:1')
        assert.ok(
          contrastRatio(lightSuccessText, lightGreenBadge) >= 4.5,
          'Light success badge contrast must be >= 4.5:1'
        )
        assert.ok(contrastRatio(lightErrorText, lightBg) >= 4.5, 'Light error text contrast must be >= 4.5:1')
        assert.ok(contrastRatio(lightWarnText, lightWarnBg) >= 4.5, 'Light warn alert contrast must be >= 4.5:1')
      })
    })
  }

  for (const script of PASTE_AS_FILE_SCRIPTS) {
    describe(`${script.name} WCAG 2.2`, () => {
      it('supports keyboard Arrow-key and single-pointer dock/panel repositioning without intercepting non-Arrow keys', () => {
        const ui = bootPasteAsFileUiInVm(script.name, script.hostname)
        const dockTab = ui.shadow.querySelector('.txt-dock-tab')
        const moveBtn = ui.shadow.querySelector('.txt-move-btn')
        const posBar = ui.shadow.querySelector('.txt-pos-bar')
        const cycleBtn = ui.shadow.querySelector('.txt-dock-cycle-btn')
        const stepLeftBtn = ui.shadow.querySelector('.txt-step-btn[data-step="left"]')
        const edgeBottomBtn = ui.shadow.querySelector('.txt-edge-btn[data-edge="bottom"]')

        assert.ok(dockTab && moveBtn && posBar && cycleBtn && stepLeftBtn && edgeBottomBtn)
        assert.strictEqual(dockTab.dataset.edge, 'right')

        // Non-arrow keys must NOT be prevented
        assert.strictEqual(dockTab.dispatch('keydown', { key: 'Tab' }).prevented, false)
        assert.strictEqual(dockTab.dispatch('keydown', { key: 'x' }).prevented, false)

        // Arrow keys reposition along edge and switch edges
        const topBefore = Number.parseFloat(dockTab.style.top)
        assert.strictEqual(dockTab.dispatch('keydown', { key: 'ArrowUp' }).prevented, true)
        assert.ok(Number.parseFloat(dockTab.style.top) < topBefore)

        assert.strictEqual(dockTab.dispatch('keydown', { key: 'ArrowLeft' }).prevented, true)
        assert.strictEqual(dockTab.dataset.edge, 'left')

        // Open panel and exercise single-pointer controls + keyboard Arrow keys on move handle
        dockTab.click()
        const panel = ui.shadow.children.find((c) => c.tagName === 'DIV')
        assert.ok(panel)
        assert.strictEqual(panel.style.display, 'block')

        moveBtn.click()
        assert.strictEqual(posBar.classList.contains('open'), true)
        assert.strictEqual(moveBtn.getAttribute('aria-expanded'), 'true')

        const leftStart = Number.parseFloat(panel.style.left)
        moveBtn.dispatch('keydown', { key: 'ArrowRight' })
        assert.ok(Number.parseFloat(panel.style.left) > leftStart)

        const afterRight = Number.parseFloat(panel.style.left)
        stepLeftBtn.click()
        assert.strictEqual(Number.parseFloat(panel.style.left), afterRight - 24)

        edgeBottomBtn.click()
        assert.strictEqual(dockTab.dataset.edge, 'bottom')

        cycleBtn.click()
        assert.strictEqual(dockTab.dataset.edge, 'left')
      })

      it('enforces >= 24x24 CSS px target sizes and >= 4.5:1 AA contrast across light and dark themes', () => {
        const ui = bootPasteAsFileUiInVm(script.name, script.hostname)
        const css = ui.shadow.getCssText()

        assert.ok(!css.includes('calc(100% - 7px)'), 'Collapsed .txt-dock-tab must not expose only 7px')
        assert.ok(!css.includes('calc(-100% + 7px)'), 'Collapsed .txt-dock-tab must not expose only 7px')
        assert.ok(css.includes('calc(100% - 24px)'), 'Collapsed .txt-dock-tab must expose at least 24px')
        for (const selector of ['.txt-dock-tab', '.txt-icon-btn', '.txt-edge-btn']) {
          const idx = css.indexOf(`${selector} {`)
          assert.ok(idx >= 0, `Expected rule for ${selector}`)
          const rule = css.slice(idx, css.indexOf('}', idx))
          assert.ok(rule.includes('min-width: 24px'), `${selector} must declare min-width: 24px`)
          assert.ok(rule.includes('min-height: 24px'), `${selector} must declare min-height: 24px`)
        }

        const bgMatch = css.match(/\.txt-dock-tab\s*\{[^}]*background:\s*(#[0-9a-fA-F]{6})/)
        assert.ok(bgMatch, 'Expected hex background on .txt-dock-tab')
        const accentRgb = hexToRgb(bgMatch[1])
        const white: [number, number, number] = [255, 255, 255]
        const lightSurface: [number, number, number] = [244, 244, 245]
        const darkPanel: [number, number, number] = [33, 33, 33]
        assert.ok(contrastRatio(white, accentRgb) >= 4.5, 'Dock tab / primary button contrast must be >= 4.5:1')
        assert.ok(contrastRatio(hexToRgb('#475569'), lightSurface) >= 4.5, 'Light muted text contrast must be >= 4.5:1')
        assert.ok(contrastRatio(hexToRgb('#b91c1c'), white) >= 4.5, 'Light error text contrast must be >= 4.5:1')
        assert.ok(contrastRatio(hexToRgb('#34d399'), darkPanel) >= 4.5, 'Dark status text contrast must be >= 4.5:1')
        assert.ok(contrastRatio(hexToRgb('#f87171'), darkPanel) >= 4.5, 'Dark error text contrast must be >= 4.5:1')
      })
    })
  }
})
