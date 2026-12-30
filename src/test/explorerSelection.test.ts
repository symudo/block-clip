import assert from 'node:assert'
import { describe, it } from 'node:test'
import { createExplorerSelectionResolver } from '../explorerSelection'

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

describe('createExplorerSelectionResolver', () => {
  it('serializes overlapping calls with staggered delays and preserves original clipboard text', async () => {
    let clipboard = 'USER_IMPORTANT_CLIPBOARD_TEXT'
    let copyCount = 0
    const events: string[] = []

    const resolver = createExplorerSelectionResolver({
      readClipboard: async () => {
        const snapshot = clipboard
        events.push(`read:${snapshot}`)
        await delay(10)
        return snapshot
      },
      writeClipboard: async (value: string) => {
        events.push(`write:${value}`)
        await delay(10)
        clipboard = value
      },
      copyFilePath: async () => {
        copyCount += 1
        const currentCall = copyCount
        events.push(`copy:${currentCall}`)
        await delay(currentCall === 1 ? 25 : 5)
        clipboard = `/workspace/src/file-${currentCall}.ts\n/workspace/src/shared.ts`
      }
    })

    const firstPromise = resolver()
    await delay(5)
    const secondPromise = resolver()

    const [firstPaths, secondPaths] = await Promise.all([firstPromise, secondPromise])

    assert.deepStrictEqual(firstPaths, ['/workspace/src/file-1.ts', '/workspace/src/shared.ts'])
    assert.deepStrictEqual(secondPaths, ['/workspace/src/file-2.ts', '/workspace/src/shared.ts'])
    assert.strictEqual(clipboard, 'USER_IMPORTANT_CLIPBOARD_TEXT')
    assert.deepStrictEqual(events, [
      'read:USER_IMPORTANT_CLIPBOARD_TEXT',
      'write:',
      'copy:1',
      'read:/workspace/src/file-1.ts\n/workspace/src/shared.ts',
      'write:USER_IMPORTANT_CLIPBOARD_TEXT',
      'read:USER_IMPORTANT_CLIPBOARD_TEXT',
      'write:',
      'copy:2',
      'read:/workspace/src/file-2.ts\n/workspace/src/shared.ts',
      'write:USER_IMPORTANT_CLIPBOARD_TEXT'
    ])
  })

  it('skips restore when initial clipboard read fails while still resolving paths and releasing lock', async () => {
    let clipboard = 'INITIAL_TEXT'
    let readCount = 0
    const writeHistory: string[] = []

    const resolver = createExplorerSelectionResolver({
      readClipboard: async () => {
        readCount += 1
        if (readCount === 1) {
          throw new Error('initial read failed')
        }
        return clipboard
      },
      writeClipboard: async (value: string) => {
        writeHistory.push(value)
        clipboard = value
      },
      copyFilePath: async () => {
        clipboard = '/workspace/src/a.ts'
      }
    })

    const firstResult = await resolver()
    assert.deepStrictEqual(firstResult, ['/workspace/src/a.ts'])
    // Only the clear write ('') should have happened on the first call; restore was skipped.
    assert.deepStrictEqual(writeHistory, [''])
    assert.strictEqual(clipboard, '/workspace/src/a.ts')

    // Subsequent call must not deadlock and should restore normally.
    clipboard = 'NEXT_USER_TEXT'
    const secondResult = await resolver()
    assert.deepStrictEqual(secondResult, ['/workspace/src/a.ts'])
    assert.strictEqual(clipboard, 'NEXT_USER_TEXT')
  })

  it('restores clipboard and recovers queue when clearing clipboard rejects', async () => {
    let clipboard = 'KEEP_ME'
    let failNextClear = true

    const resolver = createExplorerSelectionResolver({
      readClipboard: async () => clipboard,
      writeClipboard: async (value: string) => {
        if (value === '' && failNextClear) {
          failNextClear = false
          throw new Error('clear failed')
        }
        clipboard = value
      },
      copyFilePath: async () => {
        clipboard = '/workspace/src/recovered.ts'
      }
    })

    const [failedResult, nextResult] = await Promise.all([resolver(), resolver()])

    assert.deepStrictEqual(failedResult, [])
    assert.deepStrictEqual(nextResult, ['/workspace/src/recovered.ts'])
    assert.strictEqual(clipboard, 'KEEP_ME')
  })

  it('restores clipboard and recovers queue when copyFilePath rejects', async () => {
    let clipboard = 'KEEP_ME_COPY_FAIL'
    let copyAttempts = 0

    const resolver = createExplorerSelectionResolver({
      readClipboard: async () => clipboard,
      writeClipboard: async (value: string) => {
        clipboard = value
      },
      copyFilePath: async () => {
        copyAttempts += 1
        await delay(10)
        if (copyAttempts === 1) {
          throw new Error('copyFilePath failed')
        }
        clipboard = '/workspace/src/after-copy-error.ts'
      }
    })

    const [failedResult, nextResult] = await Promise.all([resolver(), resolver()])

    assert.deepStrictEqual(failedResult, [])
    assert.deepStrictEqual(nextResult, ['/workspace/src/after-copy-error.ts'])
    assert.strictEqual(clipboard, 'KEEP_ME_COPY_FAIL')
  })

  it('restores clipboard and recovers queue when reading copied paths rejects', async () => {
    let clipboard = 'KEEP_ME_SECOND_READ_FAIL'
    let readAttempts = 0

    const resolver = createExplorerSelectionResolver({
      readClipboard: async () => {
        readAttempts += 1
        if (readAttempts === 2) {
          throw new Error('second read failed')
        }
        return clipboard
      },
      writeClipboard: async (value: string) => {
        clipboard = value
      },
      copyFilePath: async () => {
        clipboard = '/workspace/src/after-read-error.ts'
      }
    })

    const [failedResult, nextResult] = await Promise.all([resolver(), resolver()])

    assert.deepStrictEqual(failedResult, [])
    assert.deepStrictEqual(nextResult, ['/workspace/src/after-read-error.ts'])
    assert.strictEqual(clipboard, 'KEEP_ME_SECOND_READ_FAIL')
  })

  it('returns resolved paths and recovers queue when clipboard restore rejects', async () => {
    let clipboard = 'RESTORE_FAIL_TEXT'
    let failRestore = true

    const resolver = createExplorerSelectionResolver({
      readClipboard: async () => clipboard,
      writeClipboard: async (value: string) => {
        if (value === 'RESTORE_FAIL_TEXT' && failRestore) {
          failRestore = false
          throw new Error('restore failed')
        }
        clipboard = value
      },
      copyFilePath: async () => {
        clipboard = '/workspace/src/ok.ts'
      }
    })

    const firstResult = await resolver()
    assert.deepStrictEqual(firstResult, ['/workspace/src/ok.ts'])

    clipboard = 'SUBSEQUENT_TEXT'
    const secondResult = await resolver()
    assert.deepStrictEqual(secondResult, ['/workspace/src/ok.ts'])
    assert.strictEqual(clipboard, 'SUBSEQUENT_TEXT')
  })
})
