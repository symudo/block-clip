import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { describe, it } from 'node:test'
import vm from 'node:vm'
import zlib from 'node:zlib'
import { BLOCK_SEPARATOR, formatFileBlock, formatLineRange, getLanguage, isSensitiveFile } from '../formatter'

interface LineRangeInput {
  startLineZeroBased: number
  endLineZeroBased: number
  endColumn: number
}

interface ContractBlockInput {
  relativePath: string
  isBinary: boolean
  language?: string
  content?: string
  lineRangeInput?: LineRangeInput
}

interface ExpectedParsedEntry {
  relativePath: string
  lineRange?: string
  language: string
  content: string
  isBinary: boolean
}

interface ExpectedZipEntry {
  relativePath: string
  content: string
  isBinary: boolean
  isSensitive: boolean
}

interface FormatContractCase {
  id: string
  description: string
  blocks: ContractBlockInput[]
  expectedFormatted: string
  expectedParsed: ExpectedParsedEntry[]
  expectedZipEntries: ExpectedZipEntry[]
}

interface ParserEdgeCase {
  id: string
  description: string
  input: string
  expectedEstimateMatch?: boolean
  expectedParsed: ExpectedParsedEntry[]
  expectedZipEntries: ExpectedZipEntry[]
}

interface SensitiveFileCase {
  path: string
  expected: boolean
  reason: string
}

interface BlockClipContractFixture {
  version: number
  blockSeparator: string
  formatCases: FormatContractCase[]
  parserEdgeCases: ParserEdgeCase[]
  sensitiveFileCases: SensitiveFileCase[]
}

interface UserscriptContractApi {
  estimateBlockClipForChat: (text: string) => { match: boolean; estimatedFiles: number }
  parseBlockClipText: (rawText: string) => ExpectedParsedEntry[]
  mergeParsedFiles: (files: ExpectedParsedEntry[]) => Array<{
    relativePath: string
    language: string
    content: string
    byteSize: number
    isBinary: boolean
    isSensitive: boolean
    snippetsCount: number
    selected: boolean
  }>
  isSensitiveFile: (relativePath: string) => boolean
  createNativeZipBlob: (
    items: Array<{ relativePath: string; content: string; isBinary?: boolean }>
  ) => Promise<{ blob: Blob; engine: string } | null>
}

interface UnpackedZipEntry {
  relativePath: string
  content: string
}

const REPO_ROOT = path.resolve(__dirname, '..', '..')
const FIXTURE_PATH = path.join(REPO_ROOT, 'fixtures', 'blockclip-contract.json')
const USERSCRIPT_DIR = path.join(REPO_ROOT, 'userscript')
const BOOT_GUARD_RE =
  /if \(document\.body\) boot\(\)\r?\n\s*else document\.addEventListener\('DOMContentLoaded', boot, \{ once: true \}\)/

const BLOCKCLIP_ZIP_SCRIPTS: ReadonlyArray<{ name: string; hostname: string }> = [
  { name: 'blockclip-to-zip.user.js', hostname: 'gemini.google.com' },
  { name: 'blockclip-to-zip-chatgpt.user.js', hostname: 'chatgpt.com' }
]

function loadContractFixture(): BlockClipContractFixture {
  return JSON.parse(fs.readFileSync(FIXTURE_PATH, 'utf8')) as BlockClipContractFixture
}

function loadUserscriptContractApi(scriptFileName: string, hostname: string): UserscriptContractApi {
  const scriptPath = path.join(USERSCRIPT_DIR, scriptFileName)
  const rawSource = fs.readFileSync(scriptPath, 'utf8')
  assert.ok(BOOT_GUARD_RE.test(rawSource), `Expected boot guard in ${scriptFileName}`)

  const instrumentedSource = rawSource.replace(
    BOOT_GUARD_RE,
    `globalThis.__BLOCKCLIP_CONTRACT_EXPORT__({
      estimateBlockClipForChat,
      parseBlockClipText,
      mergeParsedFiles,
      isSensitiveFile,
      createNativeZipBlob
    })
    $&`
  )

  let exported: UserscriptContractApi | null = null
  const windowStub: Record<string, unknown> = {
    innerHeight: 800,
    addEventListener: () => {}
  }
  windowStub.top = windowStub
  windowStub.self = windowStub

  const sandbox: Record<string, unknown> = {
    window: windowStub,
    document: {
      body: null,
      documentElement: { clientHeight: 800 },
      getElementById: () => null,
      addEventListener: () => {}
    },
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
    CompressionStream: (globalThis as Record<string, unknown>).CompressionStream,
    Response,
    performance,
    requestAnimationFrame: (cb: (ts: number) => void) => {
      cb(performance.now())
      return 1
    },
    Date,
    console,
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    __BLOCKCLIP_CONTRACT_EXPORT__: (api: UserscriptContractApi) => {
      exported = api
    }
  }

  const context = vm.createContext(sandbox)
  vm.runInContext(instrumentedSource, context, { filename: scriptPath })

  if (exported === null) {
    throw new Error(`Userscript ${scriptFileName} did not export contract API`)
  }
  return exported
}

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

function unpackZipEntries(bytes: Uint8Array): UnpackedZipEntry[] {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const decoder = new TextDecoder('utf-8')
  const entries: Array<{
    offset: number
    relativePath: string
    content: string
    method: number
    crc32: number
    compressedSize: number
    uncompressedSize: number
  }> = []

  let cursor = 0
  while (cursor + 4 <= bytes.length && view.getUint32(cursor, true) === 0x04034b50) {
    const localOffset = cursor
    const flag = view.getUint16(cursor + 6, true)
    const method = view.getUint16(cursor + 8, true)
    const crc32 = view.getUint32(cursor + 14, true)
    const compressedSize = view.getUint32(cursor + 18, true)
    const uncompressedSize = view.getUint32(cursor + 22, true)
    const nameLen = view.getUint16(cursor + 26, true)
    const extraLen = view.getUint16(cursor + 28, true)

    assert.strictEqual(flag & 0x0800, 0x0800, 'Local header must set UTF-8 flag')

    const nameStart = cursor + 30
    const nameEnd = nameStart + nameLen
    const relativePath = decoder.decode(bytes.subarray(nameStart, nameEnd))

    const payloadStart = nameEnd + extraLen
    const payloadEnd = payloadStart + compressedSize
    const payload = bytes.subarray(payloadStart, payloadEnd)

    let rawBytes: Uint8Array
    if (method === 0) {
      rawBytes = payload
    } else if (method === 8) {
      rawBytes = zlib.inflateRawSync(payload)
    } else {
      throw new Error(`Unsupported ZIP compression method: ${method}`)
    }

    assert.strictEqual(rawBytes.length, uncompressedSize, `Uncompressed size mismatch for ${relativePath}`)
    assert.strictEqual(referenceCrc32(rawBytes), crc32, `CRC32 mismatch for ${relativePath}`)

    entries.push({
      offset: localOffset,
      relativePath,
      content: decoder.decode(rawBytes),
      method,
      crc32,
      compressedSize,
      uncompressedSize
    })
    cursor = payloadEnd
  }

  let cdCount = 0
  while (cursor + 4 <= bytes.length && view.getUint32(cursor, true) === 0x02014b50) {
    const flag = view.getUint16(cursor + 8, true)
    const method = view.getUint16(cursor + 10, true)
    const crc32 = view.getUint32(cursor + 16, true)
    const compressedSize = view.getUint32(cursor + 20, true)
    const uncompressedSize = view.getUint32(cursor + 24, true)
    const nameLen = view.getUint16(cursor + 28, true)
    const extraLen = view.getUint16(cursor + 30, true)
    const commentLen = view.getUint16(cursor + 32, true)
    const localHeaderOffset = view.getUint32(cursor + 42, true)
    const nameStart = cursor + 46
    const relativePath = decoder.decode(bytes.subarray(nameStart, nameStart + nameLen))

    const expected = entries[cdCount]
    assert.ok(expected, 'Central directory has more entries than local headers')
    assert.strictEqual(flag & 0x0800, 0x0800, 'Central header must set UTF-8 flag')
    assert.strictEqual(relativePath, expected.relativePath)
    assert.strictEqual(method, expected.method)
    assert.strictEqual(crc32, expected.crc32)
    assert.strictEqual(compressedSize, expected.compressedSize)
    assert.strictEqual(uncompressedSize, expected.uncompressedSize)
    assert.strictEqual(localHeaderOffset, expected.offset)

    cdCount++
    cursor = nameStart + nameLen + extraLen + commentLen
  }

  assert.strictEqual(cdCount, entries.length, 'Central directory count must match local header count')
  assert.strictEqual(bytes.length - cursor, 22, 'EOCD record must occupy the final 22 bytes')
  assert.strictEqual(view.getUint32(cursor, true), 0x06054b50, 'Invalid EOCD signature')
  assert.strictEqual(view.getUint16(cursor + 10, true), entries.length, 'EOCD entry count mismatch')

  return entries.map((e) => ({ relativePath: e.relativePath, content: e.content }))
}

function formatContractCaseWithVsCode(fixtureCase: FormatContractCase): string {
  const formattedBlocks = fixtureCase.blocks.map((block) => {
    if (block.isBinary) {
      return `File: ${block.relativePath}\n`
    }
    const language = block.language ?? getLanguage(block.relativePath)
    const lineRange = block.lineRangeInput
      ? formatLineRange(
          block.lineRangeInput.startLineZeroBased,
          block.lineRangeInput.endLineZeroBased,
          block.lineRangeInput.endColumn
        )
      : undefined
    return formatFileBlock(block.relativePath, language, block.content ?? '', lineRange)
  })
  return formattedBlocks.join(BLOCK_SEPARATOR)
}

function normalizeParsedEntry(entry: ExpectedParsedEntry): ExpectedParsedEntry {
  const normalized: ExpectedParsedEntry = {
    relativePath: entry.relativePath,
    language: entry.language,
    content: entry.content,
    isBinary: entry.isBinary
  }
  if (entry.lineRange !== undefined) {
    normalized.lineRange = entry.lineRange
  }
  return normalized
}

describe('Shared BlockClip contract fixtures and round-trip tests', () => {
  const fixture = loadContractFixture()

  it('matches BLOCK_SEPARATOR with the shared contract fixture', () => {
    assert.strictEqual(BLOCK_SEPARATOR, fixture.blockSeparator)
  })

  it('produces byte-identical VS Code formatter output for every shared format case', () => {
    for (const fixtureCase of fixture.formatCases) {
      const actual = formatContractCaseWithVsCode(fixtureCase)
      assert.strictEqual(actual, fixtureCase.expectedFormatted, `Formatter output mismatch for case: ${fixtureCase.id}`)
      assert.deepStrictEqual(
        Buffer.from(actual, 'utf8'),
        Buffer.from(fixtureCase.expectedFormatted, 'utf8'),
        `UTF-8 byte mismatch for case: ${fixtureCase.id}`
      )
    }
  })

  for (const script of BLOCKCLIP_ZIP_SCRIPTS) {
    describe(`${script.name} producer-to-ZIP round-trip`, () => {
      const api = loadUserscriptContractApi(script.name, script.hostname)

      for (const fixtureCase of fixture.formatCases) {
        it(`parses real VS Code formatter output and builds valid ZIP for ${fixtureCase.id}`, async () => {
          const produced = formatContractCaseWithVsCode(fixtureCase)
          assert.strictEqual(produced, fixtureCase.expectedFormatted)

          const parsed = Array.from(api.parseBlockClipText(produced), normalizeParsedEntry)
          assert.deepStrictEqual(parsed, fixtureCase.expectedParsed)

          const merged = Array.from(api.mergeParsedFiles(parsed), (item) => ({
            relativePath: item.relativePath,
            content: item.content,
            isBinary: item.isBinary,
            isSensitive: item.isSensitive
          }))
          assert.deepStrictEqual(merged, fixtureCase.expectedZipEntries)

          const zipResult = await api.createNativeZipBlob(merged)
          assert.ok(zipResult, `Expected ZIP result for ${fixtureCase.id}`)
          const zipBytes = new Uint8Array(await zipResult.blob.arrayBuffer())
          const unpacked = unpackZipEntries(zipBytes)
          assert.deepStrictEqual(
            unpacked,
            fixtureCase.expectedZipEntries.map((entry) => ({
              relativePath: entry.relativePath,
              content: entry.content
            }))
          )
        })
      }

      for (const edgeCase of fixture.parserEdgeCases) {
        it(`handles parser edge case ${edgeCase.id} through ZIP archive creation`, async () => {
          if (edgeCase.expectedEstimateMatch !== undefined) {
            const estimate = api.estimateBlockClipForChat(edgeCase.input)
            assert.strictEqual(
              estimate.match,
              edgeCase.expectedEstimateMatch,
              `estimateBlockClipForChat mismatch for ${edgeCase.id}`
            )
          }

          const parsed = Array.from(api.parseBlockClipText(edgeCase.input), normalizeParsedEntry)
          assert.deepStrictEqual(parsed, edgeCase.expectedParsed)

          const merged = Array.from(api.mergeParsedFiles(parsed), (item) => ({
            relativePath: item.relativePath,
            content: item.content,
            isBinary: item.isBinary,
            isSensitive: item.isSensitive
          }))
          assert.deepStrictEqual(merged, edgeCase.expectedZipEntries)

          const zipResult = await api.createNativeZipBlob(merged)
          assert.ok(zipResult, `Expected ZIP result for ${edgeCase.id}`)
          const zipBytes = new Uint8Array(await zipResult.blob.arrayBuffer())
          const unpacked = unpackZipEntries(zipBytes)
          assert.deepStrictEqual(
            unpacked,
            edgeCase.expectedZipEntries.map((entry) => ({
              relativePath: entry.relativePath,
              content: entry.content
            }))
          )
        })
      }

      it('agrees with VS Code isSensitiveFile on every shared sensitive-file vector', () => {
        for (const vector of fixture.sensitiveFileCases) {
          const vsCodeResult = isSensitiveFile(vector.path)
          const userscriptResult = api.isSensitiveFile(vector.path)
          assert.strictEqual(
            vsCodeResult,
            vector.expected,
            `VS Code isSensitiveFile mismatch for "${vector.path}" (${vector.reason})`
          )
          assert.strictEqual(
            userscriptResult,
            vector.expected,
            `${script.name} isSensitiveFile mismatch for "${vector.path}" (${vector.reason})`
          )
          assert.strictEqual(
            userscriptResult,
            vsCodeResult,
            `VS Code vs ${script.name} drift for "${vector.path}" (${vector.reason})`
          )
        }
      })
    })
  }
})
