import * as assert from 'node:assert/strict'
import * as crypto from 'node:crypto'
import * as fs from 'node:fs'
import * as path from 'node:path'
import { describe, it } from 'node:test'
import { ClipStackStore, type StackEntry } from '../clipStackStore'
import { mapFileReadResultToItemResolution } from '../fileReader'
import { BLOCK_SEPARATOR, formatFileBlock, getLanguage, isSensitiveFile } from '../formatter'

interface ProducerInput {
  relativePath: string
  isBinary: boolean
  language?: string
  lineRange?: string
  content?: string
}

interface ExpectedFile {
  relativePath: string
  language: string
  isBinary: boolean
  snippetCount: number
  isSensitive: boolean
  content: string
}

interface BlockClipVectorCase {
  name: string
  description: string
  producerInputs: ProducerInput[] | null
  blockClipText: string
  expectedRustEmpty: boolean
  expectedFiles: ExpectedFile[]
}

interface SensitivePathCase {
  path: string
  blockClipExpected: boolean
  clipRelayExpected: boolean
  policyNote: string
}

interface BlockClipVectorFile {
  schemaVersion: number
  checksumAlgorithm: string
  checksum: string
  description: string
  cases: BlockClipVectorCase[]
  sensitivePathCases: SensitivePathCase[]
}

function computeCanonicalChecksum(doc: BlockClipVectorFile): string {
  let buf = `schemaVersion=${doc.schemaVersion}\n`
  for (const c of doc.cases) {
    buf += 'CASE\n'
    buf += `name=${c.name}\n`
    if (c.producerInputs === null) {
      buf += 'producerInputs=none\n'
    } else {
      buf += `producerInputs=${c.producerInputs.length}\n`
      for (const inp of c.producerInputs) {
        buf += `INPUT\0${inp.relativePath}\0${inp.isBinary}\0${inp.language ?? ''}\0${inp.lineRange ?? ''}\0${inp.content ?? ''}\n`
      }
    }
    buf += `blockClipText=${c.blockClipText}\n`
    buf += `expectedRustEmpty=${Boolean(c.expectedRustEmpty)}\n`
    buf += `expectedFiles=${c.expectedFiles.length}\n`
    for (const ef of c.expectedFiles) {
      buf += `FILE\0${ef.relativePath}\0${ef.isBinary}\0${ef.language}\0${ef.snippetCount}\0${ef.isSensitive}\0${ef.content}\n`
    }
  }
  for (const item of doc.sensitivePathCases) {
    buf += `SENSITIVE\0${item.path}\0${item.blockClipExpected}\0${item.clipRelayExpected}\n`
  }
  return crypto.createHash('sha256').update(buf, 'utf8').digest('hex')
}

interface VectorStackItem extends StackEntry {
  vectorInput: ProducerInput
}

describe('Cross-Repo BlockClip Golden Vectors (VS Code Producer)', () => {
  const vecPath = path.resolve(__dirname, '../../fixtures/blockclip-vectors.json')
  const vectors = JSON.parse(fs.readFileSync(vecPath, 'utf8')) as BlockClipVectorFile

  it('validates golden vector schema version and canonical SHA-256 checksum', () => {
    assert.equal(vectors.schemaVersion, 1)
    assert.equal(vectors.checksumAlgorithm, 'sha256-canonical-v1')
    assert.equal(computeCanonicalChecksum(vectors), vectors.checksum)
    assert.ok(vectors.cases.some((c) => c.producerInputs !== null))
    assert.ok(vectors.sensitivePathCases.length >= 10)
  })

  it('emits byte-identical output via formatFileBlock, mapFileReadResultToItemResolution, and ClipStackStore.formatAll', async () => {
    for (const tc of vectors.cases) {
      if (!tc.producerInputs) {
        continue
      }

      // 1. Direct formatter + fileReader resolution path
      const directBlocks = tc.producerInputs.map((inp) => {
        const readResult = inp.isBinary
          ? ({ status: 'binary' } as const)
          : ({ status: 'ok', content: inp.content ?? '' } as const)
        const resolved = mapFileReadResultToItemResolution(readResult, inp.relativePath, (content) => {
          const lang = inp.language ?? getLanguage(inp.relativePath)
          return formatFileBlock(inp.relativePath, lang, content, inp.lineRange)
        })
        assert.equal(resolved.status, 'block', `expected block resolution for ${tc.name}:${inp.relativePath}`)
        return resolved.block
      })
      assert.equal(directBlocks.join(BLOCK_SEPARATOR), tc.blockClipText, `direct formatter output drift for ${tc.name}`)

      // 2. ClipStackStore.formatAll path (both file items and line-range snippet items)
      const store = new ClipStackStore<VectorStackItem>()
      for (let i = 0; i < tc.producerInputs.length; i++) {
        const inp = tc.producerInputs[i]
        const isSnippet = Boolean(inp.lineRange)
        const lang = inp.language ?? getLanguage(inp.relativePath)
        store.addItem({
          id: `${tc.name}-${i}`,
          fsPath: `/workspace/${inp.relativePath}`,
          relativePath: inp.relativePath,
          language: lang,
          isSnippet,
          snippetContent: isSnippet ? (inp.content ?? '') : undefined,
          lineRange: inp.lineRange,
          previewText: inp.relativePath,
          addedAt: i,
          vectorInput: inp
        })
      }

      const result = await store.formatAll(async (item) => {
        if (item.vectorInput.isBinary) {
          return { status: 'binary' }
        }
        return { status: 'ok', content: item.vectorInput.content ?? '' }
      })
      assert.equal(result.processedCount, tc.producerInputs.length, `processedCount mismatch for ${tc.name}`)
      assert.equal(result.content, tc.blockClipText, `ClipStackStore.formatAll output drift for ${tc.name}`)
    }
  })

  it('matches BlockClip sensitive-path policy for every golden sensitivePathCase', () => {
    for (const sp of vectors.sensitivePathCases) {
      assert.equal(
        isSensitiveFile(sp.path),
        sp.blockClipExpected,
        `isSensitiveFile(${sp.path}) mismatch (${sp.policyNote})`
      )
    }
  })
})
