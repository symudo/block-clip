import assert from 'node:assert'
import { describe, it } from 'node:test'
import { collectMixedTargets, deduplicateByPath, type ResolvedTarget } from '../targetCollector'

describe('targetCollector', () => {
  it('deduplicates paths in order while respecting case sensitivity mode', () => {
    const winDeduped = deduplicateByPath(
      ['D:\\Repo\\Src\\A.ts', 'd:/repo/src/a.ts', 'D:\\Repo\\Src\\B.ts', 'd:\\repo\\src\\b.ts'],
      (p) => p,
      true
    )
    assert.deepStrictEqual(winDeduped, ['D:\\Repo\\Src\\A.ts', 'D:\\Repo\\Src\\B.ts'])

    const posixDeduped = deduplicateByPath(['/repo/A.ts', '/repo/a.ts', '/repo/A.ts'], (p) => p, false)
    assert.deepStrictEqual(posixDeduped, ['/repo/A.ts', '/repo/a.ts'])
  })

  it('collects multiple folders and mixed files+folders without duplicating overlapping files', async () => {
    const tree: Record<string, string[]> = {
      '/repo/src': ['/repo/src/a.ts', '/repo/src/b.ts', '/repo/src/sub/c.ts'],
      '/repo/docs': ['/repo/docs/readme.md']
    }

    // 场景 1: 文件夹在前、其内部文件在后 + 另一个独立文件夹与文件
    const targetsDirFirst: ResolvedTarget<string>[] = [
      { item: '/repo/src', kind: 'directory' },
      { item: '/repo/src/b.ts', kind: 'file' },
      { item: '/repo/docs', kind: 'directory' },
      { item: '/repo/root.ts', kind: 'file' }
    ]
    const res1 = await collectMixedTargets(targetsDirFirst, {
      getPath: (p) => p,
      collectDirectory: async (dir) => tree[dir] ?? [],
      isCaseInsensitive: false
    })
    assert.strictEqual(res1.cancelled, false)
    assert.deepStrictEqual(res1.files, [
      '/repo/src/a.ts',
      '/repo/src/b.ts',
      '/repo/src/sub/c.ts',
      '/repo/docs/readme.md',
      '/repo/root.ts'
    ])

    // 场景 2: 内部文件在前、父文件夹在后，保留首次出现顺序
    const targetsFileFirst: ResolvedTarget<string>[] = [
      { item: '/repo/src/b.ts', kind: 'file' },
      { item: '/repo/src', kind: 'directory' }
    ]
    const res2 = await collectMixedTargets(targetsFileFirst, {
      getPath: (p) => p,
      collectDirectory: async (dir) => tree[dir] ?? [],
      isCaseInsensitive: false
    })
    assert.strictEqual(res2.cancelled, false)
    assert.deepStrictEqual(res2.files, ['/repo/src/b.ts', '/repo/src/a.ts', '/repo/src/sub/c.ts'])
  })

  it('deduplicates overlapping parent and child folders and reports unique counts only', async () => {
    const tree: Record<string, string[]> = {
      'D:\\Repo\\src': ['D:\\Repo\\src\\index.ts', 'D:\\Repo\\src\\sub\\util.ts'],
      'd:/repo/src/sub': ['d:/repo/src/sub/util.ts', 'd:/repo/src/sub/extra.ts']
    }

    const counts: number[] = []
    const res = await collectMixedTargets(
      [
        { item: 'D:\\Repo\\src', kind: 'directory' },
        { item: 'd:/repo/src/sub', kind: 'directory' },
        { item: 'D:\\Repo\\missing.ts', kind: 'unknown' }
      ],
      {
        getPath: (p) => p,
        collectDirectory: async (dir, onDiscoverFile) => {
          const items = tree[dir] ?? []
          for (const item of items) {
            onDiscoverFile?.(item)
          }
          return items
        },
        onFileFound: (count) => counts.push(count),
        isCaseInsensitive: true
      }
    )

    assert.strictEqual(res.cancelled, false)
    assert.deepStrictEqual(res.files, [
      'D:\\Repo\\src\\index.ts',
      'D:\\Repo\\src\\sub\\util.ts',
      'd:/repo/src/sub/extra.ts'
    ])
    // 重叠的 util.ts 与 unknown 条目均不应重复递增计数
    assert.deepStrictEqual(counts, [1, 2, 3])
  })

  it('preserves explicitly selected sensitive/ignored single files while folder scan stays filtered', async () => {
    const res = await collectMixedTargets(
      [
        { item: '/repo/.env', kind: 'file' },
        { item: '/repo/src', kind: 'directory' }
      ],
      {
        getPath: (p) => p,
        // 目录扫描已由上层过滤掉敏感文件（如 /repo/src/.env）
        collectDirectory: async () => ['/repo/src/app.ts'],
        isCaseInsensitive: false
      }
    )

    assert.strictEqual(res.cancelled, false)
    assert.deepStrictEqual(res.files, ['/repo/.env', '/repo/src/app.ts'])
  })

  it('stops immediately and returns empty files when cancelled before or during directory scan', async () => {
    let cancelled = false
    let secondDirCalled = false

    const res = await collectMixedTargets(
      [
        { item: '/repo/a.ts', kind: 'file' },
        { item: '/repo/dir1', kind: 'directory' },
        { item: '/repo/dir2', kind: 'directory' }
      ],
      {
        getPath: (p) => p,
        collectDirectory: async (dir, onDiscoverFile) => {
          if (dir === '/repo/dir1') {
            onDiscoverFile?.('/repo/dir1/x.ts')
            cancelled = true
            return ['/repo/dir1/x.ts']
          }
          secondDirCalled = true
          return ['/repo/dir2/y.ts']
        },
        isCancelled: () => cancelled,
        isCaseInsensitive: false
      }
    )

    assert.strictEqual(res.cancelled, true)
    assert.deepStrictEqual(res.files, [])
    assert.strictEqual(secondDirCalled, false)
  })

  it('overlaps directory scans within concurrency bound while committing files and counts in original target order', async () => {
    const delays: Record<string, number> = {
      '/repo/dir1': 45,
      '/repo/dir2': 15,
      '/repo/dir3': 5,
      '/repo/dir4': 20
    }
    const tree: Record<string, string[]> = {
      '/repo/dir1': ['/repo/dir1/a.ts', '/repo/shared.ts'],
      '/repo/dir2': ['/repo/shared.ts', '/repo/dir2/b.ts'],
      '/repo/dir3': ['/repo/dir3/c.ts'],
      '/repo/dir4': ['/repo/dir4/d.ts']
    }

    let inFlight = 0
    let maxInFlight = 0
    const counts: number[] = []

    const res = await collectMixedTargets(
      [
        { item: '/repo/first.ts', kind: 'file' },
        { item: '/repo/dir1', kind: 'directory' },
        { item: '/repo/mid.ts', kind: 'file' },
        { item: '/repo/dir2', kind: 'directory' },
        { item: '/repo/dir3', kind: 'directory' },
        { item: '/repo/dir4', kind: 'directory' }
      ],
      {
        getPath: (p) => p,
        concurrency: 2,
        collectDirectory: async (dir, onDiscoverFile) => {
          inFlight++
          maxInFlight = Math.max(maxInFlight, inFlight)
          await new Promise((resolve) => setTimeout(resolve, delays[dir] ?? 5))
          const items = tree[dir] ?? []
          for (const item of items) {
            onDiscoverFile?.(item)
          }
          inFlight--
          return items
        },
        onFileFound: (count) => counts.push(count),
        isCaseInsensitive: false
      }
    )

    assert.strictEqual(res.cancelled, false)
    assert.strictEqual(maxInFlight, 2, 'must overlap directory scans up to concurrency=2')
    assert.deepStrictEqual(res.files, [
      '/repo/first.ts',
      '/repo/dir1/a.ts',
      '/repo/shared.ts',
      '/repo/mid.ts',
      '/repo/dir2/b.ts',
      '/repo/dir3/c.ts',
      '/repo/dir4/d.ts'
    ])
    assert.deepStrictEqual(counts, [1, 2, 3, 4, 5, 6, 7])
  })

  it('halts scheduling new directory targets when cancelled during concurrent collection', async () => {
    let cancelled = false
    const started: string[] = []

    const res = await collectMixedTargets(
      [
        { item: '/repo/dir1', kind: 'directory' },
        { item: '/repo/dir2', kind: 'directory' },
        { item: '/repo/dir3', kind: 'directory' },
        { item: '/repo/dir4', kind: 'directory' }
      ],
      {
        getPath: (p) => p,
        concurrency: 2,
        collectDirectory: async (dir) => {
          started.push(dir)
          if (dir === '/repo/dir1') {
            await new Promise((resolve) => setTimeout(resolve, 10))
            cancelled = true
            return ['/repo/dir1/a.ts']
          }
          await new Promise((resolve) => setTimeout(resolve, 25))
          return [`${dir}/file.ts`]
        },
        isCancelled: () => cancelled,
        isCaseInsensitive: false
      }
    )

    assert.strictEqual(res.cancelled, true)
    assert.deepStrictEqual(res.files, [])
    assert.deepStrictEqual(started, ['/repo/dir1', '/repo/dir2'])
  })
})
