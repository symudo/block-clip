import assert from 'node:assert'
import * as fs from 'node:fs/promises'
import * as os from 'node:os'
import * as path from 'node:path'
import { describe, it } from 'node:test'
import { ClipStackStore } from '../clipStackStore'
import {
  type FileReadAdapter,
  isLocalFileHeaderBinary,
  LARGE_FILE_HEADER_PROBE_THRESHOLD,
  mapFileReadResultToItemResolution,
  processItemsWithBoundedConcurrency,
  readFileWithBudget
} from '../fileReader'
import { BLOCK_SEPARATOR, formatFileBlock, formatStats } from '../formatter'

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

  it('enforces identical UTF-8 byte boundaries for open and closed CJK/emoji files', async () => {
    // 6 CJK chars (18 UTF-8 bytes) + 2 emojis (8 UTF-8 bytes) + ASCII (6 bytes) = 32 UTF-8 bytes, 16 UTF-16 code units
    const content = '你好世界测试🚀🎉abcdef'
    const utf8Bytes = Buffer.byteLength(content, 'utf8')
    assert.strictEqual(utf8Bytes, 32)
    assert.strictEqual(content.length, 16)

    const diskBytes = Buffer.from(content, 'utf8')
    let closedReadCalls = 0
    let closedProbeCalls = 0

    const openAdapter: FileReadAdapter<MockFile> = {
      isUntitled: () => false,
      isLocalFile: () => true,
      getFsPath: (f) => f.fsPath,
      findOpenDocument: () => ({ text: content, languageId: 'typescript' }),
      statSize: async () => {
        throw new Error('should not stat open doc')
      },
      readFileBytes: async () => {
        throw new Error('should not read open doc')
      }
    }

    const closedAdapter: FileReadAdapter<MockFile> = {
      isUntitled: () => false,
      isLocalFile: () => true,
      getFsPath: (f) => f.fsPath,
      findOpenDocument: () => undefined,
      statSize: async () => diskBytes.byteLength,
      readFileBytes: async () => {
        closedReadCalls++
        return diskBytes
      },
      isHeaderBinary: async () => {
        closedProbeCalls++
        return false
      }
    }

    // Exact UTF-8 byte boundary: both open and closed succeed
    const openAtExact = await readFileWithBudget({ fsPath: '/proj/cjk.ts' }, utf8Bytes, openAdapter)
    const closedAtExact = await readFileWithBudget({ fsPath: '/proj/cjk.ts' }, utf8Bytes, closedAdapter)
    assert.strictEqual(openAtExact.status, 'ok')
    assert.strictEqual(closedAtExact.status, 'ok')
    if (openAtExact.status === 'ok' && closedAtExact.status === 'ok') {
      assert.strictEqual(openAtExact.content, content)
      assert.strictEqual(closedAtExact.content, content)
    }
    assert.strictEqual(closedReadCalls, 1)
    assert.strictEqual(closedProbeCalls, 0)

    // One byte under UTF-8 size (still well above UTF-16 length 16): both return too_large and closed skips full read
    const openUnder = await readFileWithBudget({ fsPath: '/proj/cjk.ts' }, utf8Bytes - 1, openAdapter)
    const closedUnder = await readFileWithBudget({ fsPath: '/proj/cjk.ts' }, utf8Bytes - 1, closedAdapter)
    assert.deepStrictEqual(openUnder, { status: 'too_large' })
    assert.deepStrictEqual(closedUnder, { status: 'too_large' })
    assert.strictEqual(closedReadCalls, 1, 'oversized closed CJK file must not trigger full readFileBytes')
    assert.strictEqual(closedProbeCalls, 1, 'oversized closed CJK file should still run 8KB binary header probe')
  })

  it('tracks UTF-8 byte budget across multi-byte blocks, separators, and clip-stack copies', async () => {
    const cjk1 = 'const msg = "你好世界🚀";'
    const cjk2 = 'const note = "中文测试🎉";'
    const block1 = formatFileBlock('a.ts', 'typescript', cjk1)
    const block2 = formatFileBlock('b.ts', 'typescript', cjk2)
    const block1Bytes = Buffer.byteLength(block1, 'utf8')
    const block2Bytes = Buffer.byteLength(block2, 'utf8')
    const sepBytes = Buffer.byteLength(BLOCK_SEPARATOR, 'utf8')
    const totalBytes = block1Bytes + sepBytes + block2Bytes

    assert.ok(totalBytes > block1.length + BLOCK_SEPARATOR.length + block2.length)

    // 1) processItemsWithBoundedConcurrency stops before exceeding UTF-8 byte budget
    const items = [
      { path: '/proj/a.ts', block: block1 },
      { path: '/proj/b.ts', block: block2 }
    ]
    const truncated = await processItemsWithBoundedConcurrency(items, {
      maxLength: totalBytes - 1,
      getFirstProcessedPath: (item) => item.path,
      readAsync: async (item) => ({ status: 'block', block: item.block })
    })
    assert.strictEqual(truncated.processedCount, 1)
    assert.strictEqual(truncated.stoppedEarly, true)
    assert.ok(Buffer.byteLength(truncated.content, 'utf8') <= totalBytes - 1)
    assert.strictEqual(Buffer.byteLength(truncated.content, 'utf8'), block1Bytes)

    const exactFit = await processItemsWithBoundedConcurrency(items, {
      maxLength: totalBytes,
      getFirstProcessedPath: (item) => item.path,
      readAsync: async (item) => ({ status: 'block', block: item.block })
    })
    assert.strictEqual(exactFit.processedCount, 2)
    assert.strictEqual(exactFit.stoppedEarly, false)
    assert.strictEqual(Buffer.byteLength(exactFit.content, 'utf8'), totalBytes)
    assert.ok(formatStats(exactFit.content).startsWith(`${totalBytes} B,`))

    // 2) ClipStackStore.formatAll enforces UTF-8 byte budget across snippets and whole files
    const store = new ClipStackStore()
    store.addItems([
      {
        id: '1',
        fsPath: '/proj/a.ts',
        relativePath: 'a.ts',
        language: 'typescript',
        isSnippet: true,
        snippetContent: cjk1,
        previewText: cjk1,
        addedAt: 1
      },
      {
        id: '2',
        fsPath: '/proj/b.ts',
        relativePath: 'b.ts',
        language: 'typescript',
        isSnippet: false,
        previewText: 'b.ts',
        addedAt: 2
      }
    ])

    const stackTruncated = await store.formatAll(async () => ({ status: 'ok', content: cjk2 }), totalBytes - 1)
    assert.strictEqual(stackTruncated.processedCount, 1)
    assert.strictEqual(stackTruncated.stoppedEarly, true)
    assert.ok(Buffer.byteLength(stackTruncated.content, 'utf8') <= totalBytes - 1)

    const stackExact = await store.formatAll(async () => ({ status: 'ok', content: cjk2 }), totalBytes)
    assert.strictEqual(stackExact.processedCount, 2)
    assert.strictEqual(stackExact.stoppedEarly, false)
    assert.strictEqual(Buffer.byteLength(stackExact.content, 'utf8'), totalBytes)
  })

  it('maps all SharedFileReadResult statuses to ItemResolution via mapFileReadResultToItemResolution', () => {
    let formatCalls = 0
    const formatText = (content: string, languageId?: string) => {
      formatCalls++
      return formatFileBlock('src/demo.ts', languageId ?? 'plaintext', content)
    }

    assert.deepStrictEqual(mapFileReadResultToItemResolution({ status: 'missing' }, 'src/demo.ts', formatText), {
      status: 'missing'
    })
    assert.deepStrictEqual(mapFileReadResultToItemResolution({ status: 'too_large' }, 'src/demo.ts', formatText), {
      status: 'too_large'
    })
    assert.deepStrictEqual(mapFileReadResultToItemResolution({ status: 'binary' }, 'assets/logo.png', formatText), {
      status: 'block',
      block: 'File: assets/logo.png\n'
    })
    assert.strictEqual(formatCalls, 0)

    const okWithLang = mapFileReadResultToItemResolution(
      { status: 'ok', content: 'export const x = 1;', languageId: 'typescript' },
      'src/demo.ts',
      formatText
    )
    assert.deepStrictEqual(okWithLang, {
      status: 'block',
      block: formatFileBlock('src/demo.ts', 'typescript', 'export const x = 1;')
    })

    const okWithoutLang = mapFileReadResultToItemResolution(
      { status: 'ok', content: 'plain text' },
      'src/demo.ts',
      formatText
    )
    assert.deepStrictEqual(okWithoutLang, {
      status: 'block',
      block: formatFileBlock('src/demo.ts', 'plaintext', 'plain text')
    })
    assert.strictEqual(formatCalls, 2)
  })

  it('handles resolveSync hits, resolveSync misses falling back to async, and post-await cancellation', async () => {
    const items = [
      { id: 'sync-hit', sync: true, syncHit: true },
      { id: 'sync-miss-window', sync: false, syncHit: false },
      { id: 'sync-miss-direct', sync: true, syncHit: false }
    ]

    const asyncReadIds: string[] = []
    const res = await processItemsWithBoundedConcurrency(items, {
      maxLength: 10_000,
      concurrency: 2,
      getFirstProcessedPath: (item) => `/proj/${item.id}.ts`,
      canResolveSync: (item) => item.sync,
      resolveSync: (item) =>
        item.syncHit
          ? { status: 'block', block: formatFileBlock(`${item.id}.ts`, 'ts', `// sync ${item.id}`) }
          : undefined,
      readAsync: async (item) => {
        asyncReadIds.push(item.id)
        await new Promise((resolve) => setTimeout(resolve, 2))
        return { status: 'block', block: formatFileBlock(`${item.id}.ts`, 'ts', `// async ${item.id}`) }
      }
    })

    assert.strictEqual(res.cancelled, false)
    assert.strictEqual(res.processedCount, 3)
    assert.deepStrictEqual(asyncReadIds, ['sync-miss-window', 'sync-miss-direct'])
    assert.ok(res.content.includes('// sync sync-hit'))
    assert.ok(res.content.includes('// async sync-miss-window'))
    assert.ok(res.content.includes('// async sync-miss-direct'))

    let cancelled = false
    const cancelledRes = await processItemsWithBoundedConcurrency(items, {
      maxLength: 10_000,
      concurrency: 2,
      isCancelled: () => cancelled,
      getFirstProcessedPath: (item) => `/proj/${item.id}.ts`,
      canResolveSync: () => true,
      resolveSync: () => undefined,
      readAsync: async (item) => {
        await new Promise((resolve) => setTimeout(resolve, 2))
        cancelled = true
        return { status: 'block', block: formatFileBlock(`${item.id}.ts`, 'ts', `// async ${item.id}`) }
      }
    })

    assert.strictEqual(cancelledRes.cancelled, true)
    assert.strictEqual(cancelledRes.processedCount, 0)
    assert.strictEqual(cancelledRes.content, '')
  })
})
