import * as vscode from 'vscode'
import type { ClipStackManager } from './clipStack'
import {
  buildStackQuickPickItems,
  buildStackQuickPickTitle,
  resolveNextActiveClipItem,
  type StackQuickPickItem
} from './stackManagerUi'

export function showClipStackQuickPick(stackManager: ClipStackManager): void {
  const initialItems = stackManager.getItems()
  if (initialItems.length === 0) {
    vscode.window.showInformationMessage(vscode.l10n.t('Clip stack is empty. Add files or snippets first.'))
    return
  }

  const buildCurrentItems = (currentItems: ReturnType<typeof stackManager.getItems>): StackQuickPickItem[] =>
    buildStackQuickPickItems(currentItems, stackManager.totalEstimatedTokens(), {
      t: (msg, ...args) => vscode.l10n.t(msg, ...args),
      separatorKind: vscode.QuickPickItemKind.Separator,
      createTrashIcon: () => new vscode.ThemeIcon('trash')
    })

  const qp = vscode.window.createQuickPick<StackQuickPickItem>()
  qp.title = buildStackQuickPickTitle(initialItems.length, stackManager.totalEstimatedTokens(), (msg, ...args) =>
    vscode.l10n.t(msg, ...args)
  )
  qp.placeholder = vscode.l10n.t('Select an item to view, or click the trash button to delete it')
  qp.items = buildCurrentItems(initialItems)

  let disposed = false
  const disposeQuickPick = () => {
    if (disposed) {
      return
    }
    disposed = true
    qp.dispose()
  }

  qp.onDidHide(() => {
    disposeQuickPick()
  })

  qp.onDidTriggerItemButton((e) => {
    if (!e.item.clipId) {
      return
    }

    const previousItems = stackManager.getItems()
    const removedClipIndex = previousItems.findIndex((item) => item.id === e.item.clipId)
    if (!stackManager.removeById(e.item.clipId)) {
      return
    }

    const remainingItems = stackManager.getItems()
    if (remainingItems.length === 0) {
      qp.hide()
      disposeQuickPick()
      return
    }

    const nextQpItems = buildCurrentItems(remainingItems)
    qp.title = buildStackQuickPickTitle(remainingItems.length, stackManager.totalEstimatedTokens(), (msg, ...args) =>
      vscode.l10n.t(msg, ...args)
    )
    qp.items = nextQpItems

    const nextActiveItem = resolveNextActiveClipItem(removedClipIndex, nextQpItems, qp.value)
    if (nextActiveItem) {
      qp.activeItems = [nextActiveItem]
    }
  })

  qp.onDidAccept(async () => {
    const selected = qp.selectedItems[0]
    qp.hide()
    if (!selected) return

    if (selected.action === 'copy') {
      vscode.commands.executeCommand('copy-code-with-path.copyStack')
    } else if (selected.action === 'clear') {
      vscode.commands.executeCommand('copy-code-with-path.clearStack')
    } else if (selected.clipId) {
      const item = stackManager.getItems().find((i) => i.id === selected.clipId)
      if (item) {
        try {
          const doc = await vscode.workspace.openTextDocument(item.uri)
          const ed = await vscode.window.showTextDocument(doc)
          if (item.lineRange) {
            const match = item.lineRange.match(/\d+/)
            if (match) {
              const lineNum = Math.min(Math.max(0, parseInt(match[0], 10) - 1), Math.max(0, doc.lineCount - 1))
              const pos = new vscode.Position(lineNum, 0)
              ed.selection = new vscode.Selection(pos, pos)
              ed.revealRange(new vscode.Range(pos, pos), vscode.TextEditorRevealType.InCenter)
            }
          }
        } catch {
          vscode.window.showWarningMessage(vscode.l10n.t('File no longer exists: {0}', item.relativePath))
        }
      }
    }
  })

  qp.show()
}
