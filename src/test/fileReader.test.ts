import assert from 'node:assert'
import * as fs from 'node:fs/promises'
import * as os from 'node:os'
import * as path from 'node:path'
import { describe, it } from 'node:test'
import {
  type FileReadAdapter,
  isLocalFileHeaderBinary,
  LARGE_FILE_HEADER_PROBE_THRESHOLD,
  processItemsWithBoundedConcurrency,
  readFileWithBudget
} from '../fileReader'
import { BLOCK_SEPARATOR, formatFileBlock } from '../formatter'

interface MockFile {
  fsPath: string
  scheme?: 'file' | 'untitled' | 'vscode-remote'
}

describe('fileReader', () => {
  it('reads unopened text files between 8 KB and 1 MiB once without header probe', async () => {
    const content = 'a'.repeat(16 * 1024)
    const bytes = Buffer.from(content, 'utf8')
    let statCalls = 0
    let readCalls = 0
    let probeCalls = 0

    const adapter: FileReadAdapter<MockFile> = {
      isUntitled: (f) => f.scheme === 'untitled',
      isLocalFile: (f) => (f.scheme ?? 'file') === 'file',
      getFsPath: (f) => f.fsPath,
      findOpenDocument: () => undefined,
      statSize: async () => {
        statCalls++
        return bytes.length
      },
      readFileBytes: async () => {
        readCalls++
        return bytes
      },
      isHeaderBinary: async () => {
        probeCalls++
        return false
      }
    }

    const res = await readFileWithBudget({ fsPath: '/proj/medium.ts' }, 1024 * 1024, adapter)
    assert.deepStrictEqual(res, { status: 'ok', content })
    assert.strictEqual(statCalls, 1)
    assert.strictEqual(readCalls, 1)
    assert.strictEqual(probeCalls, 0)
  })

  it('probes 8 KB header when stat.size > remainingBudget and never calls readFile', async () => {
    let readCalls = 0
    let probeCalls = 0

    const makeAdapter = (headerHasNul: boolean): FileReadAdapter<MockFile> => ({
      isUntitled: () => false,
      isLocalFile: () => true,
      getFsPath: (f) => f.fsPath,
      findOpenDocument: () => undefined,
      statSize: async () => 50_000,
      readFileBytes: async () => {
        readCalls++
        return Buffer.from('should-not-read')
      },
      isHeaderBinary: async () => {
        probeCalls++
        return headerHasNul
      }
    })

    const binaryRes = await readFileWithBudget({ fsPath: '/proj/data.unknown' }, 10_000, makeAdapter(true))
    assert.deepStrictEqual(binaryRes, { status: 'binary' })

    const textRes = await readFileWithBudget({ fsPath: '/proj/large.sql' }, 10_000, makeAdapter(false))
    assert.deepStrictEqual(textRes, { status: 'too_large' })

    assert.strictEqual(probeCalls, 2)
    assert.strictEqual(readCalls, 0)
  })

  it('probes 8 KB header when stat.size > 1 MiB within budget and skips readFile for binary', async () => {
    const over1MiB = LARGE_FILE_HEADER_PROBE_THRESHOLD + 1024
    let readCalls = 0
    let probeCalls = 0

    const binaryAdapter: FileReadAdapter<MockFile> = {
      isUntitled: () => false,
      isLocalFile: () => true,
      getFsPath: (f) => f.fsPath,
      findOpenDocument: () => undefined,
      statSize: async () => over1MiB,
      readFileBytes: async () => {
        readCalls++
        return Buffer.alloc(16)
      },
      isHeaderBinary: async () => {
        probeCalls++
        return true
      }
    }

    const binaryRes = await readFileWithBudget({ fsPath: '/proj/blob.unknown' }, Number.MAX_SAFE_INTEGER, binaryAdapter)
    assert.deepStrictEqual(binaryRes, { status: 'binary' })
    assert.strictEqual(probeCalls, 1)
    assert.strictEqual(readCalls, 0)

    const textBytes = Buffer.from('x'.repeat(over1MiB), 'utf8')
    let textReadCalls = 0
    let textProbeCalls = 0
    const textAdapter: FileReadAdapter<MockFile> = {
      isUntitled: () => false,
      isLocalFile: () => true,
      getFsPath: (f) => f.fsPath,
      findOpenDocument: () => undefined,
      statSize: async () => textBytes.length,
      readFileBytes: async () => {
        textReadCalls++
        return textBytes
      },
      isHeaderBinary: async () => {
        textProbeCalls++
        return false
      }
    }

    const textRes = await readFileWithBudget({ fsPath: '/proj/huge.txt' }, Number.MAX_SAFE_INTEGER, textAdapter)
    assert.strictEqual(textRes.status, 'ok')
    if (textRes.status === 'ok') {
      assert.strictEqual(textRes.content.length, over1MiB)
    }
    assert.strictEqual(textProbeCalls, 1)
    assert.strictEqual(textReadCalls, 1)
  })

  it('uses open document synchronously without stat or readFile and handles closed untitled/missing files', async () => {
    let statCalls = 0
    let readCalls = 0

    const adapter: FileReadAdapter<MockFile> = {
      isUntitled: (f) => f.scheme === 'untitled',
      isLocalFile: (f) => (f.scheme ?? 'file') === 'file',
      getFsPath: (f) => f.fsPath,
      findOpenDocument: (f) =>
        f.fsPath === '/proj/open.ts' ? { text: 'const open = true;', languageId: 'typescript' } : undefined,
      statSize: async () => {
        statCalls++
        throw new Error('ENOENT')
      },
      readFileBytes: async () => {
        readCalls++
        return Buffer.alloc(0)
      }
    }

    const okOpen = await readFileWithBudget({ fsPath: '/proj/open.ts' }, 100, adapter)
    assert.deepStrictEqual(okOpen, { status: 'ok', content: 'const open = true;', languageId: 'typescript' })

    const tooLargeOpen = await readFileWithBudget({ fsPath: '/proj/open.ts' }, 5, adapter)
    assert.deepStrictEqual(tooLargeOpen, { status: 'too_large' })

    const closedUntitled = await readFileWithBudget({ fsPath: 'Untitled-1', scheme: 'untitled' }, 100, adapter)
    assert.deepStrictEqual(closedUntitled, { status: 'missing' })

    assert.strictEqual(statCalls, 0)
    assert.strictEqual(readCalls, 0)

    const missingDisk = await readFileWithBudget({ fsPath: '/proj/missing.ts' }, 100, adapter)
    assert.deepStrictEqual(missingDisk, { status: 'missing' })
    assert.strictEqual(statCalls, 1)
    assert.strictEqual(readCalls, 0)
  })

  it('detects NUL bytes in real local files via isLocalFileHeaderBinary', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'block-clip-probe-'))
    try {
      const textFile = path.join(tmpDir, 'text.dat')
      const binFile = path.join(tmpDir, 'bin.dat')
      await fs.writeFile(textFile, 'a'.repeat(16 * 1024), 'utf8')
      const binBuf = Buffer.alloc(16 * 1024, 0x41)
      binBuf[4096] = 0x00
      await fs.writeFile(binFile, binBuf)

      assert.strictEqual(await isLocalFileHeaderBinary(textFile), false)
      assert.strictEqual(await isLocalFileHeaderBinary(binFile), true)
      assert.strictEqual(await isLocalFileHeaderBinary(path.join(tmpDir, 'nonexistent.dat')), false)
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true })
    }
  })

  it('processes items concurrently within bounded window while preserving exact order and progress', async () => {
    const items = Array.from({ length: 20 }, (_, i) => ({
      path: `/proj/file-${i}.ts`,
      rel: `file-${i}.ts`,
      delayMs: (20 - i) % 5 === 0 ? 15 : 2
    }))

    let active = 0
    let peakActive = 0
    const progressOrder: number[] = []

    const res = await processItemsWithBoundedConcurrency(items, {
      maxLength: 100_000,
      concurrency: 4,
      getFirstProcessedPath: (item) => item.path,
      onProgress: (processed) => progressOrder.push(processed),
      readAsync: async (item) => {
        active++
        if (active > peakActive) {
          peakActive = active
        }
        await new Promise((resolve) => setTimeout(resolve, item.delayMs))
        active--
        return {
          status: 'block',
          block: formatFileBlock(item.rel, 'ts', `// ${item.rel}`)
        }
      }
    })

    assert.strictEqual(res.cancelled, false)
    assert.strictEqual(res.stoppedEarly, false)
    assert.strictEqual(res.processedCount, 20)
    assert.strictEqual(res.firstProcessedPath, '/proj/file-0.ts')
    assert.ok(peakActive > 1, `expected concurrent reads, got peakActive=${peakActive}`)
    assert.ok(peakActive <= 4, `expected peakActive <= 4, got ${peakActive}`)
    assert.deepStrictEqual(
      progressOrder,
      Array.from({ length: 20 }, (_, i) => i + 1)
    )

    const expected = items.map((item) => formatFileBlock(item.rel, 'ts', `// ${item.rel}`)).join(BLOCK_SEPARATOR)
    assert.strictEqual(res.content, expected)
  })

  it('stops scheduling new reads immediately on too_large, budget exhaustion, or cancellation', async () => {
    const items = Array.from({ length: 30 }, (_, i) => ({
      id: i,
      path: `/proj/f${i}.ts`,
      rel: `f${i}.ts`
    }))

    // 1) too_large at index 2 with concurrency 4 -> must not schedule past index 5 (window 0..3, then 4, 5)
    const scheduledTooLarge: number[] = []
    const tooLargeRes = await processItemsWithBoundedConcurrency(items, {
      maxLength: 100_000,
      concurrency: 4,
      getFirstProcessedPath: (item) => item.path,
      readAsync: async (item) => {
        scheduledTooLarge.push(item.id)
        await new Promise((resolve) => setTimeout(resolve, 2))
        if (item.id === 2) {
          return { status: 'too_large' }
        }
        return { status: 'block', block: formatFileBlock(item.rel, 'ts', `const x = ${item.id};`) }
      }
    })
    assert.strictEqual(tooLargeRes.stoppedEarly, true)
    assert.strictEqual(tooLargeRes.processedCount, 2)
    assert.strictEqual(tooLargeRes.skippedLimitCount, 28)
    assert.strictEqual(tooLargeRes.blockingPath, '/proj/f2.ts')
    assert.strictEqual(tooLargeRes.skippedLimitPaths.length, 28)
    assert.strictEqual(tooLargeRes.skippedLimitPaths[0], '/proj/f2.ts')
    assert.ok(
      scheduledTooLarge.length <= 6,
      `expected scheduling to stop at window boundary, got ${scheduledTooLarge.length} reads`
    )

    // 2) mid-run cancellation at index 1 with concurrency 4
    let cancelled = false
    const scheduledCancel: number[] = []
    const cancelRes = await processItemsWithBoundedConcurrency(items, {
      maxLength: 100_000,
      concurrency: 4,
      isCancelled: () => cancelled,
      getFirstProcessedPath: (item) => item.path,
      readAsync: async (item) => {
        scheduledCancel.push(item.id)
        await new Promise((resolve) => setTimeout(resolve, 2))
        if (item.id === 1) {
          cancelled = true
        }
        return { status: 'block', block: formatFileBlock(item.rel, 'ts', `const x = ${item.id};`) }
      }
    })
    assert.strictEqual(cancelRes.cancelled, true)
    assert.strictEqual(cancelRes.processedCount, 0)
    assert.strictEqual(cancelRes.content, '')
    assert.ok(
      scheduledCancel.length <= 5,
      `expected cancellation to stop scheduling past window, got ${scheduledCancel.length} reads`
    )
  })

  it('records skippedMissingPaths, skippedLimitCount, skippedLimitPaths, and blockingPath accurately', async () => {
    const items = [
      { path: '/proj/src/a.ts', rel: 'src/a.ts', mode: 'ok' as const },
      { path: '/proj/src/gone.ts', rel: 'src/gone.ts', mode: 'missing' as const },
      { path: '/proj/src/huge.sql', rel: 'src/huge.sql', mode: 'too_large' as const },
      { path: '/proj/src/tail.ts', rel: 'src/tail.ts', mode: 'ok' as const }
    ]

    const partialRes = await processItemsWithBoundedConcurrency(items, {
      maxLength: 100_000,
      concurrency: 2,
      getFirstProcessedPath: (item) => item.path,
      getItemPath: (item) => item.rel,
      readAsync: async (item) => {
        if (item.mode === 'missing') return { status: 'missing' }
        if (item.mode === 'too_large') return { status: 'too_large' }
        return { status: 'block', block: formatFileBlock(item.rel, 'ts', 'export const ok = 1;') }
      }
    })

    assert.strictEqual(partialRes.processedCount, 1)
    assert.strictEqual(partialRes.skippedMissingCount, 1)
    assert.deepStrictEqual(partialRes.skippedMissingPaths, ['src/gone.ts'])
    assert.strictEqual(partialRes.stoppedEarly, true)
    assert.strictEqual(partialRes.skippedLimitCount, 2)
    assert.deepStrictEqual(partialRes.skippedLimitPaths, ['src/huge.sql', 'src/tail.ts'])
    assert.strictEqual(partialRes.blockingPath, 'src/huge.sql')

    // Zero-copied due to first item exceeding limit
    const zeroRes = await processItemsWithBoundedConcurrency(
      [
        { path: '/proj/src/giant.sql', rel: 'src/giant.sql' },
        { path: '/proj/src/next.ts', rel: 'src/next.ts' }
      ],
      {
        maxLength: 10,
        getFirstProcessedPath: (item) => item.path,
        getItemPath: (item) => item.rel,
        readAsync: async () => ({ status: 'too_large' })
      }
    )

    assert.strictEqual(zeroRes.processedCount, 0)
    assert.strictEqual(zeroRes.stoppedEarly, true)
    assert.strictEqual(zeroRes.skippedLimitCount, 2)
    assert.deepStrictEqual(zeroRes.skippedLimitPaths, ['src/giant.sql', 'src/next.ts'])
    assert.strictEqual(zeroRes.blockingPath, 'src/giant.sql')
  })
})
