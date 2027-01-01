package com.symudo.blockclip

import com.intellij.notification.NotificationType
import com.intellij.openapi.actionSystem.ActionUpdateThread
import com.intellij.openapi.actionSystem.AnAction
import com.intellij.openapi.actionSystem.AnActionEvent
import com.intellij.openapi.project.DumbAware

class RemoveFromStackAction : AnAction(), DumbAware {

    override fun getActionUpdateThread(): ActionUpdateThread = ActionUpdateThread.BGT

    override fun update(e: AnActionEvent) {
        val count = ActionHelpers.getStackCount(e.project)
        val targets = if (count > 0) ActionHelpers.getTargetEntries(e, requireValid = false) else emptyList()
        e.presentation.isEnabledAndVisible = shouldEnableAndShow(targets.isNotEmpty(), count)
        e.presentation.text = BlockClipBundle.message("action.RemoveFromStack.text")
    }

    override fun actionPerformed(e: AnActionEvent) {
        val project = e.project ?: return
        if (project.isDisposed) return
        val targets = ActionHelpers.getTargetEntries(e, requireValid = false)
        if (targets.isEmpty()) return

        val stackService = ClipStackService.getInstance(project)
        var removedCount = 0
        for (target in targets) {
            removedCount += if (target.isDirectory) {
                stackService.removeByDirectory(target)
            } else {
                stackService.removeByFile(target)
            }
        }

        if (removedCount > 0) {
            ActionHelpers.notify(
                project,
                BlockClipBundle.message("notification.stack.removed.file", removedCount, stackService.count()),
                NotificationType.INFORMATION
            )
        } else {
            ActionHelpers.notify(
                project,
                BlockClipBundle.message("notification.stack.no.match"),
                NotificationType.WARNING
            )
        }
    }

    companion object {
        internal fun shouldEnableAndShow(hasTargets: Boolean, stackCount: Int): Boolean {
            return hasTargets && stackCount > 0
        }
    }
}
