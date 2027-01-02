import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { describe, it } from 'node:test'
import vm from 'node:vm'
import zlib from 'node:zlib'
import {
  createDomEnvironment,
  createStubEvent,
  type DomEnvironment,
  getClosedShadowRoot,
  matchesSelector,
  type StubElement,
  type StubShadowRoot
} from './userscriptDomStub'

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

interface SiteAdapterApi {
  findEditor: () => StubElement | null
  findComposerBox: (editor?: StubElement | null) => StubElement | null
  findUploadScope: (editor: StubElement) => StubElement | null
}

type ResolveCompactComposerBoxFn = (
  editor: StubElement | null,
  candidateSelectors: string[],
  options?: { preferVisualCard?: boolean }
) => StubElement | null

interface ZipDomHarness {
  env: DomEnvironment
  hostId: string
  hostEl: StubElement | null
  shadow: StubShadowRoot | null
  boot: () => void
  site: SiteAdapterApi
  resolveCompactComposerBox?: ResolveCompactComposerBoxFn
  runInstantPackAndInject: ((rawText: string) => Promise<boolean>) | null
  injectedArtifacts: Array<{ name: string; blob: Blob }>
  clipboardReadCalls: number
  cleanup: () => void
}

interface PastePanelApi {
  openPanel: () => void
  closePanel: () => void
  isPanelOpen: () => boolean
}

interface PasteDomHarness {
  env: DomEnvironment
  hostId: string
  hostEl: StubElement | null
  shadow: StubShadowRoot | null
  site: SiteAdapterApi
  deepActiveElement: () => StubElement | null
  resolveCompactComposerBox?: ResolveCompactComposerBoxFn
  getPanelApi: () => PastePanelApi | null
  attachedTexts: string[]
  triggeredActivePaste: number
  cleanup: () => void
}

const ZIP_BOOT_END_RE = /\r?\n {2}\}\r?\n\r?\n {2}if \(document\.body\) boot\(\)/

function createZipDomHarness(
  scriptFileName: string,
  hostname: string,
  options: {
    preExistingHostId?: string
    viewportWidth?: number
    viewportHeight?: number
    setupDom?: (env: DomEnvironment) => void
  } = {}
): ZipDomHarness {
  const scriptPath = path.join(USERSCRIPT_DIR, scriptFileName)
  const rawSource = fs.readFileSync(scriptPath, 'utf8')
  assert.ok(BOOT_GUARD_RE.test(rawSource), `Expected boot guard in ${scriptFileName}`)
  assert.ok(ZIP_BOOT_END_RE.test(rawSource), `Expected boot() boundary in ${scriptFileName}`)

  let clipboardReadCalls = 0
  const env = createDomEnvironment(hostname, {
    viewportWidth: options.viewportWidth,
    viewportHeight: options.viewportHeight,
    clipboardReadText: async () => {
      clipboardReadCalls += 1
      return ''
    }
  })
  if (options.preExistingHostId && env.document.body) {
    const existing = env.document.createElement('div')
    existing.id = options.preExistingHostId
    env.document.body.appendChild(existing)
  }
  options.setupDom?.(env)

  const injectedArtifacts: Array<{ name: string; blob: Blob }> = []
  const topApiHolder: {
    current: {
      boot: () => void
      site: SiteAdapterApi
      resolveCompactComposerBox?: ResolveCompactComposerBoxFn
      hostId: string
    } | null
  } = { current: null }
  const runInstantHolder: { current: ((rawText: string) => Promise<boolean>) | null } = { current: null }

  const withBootHook = rawSource.replace(
    ZIP_BOOT_END_RE,
    `\n    performInjectArtifact = async (artifact) => {
      globalThis.__BC_RECORD_INJECT__(artifact)
      return true
    }
    globalThis.__BC_EXPORT_RUN_INSTANT__(runInstantPackAndInject)$&`
  )

  const instrumentedSource = withBootHook.replace(
    BOOT_GUARD_RE,
    `globalThis.__BC_EXPORT_TOP__({
      boot,
      site: SITE,
      resolveCompactComposerBox: typeof resolveCompactComposerBox === 'function' ? resolveCompactComposerBox : undefined,
      hostId: HOST_ID
    })
    $&`
  )

  const sandbox: Record<string, unknown> = {
    ...env.sandboxGlobals,
    __BC_RECORD_INJECT__: (artifact: { name: string; blob: Blob }) => {
      injectedArtifacts.push(artifact)
    },
    __BC_EXPORT_TOP__: (api: NonNullable<typeof topApiHolder.current>) => {
      topApiHolder.current = api
    },
    __BC_EXPORT_RUN_INSTANT__: (fn: (rawText: string) => Promise<boolean>) => {
      runInstantHolder.current = fn
    }
  }

  const context = vm.createContext(sandbox)
  vm.runInContext(instrumentedSource, context, { filename: scriptPath })

  const topApi = topApiHolder.current
  const hostId = topApi?.hostId ?? options.preExistingHostId ?? ''
  const hostEl = hostId ? env.document.getElementById(hostId) : null
  const shadow = hostEl ? getClosedShadowRoot(hostEl) : null

  return {
    env,
    hostId,
    hostEl,
    shadow,
    boot: () => topApi?.boot(),
    site: topApi?.site as SiteAdapterApi,
    resolveCompactComposerBox: topApi?.resolveCompactComposerBox,
    runInstantPackAndInject: runInstantHolder.current,
    injectedArtifacts,
    get clipboardReadCalls() {
      return clipboardReadCalls
    },
    cleanup: () => env.cleanup()
  }
}

function createPasteAsFileDomHarness(
  scriptFileName: string,
  hostname: string,
  options: {
    preExistingHostId?: string
    viewportWidth?: number
    viewportHeight?: number
    setupDom?: (env: DomEnvironment) => void
  } = {}
): PasteDomHarness {
  const scriptPath = path.join(USERSCRIPT_DIR, scriptFileName)
  const rawSource = fs.readFileSync(scriptPath, 'utf8')
  assert.ok(PASTE_BOOT_GUARD_RE.test(rawSource), `Expected boot guard in ${scriptFileName}`)

  const env = createDomEnvironment(hostname, {
    viewportWidth: options.viewportWidth,
    viewportHeight: options.viewportHeight
  })
  if (options.preExistingHostId && env.document.body) {
    const existing = env.document.createElement('div')
    existing.id = options.preExistingHostId
    env.document.body.appendChild(existing)
  }
  options.setupDom?.(env)

  const attachedTexts: string[] = []
  let triggeredActivePaste = 0
  const topApiHolder: {
    current: {
      site: SiteAdapterApi
      deepActiveElement: () => StubElement | null
      resolveCompactComposerBox?: ResolveCompactComposerBoxFn
      hostId: string
      getPanelApi: () => PastePanelApi | null
      config: { threshold: number; autoIntercept: boolean }
    } | null
  } = { current: null }

  const instrumentedSource = rawSource.replace(
    PASTE_BOOT_GUARD_RE,
    `attachTextAsFile = (text) => {
      globalThis.__PAF_RECORD_ATTACH__(text)
      return Promise.resolve(true)
    }
    triggerActivePasteAsFile = () => {
      globalThis.__PAF_RECORD_TRIGGER__()
      return Promise.resolve(true)
    }
    globalThis.__PAF_EXPORT_TOP__({
      site: SITE,
      deepActiveElement,
      resolveCompactComposerBox: typeof resolveCompactComposerBox === 'function' ? resolveCompactComposerBox : undefined,
      hostId: HOST_ID,
      getPanelApi: () => panelApi,
      config
    })
    $&`
  )

  const sandbox: Record<string, unknown> = {
    ...env.sandboxGlobals,
    __PAF_RECORD_ATTACH__: (text: string) => {
      attachedTexts.push(text)
    },
    __PAF_RECORD_TRIGGER__: () => {
      triggeredActivePaste += 1
    },
    __PAF_EXPORT_TOP__: (api: NonNullable<typeof topApiHolder.current>) => {
      topApiHolder.current = api
    }
  }

  const context = vm.createContext(sandbox)
  vm.runInContext(instrumentedSource, context, { filename: scriptPath })

  const topApi = topApiHolder.current
  const hostId = topApi?.hostId ?? options.preExistingHostId ?? ''
  const hostEl = hostId ? env.document.getElementById(hostId) : null
  const shadow = hostEl ? getClosedShadowRoot(hostEl) : null

  return {
    env,
    hostId,
    hostEl,
    shadow,
    site: topApi?.site as SiteAdapterApi,
    deepActiveElement: () => topApi?.deepActiveElement() ?? null,
    resolveCompactComposerBox: topApi?.resolveCompactComposerBox,
    getPanelApi: () => topApi?.getPanelApi() ?? null,
    attachedTexts,
    get triggeredActivePaste() {
      return triggeredActivePaste
    },
    cleanup: () => env.cleanup()
  }
}

function makeVisibleElement(
  env: DomEnvironment,
  tag: string,
  attrs: Record<string, string>,
  rect: { left?: number; top?: number; width: number; height: number },
  computedStyle?: Record<string, string>
): StubElement {
  const el = env.document.createElement(tag)
  for (const [k, v] of Object.entries(attrs)) {
    if (k === 'id') el.id = v
    else if (k === 'class') el.className = v
    else el.setAttribute(k, v)
  }
  el.setRect({ left: rect.left ?? 100, top: rect.top ?? 600, width: rect.width, height: rect.height })
  if (computedStyle) {
    Object.assign(el.computedStyle, computedStyle)
  }
  return el
}

describe('Userscript VM DOM tests: security, closed shadow, docking, and sensitive pauses', () => {
  describe('userscriptDomStub selector parser fail-fast validation', () => {
    it('throws explicit errors on unsupported combinators, pseudo-classes, and malformed selectors', () => {
      const env = createDomEnvironment('gemini.google.com')
      try {
        const div = env.document.createElement('div')
        div.id = 'box'
        div.className = 'card'
        env.document.body?.appendChild(div)

        const unsupported = [
          '',
          '   ',
          'div > span',
          'div + span',
          'div ~ span',
          'div:not(.hidden)',
          ':is(div, span)',
          'div::before',
          'div:hover',
          'div[data-x="1"',
          'div[data-x~="1"]',
          'div[data-x="1" i]',
          'div.',
          'div#',
          'div, ',
          ', div',
          'div$bad'
        ]
        for (const selector of unsupported) {
          assert.throws(
            () => matchesSelector(div, selector),
            /Unsupported|Invalid|Unclosed|Unmatched|Empty|Trailing/,
            `Expected selector ${JSON.stringify(selector)} to fail fast`
          )
        }
      } finally {
        env.cleanup()
      }
    })
  })

  describe('Closed Shadow DOM isolation, style fallback, boot idempotency, and isTrusted guards', () => {
    for (const script of BLOCKCLIP_ZIP_SCRIPTS) {
      it(`${script.name}: mounts closed shadow root, falls back to <style>, stays idempotent, and enforces isTrusted`, async () => {
        const harness = createZipDomHarness(script.name, script.hostname, {
          setupDom: (env) => {
            const editor = makeVisibleElement(
              env,
              'div',
              script.hostname === 'chatgpt.com'
                ? { id: 'prompt-textarea', class: 'ProseMirror', contenteditable: 'true', role: 'textbox' }
                : { class: 'ql-editor', contenteditable: 'true', role: 'textbox' },
              { left: 200, top: 640, width: 680, height: 60 }
            )
            env.document.body?.appendChild(editor)
            env.document.activeElement = editor
          }
        })
        try {
          assert.ok(harness.hostEl, 'Host element should be mounted in document.body')
          assert.strictEqual(
            harness.hostEl.shadowRoot,
            null,
            'Closed shadow root must not be exposed on host.shadowRoot'
          )
          assert.ok(harness.shadow, 'Closed shadow root should be attached')
          assert.strictEqual(harness.env.attachShadowCalls.length, 1)
          assert.strictEqual(harness.env.attachShadowCalls[0].mode, 'closed')

          // CSSStyleSheet is absent in VM -> falls back to <style> injection inside closed shadow root
          const styleEl = harness.shadow.querySelector('style')
          assert.ok(styleEl, 'Expected fallback <style> element inside closed shadow root')
          assert.ok(styleEl.textContent.length > 100)

          // Observer callbacks execute safely in Node VM
          for (const obs of harness.env.mutationObservers) obs.trigger([])
          for (const obs of harness.env.resizeObservers) obs.trigger([])

          // boot() idempotency: second call does not attach another shadow root or duplicate host
          harness.boot()
          assert.strictEqual(harness.env.attachShadowCalls.length, 1)
          assert.strictEqual(harness.env.document.querySelectorAll(`#${harness.hostId}`).length, 1)

          const panelEl = harness.shadow.querySelector('.bc-panel')
          const dockBtn = harness.shadow.querySelector('.bc-composer-dock-btn')
          const instantClipboardBtn = harness.shadow.querySelector('.bc-quick-btn')
          assert.ok(panelEl, 'Expected .bc-panel inside closed shadow root')
          assert.ok(dockBtn, 'Expected .bc-composer-dock-btn inside closed shadow root')
          assert.ok(instantClipboardBtn, 'Expected .bc-quick-btn inside closed shadow root')

          // Untrusted click on dockBtn & instantClipboardBtn must be ignored
          dockBtn.dispatchEvent(createStubEvent('click', { isTrusted: false, target: dockBtn }))
          instantClipboardBtn.dispatchEvent(createStubEvent('click', { isTrusted: false, target: instantClipboardBtn }))
          await new Promise((resolve) => setTimeout(resolve, 10))
          assert.strictEqual(harness.clipboardReadCalls, 0)

          // Trusted click on dockBtn invokes real runInstantFromClipboard() -> clipboard.readText()
          dockBtn.dispatchEvent(createStubEvent('click', { isTrusted: true, target: dockBtn }))
          await new Promise((resolve) => setTimeout(resolve, 10))
          assert.strictEqual(harness.clipboardReadCalls, 1)

          // Untrusted keydown (Alt+B) must not toggle panel
          assert.strictEqual(panelEl.classList.contains('hidden'), true)
          harness.env.window.dispatchEvent(
            createStubEvent('keydown', { isTrusted: false, altKey: true, code: 'KeyB', key: 'b' })
          )
          assert.strictEqual(panelEl.classList.contains('hidden'), true)

          // Trusted keydown (Alt+B) opens panel; untrusted Escape does not close; trusted Escape closes
          harness.env.window.dispatchEvent(
            createStubEvent('keydown', { isTrusted: true, altKey: true, code: 'KeyB', key: 'b' })
          )
          assert.strictEqual(panelEl.classList.contains('hidden'), false)

          harness.env.window.dispatchEvent(createStubEvent('keydown', { isTrusted: false, key: 'Escape' }))
          assert.strictEqual(panelEl.classList.contains('hidden'), false)

          harness.env.window.dispatchEvent(createStubEvent('keydown', { isTrusted: true, key: 'Escape' }))
          assert.strictEqual(panelEl.classList.contains('hidden'), true)

          // Untrusted paste event with BlockClip payload must be ignored
          const editor = harness.site.findEditor()
          assert.ok(editor)
          const bcPayload = [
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
          const untrustedPaste = createStubEvent('paste', {
            isTrusted: false,
            target: editor,
            composedPath: [editor],
            clipboardData: {
              getData: (type) => (type === 'text/plain' ? bcPayload : ''),
              files: [],
              items: []
            }
          })
          harness.env.window.dispatchEvent(untrustedPaste)
          assert.strictEqual(untrustedPaste.defaultPrevented, false)
        } finally {
          harness.cleanup()
        }

        // Pre-existing host element prevents duplicate initialization on re-injection
        const idempotentHarness = createZipDomHarness(script.name, script.hostname, {
          preExistingHostId: harness.hostId
        })
        try {
          assert.strictEqual(idempotentHarness.env.attachShadowCalls.length, 0)
        } finally {
          idempotentHarness.cleanup()
        }
      })
    }

    for (const script of PASTE_AS_FILE_SCRIPTS) {
      it(`${script.name}: mounts closed shadow root, falls back to <style>, stays idempotent, enforces isTrusted, and resolves deepActiveElement`, () => {
        const harness = createPasteAsFileDomHarness(script.name, script.hostname, {
          setupDom: (env) => {
            const editor = makeVisibleElement(
              env,
              'div',
              script.hostname === 'chatgpt.com'
                ? { id: 'prompt-textarea', class: 'ProseMirror', contenteditable: 'true', role: 'textbox' }
                : { class: 'ql-editor', contenteditable: 'true', role: 'textbox' },
              { left: 200, top: 640, width: 680, height: 60 }
            )
            env.document.body?.appendChild(editor)
            env.document.activeElement = editor
          }
        })
        try {
          assert.ok(harness.hostEl, 'Host element should be mounted in document.body')
          assert.strictEqual(
            harness.hostEl.shadowRoot,
            null,
            'Closed shadow root must not be exposed on host.shadowRoot'
          )
          assert.ok(harness.shadow, 'Closed shadow root should be attached')
          assert.strictEqual(harness.env.attachShadowCalls.length, 1)
          assert.strictEqual(harness.env.attachShadowCalls[0].mode, 'closed')

          // CSSStyleSheet absent -> <style> fallback injected inside closed shadow root
          const styleEl = harness.shadow.querySelector('style')
          assert.ok(styleEl, 'Expected fallback <style> element inside closed shadow root')
          assert.ok(styleEl.textContent.includes('.txt-composer-dock-btn'))

          // Observer callbacks run safely in Node VM
          for (const obs of harness.env.mutationObservers) obs.trigger([])
          for (const obs of harness.env.resizeObservers) obs.trigger([])

          const panelApi = harness.getPanelApi()
          assert.ok(panelApi, 'Expected real buildSidePanel() to initialize panelApi')

          // Untrusted click on dock button must be ignored; trusted click triggers paste-as-file
          const dockBtn = harness.shadow.querySelector('.txt-composer-dock-btn')
          assert.ok(dockBtn, 'Expected dock button inside closed shadow root')
          dockBtn.dispatchEvent(createStubEvent('click', { isTrusted: false, target: dockBtn }))
          assert.strictEqual(harness.triggeredActivePaste, 0)

          dockBtn.dispatchEvent(createStubEvent('click', { isTrusted: true, target: dockBtn }))
          assert.strictEqual(harness.triggeredActivePaste, 1)

          // Untrusted keydown (Alt+T) must not open panel
          assert.strictEqual(panelApi.isPanelOpen(), false)
          harness.env.window.dispatchEvent(
            createStubEvent('keydown', { isTrusted: false, altKey: true, code: 'KeyT', key: 't' })
          )
          assert.strictEqual(panelApi.isPanelOpen(), false)

          // Trusted keydown (Alt+T) opens panel
          harness.env.window.dispatchEvent(
            createStubEvent('keydown', { isTrusted: true, altKey: true, code: 'KeyT', key: 't' })
          )
          assert.strictEqual(panelApi.isPanelOpen(), true)

          // deepActiveElement traverses into closed shadow root even when host.shadowRoot is null
          const selectEl = harness.shadow.querySelector('select')
          assert.ok(selectEl, 'Expected <select> control inside closed shadow root')
          selectEl.focus()
          assert.strictEqual(harness.env.document.activeElement, harness.hostEl)
          assert.strictEqual(harness.hostEl.shadowRoot, null)
          assert.strictEqual(harness.deepActiveElement(), selectEl)

          // Escape while <select> inside closed shadow root is focused must NOT close panel
          harness.env.window.dispatchEvent(createStubEvent('keydown', { isTrusted: true, key: 'Escape' }))
          assert.strictEqual(panelApi.isPanelOpen(), true)

          // Move focus to a non-select control inside closed shadow root -> Escape closes panel
          const textareaEl = harness.shadow.querySelector('textarea')
          assert.ok(textareaEl, 'Expected <textarea> inside closed shadow root')
          textareaEl.focus()
          assert.strictEqual(harness.deepActiveElement(), textareaEl)
          harness.env.window.dispatchEvent(createStubEvent('keydown', { isTrusted: true, key: 'Escape' }))
          assert.strictEqual(panelApi.isPanelOpen(), false)

          // Untrusted paste event is ignored
          const editor = harness.site.findEditor()
          assert.ok(editor)
          const untrustedPaste = createStubEvent('paste', {
            isTrusted: false,
            target: editor,
            composedPath: [editor],
            clipboardData: {
              getData: (type) => (type === 'text/plain' ? 'x'.repeat(25000) : ''),
              files: [],
              items: []
            }
          })
          harness.env.window.dispatchEvent(untrustedPaste)
          assert.strictEqual(untrustedPaste.defaultPrevented, false)
          assert.strictEqual(harness.attachedTexts.length, 0)
        } finally {
          harness.cleanup()
        }

        // Pre-existing host element prevents duplicate initialization on re-injection
        const idempotentHarness = createPasteAsFileDomHarness(script.name, script.hostname, {
          preExistingHostId: harness.hostId
        })
        try {
          assert.strictEqual(idempotentHarness.env.attachShadowCalls.length, 0)
        } finally {
          idempotentHarness.cleanup()
        }
      })
    }
  })

  describe('Composer docking and upload scope fixtures (commits 8ce45d5, 5c7b27b, 0801f8e, 9092e87, b4cc222)', () => {
    const geminiScripts: ReadonlyArray<{
      label: string
      create: (hostname: string) => {
        env: DomEnvironment
        site: SiteAdapterApi
        resolveCompactComposerBox?: ResolveCompactComposerBoxFn
        cleanup: () => void
      }
    }> = [
      {
        label: 'blockclip-to-zip.user.js',
        create: (hostname) => createZipDomHarness('blockclip-to-zip.user.js', hostname)
      },
      {
        label: 'paste-as-file-gemini.user.js',
        create: (hostname) => createPasteAsFileDomHarness('paste-as-file-gemini.user.js', hostname)
      }
    ]

    for (const entry of geminiScripts) {
      it(`${entry.label}: resolves Gemini Spark [data-testid="vega-composer"] and compact inner card`, () => {
        const harness = entry.create('gemini.google.com')
        try {
          const shell = makeVisibleElement(
            harness.env,
            'div',
            { 'data-testid': 'vega-shell' },
            { left: 0, top: 0, width: 1280, height: 760 }
          )
          const vegaComposer = makeVisibleElement(
            harness.env,
            'div',
            { 'data-testid': 'vega-composer' },
            { left: 260, top: 620, width: 760, height: 112 }
          )
          const editor = makeVisibleElement(
            harness.env,
            'div',
            { class: 'ql-editor', contenteditable: 'true', role: 'textbox' },
            { left: 280, top: 640, width: 700, height: 48 }
          )
          vegaComposer.appendChild(editor)
          shell.appendChild(vegaComposer)
          harness.env.document.body?.appendChild(shell)

          assert.strictEqual(harness.site.findEditor(), editor)
          assert.strictEqual(harness.site.findComposerBox(editor), vegaComposer)
          assert.strictEqual(harness.site.findUploadScope(editor), vegaComposer)

          // Full-width outer form (> 88% viewport) narrows to centered compact inner card of comparable height
          const fullForm = makeVisibleElement(harness.env, 'form', {}, { left: 0, top: 600, width: 1260, height: 120 })
          const innerCard = makeVisibleElement(harness.env, 'div', {}, { left: 240, top: 608, width: 800, height: 104 })
          const innerEditor = makeVisibleElement(
            harness.env,
            'div',
            { contenteditable: 'true', role: 'textbox' },
            { left: 260, top: 620, width: 740, height: 44 }
          )
          innerCard.appendChild(innerEditor)
          fullForm.appendChild(innerCard)
          harness.env.document.body?.appendChild(fullForm)

          assert.ok(harness.resolveCompactComposerBox)
          assert.strictEqual(harness.resolveCompactComposerBox(innerEditor, ['form']), innerCard)
        } finally {
          harness.cleanup()
        }
      })

      it(`${entry.label}: excludes ms-system-instructions and prefers visual card on AI Studio`, () => {
        const harness = entry.create('aistudio.google.com')
        try {
          const sysInstr = makeVisibleElement(
            harness.env,
            'ms-system-instructions',
            {},
            { left: 40, top: 60, width: 600, height: 120 }
          )
          const sysTextarea = makeVisibleElement(
            harness.env,
            'textarea',
            { 'aria-label': 'Enter a prompt' },
            { left: 50, top: 80, width: 580, height: 80 }
          )
          sysInstr.appendChild(sysTextarea)
          harness.env.document.body?.appendChild(sysInstr)

          const promptBox = makeVisibleElement(
            harness.env,
            'ms-prompt-box',
            {},
            { left: 100, top: 610, width: 1080, height: 130 }
          )
          const outerWrapper = makeVisibleElement(
            harness.env,
            'div',
            { class: 'prompt-box-container' },
            { left: 120, top: 615, width: 1040, height: 120 },
            {
              borderTopLeftRadius: '0px',
              borderTopWidth: '0px',
              boxShadow: 'none',
              backgroundColor: 'rgba(0, 0, 0, 0)'
            }
          )
          const visualCard = makeVisibleElement(
            harness.env,
            'div',
            { class: 'inner-card' },
            { left: 220, top: 625, width: 840, height: 96 },
            {
              borderTopLeftRadius: '16px',
              borderTopWidth: '1px',
              borderLeftWidth: '1px',
              backgroundColor: 'rgb(30, 31, 32)'
            }
          )
          const promptTextarea = makeVisibleElement(
            harness.env,
            'textarea',
            { 'aria-label': 'Enter a prompt' },
            { left: 240, top: 640, width: 780, height: 48 }
          )
          visualCard.appendChild(promptTextarea)
          outerWrapper.appendChild(visualCard)
          promptBox.appendChild(outerWrapper)
          harness.env.document.body?.appendChild(promptBox)

          // Even when system instructions textarea is active, findEditor must ignore it and pick the prompt textarea
          harness.env.document.activeElement = sysTextarea
          assert.strictEqual(harness.site.findEditor(), promptTextarea)

          // preferVisualCard selects the styled inner card over the unstyled .prompt-box-container
          assert.strictEqual(harness.site.findComposerBox(promptTextarea), visualCard)
          assert.strictEqual(harness.site.findUploadScope(promptTextarea), outerWrapper)
        } finally {
          harness.cleanup()
        }
      })
    }

    const chatgptScripts: ReadonlyArray<{
      label: string
      create: () => {
        env: DomEnvironment
        site: SiteAdapterApi
        cleanup: () => void
      }
    }> = [
      {
        label: 'blockclip-to-zip-chatgpt.user.js',
        create: () => createZipDomHarness('blockclip-to-zip-chatgpt.user.js', 'chatgpt.com')
      },
      {
        label: 'paste-as-file-chatgpt.user.js',
        create: () => createPasteAsFileDomHarness('paste-as-file-chatgpt.user.js', 'chatgpt.com')
      }
    ]

    for (const entry of chatgptScripts) {
      it(`${entry.label}: enforces EXCLUDE_EDITOR_SEL and prioritizes #composer-background / form fieldset`, () => {
        const harness = entry.create()
        try {
          // Excluded editors inside dialog, role="search", and conversation-turn-* must be ignored
          const dialog = makeVisibleElement(harness.env, 'dialog', {}, { left: 100, top: 100, width: 500, height: 200 })
          const dialogEditor = makeVisibleElement(
            harness.env,
            'div',
            { class: 'ProseMirror', contenteditable: 'true', role: 'textbox' },
            { left: 120, top: 120, width: 460, height: 60 }
          )
          dialog.appendChild(dialogEditor)
          harness.env.document.body?.appendChild(dialog)

          const turn = makeVisibleElement(
            harness.env,
            'article',
            { 'data-testid': 'conversation-turn-3' },
            { left: 100, top: 320, width: 700, height: 120 }
          )
          const turnEditor = makeVisibleElement(
            harness.env,
            'div',
            { class: 'ProseMirror', contenteditable: 'true', role: 'textbox' },
            { left: 120, top: 340, width: 660, height: 60 }
          )
          turn.appendChild(turnEditor)
          harness.env.document.body?.appendChild(turn)

          // Real composer with #composer-background inside form[data-type="unified-composer"]
          const form = makeVisibleElement(
            harness.env,
            'form',
            { 'data-type': 'unified-composer' },
            { left: 200, top: 620, width: 880, height: 112 }
          )
          const composerBg = makeVisibleElement(
            harness.env,
            'div',
            { id: 'composer-background' },
            { left: 210, top: 628, width: 860, height: 96 }
          )
          const realEditor = makeVisibleElement(
            harness.env,
            'div',
            { id: 'prompt-textarea', class: 'ProseMirror', contenteditable: 'true', role: 'textbox' },
            { left: 230, top: 640, width: 800, height: 48 }
          )
          composerBg.appendChild(realEditor)
          form.appendChild(composerBg)
          harness.env.document.body?.appendChild(form)

          // Even when dialogEditor or turnEditor is focused, findEditor skips excluded containers
          harness.env.document.activeElement = dialogEditor
          assert.strictEqual(harness.site.findEditor(), realEditor)
          harness.env.document.activeElement = turnEditor
          assert.strictEqual(harness.site.findEditor(), realEditor)

          assert.strictEqual(harness.site.findComposerBox(realEditor), composerBg)
          assert.strictEqual(harness.site.findUploadScope(realEditor), form)

          // When #composer-background is absent, form fieldset (<= 88% viewport) is selected
          const form2 = makeVisibleElement(harness.env, 'form', {}, { left: 0, top: 620, width: 1260, height: 120 })
          const fieldset = makeVisibleElement(
            harness.env,
            'fieldset',
            {},
            { left: 220, top: 628, width: 820, height: 100 }
          )
          const editor2 = makeVisibleElement(
            harness.env,
            'div',
            { class: 'ProseMirror', contenteditable: 'true', role: 'textbox' },
            { left: 240, top: 640, width: 760, height: 48 }
          )
          fieldset.appendChild(editor2)
          form2.appendChild(fieldset)
          harness.env.document.body?.appendChild(form2)

          assert.strictEqual(harness.site.findComposerBox(editor2), fieldset)
        } finally {
          harness.cleanup()
        }
      })
    }
  })

  describe('Sensitive-file upload pause in ZIP userscripts (commit 81e55c1)', () => {
    for (const script of BLOCKCLIP_ZIP_SCRIPTS) {
      it(`${script.name}: pauses instant inject and opens review panel on sensitive file, proceeds on clean payload`, async () => {
        const harness = createZipDomHarness(script.name, script.hostname)
        try {
          assert.ok(harness.shadow, 'Expected closed shadow root')
          assert.ok(harness.runInstantPackAndInject, 'Expected runInstantPackAndInject hook')

          const panelEl = harness.shadow.querySelector('.bc-panel')
          const sensitiveAlertEl = harness.shadow.querySelector('.bc-alert')
          assert.ok(panelEl, 'Expected .bc-panel inside closed shadow root')
          assert.ok(sensitiveAlertEl, 'Expected .bc-alert inside closed shadow root')

          const sensitivePayload = [
            'File: .env',
            '',
            '```dotenv',
            'OPENAI_API_KEY=sk-test-secret',
            '```',
            '',
            'File: src/app.ts',
            '',
            '```ts',
            'export const ok = true',
            '```'
          ].join('\n')

          assert.strictEqual(panelEl.classList.contains('hidden'), true)
          const sensitiveOk = await harness.runInstantPackAndInject(sensitivePayload)
          assert.strictEqual(sensitiveOk, false, 'Instant inject must pause and return false for sensitive files')
          assert.strictEqual(harness.injectedArtifacts.length, 0, 'performInjectArtifact must be skipped on pause')
          assert.strictEqual(
            panelEl.classList.contains('hidden'),
            false,
            'Review panel must open on sensitive-file pause'
          )
          assert.strictEqual(sensitiveAlertEl.style.display, 'flex')

          const cleanPayload = ['File: src/app.ts', '', '```ts', 'export const ok = true', '```'].join('\n')
          const cleanOk = await harness.runInstantPackAndInject(cleanPayload)
          assert.strictEqual(cleanOk, true, 'Clean payload must proceed through performInjectArtifact')
          assert.strictEqual(harness.injectedArtifacts.length, 1)
          assert.strictEqual(sensitiveAlertEl.style.display, 'none')
        } finally {
          harness.cleanup()
        }
      })
    }
  })
})
