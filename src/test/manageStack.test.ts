import assert from 'node:assert'
import Module from 'node:module'
import { after, before, beforeEach, describe, it } from 'node:test'
import {
  buildStackQuickPickItems,
  buildStackQuickPickTitle,
  resolveNextActiveClipItem,
  type StackQuickPickItem
} from '../stackManagerUi'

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

interface MockQuickPick {
  title: string
  placeholder: string
  value: string
  items: readonly StackQuickPickItem[]
  activeItems: readonly StackQuickPickItem[]
  selectedItems: readonly StackQuickPickItem[]
  showCount: number
  hideCount: number
  disposeCount: number
  onDidHide: (listener: () => void) => { dispose: () => void }
  onDidTriggerItemButton: (listener: (e: { item: StackQuickPickItem; button: unknown }) => void) => {
    dispose: () => void
  }
  onDidAccept: (listener: () => void | Promise<void>) => { dispose: () => void }
  show: () => void
  hide: () => void
  dispose: () => void
  triggerItemButton: (item: StackQuickPickItem) => void
  triggerAccept: (item: StackQuickPickItem) => Promise<void>
}

type CommandCallback = (...args: unknown[]) => Promise<void> | void
type ModuleLoadFn = (request: string, parent: unknown, isMain: boolean) => unknown
type ModuleWithLoad = typeof Module & { _load: ModuleLoadFn }

describe('stackManagerUi helpers', () => {
  const t = (msg: string, ...args: Array<string | number | boolean>) =>
    msg.replace(/\{(\d+)\}/g, (_m, idx) => String(args[Number(idx)] ?? ''))

  it('builds Copy All summary with live item count and token budget and formats clip items', () => {
    const items = buildStackQuickPickItems(
      [
        {
          id: '1',
          relativePath: 'src/app.ts',
          isSnippet: false,
          previewText: 'Whole file content',
          estimatedTokens: 400
        },
        {
          id: '2',
          relativePath: 'src/util.ts',
          isSnippet: true,
          lineRange: 'lines 10-20',
          previewText: 'export function foo()',
          estimatedTokens: 800
        }
      ],
      1200,
      {
        t,
        separatorKind: -1,
        createTrashIcon: () => ({ id: 'trash' }) as never
      }
    )

    assert.strictEqual(items[0].action, 'copy')
    assert.strictEqual(items[0].description, '2 item(s) in stack · ~1.2k tokens')
    assert.strictEqual(items[2].clipId, '1')
    assert.strictEqual(items[2].label, '1. $(file-code) src/app.ts (Whole file)')
    assert.strictEqual(items[3].clipId, '2')
    assert.strictEqual(items[3].label, '2. $(file-code) src/util.ts (lines 10-20)')
    assert.strictEqual(items[items.length - 1].action, 'clear')

    const title = buildStackQuickPickTitle(2, 1200, t)
    assert.strictEqual(title, 'Clip Stack Manager (2 items, ~1.2k tokens)')
  })

  it('selects adjacent remaining item when unfiltered and defers to native QuickPick when filtered', () => {
    const nextItems: StackQuickPickItem[] = [
      { label: 'Copy All', action: 'copy' },
      { label: '1. $(file-code) src/app.ts (Whole file)', clipId: 'a' },
      { label: '2. $(file-code) src/service.ts (Whole file)', clipId: 'b' },
      { label: '3. $(file-code) src/foo.test.ts (Whole file)', clipId: 'c' },
      { label: 'Clear', action: 'clear' }
    ]

    assert.strictEqual(resolveNextActiveClipItem(0, nextItems, '')?.clipId, 'a')
    assert.strictEqual(resolveNextActiveClipItem(1, nextItems, '   ')?.clipId, 'b')
    assert.strictEqual(resolveNextActiveClipItem(5, nextItems, '')?.clipId, 'c')
    assert.strictEqual(resolveNextActiveClipItem(0, nextItems, 'test'), undefined)
    assert.strictEqual(resolveNextActiveClipItem(0, nextItems, 'ftst'), undefined)
    assert.strictEqual(resolveNextActiveClipItem(0, [{ label: 'Copy All', action: 'copy' }], ''), undefined)
  })
})

describe('manageStackCommand in-place QuickPick updates', () => {
  const registeredCommands = new Map<string, CommandCallback>()
  const executedCommands: string[] = []
  const infoMessages: string[] = []
  const createdQuickPicks: MockQuickPick[] = []
  let statusBarVisible = false
  let statusBarText = ''
  let openedDocumentPath: string | undefined
  let revealedLine: number | undefined
  let originalLoad: ModuleLoadFn | undefined
  let extensionModule: { activate: (ctx: { subscriptions: unknown[] }) => void; deactivate: () => void } | undefined
  let clipStackModule:
    | {
        ClipStackManager: {
          getInstance: () => {
            addItem: (item: Record<string, unknown>) => void
            clear: () => number
            count: () => number
          }
          resetInstance: () => void
        }
      }
    | undefined

  function createMockQuickPick(): MockQuickPick {
    let hideListener: (() => void) | undefined
    let buttonListener: ((e: { item: StackQuickPickItem; button: unknown }) => void) | undefined
    let acceptListener: (() => void | Promise<void>) | undefined

    const qp: MockQuickPick = {
      title: '',
      placeholder: '',
      value: '',
      items: [],
      activeItems: [],
      selectedItems: [],
      showCount: 0,
      hideCount: 0,
      disposeCount: 0,
      onDidHide(listener) {
        hideListener = listener
        return { dispose: () => {} }
      },
      onDidTriggerItemButton(listener) {
        buttonListener = listener
        return { dispose: () => {} }
      },
      onDidAccept(listener) {
        acceptListener = listener
        return { dispose: () => {} }
      },
      show() {
        qp.showCount++
      },
      hide() {
        qp.hideCount++
        hideListener?.()
      },
      dispose() {
        qp.disposeCount++
      },
      triggerItemButton(item) {
        buttonListener?.({ item, button: item.buttons?.[0] })
      },
      async triggerAccept(item) {
        qp.selectedItems = [item]
        await acceptListener?.()
      }
    }

    createdQuickPicks.push(qp)
    return qp
  }

  before(() => {
    const mockVscode = {
      QuickPickItemKind: { Separator: -1, Default: 0 },
      StatusBarAlignment: { Left: 1, Right: 2 },
      ProgressLocation: { Notification: 15 },
      TextEditorRevealType: { InCenter: 2 },
      ThemeIcon: class ThemeIcon {
        constructor(public readonly id: string) {}
      },
      Position: class Position {
        constructor(
          public readonly line: number,
          public readonly character: number
        ) {}
      },
      Selection: class Selection {
        constructor(
          public readonly anchor: { line: number; character: number },
          public readonly active: { line: number; character: number }
        ) {}
      },
      Range: class Range {
        constructor(
          public readonly start: { line: number; character: number },
          public readonly end: { line: number; character: number }
        ) {}
      },
      Uri: {
        file: makeUri
      },
      l10n: {
        t: (msg: string, ...args: unknown[]) => msg.replace(/\{(\d+)\}/g, (_m, idx) => String(args[Number(idx)] ?? ''))
      },
      commands: {
        registerCommand: (id: string, cb: CommandCallback) => {
          registeredCommands.set(id, cb)
          return { dispose: () => {} }
        },
        executeCommand: async (id: string, ...args: unknown[]) => {
          executedCommands.push(id)
          const cb = registeredCommands.get(id)
          if (cb) {
            await cb(...args)
          }
        }
      },
      window: {
        createStatusBarItem: () => ({
          get text() {
            return statusBarText
          },
          set text(val: string) {
            statusBarText = val
          },
          tooltip: '',
          command: '',
          show: () => {
            statusBarVisible = true
          },
          hide: () => {
            statusBarVisible = false
          },
          dispose: () => {}
        }),
        createQuickPick: () => createMockQuickPick(),
        showInformationMessage: async (msg: string) => {
          infoMessages.push(msg)
          return undefined
        },
        showWarningMessage: async () => undefined,
        showErrorMessage: async () => undefined,
        showTextDocument: async (doc: { uri: MockUri; lineCount: number }) => {
          openedDocumentPath = doc.uri.fsPath
          const editor = {
            selection: undefined as unknown,
            revealRange: (range: { start: { line: number } }) => {
              revealedLine = range.start.line
            }
          }
          return editor
        }
      },
      workspace: {
        openTextDocument: async (uri: MockUri) => ({ uri, lineCount: 100 }),
        getConfiguration: () => ({ get: () => 50 })
      }
    }

    const moduleWithLoad = Module as ModuleWithLoad
    originalLoad = moduleWithLoad._load
    moduleWithLoad._load = function patchedLoad(request: string, parent: unknown, isMain: boolean): unknown {
      if (request === 'vscode') {
        return mockVscode
      }
      return (originalLoad as ModuleLoadFn).call(this, request, parent, isMain)
    }

    const extensionPath = require.resolve('../extension')
    const clipStackPath = require.resolve('../clipStack')
    delete require.cache[extensionPath]
    delete require.cache[clipStackPath]

    clipStackModule = require('../clipStack')
    extensionModule = require('../extension')
    extensionModule?.activate({ subscriptions: [] })
  })

  after(() => {
    extensionModule?.deactivate()
    clipStackModule?.ClipStackManager.resetInstance()
    if (originalLoad) {
      ;(Module as ModuleWithLoad)._load = originalLoad
    }
    delete require.cache[require.resolve('../extension')]
    delete require.cache[require.resolve('../clipStack')]
  })

  beforeEach(() => {
    executedCommands.length = 0
    infoMessages.length = 0
    createdQuickPicks.length = 0
    openedDocumentPath = undefined
    revealedLine = undefined
    clipStackModule?.ClipStackManager.getInstance().clear()
  })

  function seedStack(count: number) {
    const manager = clipStackModule?.ClipStackManager.getInstance()
    assert.ok(manager)
    for (let i = 1; i <= count; i++) {
      manager.addItem({
        id: `item-${i}`,
        uri: makeUri(`/workspace/src/file${i}.test.ts`),
        fsPath: `/workspace/src/file${i}.test.ts`,
        relativePath: `src/file${i}.test.ts`,
        language: 'typescript',
        isSnippet: true,
        lineRange: `lines ${i * 10}-${i * 10 + 5}`,
        snippetContent: `const x = ${i}`,
        previewText: `const x = ${i}`,
        estimatedTokens: 100 * i,
        addedAt: i
      })
    }
  }

  it('removes five items in place without hiding, reopening, losing filter text, or emitting toasts', async () => {
    seedStack(6)
    const manageStack = registeredCommands.get('copy-code-with-path.manageStack')
    assert.ok(manageStack)

    await manageStack()
    assert.strictEqual(createdQuickPicks.length, 1)
    const qp = createdQuickPicks[0]
    qp.value = 'test'

    assert.strictEqual(qp.title, 'Clip Stack Manager (6 items, ~2.1k tokens)')
    assert.strictEqual(qp.items[0].description, '6 item(s) in stack · ~2.1k tokens')

    // Delete 5 items in a row
    for (let step = 0; step < 5; step++) {
      const clipItems = qp.items.filter((item) => item.clipId !== undefined)
      const toRemove = clipItems[0]
      qp.triggerItemButton(toRemove)
    }

    assert.strictEqual(createdQuickPicks.length, 1, 'QuickPick must not be recreated')
    assert.strictEqual(qp.hideCount, 0, 'QuickPick must stay open while items remain')
    assert.strictEqual(qp.disposeCount, 0)
    assert.strictEqual(qp.value, 'test', 'Filter value must be preserved')
    assert.strictEqual(infoMessages.length, 0, 'Must emit zero toast notifications on inline deletion')
    assert.strictEqual(
      executedCommands.filter((id) => id === 'copy-code-with-path.manageStack').length,
      0,
      'Must not re-execute manageStack command'
    )

    assert.strictEqual(qp.title, 'Clip Stack Manager (1 items, ~600 tokens)')
    assert.strictEqual(qp.items[0].description, '1 item(s) in stack · ~600 tokens')
    assert.strictEqual(
      qp.activeItems.length,
      0,
      'Must not forcibly override activeItems while a filter query is active'
    )
    assert.strictEqual(statusBarVisible, true)
    assert.ok(statusBarText.includes('Clip Stack: 1 (~600 tokens)'))
  })

  it('closes and disposes QuickPick cleanly when the final item is removed', async () => {
    seedStack(1)
    const manageStack = registeredCommands.get('copy-code-with-path.manageStack')
    assert.ok(manageStack)

    await manageStack()
    const qp = createdQuickPicks[0]
    const onlyClip = qp.items.find((item) => item.clipId === 'item-1')
    assert.ok(onlyClip)

    qp.triggerItemButton(onlyClip)

    assert.strictEqual(qp.hideCount, 1)
    assert.strictEqual(qp.disposeCount, 1)
    assert.strictEqual(infoMessages.length, 0)
    assert.strictEqual(statusBarVisible, false)
    assert.strictEqual(clipStackModule?.ClipStackManager.getInstance().count(), 0)
  })

  it('jumps directly to a remaining item after in-place deletion and supports Copy All', async () => {
    seedStack(3)
    const manageStack = registeredCommands.get('copy-code-with-path.manageStack')
    assert.ok(manageStack)

    await manageStack()
    const qp = createdQuickPicks[0]

    // Delete item-1, focus moves to item-2
    const firstClip = qp.items.find((item) => item.clipId === 'item-1')
    assert.ok(firstClip)
    qp.triggerItemButton(firstClip)
    assert.strictEqual(qp.activeItems[0]?.clipId, 'item-2')

    // Accept item-2 -> jumps to line 20 (0-based 19)
    const secondClip = qp.items.find((item) => item.clipId === 'item-2')
    assert.ok(secondClip)
    await qp.triggerAccept(secondClip)
    assert.strictEqual(openedDocumentPath, '/workspace/src/file2.test.ts')
    assert.strictEqual(revealedLine, 19)
  })
})
