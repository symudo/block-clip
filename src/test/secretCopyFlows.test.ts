import assert from 'node:assert'
import * as fsp from 'node:fs/promises'
import Module from 'node:module'
import * as os from 'node:os'
import * as path from 'node:path'
import { after, before, describe, it } from 'node:test'
import vm from 'node:vm'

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

const FAKE_AWS_KEY = `${'AKIA'}1234567890ABCDEF`
const FAKE_GITHUB_PAT = `${'ghp'}_${'A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q7r8'}`
const FAKE_DB_URL = `postgres://app_user:${'Sup3rS3cr3tP4ss!'}@db.internal:5432/prod`

describe('secret scanning across VS Code copy flows', () => {
  const registeredCommands = new Map<string, CommandCallback>()
  let clipboardText = ''
  let secretScanMode = 'redact'
  let warnDialogChoice: string | undefined
  let lastInfoMessage = ''
  let lastWarnMessage = ''
  let lastWarnDetail = ''
  let workspaceRoot = ''
  let tempRoot = ''
  let originalLoad: ModuleLoadFn | undefined
  let extensionModule: { activate: (ctx: { subscriptions: unknown[] }) => void; deactivate: () => void } | undefined
  let activeEditorMock: unknown

  before(async () => {
    tempRoot = await fsp.mkdtemp(path.join(os.tmpdir(), 'block-clip-secret-flow-test-'))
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
          readText: async () => clipboardText,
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
          return activeEditorMock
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
        showInformationMessage: async (msg: string) => {
          lastInfoMessage = msg
          return undefined
        },
        showWarningMessage: async (msg: string, optionsOrItem?: unknown) => {
          lastWarnMessage = msg
          if (optionsOrItem && typeof optionsOrItem === 'object' && 'detail' in optionsOrItem) {
            lastWarnDetail = String((optionsOrItem as { detail?: string }).detail ?? '')
            return warnDialogChoice
          }
          return undefined
        },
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
          get: (key: string, defaultValue?: unknown) => {
            if (key === 'secretScanMode') return secretScanMode
            return defaultValue
          }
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

    // Clear cached extension modules so they pick up our mockVscode
    for (const key of Object.keys(require.cache)) {
      if (key.endsWith(`${path.sep}extension.js`) || key.endsWith(`${path.sep}clipStack.js`)) {
        delete require.cache[key]
      }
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

  it('handles redact, warn (redact/raw/cancel), skip, and off modes for copyCode', async () => {
    const secretFile = path.join(workspaceRoot, 'config.ts')
    await fsp.writeFile(
      secretFile,
      `export const aws = "${FAKE_AWS_KEY}";\nexport const db = "${FAKE_DB_URL}";`,
      'utf8'
    )
    const copyCode = registeredCommands.get('copy-code-with-path.copyCode')
    assert.ok(copyCode)

    // 1. redact mode
    secretScanMode = 'redact'
    clipboardText = ''
    lastInfoMessage = ''
    await copyCode(makeUri(secretFile))
    assert.strictEqual(clipboardText.includes(FAKE_AWS_KEY), false)
    assert.strictEqual(clipboardText.includes('Sup3rS3cr3tP4ss!'), false)
    assert.strictEqual(clipboardText.includes('[REDACTED:AWS_ACCESS_KEY]'), true)
    assert.strictEqual(clipboardText.includes('[REDACTED:DATABASE_URL]'), true)
    assert.strictEqual(lastInfoMessage.includes('2 secret(s) redacted'), true)

    // 2. warn mode -> Cancel leaves clipboard unchanged
    secretScanMode = 'warn'
    warnDialogChoice = undefined
    clipboardText = 'PREVIOUS_CLIPBOARD'
    lastWarnMessage = ''
    lastWarnDetail = ''
    await copyCode(makeUri(secretFile))
    assert.strictEqual(clipboardText, 'PREVIOUS_CLIPBOARD')
    assert.strictEqual(lastWarnMessage.includes('2 potential secret(s)'), true)
    assert.strictEqual(lastWarnMessage.includes(FAKE_AWS_KEY), false, 'Warn message must never leak raw secret')
    assert.strictEqual(lastWarnDetail.includes(FAKE_AWS_KEY), false, 'Warn detail must never leak raw secret')
    assert.strictEqual(lastWarnDetail.includes('AWS Access Key'), true)

    // 3. warn mode -> Copy Redacted
    warnDialogChoice = 'Copy Redacted'
    clipboardText = ''
    await copyCode(makeUri(secretFile))
    assert.strictEqual(clipboardText.includes(FAKE_AWS_KEY), false)
    assert.strictEqual(clipboardText.includes('[REDACTED:AWS_ACCESS_KEY]'), true)

    // 4. warn mode -> Copy Anyway
    warnDialogChoice = 'Copy Anyway'
    clipboardText = ''
    await copyCode(makeUri(secretFile))
    assert.strictEqual(clipboardText.includes(FAKE_AWS_KEY), true)
    assert.strictEqual(clipboardText.includes('Sup3rS3cr3tP4ss!'), true)

    // 5. skip mode
    secretScanMode = 'skip'
    clipboardText = 'UNCHANGED'
    lastWarnMessage = ''
    await copyCode(makeUri(secretFile))
    assert.strictEqual(clipboardText, 'UNCHANGED')
    assert.strictEqual(lastWarnMessage.includes('Skipped 1 item(s)'), true)

    // 6. off mode
    secretScanMode = 'off'
    clipboardText = ''
    await copyCode(makeUri(secretFile))
    assert.strictEqual(clipboardText.includes(FAKE_AWS_KEY), true)
    assert.strictEqual(clipboardText.includes('Sup3rS3cr3tP4ss!'), true)
  })

  it('scans editor selection across redact, skip, and warn modes', async () => {
    const selFile = makeUri(path.join(workspaceRoot, 'snippet.ts'))
    const snippet = `const token = "${FAKE_GITHUB_PAT}";`
    activeEditorMock = {
      document: {
        uri: selFile,
        languageId: 'typescript',
        getText: () => snippet
      },
      selection: {
        isEmpty: false,
        start: { line: 0, character: 0 },
        end: { line: 0, character: snippet.length }
      }
    }

    const copySelection = registeredCommands.get('copy-code-with-path.copySelection')
    assert.ok(copySelection)

    secretScanMode = 'redact'
    clipboardText = ''
    lastInfoMessage = ''
    await copySelection()
    assert.strictEqual(clipboardText.includes(FAKE_GITHUB_PAT), false)
    assert.strictEqual(clipboardText.includes('[REDACTED:GITHUB_TOKEN]'), true)
    assert.strictEqual(lastInfoMessage.includes('1 secret(s) redacted'), true)

    secretScanMode = 'skip'
    clipboardText = 'KEEP_ME'
    lastWarnMessage = ''
    await copySelection()
    assert.strictEqual(clipboardText, 'KEEP_ME')
    assert.strictEqual(lastWarnMessage.includes('Skipped copying selection'), true)

    secretScanMode = 'warn'
    warnDialogChoice = undefined
    clipboardText = 'KEEP_ME_2'
    await copySelection()
    assert.strictEqual(clipboardText, 'KEEP_ME_2')
    activeEditorMock = undefined
  })

  it('scans folder copy and Clip Stack in skip and redact modes', async () => {
    const folderDir = path.join(workspaceRoot, 'pkg')
    await fsp.mkdir(folderDir, { recursive: true })
    const cleanFile = path.join(folderDir, 'clean.ts')
    const dirtyFile = path.join(folderDir, 'dirty.ts')
    await fsp.writeFile(cleanFile, 'export const clean = true;', 'utf8')
    await fsp.writeFile(dirtyFile, `export const pat = "${FAKE_GITHUB_PAT}";`, 'utf8')

    const copyFolder = registeredCommands.get('copy-code-with-path.copyFolderCode')
    const addToStack = registeredCommands.get('copy-code-with-path.addToStack')
    const copyStack = registeredCommands.get('copy-code-with-path.copyStack')
    const clearStack = registeredCommands.get('copy-code-with-path.clearStack')
    assert.ok(copyFolder && addToStack && copyStack && clearStack)

    // Folder copy in skip mode omits dirty.ts and keeps clean.ts
    secretScanMode = 'skip'
    clipboardText = ''
    lastWarnMessage = ''
    await copyFolder(makeUri(folderDir))
    assert.strictEqual(clipboardText.includes('export const clean = true;'), true)
    assert.strictEqual(clipboardText.includes('dirty.ts'), false)
    assert.strictEqual(lastWarnMessage.includes('1 item(s) skipped due to secrets'), true)

    // Clip Stack in redact mode redacts dirty.ts
    await clearStack()
    await addToStack(makeUri(cleanFile), [makeUri(cleanFile), makeUri(dirtyFile)])
    secretScanMode = 'redact'
    clipboardText = ''
    lastInfoMessage = ''
    await copyStack()
    assert.strictEqual(clipboardText.includes('export const clean = true;'), true)
    assert.strictEqual(clipboardText.includes(FAKE_GITHUB_PAT), false)
    assert.strictEqual(clipboardText.includes('[REDACTED:GITHUB_TOKEN]'), true)
    assert.strictEqual(lastInfoMessage.includes('1 secret(s) redacted'), true)
    await clearStack()
  })
})

describe('companion userscripts embedded secret detection', () => {
  const userscripts = [
    path.resolve(__dirname, '../../userscript/blockclip-to-zip.user.js'),
    path.resolve(__dirname, '../../userscript/blockclip-to-zip-chatgpt.user.js')
  ]

  async function extractDetectEmbeddedSecrets(
    filePath: string
  ): Promise<(content: string) => { count: number; labels: string[] }> {
    const src = await fsp.readFile(filePath, 'utf8')
    const startIdx = src.indexOf('const SECRET_EXACT_PLACEHOLDERS =')
    const endIdx = src.indexOf('function mergeParsedFiles(')
    assert.ok(
      startIdx !== -1 && endIdx > startIdx,
      `Could not locate secret scanner block in ${path.basename(filePath)}`
    )
    const snippet = `${src.slice(startIdx, endIdx)}\n;detectEmbeddedSecrets`
    const fn = vm.runInNewContext(snippet)
    assert.strictEqual(typeof fn, 'function')
    return fn as (content: string) => { count: number; labels: string[] }
  }

  for (const scriptPath of userscripts) {
    it(`detects secrets and ignores placeholders in ${path.basename(scriptPath)}`, async () => {
      const detect = await extractDetectEmbeddedSecrets(scriptPath)

      const hitAws = detect(`const key = "${FAKE_AWS_KEY}";`)
      assert.strictEqual(hitAws.count, 1)
      assert.ok(hitAws.labels.includes('AWS Access Key'))

      const hitDb = detect(`DATABASE_URL=${FAKE_DB_URL}`)
      assert.strictEqual(hitDb.count, 1)
      assert.ok(hitDb.labels.includes('Database URL Password'))

      const cleanPlaceholder = detect('OPENAI_API_KEY=YOUR_API_KEY\nDATABASE_URL=postgres://user:password@localhost/db')
      assert.strictEqual(cleanPlaceholder.count, 0)
    })
  }
})
