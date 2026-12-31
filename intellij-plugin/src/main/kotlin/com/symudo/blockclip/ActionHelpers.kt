package com.symudo.blockclip

import com.intellij.notification.NotificationGroupManager
import com.intellij.notification.NotificationType
import com.intellij.openapi.actionSystem.ActionPlaces
import com.intellij.openapi.actionSystem.AnActionEvent
import com.intellij.openapi.actionSystem.CommonDataKeys
import com.intellij.openapi.application.ApplicationManager
import com.intellij.openapi.application.ModalityState
import com.intellij.openapi.editor.Editor
import com.intellij.openapi.fileEditor.FileDocumentManager
import com.intellij.openapi.project.Project
import com.intellij.openapi.ui.Messages
import com.intellij.openapi.vfs.VirtualFile

internal enum class SecretWarnDecision {
    REDACT,
    RAW,
    CANCEL
}

internal object ActionHelpers {
    const val NOTIFICATION_GROUP_ID = "BlockClip Notification"
    private const val MAX_WARN_DISPLAY_PATHS = 5

    fun isPopupPlace(place: String): Boolean {
        return place == ActionPlaces.PROJECT_VIEW_POPUP ||
            place == ActionPlaces.EDITOR_TAB_POPUP ||
            place == ActionPlaces.EDITOR_POPUP
    }

    fun getSelectionEditor(e: AnActionEvent): Editor? {
        if (e.place == ActionPlaces.PROJECT_VIEW_POPUP || e.place == ActionPlaces.EDITOR_TAB_POPUP) {
            return null
        }
        val editor = e.getData(CommonDataKeys.EDITOR) ?: return null
        if (editor.isDisposed) return null
        return if (editor.selectionModel.hasSelection()) editor else null
    }

    fun getTargetEntries(e: AnActionEvent, requireValid: Boolean = true): List<VirtualFile> {
        val fileArray = e.getData(CommonDataKeys.VIRTUAL_FILE_ARRAY)
        if (!fileArray.isNullOrEmpty()) {
            return if (requireValid) fileArray.filter { it.isValid } else fileArray.toList()
        }

        val singleFile = e.getData(CommonDataKeys.VIRTUAL_FILE)
        if (singleFile != null && (!requireValid || singleFile.isValid)) {
            return listOf(singleFile)
        }

        if (e.place == ActionPlaces.PROJECT_VIEW_POPUP || e.place == ActionPlaces.EDITOR_TAB_POPUP) {
            return emptyList()
        }

        val editor = e.getData(CommonDataKeys.EDITOR)
        val document = editor?.document
        if (document != null) {
            val virtualFile = FileDocumentManager.getInstance().getFile(document)
            if (virtualFile != null && (!requireValid || virtualFile.isValid)) {
                return listOf(virtualFile)
            }
        }

        return emptyList()
    }

    fun notify(project: Project?, content: String, type: NotificationType) {
        if (project != null && project.isDisposed) return
        NotificationGroupManager.getInstance()
            .getNotificationGroup(NOTIFICATION_GROUP_ID)
            .createNotification(content, type)
            .notify(project)
    }

    fun confirmSecretWarnOnEdt(project: Project?, summary: SecretBatchSummary): SecretWarnDecision {
        if (project != null && project.isDisposed) return SecretWarnDecision.CANCEL

        val displayedPaths = summary.affectedPaths.take(MAX_WARN_DISPLAY_PATHS).map { "- $it" }.toMutableList()
        if (summary.affectedPaths.size > MAX_WARN_DISPLAY_PATHS) {
            displayedPaths.add(
                BlockClipBundle.message("dialog.secret.warn.more", summary.affectedPaths.size - MAX_WARN_DISPLAY_PATHS)
            )
        }

        val title = BlockClipBundle.message("dialog.secret.warn.title")
        val message = BlockClipBundle.message(
            "dialog.secret.warn.message",
            summary.totalMatches,
            summary.affectedItemCount,
            displayedPaths.joinToString("\n"),
            summary.ruleLabels.joinToString(", ")
        )
        val options = arrayOf(
            BlockClipBundle.message("dialog.secret.warn.action.redact"),
            BlockClipBundle.message("dialog.secret.warn.action.raw"),
            BlockClipBundle.message("dialog.secret.warn.action.cancel")
        )

        var exitCode = 2
        val showDialog = Runnable {
            if (project != null && project.isDisposed) return@Runnable
            exitCode = Messages.showDialog(project, message, title, options, 0, Messages.getWarningIcon())
        }

        val app = ApplicationManager.getApplication()
        if (app == null || app.isDispatchThread) {
            showDialog.run()
        } else {
            app.invokeAndWait(showDialog, ModalityState.any())
        }

        return when (exitCode) {
            0 -> SecretWarnDecision.REDACT
            1 -> SecretWarnDecision.RAW
            else -> SecretWarnDecision.CANCEL
        }
    }

    fun appendSecretNoticeSuffix(baseMessage: String, redactedCount: Int, skippedSecretCount: Int): String {
        val parts = mutableListOf(baseMessage)
        if (redactedCount > 0) {
            parts.add(BlockClipBundle.message("notification.secret.redacted.suffix", redactedCount))
        }
        if (skippedSecretCount > 0) {
            parts.add(BlockClipBundle.message("notification.secret.skipped.suffix", skippedSecretCount))
        }
        return parts.joinToString(" ")
    }
}
