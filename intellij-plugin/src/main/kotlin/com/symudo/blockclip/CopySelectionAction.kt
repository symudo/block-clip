package com.symudo.blockclip

import com.intellij.notification.NotificationType
import com.intellij.openapi.actionSystem.ActionUpdateThread
import com.intellij.openapi.actionSystem.AnAction
import com.intellij.openapi.actionSystem.AnActionEvent
import com.intellij.openapi.editor.Editor
import com.intellij.openapi.fileEditor.FileDocumentManager
import com.intellij.openapi.ide.CopyPasteManager
import com.intellij.openapi.project.DumbAware
import java.awt.datatransfer.StringSelection

/**
 * 编辑器内独立右键动作：复制当前选中的代码片段（与 VS Code copySelection 100% 对齐）。
 */
class CopySelectionAction : AnAction(), DumbAware {

    override fun getActionUpdateThread(): ActionUpdateThread = ActionUpdateThread.BGT

    override fun update(e: AnActionEvent) {
        val editor = ActionHelpers.getSelectionEditor(e)
        e.presentation.isEnabledAndVisible = editor != null
        e.presentation.text = BlockClipBundle.message("action.CopySelection.text")
        e.presentation.description = BlockClipBundle.message("action.CopySelection.description")
    }

    override fun actionPerformed(e: AnActionEvent) {
        val editor = ActionHelpers.getSelectionEditor(e) ?: return
        copyEditorSelection(e.project, editor)
    }

    companion object {
        fun copyEditorSelection(project: com.intellij.openapi.project.Project?, editor: Editor): Boolean {
            if (editor.isDisposed || (project != null && project.isDisposed)) return false
            val selectionModel = editor.selectionModel
            val selectedText = selectionModel.selectedText ?: ""
            val document = editor.document
            val startLineIdx = document.getLineNumber(selectionModel.selectionStart)
            val endLineIdx = document.getLineNumber(selectionModel.selectionEnd)
            val endCol = selectionModel.selectionEnd - document.getLineStartOffset(endLineIdx)
            val lineRange = MarkdownFormatter.formatLineRange(startLineIdx, endLineIdx, endCol)

            val file = FileDocumentManager.getInstance().getFile(document) ?: return false
            val maxSizeMB = BlockClipSettings.getCurrentMaxSizeMB()
            val maxLength = BlockClipSettings.getCurrentMaxLength()
            val secretScanMode = BlockClipSettings.getCurrentSecretScanMode()
            val scanResult = MarkdownFormatter.formatSelectionWithScan(file, project, selectedText, lineRange, secretScanMode)

            if (scanResult.skippedSecret) {
                ActionHelpers.notify(
                    project,
                    BlockClipBundle.message("notification.secret.skipped.selection", scanResult.secretSummary.totalMatches),
                    NotificationType.WARNING
                )
                return true
            }

            var formatted = scanResult.content
            var redactedCount = if (secretScanMode == SecretScanMode.REDACT) scanResult.secretSummary.totalMatches else 0

            if (secretScanMode == SecretScanMode.WARN && scanResult.secretSummary.totalMatches > 0) {
                when (ActionHelpers.confirmSecretWarnOnEdt(project, scanResult.secretSummary)) {
                    SecretWarnDecision.CANCEL -> return true
                    SecretWarnDecision.REDACT -> {
                        formatted = scanResult.redactedContent ?: scanResult.content
                        redactedCount = scanResult.secretSummary.totalMatches
                    }
                    SecretWarnDecision.RAW -> {}
                }
            }

            if (formatted.length.toLong() > maxLength) {
                ActionHelpers.notify(project, BlockClipBundle.message("notification.error.too.large", maxSizeMB), NotificationType.WARNING)
                return true
            }

            CopyPasteManager.getInstance().setContents(StringSelection(formatted))
            val stats = MarkdownFormatter.formatStats(formatted)
            val baseMessage = BlockClipBundle.message("notification.copied.snippet", file.name, lineRange, stats)
            val message = ActionHelpers.appendSecretNoticeSuffix(baseMessage, redactedCount, 0)
            ActionHelpers.notify(project, message, NotificationType.INFORMATION)
            return true
        }
    }
}
