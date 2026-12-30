import assert from 'node:assert'
import * as fsp from 'node:fs/promises'
import Module from 'node:module'
import * as os from 'node:os'
import * as path from 'node:path'
import { after, before, describe, it } from 'node:test'

interface MockUri {
  scheme: string
  fsPath: string
  path: string
  toString: () => string
}

function makeUri(fsPath: string): MockUri {
  const normalized = fsPath.replace(/\\/g, '/')
  return {
    scheme: 'file',
    fsPath,
    path: normalized,
    toString: () => `file://${normalized}`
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

describe('extension symlink traversal protection', () => {
  const registeredCommands = new Map<string, CommandCallback>()
  const virtualSymlinks = new Map<string, 'file' | 'directory'>()
  let clipboardText = ''
  let workspaceRoot = ''
  let tempRoot = ''
  let originalLoad: ModuleLoadFn | undefined
  let extensionModule: { activate: (ctx: { subscriptions: unknown[] }) => void; deactivate: () => void } | undefined

  before(async () => {
    tempRoot = await fsp.mkdtemp(path.join(os.tmpdir(), 'block-clip-symlink-test-'))
    workspaceRoot = path.join(tempRoot, 'workspace')
    await fsp.mkdir(workspaceRoot, { recursive: true })

    const getWorkspaceFolder = (uri: MockUri) => {
      const rel = path.relative(workspaceRoot, uri.fsPath)
      if (!rel || (!rel.startsWith('..') && !path.isAbsolute(rel))) {
        return {
          name: path.basename(workspaceRoot),
          index: 0,
          uri: makeUri(workspaceRoot)
        }
      }
      return undefined
    }

    const mockVscode = {
      FileType,
      StatusBarAlignment: { Left: 1, Right: 2 },
      ProgressLocation: { Notification: 15 },
      Uri: {
        file: makeUri,
        joinPath: (base: MockUri, ...segments: string[]) => makeUri(path.join(base.fsPath, ...segments))
      },
      l10n: {
        t: (msg: string, ...args: unknown[]) => msg.replace(/\{(\d+)\}/g, (_m, idx) => String(args[Number(idx)] ?? ''))
      },
      env: {
        clipboard: {
          writeText: async (text: string) => {
            clipboardText = text
          }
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
          const token = { isCancellationRequested: false }
          return task(progress, token)
        },
        showInformationMessage: async () => undefined,
        showWarningMessage: async () => undefined,
        showErrorMessage: async () => undefined,
        showQuickPick: async () => undefined
      },
      workspace: {
        get workspaceFolders() {
          return [{ name: path.basename(workspaceRoot), index: 0, uri: makeUri(workspaceRoot) }]
        },
        textDocuments: [],
        getWorkspaceFolder,
        getConfiguration: () => ({
          get: (_key: string, defaultValue?: unknown) => defaultValue,
          inspect: () => undefined
        }),
        fs: {
          stat: async (uri: MockUri) => {
            const virtualKind = virtualSymlinks.get(path.resolve(uri.fsPath))
            const lst = await fsp.lstat(uri.fsPath)
            if (virtualKind) {
              const kindBit = virtualKind === 'directory' ? FileType.Directory : FileType.File
              return { type: FileType.SymbolicLink | kindBit, size: lst.size }
            }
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
            const entries = await fsp.readdir(uri.fsPath, { withFileTypes: true })
            const result: [string, number][] = []
            for (const ent of entries) {
              const fullPath = path.resolve(uri.fsPath, ent.name)
              const virtualKind = virtualSymlinks.get(fullPath)
              if (virtualKind) {
                const kindBit = virtualKind === 'directory' ? FileType.Directory : FileType.File
                result.push([ent.name, FileType.SymbolicLink | kindBit])
              } else if (ent.isSymbolicLink()) {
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
          },
          readFile: async (uri: MockUri) => new Uint8Array(await fsp.readFile(uri.fsPath))
        }
      }
    }

    const modWithLoad = Module as ModuleWithLoad
    originalLoad = modWithLoad._load
    modWithLoad._load = function (request: string, parent: unknown, isMain: boolean) {
      if (request === 'vscode') {
        return mockVscode
      }
      return originalLoad?.call(this, request, parent, isMain)
    }

    extensionModule = require('../extension')
    extensionModule?.activate({ subscriptions: [] })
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

  it('skips outside-workspace file, directory, and .env symlinks during copyFolderCode', async () => {
    const docsDir = path.join(workspaceRoot, 'docs')
    const nestedDir = path.join(docsDir, 'nested')
    const outsideDir = path.join(tempRoot, 'outside')
    const outsideSubDir = path.join(outsideDir, 'sub')

    await fsp.mkdir(nestedDir, { recursive: true })
    await fsp.mkdir(outsideSubDir, { recursive: true })

    await fsp.writeFile(path.join(docsDir, 'legit.txt'), 'legit_content', 'utf8')
    await fsp.writeFile(path.join(nestedDir, 'inner.ts'), 'export const inner = 1', 'utf8')
    await fsp.writeFile(path.join(workspaceRoot, '.env'), 'SECRET=sensitive_env_symlink_bypass', 'utf8')

    const outsideFile = path.join(outsideDir, 'secret.txt')
    await fsp.writeFile(outsideFile, 'outside_file_symlink', 'utf8')
    await fsp.writeFile(path.join(outsideSubDir, 'leak.txt'), 'outside_dir_symlink', 'utf8')

    const fileLinkPath = path.join(docsDir, 'note.txt')
    const envLinkPath = path.join(docsDir, 'config.txt')
    const dirLinkPath = path.join(docsDir, 'ext')

    try {
      await fsp.symlink(outsideFile, fileLinkPath)
      await fsp.symlink(path.join('..', '.env'), envLinkPath)
      await fsp.symlink(outsideSubDir, dirLinkPath)
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code
      if (process.platform === 'win32' && (code === 'EPERM' || code === 'EACCES')) {
        // Fallback for non-elevated Windows hosts without Developer Mode symlink privileges
        await fsp.writeFile(fileLinkPath, 'outside_file_symlink', 'utf8')
        await fsp.writeFile(envLinkPath, 'SECRET=sensitive_env_symlink_bypass', 'utf8')
        await fsp.mkdir(dirLinkPath, { recursive: true })
        await fsp.writeFile(path.join(dirLinkPath, 'leak.txt'), 'outside_dir_symlink', 'utf8')
        virtualSymlinks.set(path.resolve(fileLinkPath), 'file')
        virtualSymlinks.set(path.resolve(envLinkPath), 'file')
        virtualSymlinks.set(path.resolve(dirLinkPath), 'directory')
      } else {
        throw err
      }
    }

    const copyFolderCmd = registeredCommands.get('copy-code-with-path.copyFolderCode')
    assert.ok(copyFolderCmd, 'copyFolderCode command must be registered')

    clipboardText = ''
    await copyFolderCmd(makeUri(docsDir))

    assert.strictEqual(clipboardText.includes('legit_content'), true)
    assert.strictEqual(clipboardText.includes('export const inner = 1'), true)
    assert.strictEqual(clipboardText.includes('outside_file_symlink'), false)
    assert.strictEqual(clipboardText.includes('outside_dir_symlink'), false)
    assert.strictEqual(clipboardText.includes('sensitive_env_symlink_bypass'), false)

    // Directly targeting a symlink folder pointing outside workspace must also copy nothing
    clipboardText = ''
    await copyFolderCmd(makeUri(dirLinkPath))
    assert.strictEqual(clipboardText, '')
  })

  it('continues to allow explicitly selecting a regular single file via copyCode', async () => {
    const singleFile = path.join(workspaceRoot, 'single.ts')
    await fsp.writeFile(singleFile, 'export const direct = true', 'utf8')

    const copyCodeCmd = registeredCommands.get('copy-code-with-path.copyCode')
    assert.ok(copyCodeCmd, 'copyCode command must be registered')

    clipboardText = ''
    await copyCodeCmd(makeUri(singleFile))
    assert.strictEqual(clipboardText.includes('export const direct = true'), true)
  })
})
