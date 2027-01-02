import assert from 'node:assert'
import * as fsp from 'node:fs/promises'
import Module from 'node:module'
import * as os from 'node:os'
import * as path from 'node:path'
import { performance } from 'node:perf_hooks'
import { after, before, beforeEach, describe, it } from 'node:test'
import ignore from 'ignore'
import { isIgnoredByScopes, type ScopedIgnore } from '../ignoreUtils'

interface MockUri {
  scheme: string
  fsPath: string
  path: string
  toString: () => string
}

function makeUri(fsPath: string, scheme = 'file'): MockUri {
  const normalized = fsPath.replace(/\\/g, '/')
  return {
    scheme,
    fsPath,
    path: normalized,
    toString: () => `${scheme}://${normalized}`
  }
}

const FileType = {
  Unknown: 0,
  File: 1,
  Directory: 2,
  SymbolicLink: 64
} as const

type CommandCallback = (...args: unknown[]) => Promise<void> | void
type ModuleLoadFn = (request: string, parent: unknown, isMain: boolean) => unknown
type ModuleWithLoad = typeof Module & { _load: ModuleLoadFn }

interface ExtensionExports {
  activate: (ctx: { subscriptions: unknown[] }) => void
  deactivate: () => void
  DEFAULT_DIRECTORY_READ_CONCURRENCY: number
  collectFolderFileUris: (
    folderUri: MockUri,
    workspaceFolder: { name: string; index: number; uri: MockUri } | undefined,
    onFileFound?: (totalFound: number, fileUri: MockUri) => void,
    token?: { isCancellationRequested: boolean },
    counter?: { count: number },
    options?: {
      scopeCache?: Map<string, Promise<ScopedIgnore | null>>
      concurrency?: number
    }
  ) => Promise<MockUri[]>
  collectTargetFileUris: (
    resolvedTargets: readonly { item: MockUri; kind: 'file' | 'directory' | 'unknown' }[],
    progress?: { report: (value: { message?: string; increment?: number }) => void },
    token?: { isCancellationRequested: boolean }
  ) => Promise<{ files: MockUri[]; cancelled: boolean }>
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

describe('extension traversal: gated .gitignore reads, scope cache, bounded concurrency, and benchmark', () => {
  const registeredCommands = new Map<string, CommandCallback>()
  let clipboardText = ''
  let workspaceRoot = ''
  let tempRoot = ''
  let originalLoad: ModuleLoadFn | undefined
  let extensionModule: ExtensionExports | undefined
  let clipStackModule:
    | { ClipStackManager: { getInstance: () => { clear: () => void; count: () => number } } }
    | undefined

  // Instrumentation hooks reset before each test
  let readFileCalls: string[] = []
  let readDirectoryCalls: string[] = []
  let readDirectoryInFlight = 0
  let maxReadDirectoryInFlight = 0
  let readDirectoryDelayFn: ((uri: MockUri) => number) | undefined
  let readFileDelayFn: ((uri: MockUri) => number) | undefined
  let customReadDirectory: ((uri: MockUri) => Promise<[string, number][]>) | undefined
  let customReadFile: ((uri: MockUri) => Promise<Uint8Array>) | undefined
  let customRealpath: ((p: string) => Promise<string>) | undefined
  let realpathCalls: string[] = []
  let filesExcludeConfig: Record<string, boolean> | undefined
  let useDefaultIgnoresConfig: boolean | undefined
  let customIgnorePatternsConfig: unknown
  let activeCancellationToken: { isCancellationRequested: boolean } = { isCancellationRequested: false }

  const getExt = (): ExtensionExports => {
    assert.ok(extensionModule, 'extensionModule must be loaded')
    return extensionModule
  }

  const makeWorkspaceFolder = (root: string, scheme = 'file') => ({
    name: path.basename(root),
    index: 0,
    uri: makeUri(root, scheme)
  })

  before(async () => {
    tempRoot = await fsp.mkdtemp(path.join(os.tmpdir(), 'block-clip-traversal-test-'))
    workspaceRoot = path.join(tempRoot, 'workspace')
    await fsp.mkdir(workspaceRoot, { recursive: true })

    const getWorkspaceFolder = (uri: MockUri) => {
      const rel = path.relative(workspaceRoot, uri.fsPath)
      if (!rel || (!rel.startsWith('..') && !path.isAbsolute(rel))) {
        return makeWorkspaceFolder(workspaceRoot, uri.scheme)
      }
      return undefined
    }

    const mockVscode = {
      FileType,
      StatusBarAlignment: { Left: 1, Right: 2 },
      ProgressLocation: { Notification: 15 },
      Uri: {
        file: (fsPath: string) => makeUri(fsPath, 'file'),
        joinPath: (base: MockUri, ...segments: string[]) => makeUri(path.join(base.fsPath, ...segments), base.scheme)
      },
      l10n: {
        t: (msg: string, ...args: unknown[]) => msg.replace(/\{(\d+)\}/g, (_m, idx) => String(args[Number(idx)] ?? ''))
      },
      env: {
        clipboard: {
          writeText: async (text: string) => {
            clipboardText = text
          },
          readText: async () => clipboardText
        }
      },
      commands: {
        registerCommand: (id: string, cb: CommandCallback) => {
          registeredCommands.set(id, cb)
          return { dispose: () => {} }
        },
        executeCommand: async (id: string, ...args: unknown[]) => {
          const cb = registeredCommands.get(id)
          if (cb) {
            await cb(...args)
          }
        }
      },
      window: {
        activeTextEditor: undefined,
        createStatusBarItem: () => ({
          text: '',
          tooltip: '',
          command: '',
          show: () => {},
          hide: () => {},
          dispose: () => {}
        }),
        withProgress: async <T>(
          _opts: unknown,
          task: (progress: { report: () => void }, token: { isCancellationRequested: boolean }) => Promise<T>
        ) => {
          const progress = { report: () => {} }
          return task(progress, activeCancellationToken)
        },
        showInformationMessage: async () => undefined,
        showWarningMessage: async () => undefined,
        showErrorMessage: async () => undefined,
        showQuickPick: async () => undefined
      },
      workspace: {
        get workspaceFolders() {
          return [makeWorkspaceFolder(workspaceRoot)]
        },
        textDocuments: [],
        getWorkspaceFolder,
        getConfiguration: (section?: string) => ({
          get: (key: string, defaultValue?: unknown) => {
            if (section === 'files' && key === 'exclude') {
              return filesExcludeConfig
            }
            if (section === 'blockClip' && key === 'useDefaultIgnores') {
              return useDefaultIgnoresConfig !== undefined ? useDefaultIgnoresConfig : defaultValue
            }
            if (section === 'blockClip' && key === 'ignorePatterns') {
              return customIgnorePatternsConfig !== undefined ? customIgnorePatternsConfig : defaultValue
            }
            return defaultValue
          },
          inspect: () => undefined
        }),
        fs: {
          stat: async (uri: MockUri) => {
            const lst = await fsp.lstat(uri.fsPath)
            let type = 0
            if (lst.isSymbolicLink()) {
              type |= FileType.SymbolicLink
              try {
                const targetStat = await fsp.stat(uri.fsPath)
                if (targetStat.isDirectory()) type |= FileType.Directory
                else if (targetStat.isFile()) type |= FileType.File
                return { type, size: targetStat.size }
              } catch {
                return { type, size: lst.size }
              }
            }
            if (lst.isDirectory()) type = FileType.Directory
            else if (lst.isFile()) type = FileType.File
            return { type, size: lst.size }
          },
          readDirectory: async (uri: MockUri): Promise<[string, number][]> => {
            readDirectoryCalls.push(uri.fsPath)
            readDirectoryInFlight++
            maxReadDirectoryInFlight = Math.max(maxReadDirectoryInFlight, readDirectoryInFlight)
            try {
              const delay = readDirectoryDelayFn?.(uri) ?? 0
              if (delay > 0) {
                await sleep(delay)
              }
              if (customReadDirectory) {
                return await customReadDirectory(uri)
              }
              const entries = await fsp.readdir(uri.fsPath, { withFileTypes: true })
              entries.sort((a, b) => a.name.localeCompare(b.name))
              const result: [string, number][] = []
              for (const ent of entries) {
                const fullPath = path.resolve(uri.fsPath, ent.name)
                if (ent.isSymbolicLink()) {
                  let type: number = FileType.SymbolicLink
                  try {
                    const targetStat = await fsp.stat(fullPath)
                    if (targetStat.isDirectory()) type |= FileType.Directory
                    else if (targetStat.isFile()) type |= FileType.File
                  } catch {
                    // Broken symlink stays SymbolicLink only
                  }
                  result.push([ent.name, type])
                } else if (ent.isDirectory()) {
                  result.push([ent.name, FileType.Directory])
                } else if (ent.isFile()) {
                  result.push([ent.name, FileType.File])
                } else {
                  result.push([ent.name, FileType.Unknown])
                }
              }
              return result
            } finally {
              readDirectoryInFlight--
            }
          },
          readFile: async (uri: MockUri): Promise<Uint8Array> => {
            readFileCalls.push(uri.fsPath)
            const delay = readFileDelayFn?.(uri) ?? 0
            if (delay > 0) {
              await sleep(delay)
            }
            if (customReadFile) {
              return await customReadFile(uri)
            }
            return new Uint8Array(await fsp.readFile(uri.fsPath))
          }
        }
      }
    }

    const modWithLoad = Module as ModuleWithLoad
    originalLoad = modWithLoad._load
    const mockFsPromises = {
      ...fsp,
      realpath: async (p: Parameters<typeof fsp.realpath>[0]) => {
        const target = String(p)
        realpathCalls.push(target)
        if (customRealpath) {
          return customRealpath(target)
        }
        return fsp.realpath(p)
      }
    }
    modWithLoad._load = function (request: string, parent: unknown, isMain: boolean) {
      if (request === 'vscode') {
        return mockVscode
      }
      if (request === 'node:fs/promises') {
        return mockFsPromises
      }
      return originalLoad?.call(this, request, parent, isMain)
    }

    const resolvedExtensionPath = require.resolve('../extension')
    delete require.cache[resolvedExtensionPath]
    extensionModule = require('../extension') as ExtensionExports
    clipStackModule = require('../clipStack') as {
      ClipStackManager: { getInstance: () => { clear: () => void; count: () => number } }
    }
    extensionModule.activate({ subscriptions: [] })
  })

  beforeEach(() => {
    clipboardText = ''
    readFileCalls = []
    readDirectoryCalls = []
    readDirectoryInFlight = 0
    maxReadDirectoryInFlight = 0
    readDirectoryDelayFn = undefined
    readFileDelayFn = undefined
    customReadDirectory = undefined
    customReadFile = undefined
    customRealpath = undefined
    realpathCalls = []
    filesExcludeConfig = undefined
    useDefaultIgnoresConfig = undefined
    customIgnorePatternsConfig = undefined
    activeCancellationToken = { isCancellationRequested: false }
  })

  after(async () => {
    extensionModule?.deactivate()
    if (originalLoad) {
      ;(Module as ModuleWithLoad)._load = originalLoad
    }
    if (tempRoot) {
      await fsp.rm(tempRoot, { recursive: true, force: true })
    }
  })

  it('gates child .gitignore readFile calls to only the K directories containing a .gitignore entry', async () => {
    const treeRoot = path.join(workspaceRoot, 'gated-tree')
    const totalSubdirs = 20
    const gitignoreDirs = new Set([2, 7, 15])

    for (let i = 0; i < totalSubdirs; i++) {
      const subDir = path.join(treeRoot, `dir-${String(i).padStart(2, '0')}`)
      await fsp.mkdir(subDir, { recursive: true })
      await fsp.writeFile(path.join(subDir, 'keep.ts'), `export const v = ${i}`, 'utf8')
      if (gitignoreDirs.has(i)) {
        await fsp.writeFile(path.join(subDir, '.gitignore'), 'ignored.log\n', 'utf8')
        await fsp.writeFile(path.join(subDir, 'ignored.log'), 'skip me', 'utf8')
      }
    }

    const files = await getExt().collectFolderFileUris(makeUri(treeRoot), makeWorkspaceFolder(workspaceRoot))

    const childGitIgnoreReads = readFileCalls.filter((p) => path.basename(p) === '.gitignore' && p.startsWith(treeRoot))

    assert.strictEqual(
      childGitIgnoreReads.length,
      gitignoreDirs.size,
      `expected exactly ${gitignoreDirs.size} child .gitignore reads, got ${childGitIgnoreReads.length}`
    )
    const relFiles = files.map((u) => path.relative(treeRoot, u.fsPath).replace(/\\/g, '/'))
    assert.strictEqual(
      relFiles.some((f) => f.endsWith('ignored.log')),
      false
    )
    assert.strictEqual(relFiles.filter((f) => f.endsWith('keep.ts')).length, totalSubdirs)
  })

  it('caches workspace root and shared ancestor .gitignore scopes across multi-folder selections', async () => {
    const sharedRoot = path.join(workspaceRoot, 'monorepo')
    const packagesDir = path.join(sharedRoot, 'packages')
    const pkgA = path.join(packagesDir, 'pkg-a')
    const pkgB = path.join(packagesDir, 'pkg-b')
    const pkgC = path.join(packagesDir, 'pkg-c')

    await fsp.mkdir(pkgA, { recursive: true })
    await fsp.mkdir(pkgB, { recursive: true })
    await fsp.mkdir(pkgC, { recursive: true })

    await fsp.writeFile(path.join(workspaceRoot, '.gitignore'), '*.tmp\n', 'utf8')
    await fsp.writeFile(path.join(sharedRoot, '.gitignore'), '*.bak\n', 'utf8')
    await fsp.writeFile(path.join(packagesDir, '.gitignore'), '!important.bak\n', 'utf8')

    await fsp.writeFile(path.join(pkgA, 'a.ts'), 'export const a = 1', 'utf8')
    await fsp.writeFile(path.join(pkgA, 'skip.tmp'), 'tmp', 'utf8')
    await fsp.writeFile(path.join(pkgA, 'skip.bak'), 'bak', 'utf8')
    await fsp.writeFile(path.join(pkgA, 'important.bak'), 'keep negation', 'utf8')
    await fsp.writeFile(path.join(pkgB, 'b.ts'), 'export const b = 2', 'utf8')
    await fsp.writeFile(path.join(pkgC, 'c.ts'), 'export const c = 3', 'utf8')

    // Reverse ancestor delays to prove outer-to-inner negation precedence is preserved despite parallel loading
    readFileDelayFn = (uri) => {
      if (uri.fsPath === path.join(workspaceRoot, '.gitignore')) return 25
      if (uri.fsPath === path.join(sharedRoot, '.gitignore')) return 15
      if (uri.fsPath === path.join(packagesDir, '.gitignore')) return 2
      return 0
    }

    const result = await getExt().collectTargetFileUris([
      { item: makeUri(pkgA), kind: 'directory' },
      { item: makeUri(pkgB), kind: 'directory' },
      { item: makeUri(pkgC), kind: 'directory' }
    ])

    assert.strictEqual(result.cancelled, false)

    const countReadsFor = (targetPath: string) => readFileCalls.filter((p) => p === targetPath).length
    assert.strictEqual(countReadsFor(path.join(workspaceRoot, '.gitignore')), 1)
    assert.strictEqual(countReadsFor(path.join(workspaceRoot, '.git', 'info', 'exclude')), 1)
    assert.strictEqual(countReadsFor(path.join(sharedRoot, '.gitignore')), 1)
    assert.strictEqual(countReadsFor(path.join(packagesDir, '.gitignore')), 1)

    const relPaths = result.files.map((u) => path.relative(packagesDir, u.fsPath).replace(/\\/g, '/'))
    assert.deepStrictEqual(relPaths, ['pkg-a/a.ts', 'pkg-a/important.bak', 'pkg-b/b.ts', 'pkg-c/c.ts'])
  })

  it('traverses directories concurrently up to concurrency bound and produces deterministic order across runs', async () => {
    const concRoot = path.join(workspaceRoot, 'concurrency-tree')
    for (let i = 0; i < 12; i++) {
      const branch = path.join(concRoot, `branch-${String(i).padStart(2, '0')}`)
      const leaf = path.join(branch, 'leaf')
      await fsp.mkdir(leaf, { recursive: true })
      await fsp.writeFile(path.join(branch, 'index.ts'), `export const b = ${i}`, 'utf8')
      await fsp.writeFile(path.join(leaf, 'item.ts'), `export const l = ${i}`, 'utf8')
    }

    const bound = 4
    // Assign inverted latency so later directories resolve much faster than earlier ones
    readDirectoryDelayFn = (uri) => {
      const match = uri.fsPath.match(/branch-(\d+)/)
      if (!match) return 0
      return (12 - Number(match[1])) * 3
    }

    const run1 = await getExt().collectFolderFileUris(
      makeUri(concRoot),
      makeWorkspaceFolder(workspaceRoot),
      undefined,
      undefined,
      { count: 0 },
      { concurrency: bound }
    )
    const peakRun1 = maxReadDirectoryInFlight

    assert.ok(peakRun1 > 1, `expected concurrent readDirectory calls (>1), got ${peakRun1}`)
    assert.ok(peakRun1 <= bound, `expected readDirectory concurrency <= ${bound}, got ${peakRun1}`)

    // Run again with opposite latency pattern and verify identical output order
    readDirectoryDelayFn = (uri) => {
      const match = uri.fsPath.match(/branch-(\d+)/)
      if (!match) return 0
      return (Number(match[1]) + 1) * 2
    }

    const run2 = await getExt().collectFolderFileUris(
      makeUri(concRoot),
      makeWorkspaceFolder(workspaceRoot),
      undefined,
      undefined,
      { count: 0 },
      { concurrency: bound }
    )

    assert.deepStrictEqual(
      run1.map((u) => u.fsPath),
      run2.map((u) => u.fsPath)
    )
    assert.strictEqual(run1.length, 24)
  })

  it('preserves explicit selection of an ignored folder (dist) and files.exclude rules', async () => {
    const distDir = path.join(workspaceRoot, 'dist')
    await fsp.mkdir(distDir, { recursive: true })
    await fsp.writeFile(path.join(distDir, 'bundle.js'), 'console.log(1)', 'utf8')
    await fsp.writeFile(path.join(distDir, 'secret.env'), 'SECRET=1', 'utf8')
    await fsp.writeFile(path.join(distDir, 'hidden.gen.ts'), 'export const h = 1', 'utf8')

    filesExcludeConfig = { '**/*.gen.ts': true }

    const files = await getExt().collectFolderFileUris(makeUri(distDir), makeWorkspaceFolder(workspaceRoot))
    const names = files.map((u) => path.basename(u.fsPath))
    assert.deepStrictEqual(names, ['bundle.js', 'secret.env'])
  })

  it('skips fs.realpath for non-file URI schemes and detects realpath cycles', async () => {
    const virtualRoot = path.join(workspaceRoot, 'virtual-remote')
    const virtualSub = path.join(virtualRoot, 'sub')

    customReadDirectory = async (uri) => {
      if (uri.fsPath === virtualRoot) {
        return [
          ['a.ts', FileType.File],
          ['sub', FileType.Directory]
        ]
      }
      if (uri.fsPath === virtualSub) {
        return [['b.ts', FileType.File]]
      }
      return []
    }
    customReadFile = async () => {
      throw new Error('ENOENT')
    }

    const files = await getExt().collectFolderFileUris(
      makeUri(virtualRoot, 'vscode-remote'),
      makeWorkspaceFolder(workspaceRoot, 'vscode-remote')
    )
    assert.strictEqual(realpathCalls.length, 0, 'non-file scheme must not call fs.realpath')
    assert.deepStrictEqual(
      files.map((u) => path.basename(u.fsPath)),
      ['a.ts', 'b.ts']
    )

    // Verify realpath cycle protection when a directory entry is not flagged as SymbolicLink
    customReadDirectory = undefined
    customReadFile = undefined
    const cycleRoot = path.join(workspaceRoot, 'cycle-test')
    const realSub = path.join(cycleRoot, 'sub')
    await fsp.mkdir(realSub, { recursive: true })
    await fsp.writeFile(path.join(cycleRoot, 'root.ts'), 'export const r = 1', 'utf8')
    await fsp.writeFile(path.join(realSub, 'sub.ts'), 'export const s = 1', 'utf8')

    // Simulate a directory whose realpath resolves back to cycleRoot even without SymbolicLink FileType bit
    const fakeLoopDir = path.join(realSub, 'loop')
    customReadDirectory = async (uri) => {
      if (uri.fsPath === cycleRoot) {
        return [
          ['root.ts', FileType.File],
          ['sub', FileType.Directory]
        ]
      }
      if (uri.fsPath === realSub) {
        return [
          ['sub.ts', FileType.File],
          ['loop', FileType.Directory]
        ]
      }
      if (uri.fsPath === fakeLoopDir) {
        return [['should-not-recurse.ts', FileType.File]]
      }
      return []
    }
    customRealpath = async (p: string) => {
      if (p === fakeLoopDir) {
        return fsp.realpath(cycleRoot)
      }
      return fsp.realpath(p)
    }

    const cycleFiles = await getExt().collectFolderFileUris(makeUri(cycleRoot), makeWorkspaceFolder(workspaceRoot))
    assert.deepStrictEqual(
      cycleFiles.map((u) => path.basename(u.fsPath)),
      ['root.ts', 'sub.ts']
    )
  })

  it('halts scheduling new directory reads on cancellation and leaves clipboard unmodified', async () => {
    const cancelRoot = path.join(workspaceRoot, 'cancel-tree')
    for (let i = 0; i < 16; i++) {
      const dir = path.join(cancelRoot, `d-${String(i).padStart(2, '0')}`)
      await fsp.mkdir(dir, { recursive: true })
      await fsp.writeFile(path.join(dir, 'file.ts'), `export const x = ${i}`, 'utf8')
    }

    const token = { isCancellationRequested: false }
    let readsObserved = 0
    readDirectoryDelayFn = () => {
      readsObserved++
      if (readsObserved >= 3) {
        token.isCancellationRequested = true
      }
      return 10
    }

    const files = await getExt().collectFolderFileUris(
      makeUri(cancelRoot),
      makeWorkspaceFolder(workspaceRoot),
      undefined,
      token,
      { count: 0 },
      { concurrency: 2 }
    )

    assert.deepStrictEqual(files, [])
    assert.ok(
      readDirectoryCalls.length < 10,
      `expected cancellation to halt scheduling remaining dirs, but readDirectory ran ${readDirectoryCalls.length} times`
    )

    // Verify copyFolderCode command leaves clipboard untouched on cancellation
    clipboardText = 'PRESERVED_CLIPBOARD'
    activeCancellationToken = { isCancellationRequested: true }
    const copyFolderCmd = registeredCommands.get('copy-code-with-path.copyFolderCode')
    assert.ok(copyFolderCmd)
    await copyFolderCmd(makeUri(cancelRoot))
    assert.strictEqual(clipboardText, 'PRESERVED_CLIPBOARD')

    // Verify addFolderToStack command leaves Clip Stack untouched on cancellation
    assert.ok(clipStackModule, 'clipStackModule must be loaded')
    const stackManager = clipStackModule.ClipStackManager.getInstance()
    stackManager.clear()
    const addFolderToStackCmd = registeredCommands.get('copy-code-with-path.addFolderToStack')
    assert.ok(addFolderToStackCmd)
    await addFolderToStackCmd(makeUri(cancelRoot))
    assert.strictEqual(stackManager.count(), 0)
  })

  it('benchmark: outperforms serial speculative .gitignore traversal in latency and readFile IPC count', async () => {
    const benchRoot = path.join(workspaceRoot, 'bench-tree')
    const branchCount = 8
    const depthPerBranch = 4 // 1 + 8*4 = 33 directories total
    const simulatedIpcDelayMs = 4
    const gitignoreBranches = new Set([1, 5])

    for (let b = 0; b < branchCount; b++) {
      let cur = path.join(benchRoot, `pkg-${b}`)
      for (let d = 0; d < depthPerBranch; d++) {
        await fsp.mkdir(cur, { recursive: true })
        await fsp.writeFile(path.join(cur, `mod-${b}-${d}.ts`), `export const m = ${b * 10 + d}`, 'utf8')
        if (d === 0 && gitignoreBranches.has(b)) {
          await fsp.writeFile(path.join(cur, '.gitignore'), '*.ignored\n', 'utf8')
          await fsp.writeFile(path.join(cur, 'skip.ignored'), 'ignored', 'utf8')
        }
        cur = path.join(cur, `sub-${d}`)
      }
    }

    // Baseline ("before"): serial realpath + unconditional .gitignore readFile + readDirectory + serial child loop
    let baselineReadFiles = 0
    const runBaselineSerial = async (dirPath: string, scopes: ScopedIgnore[]): Promise<string[]> => {
      await fsp.realpath(dirPath)
      let activeScopes = scopes
      baselineReadFiles++
      await sleep(simulatedIpcDelayMs)
      try {
        const raw = await fsp.readFile(path.join(dirPath, '.gitignore'), 'utf8')
        const ig = ignore().add(raw)
        activeScopes = [...scopes, { baseDir: dirPath, ig }]
      } catch {
        // missing .gitignore
      }
      await sleep(simulatedIpcDelayMs)
      const entries = await fsp.readdir(dirPath, { withFileTypes: true })
      entries.sort((a, b) => a.name.localeCompare(b.name))
      const out: string[] = []
      for (const ent of entries) {
        const full = path.join(dirPath, ent.name)
        const isDir = ent.isDirectory()
        if (isIgnoredByScopes(full, isDir, activeScopes)) {
          continue
        }
        if (isDir) {
          out.push(...(await runBaselineSerial(full, activeScopes)))
        } else if (ent.isFile()) {
          out.push(full)
        }
      }
      return out
    }

    const t0 = performance.now()
    const baselineFiles = await runBaselineSerial(benchRoot, [])
    const baselineMs = performance.now() - t0

    // Optimized ("after"): gated .gitignore reads + bounded concurrency
    readFileCalls = []
    readDirectoryCalls = []
    readDirectoryDelayFn = () => simulatedIpcDelayMs
    readFileDelayFn = () => simulatedIpcDelayMs

    const t1 = performance.now()
    const optimizedUris = await getExt().collectFolderFileUris(makeUri(benchRoot), makeWorkspaceFolder(workspaceRoot))
    const optimizedMs = performance.now() - t1

    const optimizedFiles = optimizedUris.map((u) => u.fsPath)
    const optimizedChildGitIgnoreReads = readFileCalls.filter(
      (p) => path.basename(p) === '.gitignore' && p.startsWith(benchRoot)
    ).length

    assert.deepStrictEqual(
      optimizedFiles,
      baselineFiles,
      'optimized traversal must return identical file set and order'
    )
    assert.ok(
      optimizedChildGitIgnoreReads < baselineReadFiles,
      `expected fewer .gitignore reads (${optimizedChildGitIgnoreReads}) than baseline (${baselineReadFiles})`
    )
    assert.strictEqual(optimizedChildGitIgnoreReads, gitignoreBranches.size)
    assert.ok(
      optimizedMs < baselineMs,
      `expected optimized traversal (${optimizedMs.toFixed(1)}ms) to be faster than baseline (${baselineMs.toFixed(1)}ms)`
    )
  })

  it('loads root and nested .blockclipignore files with negation overriding .gitignore and parent rules', async () => {
    const repo = path.join(workspaceRoot, 'blockclipignore-nested')
    const subDir = path.join(repo, 'sub')
    const deepDir = path.join(subDir, 'deep')
    await fsp.mkdir(deepDir, { recursive: true })

    await fsp.writeFile(path.join(repo, '.gitignore'), '*.log\n*.snap\n', 'utf8')
    await fsp.writeFile(path.join(repo, '.blockclipignore'), '*.test.ts\n!root-keep.log\n', 'utf8')
    await fsp.writeFile(path.join(subDir, '.gitignore'), '*.fixture.json\n', 'utf8')
    await fsp.writeFile(
      path.join(subDir, '.blockclipignore'),
      '!important.snap\n!keep.fixture.json\n!special.test.ts\n',
      'utf8'
    )

    await fsp.writeFile(path.join(repo, 'app.ts'), 'export const app = 1', 'utf8')
    await fsp.writeFile(path.join(repo, 'app.test.ts'), 'test', 'utf8')
    await fsp.writeFile(path.join(repo, 'root-keep.log'), 'keep', 'utf8')
    await fsp.writeFile(path.join(repo, 'root-drop.log'), 'drop', 'utf8')
    await fsp.writeFile(path.join(subDir, 'important.snap'), 'keep snap', 'utf8')
    await fsp.writeFile(path.join(subDir, 'other.snap'), 'drop snap', 'utf8')
    await fsp.writeFile(path.join(subDir, 'keep.fixture.json'), '{}', 'utf8')
    await fsp.writeFile(path.join(subDir, 'drop.fixture.json'), '{}', 'utf8')
    await fsp.writeFile(path.join(subDir, 'special.test.ts'), 'keep test', 'utf8')
    await fsp.writeFile(path.join(deepDir, 'unit.test.ts'), 'drop deep test', 'utf8')
    await fsp.writeFile(path.join(deepDir, 'util.ts'), 'export const u = 1', 'utf8')

    const files = await getExt().collectFolderFileUris(makeUri(repo), makeWorkspaceFolder(repo))
    const relPaths = files.map((u) => path.relative(repo, u.fsPath).replace(/\\/g, '/')).sort()

    assert.deepStrictEqual(relPaths, [
      '.blockclipignore',
      '.gitignore',
      'app.ts',
      'root-keep.log',
      'sub/.blockclipignore',
      'sub/.gitignore',
      'sub/deep/util.ts',
      'sub/important.snap',
      'sub/keep.fixture.json',
      'sub/special.test.ts'
    ])
  })

  it('disables DEFAULT_IGNORES when blockClip.useDefaultIgnores is false', async () => {
    const repo = path.join(workspaceRoot, 'disable-defaults-repo')
    const distDir = path.join(repo, 'dist')
    await fsp.mkdir(distDir, { recursive: true })
    await fsp.writeFile(path.join(repo, 'package-lock.json'), '{}', 'utf8')
    await fsp.writeFile(path.join(distDir, 'bundle.js'), 'console.log(1)', 'utf8')
    await fsp.writeFile(path.join(repo, 'index.ts'), 'export {}', 'utf8')

    // Default (true): package-lock.json and dist/ are excluded
    const withDefaults = await getExt().collectFolderFileUris(makeUri(repo), makeWorkspaceFolder(repo))
    assert.deepStrictEqual(withDefaults.map((u) => path.relative(repo, u.fsPath).replace(/\\/g, '/')).sort(), [
      'index.ts'
    ])

    // Disabled (false): package-lock.json and dist/bundle.js are included
    useDefaultIgnoresConfig = false
    const withoutDefaults = await getExt().collectFolderFileUris(makeUri(repo), makeWorkspaceFolder(repo))
    assert.deepStrictEqual(withoutDefaults.map((u) => path.relative(repo, u.fsPath).replace(/\\/g, '/')).sort(), [
      'dist/bundle.js',
      'index.ts',
      'package-lock.json'
    ])
  })

  it('applies custom blockClip.ignorePatterns over .gitignore and .blockclipignore and skips malformed entries safely', async () => {
    const repo = path.join(workspaceRoot, 'custom-patterns-repo')
    const subDir = path.join(repo, 'sub')
    const distDir = path.join(repo, 'dist')
    await fsp.mkdir(subDir, { recursive: true })
    await fsp.mkdir(distDir, { recursive: true })

    await fsp.writeFile(path.join(repo, '.gitignore'), '*.log\n', 'utf8')
    await fsp.writeFile(path.join(repo, '.blockclipignore'), '*.snap\n', 'utf8')
    await fsp.writeFile(path.join(subDir, '.blockclipignore'), '!force-keep.md\n', 'utf8')

    await fsp.writeFile(path.join(repo, 'main.ts'), 'export const m = 1', 'utf8')
    await fsp.writeFile(path.join(repo, 'keep.log'), 're-included by custom setting', 'utf8')
    await fsp.writeFile(path.join(repo, 'drop.log'), 'still ignored', 'utf8')
    await fsp.writeFile(path.join(repo, 'keep.snap'), 're-included by custom setting', 'utf8')
    await fsp.writeFile(path.join(subDir, 'force-keep.md'), 'overridden by custom setting', 'utf8')
    await fsp.writeFile(path.join(distDir, 'bundle.js'), 're-included via !dist/', 'utf8')

    customIgnorePatternsConfig = [
      null,
      123,
      '',
      '# comment',
      '!',
      'dangling\\',
      'bad\0pattern',
      '!keep.log',
      '!keep.snap',
      '*.md',
      '!dist/'
    ]

    const files = await getExt().collectFolderFileUris(makeUri(repo), makeWorkspaceFolder(repo))
    const relPaths = files.map((u) => path.relative(repo, u.fsPath).replace(/\\/g, '/')).sort()

    assert.deepStrictEqual(relPaths, [
      '.blockclipignore',
      '.gitignore',
      'dist/bundle.js',
      'keep.log',
      'keep.snap',
      'main.ts',
      'sub/.blockclipignore'
    ])
  })

  it('keeps sensitive files excluded even when .blockclipignore or custom ignorePatterns negate them', async () => {
    const repo = path.join(workspaceRoot, 'sensitive-guard-repo')
    await fsp.mkdir(repo, { recursive: true })
    await fsp.writeFile(path.join(repo, '.blockclipignore'), '!.env\n!.env.production\n!private.key\n', 'utf8')
    await fsp.writeFile(path.join(repo, '.env'), 'SECRET=1', 'utf8')
    await fsp.writeFile(path.join(repo, '.env.production'), 'SECRET=2', 'utf8')
    await fsp.writeFile(path.join(repo, 'private.key'), 'KEY', 'utf8')
    await fsp.writeFile(path.join(repo, '.env.example'), 'EXAMPLE=1', 'utf8')
    await fsp.writeFile(path.join(repo, 'safe.ts'), 'export const safe = true', 'utf8')

    useDefaultIgnoresConfig = false
    customIgnorePatternsConfig = ['!.env', '!.env.production', '!private.key']

    const files = await getExt().collectFolderFileUris(makeUri(repo), makeWorkspaceFolder(repo))
    const relPaths = files.map((u) => path.relative(repo, u.fsPath).replace(/\\/g, '/')).sort()

    assert.deepStrictEqual(relPaths, ['.blockclipignore', '.env.example', 'safe.ts'])
  })

  it('isolates scopeCache keys by ignoreConfig and readOptions so stale scopes are never reused', async () => {
    const repo = path.join(workspaceRoot, 'scope-cache-key-repo')
    const subDir = path.join(repo, 'sub')
    const distDir = path.join(repo, 'dist')
    await fsp.mkdir(subDir, { recursive: true })
    await fsp.mkdir(distDir, { recursive: true })
    await fsp.writeFile(path.join(repo, 'index.ts'), 'export {}', 'utf8')
    await fsp.writeFile(path.join(distDir, 'bundle.js'), 'console.log(1)', 'utf8')
    await fsp.writeFile(path.join(subDir, '.gitignore'), '*.secret\n', 'utf8')
    await fsp.writeFile(path.join(subDir, '.blockclipignore'), '*.tmp\n', 'utf8')
    await fsp.writeFile(path.join(subDir, 'drop.secret'), 's', 'utf8')
    await fsp.writeFile(path.join(subDir, 'drop.tmp'), 't', 'utf8')
    await fsp.writeFile(path.join(subDir, 'keep.ts'), 'export const k = 1', 'utf8')

    const sharedCache = new Map<string, Promise<ScopedIgnore | null>>()

    // 1. Same scopeCache with useDefaultIgnores=true then false must not reuse stale root scope
    useDefaultIgnoresConfig = true
    const withDefaults = await getExt().collectFolderFileUris(
      makeUri(repo),
      makeWorkspaceFolder(repo),
      undefined,
      undefined,
      { count: 0 },
      { scopeCache: sharedCache }
    )
    assert.strictEqual(
      withDefaults.some((u) => u.fsPath.endsWith('bundle.js')),
      false
    )

    useDefaultIgnoresConfig = false
    const withoutDefaults = await getExt().collectFolderFileUris(
      makeUri(repo),
      makeWorkspaceFolder(repo),
      undefined,
      undefined,
      { count: 0 },
      { scopeCache: sharedCache }
    )
    assert.strictEqual(
      withoutDefaults.some((u) => u.fsPath.endsWith('bundle.js')),
      true
    )

    // 2. Same scopeCache: first traverse subDir when readDirectory only reports .blockclipignore (readGitIgnore=false),
    //    then traverse subDir with both .gitignore and .blockclipignore present; .gitignore must not be missed.
    const nestedCache = new Map<string, Promise<ScopedIgnore | null>>()
    let hideGitIgnoreInSub = true
    customReadDirectory = async (uri) => {
      const entries = await fsp.readdir(uri.fsPath, { withFileTypes: true })
      entries.sort((a, b) => a.name.localeCompare(b.name))
      return entries
        .filter((ent) => !(hideGitIgnoreInSub && uri.fsPath === subDir && ent.name === '.gitignore'))
        .map((ent) => [ent.name, ent.isDirectory() ? FileType.Directory : FileType.File] as [string, number])
    }

    const firstPass = await getExt().collectFolderFileUris(
      makeUri(repo),
      makeWorkspaceFolder(repo),
      undefined,
      undefined,
      { count: 0 },
      { scopeCache: nestedCache }
    )
    assert.strictEqual(
      firstPass.some((u) => u.fsPath.endsWith('drop.secret')),
      true
    )
    assert.strictEqual(
      firstPass.some((u) => u.fsPath.endsWith('drop.tmp')),
      false
    )

    hideGitIgnoreInSub = false
    const secondPass = await getExt().collectFolderFileUris(
      makeUri(repo),
      makeWorkspaceFolder(repo),
      undefined,
      undefined,
      { count: 0 },
      { scopeCache: nestedCache }
    )
    assert.strictEqual(
      secondPass.some((u) => u.fsPath.endsWith('drop.secret')),
      false
    )
    assert.strictEqual(
      secondPass.some((u) => u.fsPath.endsWith('drop.tmp')),
      false
    )
  })
})
