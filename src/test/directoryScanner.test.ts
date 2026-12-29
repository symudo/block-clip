import assert from 'node:assert'
import * as path from 'node:path'
import { describe, it } from 'node:test'
import ignore from 'ignore'
import {
  createConcurrencyLimiter,
  type DirectoryEntry,
  type DirectoryScannerFs,
  loadAncestorIgnoreScopes,
  scanDirectoryTree
} from '../directoryScanner'
import type { ScopedIgnore } from '../ignoreUtils'

const delay = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

interface MockTreeNode {
  entries: DirectoryEntry[]
  gitignore?: string
  realpath?: string
  delayMs?: number
}

function createMockFs(
  tree: Record<string, MockTreeNode>,
  options: {
    onReadDir?: (dir: string) => void
    onLoadIgnore?: (dir: string) => void
    trackConcurrency?: (active: number) => void
  } = {}
): {
  fs: DirectoryScannerFs<string>
  ignoreReadDirs: string[]
  missingIgnoreProbes: string[]
  readDirs: string[]
} {
  const ignoreReadDirs: string[] = []
  const missingIgnoreProbes: string[] = []
  const readDirs: string[] = []
  let activeOps = 0

  const withActive = async <T>(fn: () => Promise<T>): Promise<T> => {
    activeOps++
    options.trackConcurrency?.(activeOps)
    try {
      return await fn()
    } finally {
      activeOps--
    }
  }

  const fs: DirectoryScannerFs<string> = {
    getFsPath: (uri) => uri,
    joinPath: (dir, name) => path.posix.join(dir, name),
    realpath: async (dir) =>
      withActive(async () => {
        const node = tree[dir]
        if (node?.delayMs) {
          await delay(node.delayMs)
        }
        return node?.realpath ?? dir
      }),
    readDirectory: async (dir) =>
      withActive(async () => {
        readDirs.push(dir)
        options.onReadDir?.(dir)
        const node = tree[dir]
        if (!node) {
          throw new Error(`ENOENT: ${dir}`)
        }
        if (node.delayMs) {
          await delay(node.delayMs)
        }
        return node.entries
      }),
    loadIgnoreScope: async (dir) =>
      withActive(async () => {
        ignoreReadDirs.push(dir)
        options.onLoadIgnore?.(dir)
        const node = tree[dir]
        if (!node || node.gitignore === undefined) {
          missingIgnoreProbes.push(dir)
          return null
        }
        return {
          baseDir: dir,
          ig: ignore().add(node.gitignore)
        }
      })
  }

  return { fs, ignoreReadDirs, missingIgnoreProbes, readDirs }
}

describe('directoryScanner', () => {
  it('only loads .gitignore for directories containing a .gitignore file entry (0 ENOENT probes across 200 dirs)', async () => {
    const tree: Record<string, MockTreeNode> = {}
    const gitignoreDirs = new Set(['/repo', '/repo/pkg-003', '/repo/pkg-017/sub-002'])
    const rootEntries: DirectoryEntry[] = [{ name: '.gitignore', isDirectory: false, isFile: true }]

    let totalDirs = 1 // /repo
    // 20 top-level packages x 10 subdirs (total 200+ dirs, cap at exact 200)
    for (let p = 0; p < 20 && totalDirs < 200; p++) {
      const pkgName = `pkg-${String(p).padStart(3, '0')}`
      const pkgPath = `/repo/${pkgName}`
      rootEntries.push({ name: pkgName, isDirectory: true, isFile: false })
      totalDirs++

      const pkgEntries: DirectoryEntry[] = []
      if (gitignoreDirs.has(pkgPath)) {
        pkgEntries.push({ name: '.gitignore', isDirectory: false, isFile: true })
      }
      pkgEntries.push({ name: 'index.ts', isDirectory: false, isFile: true })

      for (let s = 0; s < 9 && totalDirs < 200; s++) {
        const subName = `sub-${String(s).padStart(3, '0')}`
        const subPath = `${pkgPath}/${subName}`
        pkgEntries.push({ name: subName, isDirectory: true, isFile: false })
        totalDirs++

        const subEntries: DirectoryEntry[] = []
        if (gitignoreDirs.has(subPath)) {
          subEntries.push({ name: '.gitignore', isDirectory: false, isFile: true })
        }
        subEntries.push({ name: 'file.ts', isDirectory: false, isFile: true })
        subEntries.push({ name: 'debug.log', isDirectory: false, isFile: true })
        tree[subPath] = {
          entries: subEntries,
          gitignore: gitignoreDirs.has(subPath) ? '!debug.log\n' : undefined
        }
      }

      tree[pkgPath] = {
        entries: pkgEntries,
        gitignore: gitignoreDirs.has(pkgPath) ? '*.log\n' : undefined
      }
    }

    tree['/repo'] = {
      entries: rootEntries,
      gitignore: '*.log\n'
    }

    assert.strictEqual(totalDirs, 200)

    const { fs, ignoreReadDirs, missingIgnoreProbes } = createMockFs(tree)
    const files = await scanDirectoryTree({
      rootDir: '/repo',
      initialScopes: [],
      fs,
      concurrency: 8
    })

    assert.strictEqual(missingIgnoreProbes.length, 0)
    assert.strictEqual(ignoreReadDirs.length, 3)
    assert.deepStrictEqual([...ignoreReadDirs].sort(), [...gitignoreDirs].sort())
    // /repo/pkg-017/sub-002/debug.log is unignored by its nested .gitignore
    assert.ok(files.includes('/repo/pkg-017/sub-002/debug.log'))
    assert.ok(!files.includes('/repo/pkg-003/sub-000/debug.log'))
  })

  it('preserves deterministic entry order under inverted async latencies', async () => {
    const tree: Record<string, MockTreeNode> = {
      '/repo': {
        entries: [
          { name: 'slow-a', isDirectory: true, isFile: false },
          { name: 'root.ts', isDirectory: false, isFile: true },
          { name: 'fast-b', isDirectory: true, isFile: false },
          { name: 'mid-c', isDirectory: true, isFile: false }
        ]
      },
      '/repo/slow-a': {
        delayMs: 30,
        entries: [
          { name: 'a1.ts', isDirectory: false, isFile: true },
          { name: 'nested', isDirectory: true, isFile: false },
          { name: 'a2.ts', isDirectory: false, isFile: true }
        ]
      },
      '/repo/slow-a/nested': {
        delayMs: 10,
        entries: [{ name: 'deep.ts', isDirectory: false, isFile: true }]
      },
      '/repo/fast-b': {
        delayMs: 1,
        entries: [{ name: 'b1.ts', isDirectory: false, isFile: true }]
      },
      '/repo/mid-c': {
        delayMs: 12,
        entries: [{ name: 'c1.ts', isDirectory: false, isFile: true }]
      }
    }

    const { fs } = createMockFs(tree)
    const files = await scanDirectoryTree({
      rootDir: '/repo',
      initialScopes: [],
      fs,
      concurrency: 8
    })

    assert.deepStrictEqual(files, [
      '/repo/slow-a/a1.ts',
      '/repo/slow-a/nested/deep.ts',
      '/repo/slow-a/a2.ts',
      '/repo/root.ts',
      '/repo/fast-b/b1.ts',
      '/repo/mid-c/c1.ts'
    ])
  })

  it('applies nested .gitignore negation rules and filters sensitive files', async () => {
    const rootScope: ScopedIgnore = {
      baseDir: '/repo',
      ig: ignore().add(['*.log', 'generated/'])
    }
    const tree: Record<string, MockTreeNode> = {
      '/repo': {
        entries: [
          { name: 'debug.log', isDirectory: false, isFile: true },
          { name: '.env', isDirectory: false, isFile: true },
          { name: '.env.example', isDirectory: false, isFile: true },
          { name: 'generated', isDirectory: true, isFile: false },
          { name: 'config', isDirectory: true, isFile: false }
        ]
      },
      '/repo/generated': {
        entries: [{ name: 'out.js', isDirectory: false, isFile: true }]
      },
      '/repo/config': {
        entries: [
          { name: '.gitignore', isDirectory: false, isFile: true },
          { name: 'debug.log', isDirectory: false, isFile: true },
          { name: 'important.log', isDirectory: false, isFile: true },
          { name: '.env.local', isDirectory: false, isFile: true }
        ],
        gitignore: '!important.log\n'
      }
    }

    const { fs, ignoreReadDirs, readDirs } = createMockFs(tree)
    const files = await scanDirectoryTree({
      rootDir: '/repo',
      initialScopes: [rootScope],
      fs
    })

    assert.deepStrictEqual(files, ['/repo/.env.example', '/repo/config/.gitignore', '/repo/config/important.log'])
    // /repo already had a scope in initialScopes, and /repo/generated was ignored so never entered
    assert.deepStrictEqual(ignoreReadDirs, ['/repo/config'])
    assert.ok(!readDirs.includes('/repo/generated'))
  })

  it('terminates on symlink cycles and avoids duplicate traversal of shared real directories', async () => {
    const tree: Record<string, MockTreeNode> = {
      '/repo': {
        realpath: '/real/repo',
        entries: [
          { name: 'a', isDirectory: true, isFile: false },
          { name: 'link-to-a', isDirectory: true, isFile: false }
        ]
      },
      '/repo/a': {
        realpath: '/real/repo/a',
        entries: [
          { name: 'file.ts', isDirectory: false, isFile: true },
          { name: 'loop-to-root', isDirectory: true, isFile: false }
        ]
      },
      '/repo/a/loop-to-root': {
        realpath: '/real/repo',
        entries: [{ name: 'should-not-recurse.ts', isDirectory: false, isFile: true }]
      },
      '/repo/link-to-a': {
        realpath: '/real/repo/a',
        entries: [{ name: 'file.ts', isDirectory: false, isFile: true }]
      }
    }

    const { fs } = createMockFs(tree)
    const files = await scanDirectoryTree({
      rootDir: '/repo',
      initialScopes: [],
      fs,
      concurrency: 4
    })

    assert.strictEqual(files.length, 1)
    assert.ok(files[0].endsWith('/file.ts'))
  })

  it('enforces bounded concurrency cap and does not deadlock on trees deeper than the concurrency limit', async () => {
    const tree: Record<string, MockTreeNode> = {}
    let current = '/repo'
    // Depth 12 with concurrency 3 proves no recursive deadlock
    for (let depth = 0; depth < 12; depth++) {
      const next = `${current}/d${depth}`
      tree[current] = {
        delayMs: 3,
        entries: [
          { name: `d${depth}`, isDirectory: true, isFile: false },
          { name: `f${depth}.ts`, isDirectory: false, isFile: true }
        ]
      }
      current = next
    }
    tree[current] = {
      delayMs: 3,
      entries: [{ name: 'leaf.ts', isDirectory: false, isFile: true }]
    }

    // Also add wide siblings at root to test cap
    for (let w = 0; w < 10; w++) {
      const sibling = `/repo/w${w}`
      tree['/repo'].entries.push({ name: `w${w}`, isDirectory: true, isFile: false })
      tree[sibling] = {
        delayMs: 5,
        entries: [{ name: `w${w}.ts`, isDirectory: false, isFile: true }]
      }
    }

    let peakConcurrency = 0
    const { fs } = createMockFs(tree, {
      trackConcurrency: (active) => {
        if (active > peakConcurrency) {
          peakConcurrency = active
        }
      }
    })

    const files = await scanDirectoryTree({
      rootDir: '/repo',
      initialScopes: [],
      fs,
      concurrency: 3
    })

    assert.ok(peakConcurrency <= 3, `expected peak concurrency <= 3, got ${peakConcurrency}`)
    assert.ok(peakConcurrency >= 2, `expected concurrent execution, got peak ${peakConcurrency}`)
    assert.strictEqual(files.length, 12 + 1 + 10)
    assert.strictEqual(files[0], '/repo/d0/d1/d2/d3/d4/d5/d6/d7/d8/d9/d10/d11/leaf.ts')
  })

  it('stops scheduling further directory reads and returns empty when cancelled', async () => {
    let cancelled = false
    const tree: Record<string, MockTreeNode> = {
      '/repo': {
        entries: [
          { name: 'd1', isDirectory: true, isFile: false },
          { name: 'd2', isDirectory: true, isFile: false },
          { name: 'd3', isDirectory: true, isFile: false }
        ]
      },
      '/repo/d1': {
        entries: [{ name: 'nested', isDirectory: true, isFile: false }]
      },
      '/repo/d1/nested': {
        entries: [{ name: 'never.ts', isDirectory: false, isFile: true }]
      },
      '/repo/d2': {
        entries: [{ name: 'b.ts', isDirectory: false, isFile: true }]
      },
      '/repo/d3': {
        entries: [{ name: 'c.ts', isDirectory: false, isFile: true }]
      }
    }

    const { fs, readDirs } = createMockFs(tree, {
      onReadDir: (dir) => {
        if (dir === '/repo/d1') {
          cancelled = true
        }
      }
    })

    const files = await scanDirectoryTree({
      rootDir: '/repo',
      initialScopes: [],
      fs,
      concurrency: 1,
      isCancelled: () => cancelled
    })

    assert.deepStrictEqual(files, [])
    assert.ok(!readDirs.includes('/repo/d1/nested'))
    assert.ok(!readDirs.includes('/repo/d2'))
    assert.ok(!readDirs.includes('/repo/d3'))
  })

  it('loads strict ancestor ignore scopes concurrently while preserving outer-to-inner order', async () => {
    const latencies: Record<string, number> = {
      '/repo/a': 25,
      '/repo/a/b': 5,
      '/repo/a/b/c': 15
    }
    const rules: Record<string, string | null> = {
      '/repo/a': '*.log\n',
      '/repo/a/b': null,
      '/repo/a/b/c': '!keep.log\n'
    }

    const scopes = await loadAncestorIgnoreScopes(
      ['/repo/a', '/repo/a/b', '/repo/a/b/c'],
      async (dir) => {
        await delay(latencies[dir] ?? 0)
        const content = rules[dir]
        if (!content) {
          return null
        }
        return { baseDir: dir, ig: ignore().add(content) }
      },
      { limiter: createConcurrencyLimiter(4) }
    )

    assert.ok(scopes !== null)
    assert.deepStrictEqual(
      scopes.map((s) => s.baseDir),
      ['/repo/a', '/repo/a/b/c']
    )
  })
})
