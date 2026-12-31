package com.symudo.blockclip

import com.intellij.notification.NotificationAction
import com.intellij.notification.NotificationGroupManager
import com.intellij.notification.NotificationType
import com.intellij.openapi.actionSystem.ActionUpdateThread
import com.intellij.openapi.actionSystem.AnAction
import com.intellij.openapi.actionSystem.AnActionEvent
import com.intellij.openapi.project.DumbAware
import com.intellij.openapi.project.Project

class ClearStackAction : AnAction(), DumbAware {

    override fun getActionUpdateThread(): ActionUpdateThread = ActionUpdateThread.BGT

    override fun update(e: AnActionEvent) {
        val project = e.project
        val count = if (project != null && !project.isDisposed) ClipStackService.getInstance(project).count() else 0
        e.presentation.isEnabled = count > 0
        e.presentation.text = BlockClipBundle.message("action.ClearStack.text")
    }

    override fun actionPerformed(e: AnActionEvent) {
        val project = e.project ?: return
        executeClearStack(project)
    }

    companion object {
        fun executeClearStack(project: Project) {
            if (project.isDisposed) return
            val stackService = ClipStackService.getInstance(project)
            val clearedCount = stackService.clear()
            if (clearedCount == 0) {
                ActionHelpers.notify(
                    project,
                    BlockClipBundle.message("notification.stack.already.empty"),
                    NotificationType.INFORMATION
                )
                return
            }

            val notification = NotificationGroupManager.getInstance()
                .getNotificationGroup(ActionHelpers.NOTIFICATION_GROUP_ID)
                .createNotification(
                    BlockClipBundle.message("notification.stack.cleared.count", clearedCount),
                    NotificationType.INFORMATION
                )

            notification.addAction(
                NotificationAction.createSimpleExpiring(BlockClipBundle.message("action.Undo.text")) {
                    if (project.isDisposed) return@createSimpleExpiring
                    val restoredCount = stackService.restoreLastCleared()
                    if (restoredCount > 0) {
                        ActionHelpers.notify(
                            project,
                            BlockClipBundle.message("notification.stack.restored", restoredCount),
                            NotificationType.INFORMATION
                        )
                    } else {
                        ActionHelpers.notify(
                            project,
                            BlockClipBundle.message("notification.stack.undo.unavailable"),
                            NotificationType.INFORMATION
                        )
                    }
                }
            )
            notification.notify(project)
        }
    }
}
