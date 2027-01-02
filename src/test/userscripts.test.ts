import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { describe, it } from 'node:test'
import vm from 'node:vm'
import zlib from 'node:zlib'
import {
  BLOCKCLIP_ZIP_SCRIPTS,
  createZipSandbox,
  type ParsedBlockClipFile,
  parseSingleEntryZip,
  referenceCrc32,
  USERSCRIPT_DIR
} from './zipTestHelpers'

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

const PASTE_BOOT_GUARD_RE =
  /if \(document\.body\) \{\r?\n\s*boot\(\)\r?\n\s*\} else \{\r?\n\s*document\.addEventListener\('DOMContentLoaded', boot, \{ once: true \}\)\r?\n\s*\}/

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
