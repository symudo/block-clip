import assert from 'node:assert'
import * as path from 'node:path'
import { describe, it } from 'node:test'
import ignore from 'ignore'
import {
  collectFolderFiles,
  createConcurrencyLimiter,
  createScopeCache,
  type DirectoryEntry,
  type DirectoryTraversalAdapter
} from '../folderCollector'
import type { ScopedIgnore } from '../ignoreUtils'
import { collectMixedTargets, type ResolvedTarget } from '../targetCollector'

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

function makeIgnoreScope(baseDir: string, rules: string[]): ScopedIgnore {
  const ig = ignore()
  ig.add(rules)
  return { baseDir, ig }
}

describe('folderCollector', () => {
  it('traverses subdirectories in parallel within bounded concurrency while preserving deterministic order', async () => {
    const entriesByDir: Record<string, DirectoryEntry[]> = {
      '/repo/src': [
        { name: 'a', isDirectory: true, isFile: false, isSymbolicLink: false },
        { name: 'b', isDirectory: true, isFile: false, isSymbolicLink: false },
        { name: 'c', isDirectory: true, isFile: false, isSymbolicLink: false },
        { name: 'd', isDirectory: true, isFile: false, isSymbolicLink: false },
        { name: 'e', isDirectory: true, isFile: false, isSymbolicLink: false },
        { name: 'root.ts', isDirectory: false, isFile: true, isSymbolicLink: false }
      ],
      '/repo/src/a': [{ name: 'a1.ts', isDirectory: false, isFile: true, isSymbolicLink: false }],
      '/repo/src/b': [{ name: 'b1.ts', isDirectory: false, isFile: true, isSymbolicLink: false }],
      '/repo/src/c': [{ name: 'c1.ts', isDirectory: false, isFile: true, isSymbolicLink: false }],
      '/repo/src/d': [{ name: 'd1.ts', isDirectory: false, isFile: true, isSymbolicLink: false }],
      '/repo/src/e': [{ name: 'e1.ts', isDirectory: false, isFile: true, isSymbolicLink: false }]
    }

    // Deliberately make earlier directories slower than later ones to verify output order stays deterministic
    const delayByDir: Record<string, number> = {
      '/repo/src': 2,
      '/repo/src/a': 35,
      '/repo/src/b': 25,
      '/repo/src/c': 15,
      '/repo/src/d': 10,
      '/repo/src/e': 5
    }

    let inFlight = 0
    let maxInFlight = 0
    const gitIgnoreReads: string[] = []

    const adapter: DirectoryTraversalAdapter<string> = {
      getFsPath: (uri) => uri,
      joinPath: (base, ...segments) => path.posix.join(base, ...segments),
      realpath: async (fsPath) => fsPath,
      readDirectory: async (dirUri) => {
        inFlight++
        maxInFlight = Math.max(maxInFlight, inFlight)
        await delay(delayByDir[dirUri] ?? 5)
        inFlight--
        return entriesByDir[dirUri] ?? []
      },
      readGitIgnoreScope: async (dirUri, includeDefaults) => {
        gitIgnoreReads.push(`${includeDefaults ? 'root' : 'dir'}:${dirUri}`)
        return includeDefaults ? makeIgnoreScope(dirUri, ['node_modules', 'dist']) : null
      },
      isSymbolicLink: async () => false
    }

    const files = await collectFolderFiles({
      folderUri: '/repo/src',
      workspaceRootUri: '/repo',
      adapter,
      concurrency: 3
    })

    // Strict deterministic order matching directory entries, regardless of completion timing
    assert.deepStrictEqual(files, [
      '/repo/src/a/a1.ts',
      '/repo/src/b/b1.ts',
      '/repo/src/c/c1.ts',
      '/repo/src/d/d1.ts',
      '/repo/src/e/e1.ts',
      '/repo/src/root.ts'
    ])
    // Ran concurrently (more than 1 in flight) and respected the concurrency bound of 3
    assert.ok(maxInFlight >= 2, `Expected parallel directory reads (>=2), saw maxInFlight=${maxInFlight}`)
    assert.ok(maxInFlight <= 3, `Expected bounded concurrency (<=3), saw maxInFlight=${maxInFlight}`)
    // Subdirectories without a .gitignore entry should not trigger readGitIgnoreScope
    assert.deepStrictEqual(gitIgnoreReads, ['root:/repo'])
  })

  it('fetches ancestor .gitignore scopes in parallel and caches them across multi-folder selections', async () => {
    const entriesByDir: Record<string, DirectoryEntry[]> = {
      '/repo/packages/core/src': [
        { name: '.gitignore', isDirectory: false, isFile: true, isSymbolicLink: false },
        { name: 'keep.log', isDirectory: false, isFile: true, isSymbolicLink: false },
        { name: 'drop.log', isDirectory: false, isFile: true, isSymbolicLink: false },
        { name: 'core.ts', isDirectory: false, isFile: true, isSymbolicLink: false }
      ],
      '/repo/packages/ui/src': [
        { name: 'ui.ts', isDirectory: false, isFile: true, isSymbolicLink: false },
        { name: 'trace.log', isDirectory: false, isFile: true, isSymbolicLink: false }
      ],
      '/repo/packages/cli/src': [{ name: 'cli.ts', isDirectory: false, isFile: true, isSymbolicLink: false }]
    }

    const rulesByDir: Record<string, string[]> = {
      '/repo': ['node_modules', 'dist'],
      '/repo/packages': ['*.log'],
      '/repo/packages/core/src': ['!keep.log']
    }

    const readCounts = new Map<string, number>()
    let scopeInFlight = 0
    let maxScopeInFlight = 0

    const adapter: DirectoryTraversalAdapter<string> = {
      getFsPath: (uri) => uri,
      joinPath: (base, ...segments) => path.posix.join(base, ...segments),
      realpath: async (fsPath) => fsPath,
      readDirectory: async (dirUri) => entriesByDir[dirUri] ?? [],
      readGitIgnoreScope: async (dirUri, includeDefaults) => {
        const key = `${includeDefaults ? 'root' : 'dir'}:${dirUri}`
        readCounts.set(key, (readCounts.get(key) ?? 0) + 1)
        scopeInFlight++
        maxScopeInFlight = Math.max(maxScopeInFlight, scopeInFlight)
        await delay(15)
        scopeInFlight--
        const rules = rulesByDir[dirUri]
        return rules ? makeIgnoreScope(dirUri, rules) : null
      },
      isSymbolicLink: async () => false
    }

    const scopeCache = createScopeCache()
    const limiter = createConcurrencyLimiter(8)

    const targets: ResolvedTarget<string>[] = [
      { item: '/repo/packages/core/src', kind: 'directory' },
      { item: '/repo/packages/ui/src', kind: 'directory' },
      { item: '/repo/packages/cli/src', kind: 'directory' }
    ]

    const result = await collectMixedTargets(targets, {
      getPath: (p) => p,
      collectDirectory: (dirUri, onDiscoverFile) =>
        collectFolderFiles({
          folderUri: dirUri,
          workspaceRootUri: '/repo',
          adapter,
          scopeCache,
          limiter,
          onFileFound: onDiscoverFile ? (_count, fileUri) => onDiscoverFile(fileUri) : undefined
        }),
      isCaseInsensitive: false
    })

    assert.strictEqual(result.cancelled, false)
    assert.deepStrictEqual(result.files, [
      '/repo/packages/core/src/.gitignore',
      '/repo/packages/core/src/keep.log',
      '/repo/packages/core/src/core.ts',
      '/repo/packages/ui/src/ui.ts',
      '/repo/packages/cli/src/cli.ts'
    ])

    // Root and shared ancestor /repo/packages must each be read exactly ONCE across all 3 selected folders
    assert.strictEqual(readCounts.get('root:/repo'), 1)
    assert.strictEqual(readCounts.get('dir:/repo/packages'), 1)
    // Ancestor scopes for a single deep folder were fetched in parallel
    assert.ok(maxScopeInFlight >= 2, `Expected parallel ancestor scope reads (>=2), saw ${maxScopeInFlight}`)
  })

  it('handles explicitly selected ignored folders, symlinks, sensitive files, cycles, and cancellation', async () => {
    const entriesByDir: Record<string, DirectoryEntry[]> = {
      '/repo/dist': [
        { name: 'bundle.js', isDirectory: false, isFile: true, isSymbolicLink: false },
        { name: '.env', isDirectory: false, isFile: true, isSymbolicLink: false },
        { name: 'link.js', isDirectory: false, isFile: true, isSymbolicLink: true },
        { name: 'loop', isDirectory: true, isFile: false, isSymbolicLink: false },
        { name: 'node_modules', isDirectory: true, isFile: false, isSymbolicLink: false }
      ],
      '/repo/dist/loop': [{ name: 'should-not-duplicate.js', isDirectory: false, isFile: true, isSymbolicLink: false }],
      '/repo/dist/node_modules': [{ name: 'dep.js', isDirectory: false, isFile: true, isSymbolicLink: false }]
    }

    const adapter: DirectoryTraversalAdapter<string> = {
      getFsPath: (uri) => uri,
      joinPath: (base, ...segments) => path.posix.join(base, ...segments),
      // Simulate realpath cycle: /repo/dist/loop resolves back to /repo/dist
      realpath: async (fsPath) => (fsPath === '/repo/dist/loop' ? '/repo/dist' : fsPath),
      readDirectory: async (dirUri) => entriesByDir[dirUri] ?? [],
      readGitIgnoreScope: async (dirUri, includeDefaults) =>
        includeDefaults ? makeIgnoreScope(dirUri, ['dist', 'node_modules']) : null,
      isSymbolicLink: async (uri) => uri === '/repo/symlink-dir'
    }

    // 1. Explicitly selected ignored folder (`dist`) re-roots ignore rules to itself
    const distFiles = await collectFolderFiles({
      folderUri: '/repo/dist',
      workspaceRootUri: '/repo',
      adapter
    })
    assert.deepStrictEqual(distFiles, ['/repo/dist/bundle.js'])

    // 2. Symlink starting folder returns empty
    const symlinkFiles = await collectFolderFiles({
      folderUri: '/repo/symlink-dir',
      workspaceRootUri: '/repo',
      adapter
    })
    assert.deepStrictEqual(symlinkFiles, [])

    // 3. Cancellation returns empty immediately
    let cancelled = true
    const cancelledFiles = await collectFolderFiles({
      folderUri: '/repo/dist',
      workspaceRootUri: '/repo',
      adapter,
      isCancelled: () => cancelled
    })
    assert.deepStrictEqual(cancelledFiles, [])
    cancelled = false
  })
})
