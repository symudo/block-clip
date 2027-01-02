import * as path from 'node:path'
import * as vscode from 'vscode'
import {
  classifyTargetUris,
  collectTargetFileUris,
  resolveExplorerSelectedUris,
  resolveTargetUris
} from './clipboardExporter'
import type { ClipStackManager } from './clipStack'
import { showClipStackQuickPick } from './clipStackQuickPick'
import { createConcurrencyLimiter } from './concurrency'
import { DEFAULT_FILE_READ_CONCURRENCY } from './fileReader'
import {
  estimateTokens,
  estimateTokensFromBytes,
  formatLineRange,
  formatStats,
  getLanguage,
  isBinaryFile,
  normalizePathKey
} from './formatter'
import { createOpenDocumentIndex, findOpenDocument } from './vscodeFileReader'
import { createItemProgressCallback, getErrorMessage, getMaxContentConfig, getRelativePath } from './workspaceUtils'

export function registerClipStackCommands(stackManager: ClipStackManager): vscode.Disposable[] {
  // 3A. 将当前编辑器选中代码片段加入暂存栈（明确操作，绝不与侧边栏/Tab 混淆）
  const addSelectionToStackCommand = vscode.commands.registerCommand(
    'copy-code-with-path.addSelectionToStack',
    async () => {
      const editor = vscode.window.activeTextEditor
      if (!editor || editor.selection.isEmpty) {
        vscode.window.showWarningMessage(vscode.l10n.t('No text selected in the active editor.'))
        return
      }

      const doc = editor.document
      const selection = editor.selection
      const snippetText = doc.getText(selection)
      const lineRange = formatLineRange(selection.start.line, selection.end.line, selection.end.character)
      const relPath = getRelativePath(doc.uri)
      const lang = getLanguage(doc.uri.fsPath, doc.languageId)
      const preview = snippetText.trim().replace(/\s+/g, ' ').substring(0, 60)

      stackManager.addItem({
        id: `${doc.uri.fsPath}#${Date.now()}#${Math.random().toString(36).substring(2, 7)}`,
        uri: doc.uri,
        fsPath: doc.uri.fsPath,
        relativePath: relPath,
        language: lang,
        isSnippet: true,
        lineRange,
        snippetContent: snippetText,
        previewText: preview,
        addedAt: Date.now(),
        estimatedTokens: estimateTokens(snippetText)
      })

      vscode.window.showInformationMessage(
        vscode.l10n.t('Added code snippet ({0}) to clip stack. Total: {1} item(s).', lineRange, stackManager.count())
      )
    }
  )

  // 3B. 添加文件或文件夹到暂存栈（无参数快捷键触发且有选区时，智能转调片段入栈；右键菜单明确入栈文件/文件夹）
  const handleAddToStack = async (clickedUri?: vscode.Uri, allSelectedUris?: vscode.Uri[]) => {
    const editor = vscode.window.activeTextEditor
    if (!clickedUri && (!allSelectedUris || allSelectedUris.length === 0) && editor && !editor.selection.isEmpty) {
      await vscode.commands.executeCommand('copy-code-with-path.addSelectionToStack')
      return
    }

    const targetUris = resolveTargetUris(clickedUri, allSelectedUris)
    if (targetUris.length === 0 || !targetUris[0]) {
      vscode.window.showErrorMessage(
        vscode.l10n.t('Cannot get file path. Please use from the explorer or an editor tab.')
      )
      return
    }

    try {
      const resolvedTargets = await classifyTargetUris(targetUris)
      const hasDirectory = resolvedTargets.some((t) => t.kind === 'directory')

      const { files: fileUris, cancelled } = hasDirectory
        ? await vscode.window.withProgress(
            {
              location: vscode.ProgressLocation.Notification,
              title: vscode.l10n.t('Scanning folder files for Clip Stack...'),
              cancellable: true
            },
            (progress, token) => collectTargetFileUris(resolvedTargets, progress, token)
          )
        : await collectTargetFileUris(resolvedTargets)

      if (cancelled) {
        return
      }

      if (fileUris.length === 0) {
        vscode.window.showWarningMessage(vscode.l10n.t('No valid files found in the selection.'))
        return
      }

      const now = Date.now()
      const wholeFilePreview = vscode.l10n.t('Whole file content')
      const MAX_OPEN_DOC_TOKEN_SAMPLE_CHARS = 256 * 1024
      const statLimiter = createConcurrencyLimiter(DEFAULT_FILE_READ_CONCURRENCY)
      const openDocIndex = createOpenDocumentIndex()
      const itemsToAdd = await Promise.all(
        fileUris.map((uri) =>
          statLimiter.run(async () => {
            const relPath = getRelativePath(uri)
            const openDoc = findOpenDocument(uri, openDocIndex)
            const lang = getLanguage(uri.fsPath, openDoc?.languageId)
            let estimatedTokens = 0
            if (isBinaryFile(uri.fsPath)) {
              estimatedTokens = estimateTokens(`File: ${relPath}\n`)
            } else if (openDoc) {
              const approxEndOffset = openDoc.offsetAt(openDoc.lineAt(Math.max(0, openDoc.lineCount - 1)).range.end)
              if (approxEndOffset <= MAX_OPEN_DOC_TOKEN_SAMPLE_CHARS) {
                estimatedTokens = estimateTokens(openDoc.getText())
              } else {
                estimatedTokens = estimateTokensFromBytes(approxEndOffset)
              }
            } else if (uri.scheme !== 'untitled') {
              try {
                const stat = await vscode.workspace.fs.stat(uri)
                estimatedTokens = estimateTokensFromBytes(stat.size)
              } catch {
                estimatedTokens = 0
              }
            }
            return {
              id: normalizePathKey(uri.fsPath),
              uri,
              fsPath: uri.fsPath,
              relativePath: relPath,
              language: lang,
              isSnippet: false,
              previewText: wholeFilePreview,
              addedAt: now,
              estimatedTokens
            }
          })
        )
      )
      const addedUniqueCount = stackManager.addItems(itemsToAdd)

      vscode.window.showInformationMessage(
        vscode.l10n.t('Added {0} file(s) to clip stack. Total: {1} item(s).', addedUniqueCount, stackManager.count())
      )
    } catch (error) {
      console.error(error)
      const message = getErrorMessage(error)
      vscode.window.showErrorMessage(vscode.l10n.t('Failed to add to clip stack: {0}', message))
    }
  }

  const addToStackCommand = vscode.commands.registerCommand('copy-code-with-path.addToStack', handleAddToStack)
  const addFolderToStackCommand = vscode.commands.registerCommand(
    'copy-code-with-path.addFolderToStack',
    handleAddToStack
  )

  // 4. 从暂存栈移除当前文件或文件夹相关的所有条目
  const handleRemoveFromStack = async (clickedUri?: vscode.Uri, allSelectedUris?: vscode.Uri[]) => {
    const targetUris = resolveTargetUris(clickedUri, allSelectedUris)
    if (targetUris.length === 0 || !targetUris[0]) {
      vscode.window.showErrorMessage(vscode.l10n.t('Cannot get file path.'))
      return
    }

    let removedCount = 0
    const resolvedTargets = await classifyTargetUris(targetUris)
    for (const target of resolvedTargets) {
      if (target.kind === 'directory') {
        removedCount += stackManager.removeByDirectory(target.item)
      } else {
        removedCount += stackManager.removeByUri(target.item)
      }
    }

    if (removedCount > 0) {
      vscode.window.showInformationMessage(
        vscode.l10n.t(
          'Removed {0} item(s) from clip stack. Remaining: {1} item(s).',
          removedCount,
          stackManager.count()
        )
      )
    } else {
      vscode.window.showWarningMessage(vscode.l10n.t('No matching items found in clip stack for this file.'))
    }
  }

  const removeFromStackCommand = vscode.commands.registerCommand(
    'copy-code-with-path.removeFromStack',
    handleRemoveFromStack
  )
  const removeFolderFromStackCommand = vscode.commands.registerCommand(
    'copy-code-with-path.removeFolderFromStack',
    handleRemoveFromStack
  )

  // 资源管理器快捷键辅助命令（Alt+Shift+S）
  const addToStackFromExplorerCommand = vscode.commands.registerCommand(
    'copy-code-with-path.addToStackFromExplorer',
    async () => {
      const targetUris = await resolveExplorerSelectedUris()
      if (targetUris.length === 0) {
        vscode.window.showErrorMessage(
          vscode.l10n.t('Cannot get file path. Please use from the explorer or an editor tab.')
        )
        return
      }

      await handleAddToStack(targetUris[0], targetUris)
    }
  )

  // 5. 撤销/弹出暂存栈最后一条添加 (Pop Last Item)
  const popFromStackCommand = vscode.commands.registerCommand('copy-code-with-path.popFromStack', () => {
    const popped = stackManager.popItem()
    if (popped) {
      const desc = popped.lineRange ? `${popped.relativePath} (${popped.lineRange})` : popped.relativePath
      vscode.window.showInformationMessage(
        vscode.l10n.t('Popped last item: {0}. Remaining: {1} item(s).', desc, stackManager.count())
      )
    } else {
      vscode.window.showWarningMessage(vscode.l10n.t('Clip stack is already empty.'))
    }
  })

  const clearClipStackWithUndo = (): void => {
    const clearedCount = stackManager.clear()
    if (clearedCount === 0) {
      vscode.window.showInformationMessage(vscode.l10n.t('Clip stack is already empty.'))
      return
    }
    const undoBtn = vscode.l10n.t('Undo')
    void vscode.window
      .showInformationMessage(vscode.l10n.t('Cleared {0} item(s) from clip stack.', clearedCount), undoBtn)
      .then((choice) => {
        if (choice !== undoBtn) {
          return
        }
        const restoredCount = stackManager.restoreLastCleared()
        if (restoredCount > 0) {
          vscode.window.showInformationMessage(vscode.l10n.t('Restored {0} item(s) to clip stack.', restoredCount))
        } else {
          vscode.window.showInformationMessage(
            vscode.l10n.t('Cannot undo clear because the clip stack has already changed.')
          )
        }
      })
  }

  // 6. 复制暂存栈中的所有代码（附带估算体积/Token 及一键清空按钮）
  const copyStackCommand = vscode.commands.registerCommand('copy-code-with-path.copyStack', async () => {
    if (stackManager.count() === 0) {
      vscode.window.showWarningMessage(vscode.l10n.t('Clip stack is empty. Add files or snippets first.'))
      return
    }

    try {
      const { sizeMB, maxLength } = getMaxContentConfig()
      const {
        content: finalContent,
        processedCount,
        stoppedEarly,
        cancelled
      } = stackManager.count() > 1
        ? await vscode.window.withProgress(
            {
              location: vscode.ProgressLocation.Notification,
              title: vscode.l10n.t('Formatting and copying Clip Stack...'),
              cancellable: true
            },
            (progress, token) => {
              const reportItem = createItemProgressCallback(progress)
              return stackManager.formatAll(maxLength, {
                isCancelled: () => token.isCancellationRequested,
                onProgress: (current, total, item) => reportItem(current, total, path.basename(item.relativePath))
              })
            }
          )
        : await stackManager.formatAll(maxLength)

      if (cancelled) {
        return
      }

      if (processedCount === 0) {
        vscode.window.showWarningMessage(
          stoppedEarly
            ? vscode.l10n.t('No items copied from clip stack. Content exceeds the {0}MB limit.', sizeMB)
            : vscode.l10n.t('No readable files remain in the clip stack.')
        )
        return
      }

      await vscode.env.clipboard.writeText(finalContent)
      const contentStats = formatStats(finalContent)
      const clearBtn = vscode.l10n.t('Clear Stack')

      const promptPromise = stoppedEarly
        ? vscode.window.showWarningMessage(
            vscode.l10n.t(
              'Copied {0} item(s) from clip stack [{1}]. Some were skipped due to size limits.',
              processedCount,
              contentStats
            ),
            clearBtn
          )
        : vscode.window.showInformationMessage(
            vscode.l10n.t('Copied all {0} item(s) from clip stack [{1}]!', processedCount, contentStats),
            clearBtn
          )

      promptPromise.then((choice) => {
        if (choice === clearBtn) {
          clearClipStackWithUndo()
        }
      })
    } catch (error) {
      console.error(error)
      const message = getErrorMessage(error)
      vscode.window.showErrorMessage(vscode.l10n.t('Failed to copy file content: {0}', message))
    }
  })

  // 7. 清空暂存栈
  const clearStackCommand = vscode.commands.registerCommand('copy-code-with-path.clearStack', () => {
    clearClipStackWithUndo()
  })

  // 8. 交互式查看与管理暂存栈 (QuickPick)
  const manageStackCommand = vscode.commands.registerCommand('copy-code-with-path.manageStack', () => {
    showClipStackQuickPick(stackManager)
  })

  return [
    addSelectionToStackCommand,
    addToStackCommand,
    addFolderToStackCommand,
    removeFromStackCommand,
    removeFolderFromStackCommand,
    addToStackFromExplorerCommand,
    popFromStackCommand,
    copyStackCommand,
    clearStackCommand,
    manageStackCommand
  ]
}
