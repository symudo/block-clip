package com.symudo.blockclip

import com.intellij.notification.NotificationAction
import com.intellij.notification.NotificationGroupManager
import com.intellij.notification.NotificationType
import com.intellij.openapi.actionSystem.ActionUpdateThread
import com.intellij.openapi.actionSystem.AnAction
import com.intellij.openapi.actionSystem.AnActionEvent
import com.intellij.openapi.ide.CopyPasteManager
import com.intellij.openapi.progress.ProcessCanceledException
import com.intellij.openapi.progress.ProgressIndicator
import com.intellij.openapi.progress.ProgressManager
import com.intellij.openapi.progress.Task
import com.intellij.openapi.project.DumbAware
import com.intellij.openapi.project.Project
import java.awt.datatransfer.StringSelection

class CopyStackAction : AnAction(), DumbAware {

    override fun getActionUpdateThread(): ActionUpdateThread = ActionUpdateThread.BGT

    override fun update(e: AnActionEvent) {
        val project = e.project
        val count = if (project != null && !project.isDisposed) ClipStackService.getInstance(project).count() else 0
        e.presentation.text = if (count > 0) {
            BlockClipBundle.message("action.CopyStack.count.text", count)
        } else {
            BlockClipBundle.message("action.CopyStack.text")
        }
        e.presentation.isEnabledAndVisible = true
    }

    override fun actionPerformed(e: AnActionEvent) {
        val project = e.project ?: return
        executeCopyStack(project)
    }

    companion object {
        fun executeCopyStack(project: Project) {
            val stackService = ClipStackService.getInstance(project)

            if (stackService.count() == 0) {
                ActionHelpers.notify(project, BlockClipBundle.message("notification.stack.empty"), NotificationType.WARNING)
                return
            }

            ProgressManager.getInstance().run(object : Task.Backgroundable(
                project,
                BlockClipBundle.message("progress.copying.stack"),
                true
            ) {
                override fun run(indicator: ProgressIndicator) {
                    indicator.isIndeterminate = true
                    try {
                        indicator.checkCanceled()
                        val maxSizeMB = BlockClipSettings.getCurrentMaxSizeMB()
                        val maxLength = BlockClipSettings.getCurrentMaxLength()
                        val secretScanMode = BlockClipSettings.getCurrentSecretScanMode()
                        val result = stackService.formatAll(maxLength, indicator, secretScanMode)

                        if (result.processedCount == 0) {
                            val warnMsg = when {
                                result.skippedSecretCount > 0 -> BlockClipBundle.message(
                                    "notification.secret.skipped.all.stack",
                                    result.skippedSecretCount
                                )
                                result.stoppedEarly -> BlockClipBundle.message("notification.error.too.large", maxSizeMB)
                                else -> BlockClipBundle.message("notification.stack.no.readable")
                            }
                            ActionHelpers.notify(project, warnMsg, NotificationType.WARNING)
                            return
                        }

                        var finalContent = result.content
                        var redactedCount = if (secretScanMode == SecretScanMode.REDACT) result.secretSummary.totalMatches else 0

                        if (secretScanMode == SecretScanMode.WARN && result.secretSummary.totalMatches > 0) {
                            when (ActionHelpers.confirmSecretWarnOnEdt(project, result.secretSummary)) {
                                SecretWarnDecision.CANCEL -> return
                                SecretWarnDecision.REDACT -> {
                                    finalContent = result.redactedContent ?: result.content
                                    redactedCount = result.secretSummary.totalMatches
                                }
                                SecretWarnDecision.RAW -> {}
                            }
                        }

                        indicator.checkCanceled()
                        if (project.isDisposed) return
                        CopyPasteManager.getInstance().setContents(StringSelection(finalContent))
                        val stats = MarkdownFormatter.formatStats(finalContent)

                        val baseMessage = if (result.stoppedEarly) {
                            BlockClipBundle.message("notification.stack.copied.truncated", result.processedCount, stats)
                        } else {
                            BlockClipBundle.message("notification.stack.copied.all", result.processedCount, stats)
                        }
                        val message = ActionHelpers.appendSecretNoticeSuffix(baseMessage, redactedCount, result.skippedSecretCount)

                        val type = if (result.stoppedEarly || result.skippedSecretCount > 0) {
                            NotificationType.WARNING
                        } else {
                            NotificationType.INFORMATION
                        }
                        val notification = NotificationGroupManager.getInstance()
                            .getNotificationGroup(ActionHelpers.NOTIFICATION_GROUP_ID)
                            .createNotification(message, type)

                        notification.addAction(
                            NotificationAction.createSimpleExpiring(BlockClipBundle.message("action.ClearStack.short.text")) {
                                if (project.isDisposed) return@createSimpleExpiring
                                stackService.clear()
                                ActionHelpers.notify(project, BlockClipBundle.message("notification.stack.cleared"), NotificationType.INFORMATION)
                            }
                        )
                        notification.notify(project)
                    } catch (ex: Exception) {
                        if (ex is ProcessCanceledException) throw ex
                        ActionHelpers.notify(
                            project,
                            BlockClipBundle.message("notification.error.file", ex.message ?: "Unknown error"),
                            NotificationType.ERROR
                        )
                    }
                }
            })
        }
    }
}
