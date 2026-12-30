package com.symudo.blockclip

import com.intellij.notification.NotificationGroupManager
import com.intellij.notification.NotificationType
import com.intellij.openapi.actionSystem.ActionUpdateThread
import com.intellij.openapi.actionSystem.AnAction
import com.intellij.openapi.actionSystem.AnActionEvent
import com.intellij.openapi.fileEditor.FileEditorManager
import com.intellij.openapi.project.DumbAware
import com.intellij.openapi.project.Project
import com.intellij.openapi.vfs.VirtualFile
import com.intellij.testFramework.LightVirtualFile

class AddAllOpenTabsAction : AnAction(), DumbAware {

    override fun getActionUpdateThread(): ActionUpdateThread = ActionUpdateThread.BGT

    override fun update(e: AnActionEvent) {
        val project = e.project
        e.presentation.isEnabledAndVisible = project != null && !project.isDisposed
        e.presentation.text = BlockClipBundle.message("action.AddAllOpenTabs.text")
    }

    override fun actionPerformed(e: AnActionEvent) {
        val project = e.project ?: return
        if (project.isDisposed) return
        executeAddAllOpenTabs(project)
    }

    companion object {
        fun collectValidOpenFiles(openFiles: Array<VirtualFile>): List<VirtualFile> {
            val seen = HashSet<String>()
            val result = mutableListOf<VirtualFile>()
            for (file in openFiles) {
                if (!file.isValid || file.isDirectory || file is LightVirtualFile) {
                    continue
                }
                if (file.path.isBlank() || file.path.startsWith("untitled:", ignoreCase = true)) {
                    continue
                }
                val key = MarkdownFormatter.normalizePathKey(file.path)
                if (seen.add(key)) {
                    result.add(file)
                }
            }
            return result
        }

        fun executeAddAllOpenTabs(project: Project) {
            if (project.isDisposed) return
            val openFiles = FileEditorManager.getInstance(project).openFiles
            val validFiles = collectValidOpenFiles(openFiles)
            if (validFiles.isEmpty()) {
                notify(project, BlockClipBundle.message("notification.open.tabs.empty"), NotificationType.WARNING)
                return
            }

            val stackService = ClipStackService.getInstance(project)
            val wholeFileLabel = BlockClipBundle.message("label.whole.file")
            val itemsToAdd = validFiles.map { file ->
                ClipItem(
                    file = file,
                    relativePath = MarkdownFormatter.getRelativePath(file, project),
                    language = MarkdownFormatter.getLanguage(file),
                    isSnippet = false,
                    previewText = wholeFileLabel
                )
            }
            val addedUniqueCount = stackService.addItems(itemsToAdd)
            notify(
                project,
                BlockClipBundle.message("notification.stack.added.open.tabs", addedUniqueCount, stackService.count()),
                NotificationType.INFORMATION
            )
        }

        private fun notify(project: Project?, content: String, type: NotificationType) {
            if (project != null && project.isDisposed) return
            NotificationGroupManager.getInstance()
                .getNotificationGroup("BlockClip Notification")
                .createNotification(content, type)
                .notify(project)
        }
    }
}
