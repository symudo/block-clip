package com.symudo.blockclip

import com.intellij.notification.NotificationType
import com.intellij.openapi.actionSystem.ActionUpdateThread
import com.intellij.openapi.actionSystem.AnAction
import com.intellij.openapi.actionSystem.AnActionEvent
import com.intellij.openapi.project.DumbAware

class PopStackAction : AnAction(), DumbAware {

    override fun getActionUpdateThread(): ActionUpdateThread = ActionUpdateThread.BGT

    override fun update(e: AnActionEvent) {
        val count = ActionHelpers.getStackCount(e.project)
        e.presentation.isEnabledAndVisible = count > 0
        e.presentation.text = BlockClipBundle.message("action.PopStack.text")
    }

    override fun actionPerformed(e: AnActionEvent) {
        val project = e.project ?: return
        if (project.isDisposed) return
        val stackService = ClipStackService.getInstance(project)
        val popped = stackService.popItem()

        if (popped != null) {
            val desc = if (popped.lineRange != null) {
                "${popped.relativePath} (${popped.lineRange})"
            } else {
                popped.relativePath
            }
            ActionHelpers.notify(
                project,
                BlockClipBundle.message("notification.stack.popped", desc, stackService.count()),
                NotificationType.INFORMATION
            )
        } else {
            ActionHelpers.notify(project, BlockClipBundle.message("notification.stack.already.empty"), NotificationType.WARNING)
        }
    }
}
