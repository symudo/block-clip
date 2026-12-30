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

describe('extension output formats and directory tree commands', () => {
  const registeredCommands = new Map<string, CommandCallback>()
  const configValues = new Map<string, unknown>()
  let clipboardText = ''
  let workspaceRoot = ''
  let tempRoot = ''
  let originalLoad: ModuleLoadFn | undefined
  let extensionModule: { activate: (ctx: { subscriptions: unknown[] }) => void; deactivate: () => void } | undefined
  let activeTextEditor:
    | {
        document: {
          uri: MockUri
          languageId: string
          getText: (selection?: unknown) => string
        }
        selection: {
          isEmpty: boolean
          start: { line: number; character: number }
          end: { line: number; character: number }
        }
      }
    | undefined

  before(async () => {
    tempRoot = await fsp.mkdtemp(path.join(os.tmpdir(), 'block-clip-formats-test-'))
    workspaceRoot = path.join(tempRoot, 'workspace')
    await fsp.mkdir(path.join(workspaceRoot, 'src'), { recursive: true })
    await fsp.writeFile(path.join(workspaceRoot, 'src', 'a.ts'), 'export const a = 1;', 'utf8')
    await fsp.writeFile(path.join(workspaceRoot, 'src', 'b.ts'), 'export const b = "</file>";', 'utf8')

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
        get activeTextEditor() {
          return activeTextEditor
        },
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
        ) => task({ report: () => {} }, { isCancellationRequested: false }),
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
        getConfiguration: (section?: string) => ({
          get: (key: string, defaultValue?: unknown) => {
            const fullKey = section ? `${section}.${key}` : key
            return configValues.has(fullKey) ? configValues.get(fullKey) : defaultValue
          },
          inspect: () => undefined
        }),
        fs: {
          stat: async (uri: MockUri) => {
            const st = await fsp.stat(uri.fsPath)
            return { type: st.isDirectory() ? FileType.Directory : FileType.File, size: st.size }
          },
          readDirectory: async (uri: MockUri): Promise<[string, number][]> => {
            const entries = await fsp.readdir(uri.fsPath, { withFileTypes: true })
            return entries.map((e) => [e.name, e.isDirectory() ? FileType.Directory : FileType.File])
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

    const extPath = require.resolve('../extension')
    delete require.cache[extPath]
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

  it('respects outputFormat and includeDirectoryTree across copySelection, copyCode, copyFolderCode, and copyStack', async () => {
    const fileA = makeUri(path.join(workspaceRoot, 'src', 'a.ts'))
    const fileB = makeUri(path.join(workspaceRoot, 'src', 'b.ts'))
    const srcDir = makeUri(path.join(workspaceRoot, 'src'))

    // 1. Default auto + markdown: single file omits tree, folder includes tree
    configValues.clear()
    clipboardText = ''
    await registeredCommands.get('copy-code-with-path.copyCode')?.(fileA)
    assert.strictEqual(clipboardText.includes('Directory Structure:'), false)
    assert.ok(clipboardText.startsWith('File: src/a.ts\n\n```typescript\n'))

    clipboardText = ''
    await registeredCommands.get('copy-code-with-path.copyFolderCode')?.(srcDir)
    assert.ok(clipboardText.startsWith('Directory Structure:\n\n```text\n└── src/\n    ├── a.ts\n    └── b.ts\n```\n'))

    // 2. XML format with folder copy
    configValues.set('blockClip.outputFormat', 'xml')
    configValues.set('blockClip.includeDirectoryTree', 'auto')
    clipboardText = ''
    await registeredCommands.get('copy-code-with-path.copyFolderCode')?.(srcDir)
    assert.ok(clipboardText.includes('<directory_structure>'))
    assert.ok(clipboardText.includes('<file path="src/a.ts" language="typescript">'))
    assert.ok(clipboardText.includes('&lt;/file&gt;'))

    // 3. JSON format with copySelection + includeDirectoryTree = always
    configValues.set('blockClip.outputFormat', 'json')
    configValues.set('blockClip.includeDirectoryTree', 'always')
    activeTextEditor = {
      document: {
        uri: fileA,
        languageId: 'typescript',
        getText: () => 'export const a = 1;'
      },
      selection: {
        isEmpty: false,
        start: { line: 0, character: 0 },
        end: { line: 0, character: 19 }
      }
    }
    clipboardText = ''
    await registeredCommands.get('copy-code-with-path.copySelection')?.()
    const parsedSelection = JSON.parse(clipboardText) as {
      directoryTree?: string
      files: Array<{ path: string; lineRange?: string; content: string }>
    }
    assert.strictEqual(parsedSelection.directoryTree, '└── src/\n    └── a.ts')
    assert.strictEqual(parsedSelection.files[0].path, 'src/a.ts')
    assert.strictEqual(parsedSelection.files[0].lineRange, 'line 1')

    // 4. Plain format with Clip Stack (2 files)
    configValues.set('blockClip.outputFormat', 'plain')
    configValues.set('blockClip.includeDirectoryTree', 'auto')
    await registeredCommands.get('copy-code-with-path.clearStack')?.()
    await registeredCommands.get('copy-code-with-path.addToStack')?.(fileA, [fileA, fileB])
    clipboardText = ''
    await registeredCommands.get('copy-code-with-path.copyStack')?.()
    assert.ok(clipboardText.includes('Directory Structure\n================'))
    assert.ok(clipboardText.includes('File: src/a.ts'))
    assert.ok(clipboardText.includes('File: src/b.ts'))
  })
})
