import * as path from 'node:path'
import * as vscode from 'vscode'
import { copyMixedTargetUris, processUris, resolveExplorerSelectedUris, resolveTargetUris } from './clipboardExporter'
import { collectFolderFileUris } from './directoryTraversal'
import { formatFileBlock, formatLineRange, formatStats, getLanguage, sanitizeForClipboard } from './formatter'
import { createScanProgressCallback, getErrorMessage, getMaxContentConfig, getRelativePath } from './workspaceUtils'

export function registerCopyCommands(): vscode.Disposable[] {
  // 0. 直接复制选中代码片段（带相对路径与行号）
  const copySelectionCommand = vscode.commands.registerCommand('copy-code-with-path.copySelection', async () => {
    const editor = vscode.window.activeTextEditor
    if (!editor || editor.selection.isEmpty) {
      vscode.window.showWarningMessage(vscode.l10n.t('No text selected in the active editor.'))
      return
    }

    try {
      const { sizeMB, maxLength } = getMaxContentConfig()
      const doc = editor.document
      const selection = editor.selection
      const snippetText = doc.getText(selection)
      const lineRange = formatLineRange(selection.start.line, selection.end.line, selection.end.character)
      const relPath = getRelativePath(doc.uri)
      const lang = getLanguage(doc.uri.fsPath, doc.languageId)
      const formatted = sanitizeForClipboard(formatFileBlock(relPath, lang, snippetText, lineRange))

      if (Buffer.byteLength(formatted, 'utf8') > maxLength) {
        vscode.window.showWarningMessage(vscode.l10n.t('Selected content exceeds the {0}MB size limit.', sizeMB))
        return
      }

      await vscode.env.clipboard.writeText(formatted)
      const stats = formatStats(formatted)
      vscode.window.showInformationMessage(
        vscode.l10n.t('Snippet copied: {0} ({1}) [{2}]', path.basename(relPath), lineRange, stats)
      )
    } catch (error) {
      console.error(error)
      const message = getErrorMessage(error)
      vscode.window.showErrorMessage(vscode.l10n.t('Failed to copy file content: {0}', message))
    }
  })

  // 1. 复制单文件 / 多文件 / 混合目标（无参数快捷键触发且有选区时，智能复制选中片段）
  const copyCodeCommand = vscode.commands.registerCommand(
    'copy-code-with-path.copyCode',
    async (clickedUri?: vscode.Uri, allSelectedUris?: vscode.Uri[]) => {
      const editor = vscode.window.activeTextEditor
      if (!clickedUri && (!allSelectedUris || allSelectedUris.length === 0) && editor && !editor.selection.isEmpty) {
        await vscode.commands.executeCommand('copy-code-with-path.copySelection')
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
        await copyMixedTargetUris(targetUris)
      } catch (error) {
        console.error(error)
        const message = getErrorMessage(error)
        vscode.window.showErrorMessage(vscode.l10n.t('Failed to copy file content: {0}', message))
      }
    }
  )

  // 2. 复制文件夹（支持多选文件夹或混合目标、空白处右键及命令面板自动回退到工作区根目录）
  const copyFolderCodeCommand = vscode.commands.registerCommand(
    'copy-code-with-path.copyFolderCode',
    async (folderUri?: vscode.Uri, allSelectedUris?: vscode.Uri[]) => {
      if (allSelectedUris && allSelectedUris.length > 1) {
        try {
          await copyMixedTargetUris(allSelectedUris)
        } catch (error) {
          console.error(error)
          const message = getErrorMessage(error)
          vscode.window.showErrorMessage(vscode.l10n.t('Failed to copy folder content: {0}', message))
        }
        return
      }

      let targetFolderUri = folderUri ?? allSelectedUris?.[0]
      if (!targetFolderUri) {
        const folders = vscode.workspace.workspaceFolders
        if (!folders || folders.length === 0) {
          vscode.window.showErrorMessage(vscode.l10n.t('Cannot get folder path. Please use from the file explorer.'))
          return
        }
        if (folders.length === 1) {
          targetFolderUri = folders[0].uri
        } else {
          const picked = await vscode.window.showQuickPick(
            folders.map((f) => ({
              label: f.name,
              description: f.uri.fsPath,
              uri: f.uri
            })),
            { placeHolder: vscode.l10n.t('Select a workspace root folder to copy') }
          )
          if (!picked) {
            return
          }
          targetFolderUri = picked.uri
        }
      }

      try {
        const workspaceFolder = vscode.workspace.getWorkspaceFolder(targetFolderUri)
        if (!workspaceFolder) {
          vscode.window.showErrorMessage(vscode.l10n.t('Cannot determine the workspace folder.'))
          return
        }

        const folderName = path.basename(targetFolderUri.fsPath) || targetFolderUri.fsPath
        const { sizeMB, maxLength } = getMaxContentConfig()

        const runResult = await vscode.window.withProgress(
          {
            location: vscode.ProgressLocation.Notification,
            title: vscode.l10n.t("Copying files from folder '{0}'...", folderName),
            cancellable: true
          },
          async (progress, token) => {
            const onScanFile = createScanProgressCallback(progress)
            const allFileUris = await collectFolderFileUris(targetFolderUri, workspaceFolder, onScanFile, token)
            if (token.isCancellationRequested) {
              return { cancelled: true as const, empty: false, result: undefined }
            }
            if (allFileUris.length === 0) {
              return { cancelled: false as const, empty: true, result: undefined }
            }
            const res = await processUris(allFileUris, maxLength, progress, token)
            return { cancelled: Boolean(res.cancelled), empty: false, result: res }
          }
        )

        if (runResult.cancelled) {
          return
        }
        if (runResult.empty || !runResult.result) {
          vscode.window.showWarningMessage(vscode.l10n.t('The selected folder is empty or contains no copyable files.'))
          return
        }

        const { content: finalContent, processedCount, stoppedEarly } = runResult.result

        if (processedCount === 0) {
          vscode.window.showWarningMessage(
            stoppedEarly
              ? vscode.l10n.t('No files copied. File size exceeds the {0}MB limit.', sizeMB)
              : vscode.l10n.t('The selected folder is empty or contains no copyable files.')
          )
          return
        }

        await vscode.env.clipboard.writeText(finalContent)
        const contentStats = formatStats(finalContent)

        if (stoppedEarly) {
          vscode.window.showWarningMessage(
            vscode.l10n.t(
              "Copied {1} item(s) from folder '{0}' [{2}]. Some files were skipped due to size limits.",
              folderName,
              processedCount,
              contentStats
            )
          )
        } else {
          vscode.window.showInformationMessage(
            vscode.l10n.t("Copied {1} item(s) from folder '{0}' [{2}].", folderName, processedCount, contentStats)
          )
        }
      } catch (error) {
        console.error(error)
        const message = getErrorMessage(error)
        vscode.window.showErrorMessage(vscode.l10n.t('Failed to copy folder content: {0}', message))
      }
    }
  )

  // 资源管理器快捷键辅助命令（Alt+Shift+B）
  const copyFromExplorerCommand = vscode.commands.registerCommand('copy-code-with-path.copyFromExplorer', async () => {
    const targetUris = await resolveExplorerSelectedUris()
    if (targetUris.length === 0) {
      vscode.window.showErrorMessage(
        vscode.l10n.t('Cannot get file path. Please use from the explorer or an editor tab.')
      )
      return
    }

    try {
      await copyMixedTargetUris(targetUris)
    } catch (error) {
      console.error(error)
      const message = getErrorMessage(error)
      vscode.window.showErrorMessage(vscode.l10n.t('Failed to copy file content: {0}', message))
    }
  })

  return [copySelectionCommand, copyCodeCommand, copyFolderCodeCommand, copyFromExplorerCommand]
}
