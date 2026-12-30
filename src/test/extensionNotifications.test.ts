import assert from 'node:assert'
import * as fsp from 'node:fs/promises'
import Module from 'node:module'
import * as os from 'node:os'
import * as path from 'node:path'
import { after, before, beforeEach, describe, it } from 'node:test'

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

interface RecordedMessage {
  level: 'info' | 'warning' | 'error'
  message: string
  buttons: string[]
}

describe('extension copy notifications and recovery actions', () => {
  const registeredCommands = new Map<string, CommandCallback>()
  const executedCommands: Array<{ id: string; args: unknown[] }> = []
  const messages: RecordedMessage[] = []
  let nextWarningChoice: string | undefined
  let maxContentSizeMB = 50
  let clipboardText = ''
  let activeTextEditor: unknown
  let workspaceRoot = ''
  let tempRoot = ''
  let originalLoad: ModuleLoadFn | undefined
  let extensionModule: { activate: (ctx: { subscriptions: unknown[] }) => void; deactivate: () => void } | undefined

  before(async () => {
    tempRoot = await fsp.mkdtemp(path.join(os.tmpdir(), 'block-clip-notif-test-'))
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
          executedCommands.push({ id, args })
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
        ) => {
          const progress = { report: () => {} }
          const token = { isCancellationRequested: false }
          return task(progress, token)
        },
        showInformationMessage: async (message: string, ...buttons: string[]) => {
          messages.push({ level: 'info', message, buttons })
          return undefined
        },
        showWarningMessage: async (message: string, ...buttons: string[]) => {
          messages.push({ level: 'warning', message, buttons })
          const choice = nextWarningChoice
          nextWarningChoice = undefined
          return choice
        },
        showErrorMessage: async (message: string, ...buttons: string[]) => {
          messages.push({ level: 'error', message, buttons })
          return undefined
        },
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
            if (section === 'blockClip' && key === 'maxContentSizeMB') {
              return maxContentSizeMB
            }
            return defaultValue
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
            return entries.map((ent) => [ent.name, ent.isDirectory() ? FileType.Directory : FileType.File])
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

    // Clear require cache so extension binds to this test's mockVscode
    for (const modPath of ['../extension', '../clipStack', '../vscodeFileReader']) {
      const resolved = require.resolve(modPath)
      delete require.cache[resolved]
    }

    extensionModule = require('../extension')
    extensionModule?.activate({ subscriptions: [] })
  })

  beforeEach(() => {
    messages.length = 0
    executedCommands.length = 0
    clipboardText = ''
    nextWarningChoice = undefined
    maxContentSizeMB = 50
    activeTextEditor = undefined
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

  it('shows warning with missing count and Copy Omitted Paths on Clip Stack with deleted file, preserving Clear Stack', async () => {
    const alivePath = path.join(workspaceRoot, 'alive.ts')
    const deletedPath = path.join(workspaceRoot, 'deleted.ts')
    await fsp.writeFile(alivePath, 'export const alive = 1;', 'utf8')
    await fsp.writeFile(deletedPath, 'export const gone = 2;', 'utf8')

    const addToStack = registeredCommands.get('copy-code-with-path.addToStack')
    const copyStack = registeredCommands.get('copy-code-with-path.copyStack')
    const clearStack = registeredCommands.get('copy-code-with-path.clearStack')
    assert.ok(addToStack && copyStack && clearStack)

    await addToStack(makeUri(alivePath), [makeUri(alivePath), makeUri(deletedPath)])
    await fsp.unlink(deletedPath)

    messages.length = 0
    nextWarningChoice = 'Copy Omitted Paths'
    await copyStack()
    // Allow microtasks from non-blocking notification .then() to settle
    await new Promise((resolve) => setTimeout(resolve, 10))

    const warning = messages.find((m) => m.level === 'warning')
    assert.ok(warning, 'Expected a warning notification when a stack file is missing')
    assert.strictEqual(warning.message.includes('Copied all'), false)
    assert.ok(warning.message.includes('1 missing item(s) skipped'))
    assert.deepStrictEqual(warning.buttons, ['Clear Stack', 'Copy Omitted Paths'])
    assert.ok(clipboardText.includes('Missing or unreadable (1):'))
    assert.ok(clipboardText.includes('- deleted.ts'))

    await clearStack()
  })

  it('shows Open Settings and Copy Omitted Paths on size-limit truncation and opens blockClip.maxContentSizeMB', async () => {
    const smallPath = path.join(workspaceRoot, 'small.ts')
    const hugePath = path.join(workspaceRoot, 'huge.sql')
    await fsp.writeFile(smallPath, 'const s = 1;', 'utf8')
    await fsp.writeFile(hugePath, 'x'.repeat(200_000), 'utf8')

    // 0.05 MB = ~52 KB -> small.ts fits, huge.sql triggers limit
    maxContentSizeMB = 0.05
    const copyCode = registeredCommands.get('copy-code-with-path.copyCode')
    assert.ok(copyCode)

    nextWarningChoice = 'Open Settings'
    await copyCode(makeUri(smallPath), [makeUri(smallPath), makeUri(hugePath)])
    await new Promise((resolve) => setTimeout(resolve, 10))

    const warning = messages.find((m) => m.level === 'warning')
    assert.ok(warning, 'Expected a size-limit warning notification')
    assert.ok(warning.message.includes('huge.sql'))
    assert.ok(warning.message.includes('1 skipped'))
    assert.deepStrictEqual(warning.buttons, ['Open Settings', 'Copy Omitted Paths'])

    const openSettingsCall = executedCommands.find((c) => c.id === 'workbench.action.openSettings')
    assert.ok(openSettingsCall, 'Expected workbench.action.openSettings to be invoked')
    assert.deepStrictEqual(openSettingsCall.args, ['blockClip.maxContentSizeMB'])
  })

  it('shows blocking file name and Open Settings on oversized editor selection', async () => {
    const selPath = path.join(workspaceRoot, 'big-selection.ts')
    activeTextEditor = {
      selection: {
        isEmpty: false,
        start: { line: 0, character: 0 },
        end: { line: 10, character: 5 }
      },
      document: {
        uri: makeUri(selPath),
        languageId: 'typescript',
        getText: () => 'a'.repeat(120_000)
      }
    }
    maxContentSizeMB = 0.05

    const copySelection = registeredCommands.get('copy-code-with-path.copySelection')
    assert.ok(copySelection)

    nextWarningChoice = 'Open Settings'
    await copySelection()
    await new Promise((resolve) => setTimeout(resolve, 10))

    const warning = messages.find((m) => m.level === 'warning')
    assert.ok(warning, 'Expected selection size-limit warning')
    assert.ok(warning.message.includes('big-selection.ts'))
    assert.ok(warning.message.includes('0.05MB'))
    assert.deepStrictEqual(warning.buttons, ['Open Settings'])

    const openSettingsCall = executedCommands.find((c) => c.id === 'workbench.action.openSettings')
    assert.ok(openSettingsCall)
    assert.deepStrictEqual(openSettingsCall.args, ['blockClip.maxContentSizeMB'])
  })
})
