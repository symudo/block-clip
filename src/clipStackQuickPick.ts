import * as vscode from 'vscode'
import type { ClipStackManager } from './clipStack'
import { formatTokenCount } from './formatter'

interface StackQuickPickItem extends vscode.QuickPickItem {
  clipId?: string
  action?: 'copy' | 'clear'
}

export function showClipStackQuickPick(stackManager: ClipStackManager): void {
  const items = stackManager.getItems()
  if (items.length === 0) {
    vscode.window.showInformationMessage(vscode.l10n.t('Clip stack is empty. Add files or snippets first.'))
    return
  }

  const totalTokensLabel = formatTokenCount(stackManager.totalEstimatedTokens())
  const qpItems: StackQuickPickItem[] = [
    {
      label: `$(copy) ${vscode.l10n.t('Copy All Stack Content to Clipboard')}`,
      description: vscode.l10n.t('{0} item(s) in stack · {1}', items.length, totalTokensLabel),
      action: 'copy'
    },
    {
      label: '',
      kind: vscode.QuickPickItemKind.Separator
    }
  ]

  items.forEach((item, index) => {
    const tag = item.isSnippet ? `(${item.lineRange})` : `(${vscode.l10n.t('Whole file')})`
    const itemTokenLabel = formatTokenCount(item.estimatedTokens ?? 0)
    qpItems.push({
      label: `${index + 1}. $(file-code) ${item.relativePath} ${tag}`,
      description: item.previewText ? `${itemTokenLabel} · ${item.previewText}` : itemTokenLabel,
      clipId: item.id,
      buttons: [
        {
          iconPath: new vscode.ThemeIcon('trash'),
          tooltip: vscode.l10n.t('Remove this item from stack')
        }
      ]
    })
  })

  qpItems.push(
    {
      label: '',
      kind: vscode.QuickPickItemKind.Separator
    },
    {
      label: `$(trash) ${vscode.l10n.t('Clear Entire Clip Stack')}`,
      action: 'clear'
    }
  )

  const qp = vscode.window.createQuickPick<StackQuickPickItem>()
  qp.title = vscode.l10n.t('Clip Stack Manager ({0} items, {1})', items.length, totalTokensLabel)
  qp.placeholder = vscode.l10n.t('Select an item to view, or click the trash button to delete it')
  qp.items = qpItems

  qp.onDidHide(() => {
    qp.dispose()
  })

  qp.onDidTriggerItemButton((e) => {
    if (e.item.clipId) {
      stackManager.removeById(e.item.clipId)
      vscode.window.showInformationMessage(vscode.l10n.t('Removed selected item from clip stack.'))
      qp.hide()
      if (stackManager.count() > 0) {
        vscode.commands.executeCommand('copy-code-with-path.manageStack')
      }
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
      const item = items.find((i) => i.id === selected.clipId)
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
