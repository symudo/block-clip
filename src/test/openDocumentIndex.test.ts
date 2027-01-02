import assert from 'node:assert'
import * as fsp from 'node:fs/promises'
import Module from 'node:module'
import * as os from 'node:os'
import * as path from 'node:path'
import { after, before, describe, it } from 'node:test'
import type * as vscode from 'vscode'
import type { createOpenDocumentIndex, findOpenDocument, readVscodeFileWithBudget } from '../vscodeFileReader'

interface MockUri {
  scheme: string
  fsPath: string
  path: string
  toString: () => string
}

interface MockTextDocument {
  uri: MockUri
  languageId: string
  lineCount: number
  isClosed?: boolean
  getText: () => string
  lineAt: (line: number) => { range: { end: { line: number; character: number } } }
  offsetAt: (position: { line: number; character: number }) => number
}

function makeUri(fsPath: string, scheme = 'file', customUriString?: string): MockUri {
  const normalized = fsPath.replace(/\\/g, '/')
  const uriStr = customUriString ?? (scheme === 'untitled' ? `untitled:${normalized}` : `${scheme}://${normalized}`)
  return {
    scheme,
    fsPath,
    path: normalized,
    toString: () => uriStr
  }
}

function makeTextDocument(
  uri: MockUri,
  text: string,
  languageId = 'typescript',
  onUriToString?: () => void
): MockTextDocument {
  const trackedUri: MockUri = onUriToString
    ? {
        ...uri,
        toString: () => {
          onUriToString()
          return uri.toString()
        }
      }
    : uri
  const lines = text.split('\n')
  return {
    uri: trackedUri,
    languageId,
    lineCount: lines.length,
    getText: () => text,
    lineAt: (line: number) => {
      const lineText = lines[line] ?? ''
      return { range: { end: { line, character: lineText.length } } }
    },
    offsetAt: () => text.length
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

interface VscodeFileReaderModule {
  createOpenDocumentIndex: typeof createOpenDocumentIndex
  findOpenDocument: typeof findOpenDocument
  readVscodeFileWithBudget: typeof readVscodeFileWithBudget
}

interface ExtensionModule {
  activate: (ctx: { subscriptions: unknown[] }) => void
  deactivate: () => void
}

function withSimulatedPlatform<T>(platform: NodeJS.Platform, fn: () => T): T {
  const originalDescriptor = Object.getOwnPropertyDescriptor(process, 'platform')
  Object.defineProperty(process, 'platform', {
    value: platform,
    configurable: true
  })
  try {
    return fn()
  } finally {
    if (originalDescriptor) {
      Object.defineProperty(process, 'platform', originalDescriptor)
    }
  }
}

describe('OpenDocumentIndex', () => {
  const registeredCommands = new Map<string, CommandCallback>()
  let clipboardText = ''
  let tempRoot = ''
  let workspaceRoot = ''
  let originalLoad: ModuleLoadFn | undefined
  let mockTextDocuments: MockTextDocument[] = []
  let readerModule: VscodeFileReaderModule | undefined
  let extensionModule: ExtensionModule | undefined

  before(async () => {
    tempRoot = await fsp.mkdtemp(path.join(os.tmpdir(), 'block-clip-open-doc-index-test-'))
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
          return task({ report: () => {} }, { isCancellationRequested: false })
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
        get textDocuments() {
          return mockTextDocuments
        },
        getWorkspaceFolder,
        getConfiguration: () => ({
          get: (_key: string, defaultValue?: unknown) => defaultValue,
          inspect: () => undefined
        }),
        fs: {
          stat: async (uri: MockUri) => {
            const st = await fsp.stat(uri.fsPath)
            const type = st.isDirectory() ? FileType.Directory : st.isFile() ? FileType.File : FileType.Unknown
            return { type, size: st.size }
          },
          readDirectory: async (uri: MockUri): Promise<[string, number][]> => {
            const entries = await fsp.readdir(uri.fsPath, { withFileTypes: true })
            entries.sort((a, b) => a.name.localeCompare(b.name))
            return entries.map((ent) => [
              ent.name,
              ent.isDirectory() ? FileType.Directory : ent.isFile() ? FileType.File : FileType.Unknown
            ])
          },
          readFile: async (uri: MockUri) => new Uint8Array(await fsp.readFile(uri.fsPath))
        }
      }
    }

    const moduleWithLoad = Module as ModuleWithLoad
    originalLoad = moduleWithLoad._load
    moduleWithLoad._load = (request: string, parent: unknown, isMain: boolean) => {
      if (request === 'vscode') {
        return mockVscode
      }
      return originalLoad?.call(Module, request, parent, isMain)
    }

    const modulesToClear = [
      '../vscodeFileReader',
      '../clipStack',
      '../workspaceUtils',
      '../directoryTraversal',
      '../clipboardExporter',
      '../copyCommands',
      '../clipStackQuickPick',
      '../clipStackCommands',
      '../extension'
    ]
    for (const rel of modulesToClear) {
      const resolved = require.resolve(rel)
      delete require.cache[resolved]
    }
    readerModule = require('../vscodeFileReader') as VscodeFileReaderModule
    extensionModule = require('../extension') as ExtensionModule
    extensionModule.activate({ subscriptions: [] })
  })

  after(async () => {
    extensionModule?.deactivate()
    if (originalLoad) {
      const moduleWithLoad = Module as ModuleWithLoad
      moduleWithLoad._load = originalLoad
    }
    for (const rel of [
      '../vscodeFileReader',
      '../clipStack',
      '../workspaceUtils',
      '../directoryTraversal',
      '../clipboardExporter',
      '../copyCommands',
      '../clipStackQuickPick',
      '../clipStackCommands',
      '../extension'
    ]) {
      const resolved = require.resolve(rel)
      delete require.cache[resolved]
    }
    if (tempRoot) {
      await fsp.rm(tempRoot, { recursive: true, force: true })
    }
  })

  it('matches linear findOpenDocument across file, untitled, and custom URI schemes', () => {
    assert.ok(readerModule)
    const fileDoc = makeTextDocument(makeUri('/repo/src/app.ts', 'file'), 'file content', 'typescript')
    const untitledDoc = makeTextDocument(makeUri('Untitled-1', 'untitled'), 'untitled content', 'plaintext')
    const remoteDoc = makeTextDocument(
      makeUri('/repo/src/remote.ts', 'vscode-remote', 'vscode-remote://ssh-remote+box/repo/src/remote.ts'),
      'remote content',
      'typescript'
    )
    const gitDoc = makeTextDocument(
      makeUri('/repo/src/app.ts', 'git', 'git:/repo/src/app.ts?ref=HEAD'),
      'git content',
      'typescript'
    )

    mockTextDocuments = [fileDoc, untitledDoc, remoteDoc, gitDoc]
    const index = readerModule.createOpenDocumentIndex()

    const queries: MockUri[] = [
      makeUri('/repo/src/app.ts', 'file'),
      makeUri('/repo/src/missing.ts', 'file'),
      makeUri('Untitled-1', 'untitled'),
      makeUri('Untitled-2', 'untitled'),
      makeUri('/repo/src/remote.ts', 'vscode-remote', 'vscode-remote://ssh-remote+box/repo/src/remote.ts'),
      // Same fsPath but different URI string with same scheme -> falls back to (scheme, normalized fsPath)
      makeUri('/repo/src/remote.ts', 'vscode-remote', 'vscode-remote://other-host/repo/src/remote.ts'),
      // Same fsPath but different scheme -> must NOT match fileDoc
      makeUri('/repo/src/app.ts', 'custom-scheme'),
      makeUri('/repo/src/app.ts', 'git', 'git:/repo/src/app.ts?ref=HEAD')
    ]

    for (const query of queries) {
      const expected = readerModule.findOpenDocument(query as unknown as vscode.Uri)
      const viaIndex = index.find(query as unknown as vscode.Uri)
      const viaParam = readerModule.findOpenDocument(query as unknown as vscode.Uri, index)
      assert.strictEqual(viaIndex, expected, `index.find mismatch for ${query.toString()}`)
      assert.strictEqual(viaParam, expected, `findOpenDocument(uri, index) mismatch for ${query.toString()}`)
    }

    assert.strictEqual(index.find(makeUri('/repo/src/app.ts', 'custom-scheme') as unknown as vscode.Uri), undefined)
  })

  it('matches Windows backslash and case differences via normalizePathKey', () => {
    assert.ok(readerModule)
    withSimulatedPlatform('win32', () => {
      assert.ok(readerModule)
      const winDoc = makeTextDocument(
        makeUri('C:\\Repo\\Src\\Component.tsx', 'file', 'file:///c%3A/Repo/Src/Component.tsx'),
        'win content',
        'typescriptreact'
      )
      mockTextDocuments = [winDoc]
      const index = readerModule.createOpenDocumentIndex()

      const queries: MockUri[] = [
        makeUri('c:/repo/src/component.tsx', 'file', 'file:///c:/repo/src/component.tsx'),
        makeUri('C:\\REPO\\SRC\\COMPONENT.TSX', 'file', 'file:///C:/REPO/SRC/COMPONENT.TSX'),
        makeUri('D:\\Repo\\Src\\Component.tsx', 'file', 'file:///d:/Repo/Src/Component.tsx')
      ]

      for (const query of queries) {
        const expected = readerModule.findOpenDocument(query as unknown as vscode.Uri)
        const actual = index.find(query as unknown as vscode.Uri)
        assert.strictEqual(actual, expected, `Windows equivalence mismatch for ${query.fsPath}`)
      }

      assert.strictEqual(
        index.find(
          makeUri('c:/repo/src/component.tsx', 'file', 'file:///c:/repo/src/component.tsx') as unknown as vscode.Uri
        ),
        winDoc as unknown as vscode.TextDocument
      )
    })
  })

  it('preserves first-match ordering for duplicate keys and checks exact URI before scheme+path fallback', () => {
    assert.ok(readerModule)
    // Duplicate exact URI key: first document wins
    const dupUriFirst = makeTextDocument(makeUri('/repo/dup.ts', 'file'), 'first dup', 'typescript')
    const dupUriSecond = makeTextDocument(makeUri('/repo/dup.ts', 'file'), 'second dup', 'typescript')

    // Duplicate (scheme, normalized fsPath) key with distinct URI strings:
    // exact URI match must take priority over scheme+path fallback,
    // and fallback must return the first document inserted for that scheme+path.
    const samePathFirst = makeTextDocument(
      makeUri('/repo/shared.ts', 'file', 'file:///repo/shared.ts?v=1'),
      'first shared',
      'typescript'
    )
    const samePathSecond = makeTextDocument(
      makeUri('/repo/shared.ts', 'file', 'file:///repo/shared.ts?v=2'),
      'second shared',
      'typescript'
    )

    mockTextDocuments = [dupUriFirst, dupUriSecond, samePathFirst, samePathSecond]
    const index = readerModule.createOpenDocumentIndex()

    // Duplicate exact URI -> first document wins (matches linear find)
    const dupQuery = makeUri('/repo/dup.ts', 'file')
    assert.strictEqual(index.find(dupQuery as unknown as vscode.Uri), dupUriFirst as unknown as vscode.TextDocument)
    assert.strictEqual(
      index.find(dupQuery as unknown as vscode.Uri),
      readerModule.findOpenDocument(dupQuery as unknown as vscode.Uri)
    )

    // Exact URI match for second shared doc wins in both OpenDocumentIndex.find and linear findOpenDocument
    const exactSecondQuery = makeUri('/repo/shared.ts', 'file', 'file:///repo/shared.ts?v=2')
    assert.strictEqual(
      index.find(exactSecondQuery as unknown as vscode.Uri),
      samePathSecond as unknown as vscode.TextDocument
    )
    assert.strictEqual(
      readerModule.findOpenDocument(exactSecondQuery as unknown as vscode.Uri),
      samePathSecond as unknown as vscode.TextDocument
    )
    assert.strictEqual(
      index.find(exactSecondQuery as unknown as vscode.Uri),
      readerModule.findOpenDocument(exactSecondQuery as unknown as vscode.Uri)
    )

    // Non-matching URI string with matching (scheme, fsPath) falls back to first shared doc
    const fallbackQuery = makeUri('/repo/shared.ts', 'file', 'file:///repo/shared.ts?v=3')
    assert.strictEqual(
      index.find(fallbackQuery as unknown as vscode.Uri),
      samePathFirst as unknown as vscode.TextDocument
    )
    assert.strictEqual(
      index.find(fallbackQuery as unknown as vscode.Uri),
      readerModule.findOpenDocument(fallbackQuery as unknown as vscode.Uri)
    )
  })

  it('guards against closed documents in snapshots while staying compatible with mocks omitting isClosed', async () => {
    assert.ok(readerModule)
    const filePath = path.join(workspaceRoot, 'closed-mid-batch.ts')
    await fsp.writeFile(filePath, 'fresh disk content', 'utf8')
    const fileUri = makeUri(filePath, 'file', `file://${filePath.replace(/\\/g, '/')}?v=1`)
    const fallbackUri = makeUri(filePath, 'file', `file://${filePath.replace(/\\/g, '/')}?v=fallback`)

    // 1. Document open at snapshot creation, then closed mid-batch -> returns undefined and falls back to disk
    const openThenClosed = makeTextDocument(fileUri, 'stale unsaved buffer', 'typescript')
    openThenClosed.isClosed = false
    mockTextDocuments = [openThenClosed]
    const index = readerModule.createOpenDocumentIndex()

    assert.strictEqual(index.find(fileUri as unknown as vscode.Uri), openThenClosed as unknown as vscode.TextDocument)

    openThenClosed.isClosed = true
    assert.strictEqual(index.find(fileUri as unknown as vscode.Uri), undefined)
    assert.strictEqual(index.find(fallbackUri as unknown as vscode.Uri), undefined)
    assert.strictEqual(readerModule.findOpenDocument(fileUri as unknown as vscode.Uri), undefined)

    const diskRead = await readerModule.readVscodeFileWithBudget(fileUri as unknown as vscode.Uri, 1024, index)
    assert.deepStrictEqual(diskRead, {
      status: 'ok',
      content: 'fresh disk content'
    })

    // 2. Already-closed document does not shadow an open document with the same URI/path
    const closedFirst = makeTextDocument(makeUri('/repo/reopened.ts', 'file'), 'closed buffer', 'typescript')
    closedFirst.isClosed = true
    const openSecond = makeTextDocument(makeUri('/repo/reopened.ts', 'file'), 'open buffer', 'typescript')
    // Intentionally omit isClosed on openSecond to verify compatibility with mocks lacking isClosed
    mockTextDocuments = [closedFirst, openSecond]
    const reopenedIndex = readerModule.createOpenDocumentIndex()
    const reopenedQuery = makeUri('/repo/reopened.ts', 'file')

    assert.strictEqual(
      reopenedIndex.find(reopenedQuery as unknown as vscode.Uri),
      openSecond as unknown as vscode.TextDocument
    )
    assert.strictEqual(
      readerModule.findOpenDocument(reopenedQuery as unknown as vscode.Uri),
      openSecond as unknown as vscode.TextDocument
    )
  })

  it('keeps backward-compatible default behavior in readVscodeFileWithBudget with and without openDocIndex', async () => {
    assert.ok(readerModule)
    const filePath = path.join(workspaceRoot, 'single.ts')
    await fsp.writeFile(filePath, 'disk content', 'utf8')
    const fileUri = makeUri(filePath)
    const openDoc = makeTextDocument(fileUri, 'unsaved editor buffer', 'typescript')
    mockTextDocuments = [openDoc]

    const withoutIndex = await readerModule.readVscodeFileWithBudget(fileUri as unknown as vscode.Uri, 1024)
    const index = readerModule.createOpenDocumentIndex()
    const withIndex = await readerModule.readVscodeFileWithBudget(fileUri as unknown as vscode.Uri, 1024, index)

    assert.deepStrictEqual(withoutIndex, {
      status: 'ok',
      content: 'unsaved editor buffer',
      languageId: 'typescript'
    })
    assert.deepStrictEqual(withIndex, withoutIndex)
  })

  it('indexes open documents once per batch across copyFolderCode, addFolderToStack, and copyStack (O(D + F))', async () => {
    const batchDir = path.join(workspaceRoot, 'batch-perf')
    await fsp.mkdir(batchDir, { recursive: true })

    const fileCount = 25
    const openDocCount = 10
    const filePaths: string[] = []
    for (let i = 0; i < fileCount; i++) {
      const fp = path.join(batchDir, `file_${String(i).padStart(2, '0')}.ts`)
      await fsp.writeFile(fp, `export const disk_${i} = ${i}\n`, 'utf8')
      filePaths.push(fp)
    }

    let docUriToStringCalls = 0
    const buildTrackedOpenDocs = (marker: string): MockTextDocument[] => {
      const docs: MockTextDocument[] = []
      for (let i = 0; i < openDocCount; i++) {
        const uri = makeUri(filePaths[i])
        docs.push(
          makeTextDocument(uri, `export const ${marker}_${i} = ${i}\n`, 'typescript', () => {
            docUriToStringCalls++
          })
        )
      }
      return docs
    }

    mockTextDocuments = buildTrackedOpenDocs('unsaved_v1')
    const batchDirUri = makeUri(batchDir)

    // 1. copyFolderCode -> processUris
    docUriToStringCalls = 0
    clipboardText = ''
    const copyFolderCmd = registeredCommands.get('copy-code-with-path.copyFolderCode')
    assert.ok(copyFolderCmd)
    await copyFolderCmd(batchDirUri)

    assert.strictEqual(
      docUriToStringCalls,
      openDocCount,
      `copyFolderCode should scan textDocuments once (expected ${openDocCount}, got ${docUriToStringCalls})`
    )
    assert.ok(clipboardText.includes('unsaved_v1_0'), 'copyFolderCode should copy unsaved open document buffer')
    assert.ok(clipboardText.includes('disk_24'), 'copyFolderCode should also copy closed files from disk')

    // 2. addFolderToStack -> handleAddToStack
    docUriToStringCalls = 0
    const clearStackCmd = registeredCommands.get('copy-code-with-path.clearStack')
    await clearStackCmd?.()
    const addFolderCmd = registeredCommands.get('copy-code-with-path.addFolderToStack')
    assert.ok(addFolderCmd)
    await addFolderCmd(batchDirUri)

    assert.strictEqual(
      docUriToStringCalls,
      openDocCount,
      `addFolderToStack should scan textDocuments once (expected ${openDocCount}, got ${docUriToStringCalls})`
    )

    // 3. copyStack -> ClipStackManager.formatAll (also verify ephemeral fresh snapshot after textDocuments mutation)
    mockTextDocuments = buildTrackedOpenDocs('unsaved_v2')
    docUriToStringCalls = 0
    clipboardText = ''
    const copyStackCmd = registeredCommands.get('copy-code-with-path.copyStack')
    assert.ok(copyStackCmd)
    await copyStackCmd()

    assert.strictEqual(
      docUriToStringCalls,
      openDocCount,
      `copyStack should scan textDocuments once (expected ${openDocCount}, got ${docUriToStringCalls})`
    )
    assert.ok(
      clipboardText.includes('unsaved_v2_0'),
      'copyStack should reflect updated vscode.workspace.textDocuments without stale cache'
    )
    assert.ok(clipboardText.includes('disk_24'), 'copyStack should also format closed files from disk')
  })
})
