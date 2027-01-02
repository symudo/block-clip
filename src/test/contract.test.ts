import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { describe, it } from 'node:test'
import { ClipStackStore, type StackEntry } from '../clipStackStore'
import { mapFileReadResultToItemResolution, type SharedFileReadResult } from '../fileReader'
import { BLOCK_SEPARATOR, formatFileBlock, formatLineRange, getLanguage, isSensitiveFile } from '../formatter'
import { BLOCKCLIP_ZIP_SCRIPTS, createZipSandbox, type ParsedBlockClipFile, unpackZipEntries } from './zipTestHelpers'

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
  expectedParsed: ParsedBlockClipFile[]
  expectedZipEntries: ExpectedZipEntry[]
}

interface ParserEdgeCase {
  id: string
  description: string
  input: string
  expectedEstimateMatch?: boolean
  expectedParsed: ParsedBlockClipFile[]
  expectedZipEntries: ExpectedZipEntry[]
}

interface SensitiveFileCase {
  path: string
  expected: boolean
  userscriptExpected?: boolean
  reason: string
}

interface BlockClipContractFixture {
  version: number
  blockSeparator: string
  formatCases: FormatContractCase[]
  parserEdgeCases: ParserEdgeCase[]
  sensitiveFileCases: SensitiveFileCase[]
}

const REPO_ROOT = path.resolve(__dirname, '..', '..')
const FIXTURE_PATH = path.join(REPO_ROOT, 'fixtures', 'blockclip-contract.json')

function loadContractFixture(): BlockClipContractFixture {
  return JSON.parse(fs.readFileSync(FIXTURE_PATH, 'utf8')) as BlockClipContractFixture
}

function resolveLineRange(input?: LineRangeInput): string | undefined {
  if (!input) {
    return undefined
  }
  return formatLineRange(input.startLineZeroBased, input.endLineZeroBased, input.endColumn)
}

function formatContractCaseWithFileReader(fixtureCase: FormatContractCase): string {
  const formattedBlocks = fixtureCase.blocks.map((block) => {
    const readResult: SharedFileReadResult = block.isBinary
      ? { status: 'binary' }
      : { status: 'ok', content: block.content ?? '', languageId: block.language }
    const lineRange = resolveLineRange(block.lineRangeInput)
    const resolution = mapFileReadResultToItemResolution(readResult, block.relativePath, (content, languageId) => {
      const language = languageId ?? getLanguage(block.relativePath)
      return formatFileBlock(block.relativePath, language, content, lineRange)
    })
    assert.strictEqual(resolution.status, 'block', `Expected block resolution for ${block.relativePath}`)
    return resolution.block
  })
  return formattedBlocks.join(BLOCK_SEPARATOR)
}

async function formatContractCaseWithClipStack(fixtureCase: FormatContractCase): Promise<string> {
  const store = new ClipStackStore<StackEntry>()
  const fileResults = new Map<string, SharedFileReadResult>()

  fixtureCase.blocks.forEach((block, index) => {
    const fsPath = `/workspace/${block.relativePath}`
    const lineRange = resolveLineRange(block.lineRangeInput)
    const isSnippet = lineRange !== undefined
    const language = block.language ?? (block.isBinary ? 'plaintext' : getLanguage(block.relativePath))

    store.addItem({
      id: `${fixtureCase.id}-${index}`,
      fsPath,
      relativePath: block.relativePath,
      language,
      isSnippet,
      lineRange,
      snippetContent: isSnippet ? (block.content ?? '') : undefined,
      previewText: block.relativePath,
      addedAt: index + 1
    })

    if (!isSnippet) {
      fileResults.set(
        fsPath,
        block.isBinary ? { status: 'binary' } : { status: 'ok', content: block.content ?? '', languageId: language }
      )
    }
  })

  const result = await store.formatAll(async (item) => fileResults.get(item.fsPath) ?? { status: 'missing' })
  assert.strictEqual(result.cancelled, false, `ClipStackStore.formatAll cancelled for ${fixtureCase.id}`)
  assert.strictEqual(result.stoppedEarly, false, `ClipStackStore.formatAll stopped early for ${fixtureCase.id}`)
  assert.strictEqual(result.skippedMissingCount, 0, `ClipStackStore.formatAll skipped missing for ${fixtureCase.id}`)
  assert.strictEqual(
    result.processedCount,
    fixtureCase.blocks.length,
    `ClipStackStore.formatAll processedCount mismatch for ${fixtureCase.id}`
  )
  return result.content
}

function normalizeParsedEntry(entry: ParsedBlockClipFile): ParsedBlockClipFile {
  const normalized: ParsedBlockClipFile = {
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

  it('produces byte-identical VS Code output via mapFileReadResultToItemResolution and ClipStackStore.formatAll', async () => {
    for (const fixtureCase of fixture.formatCases) {
      const viaFileReader = formatContractCaseWithFileReader(fixtureCase)
      assert.strictEqual(
        viaFileReader,
        fixtureCase.expectedFormatted,
        `mapFileReadResultToItemResolution mismatch for case: ${fixtureCase.id}`
      )
      assert.deepStrictEqual(
        Buffer.from(viaFileReader, 'utf8'),
        Buffer.from(fixtureCase.expectedFormatted, 'utf8'),
        `UTF-8 byte mismatch (fileReader) for case: ${fixtureCase.id}`
      )

      const viaClipStack = await formatContractCaseWithClipStack(fixtureCase)
      assert.strictEqual(
        viaClipStack,
        fixtureCase.expectedFormatted,
        `ClipStackStore.formatAll mismatch for case: ${fixtureCase.id}`
      )
      assert.deepStrictEqual(
        Buffer.from(viaClipStack, 'utf8'),
        Buffer.from(fixtureCase.expectedFormatted, 'utf8'),
        `UTF-8 byte mismatch (ClipStackStore) for case: ${fixtureCase.id}`
      )
    }
  })

  for (const script of BLOCKCLIP_ZIP_SCRIPTS) {
    describe(`${script.name} producer-to-ZIP round-trip`, () => {
      const { exports: api } = createZipSandbox(script.name, script.hostname)

      for (const fixtureCase of fixture.formatCases) {
        it(`parses real VS Code formatter output and builds valid ZIP for ${fixtureCase.id}`, async () => {
          const produced = await formatContractCaseWithClipStack(fixtureCase)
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

      it('enforces IDE deterministic policy and userscript heuristic expectations on all sensitive-file vectors', () => {
        for (const vector of fixture.sensitiveFileCases) {
          const vsCodeResult = isSensitiveFile(vector.path)
          const userscriptResult = api.isSensitiveFile(vector.path)
          const expectedUserscript = vector.userscriptExpected ?? vector.expected

          assert.strictEqual(
            vsCodeResult,
            vector.expected,
            `VS Code isSensitiveFile mismatch for "${vector.path}" (${vector.reason})`
          )
          assert.strictEqual(
            userscriptResult,
            expectedUserscript,
            `${script.name} isSensitiveFile mismatch for "${vector.path}" (${vector.reason})`
          )
          if (vector.userscriptExpected === undefined) {
            assert.strictEqual(
              userscriptResult,
              vsCodeResult,
              `VS Code vs ${script.name} deterministic parity drift for "${vector.path}" (${vector.reason})`
            )
          }
        }
      })
    })
  }
})
