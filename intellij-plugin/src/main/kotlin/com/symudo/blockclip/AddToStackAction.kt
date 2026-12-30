package com.symudo.blockclip

import com.intellij.notification.NotificationType
import com.intellij.openapi.actionSystem.ActionUpdateThread
import com.intellij.openapi.actionSystem.AnAction
import com.intellij.openapi.actionSystem.AnActionEvent
import com.intellij.openapi.application.ApplicationManager
import com.intellij.openapi.application.ReadAction
import com.intellij.openapi.fileEditor.FileDocumentManager
import com.intellij.openapi.progress.ProcessCanceledException
import com.intellij.openapi.progress.ProgressIndicator
import com.intellij.openapi.progress.ProgressManager
import com.intellij.openapi.progress.Task
import com.intellij.openapi.project.DumbAware
import com.intellij.openapi.vfs.VirtualFile
import java.io.File

class AddToStackAction : AnAction(), DumbAware {

    // 必须使用 BGT：在 IntelliJ 2024.3~2026.3 的 ProjectViewPopupMenu 中 VIRTUAL_FILE_ARRAY 由后台数据提供器提供
    override fun getActionUpdateThread(): ActionUpdateThread = ActionUpdateThread.BGT

    override fun update(e: AnActionEvent) {
        val targets = ActionHelpers.getTargetEntries(e)
        e.presentation.isEnabledAndVisible = targets.isNotEmpty()
        val hasDirectory = targets.any { it.isDirectory }
        e.presentation.text = if (hasDirectory) {
            BlockClipBundle.message("action.AddToStack.folder.text")
        } else {
            BlockClipBundle.message("action.AddToStack.file.text")
        }
    }

    override fun actionPerformed(e: AnActionEvent) {
        val project = e.project ?: return
        if (project.isDisposed) return
        val stackService = ClipStackService.getInstance(project)

        // 通过快捷键（Alt+Shift+S）等非右键菜单触发且编辑器有选区时，智能将选区加入暂存栈（与 VS Code 100% 对齐）
        if (!ActionHelpers.isPopupPlace(e.place)) {
            val selectionEditor = ActionHelpers.getSelectionEditor(e)
            if (selectionEditor != null && AddSelectionToStackAction.addEditorSelectionToStack(project, selectionEditor)) {
                return
            }
        }

        // 场景 B: 单文件 / 多文件 / 文件夹递归入栈
        val targets = ActionHelpers.getTargetEntries(e)
        if (targets.isEmpty()) {
            ActionHelpers.notify(project, BlockClipBundle.message("notification.no.files"), NotificationType.WARNING)
            return
        }

        val hasDirectory = targets.any { it.isDirectory }
        if (hasDirectory) {
            ProgressManager.getInstance().run(object : Task.Backgroundable(
                project,
                BlockClipBundle.message("progress.adding.to.stack"),
                true
            ) {
                override fun run(indicator: ProgressIndicator) {
                    indicator.isIndeterminate = true
                    try {
                        val projectBaseDir = project.basePath?.let { File(it) }
                        val collected = GitIgnoreFilter.collectFilesFromTargets(targets, projectBaseDir, indicator, project)
                        indicator.checkCanceled()
                        if (project.isDisposed) return
                        addFilesToStack(project, stackService, collected)
                    } catch (ex: Exception) {
                        if (ex is ProcessCanceledException) throw ex
                        ActionHelpers.notify(
                            project,
                            BlockClipBundle.message("notification.error.folder", ex.message ?: "Unknown error"),
                            NotificationType.ERROR
                        )
                    }
                }
            })
        } else {
            val uniqueFiles = GitIgnoreFilter.deduplicateFiles(targets.filter { !it.isDirectory && it.isValid })
            addFilesToStack(project, stackService, uniqueFiles)
        }
    }

    private fun addFilesToStack(
        project: com.intellij.openapi.project.Project,
        stackService: ClipStackService,
        files: List<VirtualFile>
    ) {
        if (files.isEmpty()) {
            ActionHelpers.notify(project, BlockClipBundle.message("notification.no.files"), NotificationType.WARNING)
            return
        }

        val wholeFileLabel = BlockClipBundle.message("label.whole.file")
        val itemsToAdd = files.map { file ->
            val relativePath = MarkdownFormatter.getRelativePath(file, project)
            ClipItem(
                file = file,
                relativePath = relativePath,
                language = MarkdownFormatter.getLanguage(file),
                isSnippet = false,
                previewText = wholeFileLabel,
                estimatedTokens = estimateWholeFileTokens(file, relativePath)
            )
        }
        val addedUniqueCount = stackService.addItems(itemsToAdd)

        ActionHelpers.notify(
            project,
            BlockClipBundle.message("notification.stack.added.files", addedUniqueCount, stackService.count()),
            NotificationType.INFORMATION
        )
    }

    private fun estimateWholeFileTokens(file: VirtualFile, relativePath: String): Int {
        if (!file.isValid) return 0
        if (MarkdownFormatter.isBinaryFile(file)) {
            return MarkdownFormatter.estimateTokens("File: $relativePath\n")
        }
        val app = ApplicationManager.getApplication()
        if (app != null) {
            val docText = try {
                ReadAction.compute<String?, Throwable> {
                    if (!file.isValid) return@compute null
                    val fdm = FileDocumentManager.getInstance()
                    val doc = fdm.getCachedDocument(file) ?: return@compute null
                    if (fdm.isPartialPreviewOfALargeFile(doc)) null else doc.text
                }
            } catch (ex: Exception) {
                if (ex is ProcessCanceledException) throw ex
                null
            }
            if (docText != null) {
                return MarkdownFormatter.estimateTokens(docText)
            }
        }
        return try {
            if (!file.isValid) 0 else MarkdownFormatter.estimateTokensFromBytes(file.length)
        } catch (ex: Exception) {
            if (ex is ProcessCanceledException) throw ex
            0
        }
    }
}
