package com.symudo.blockclip

import com.intellij.notification.NotificationType
import com.intellij.openapi.actionSystem.ActionUpdateThread
import com.intellij.openapi.actionSystem.AnAction
import com.intellij.openapi.actionSystem.AnActionEvent
import com.intellij.openapi.application.ApplicationManager
import com.intellij.openapi.application.ReadAction
import com.intellij.openapi.fileEditor.FileDocumentManager
import com.intellij.openapi.fileTypes.UnknownFileType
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
        if (hasDirectory || targets.size > 1) {
            ProgressManager.getInstance().run(object : Task.Backgroundable(
                project,
                BlockClipBundle.message("progress.adding.to.stack"),
                true
            ) {
                override fun run(indicator: ProgressIndicator) {
                    indicator.isIndeterminate = true
                    try {
                        val projectBaseDir = project.basePath?.let { File(it) }
                        val collected = if (hasDirectory) {
                            GitIgnoreFilter.collectFilesFromTargets(targets, projectBaseDir, indicator, project)
                        } else {
                            GitIgnoreFilter.deduplicateFiles(targets.filter { !it.isDirectory && it.isValid })
                        }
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
        val relativePaths = files.map { MarkdownFormatter.getRelativePath(it, project) }
        val estimatedCounts = estimateWholeFileTokensBatch(files, relativePaths)
        val itemsToAdd = files.mapIndexed { idx, file ->
            ClipItem(
                file = file,
                relativePath = relativePaths[idx],
                language = MarkdownFormatter.getLanguage(file),
                isSnippet = false,
                previewText = wholeFileLabel,
                estimatedTokens = estimatedCounts[idx]
            )
        }
        val addedUniqueCount = stackService.addItems(itemsToAdd)

        ActionHelpers.notify(
            project,
            BlockClipBundle.message("notification.stack.added.files", addedUniqueCount, stackService.count()),
            NotificationType.INFORMATION
        )
    }

    private fun estimateWholeFileTokensBatch(files: List<VirtualFile>, relativePaths: List<String>): IntArray {
        val result = IntArray(files.size)
        val needsProbeIndices = ArrayList<Int>(files.size)
        for (i in files.indices) {
            val file = files[i]
            if (!file.isValid) {
                result[i] = 0
                continue
            }
            if (MarkdownFormatter.hasBinaryExtension(file)) {
                result[i] = MarkdownFormatter.estimateTokens("File: ${relativePaths[i]}\n")
            } else {
                needsProbeIndices.add(i)
            }
        }
        if (needsProbeIndices.isEmpty()) {
            return result
        }

        val app = ApplicationManager.getApplication()
        val needsFileLengthIndices = ArrayList<Int>()
        if (app != null) {
            try {
                ReadAction.compute<Unit, Throwable> {
                    val fdm = FileDocumentManager.getInstance()
                    for (idx in needsProbeIndices) {
                        val file = files[idx]
                        if (!file.isValid) {
                            result[idx] = 0
                            continue
                        }
                        val fileType = file.fileType
                        if (fileType !== UnknownFileType.INSTANCE && fileType.isBinary) {
                            result[idx] = MarkdownFormatter.estimateTokens("File: ${relativePaths[idx]}\n")
                            continue
                        }
                        val doc = fdm.getCachedDocument(file)
                        if (doc != null && !fdm.isPartialPreviewOfALargeFile(doc)) {
                            val textLen = doc.textLength
                            result[idx] = if (textLen <= MAX_CACHED_DOC_TOKEN_SAMPLE_CHARS) {
                                MarkdownFormatter.estimateTokens(doc.text)
                            } else {
                                MarkdownFormatter.estimateTokensFromBytes(textLen.toLong())
                            }
                        } else {
                            needsFileLengthIndices.add(idx)
                        }
                    }
                }
            } catch (ex: Exception) {
                if (ex is ProcessCanceledException) throw ex
                needsFileLengthIndices.addAll(needsProbeIndices.filter { result[it] == 0 })
            }
        } else {
            needsFileLengthIndices.addAll(needsProbeIndices)
        }

        for (idx in needsFileLengthIndices) {
            val file = files[idx]
            result[idx] = try {
                if (!file.isValid) 0 else MarkdownFormatter.estimateTokensFromBytes(file.length)
            } catch (ex: Exception) {
                if (ex is ProcessCanceledException) throw ex
                0
            }
        }
        return result
    }

    companion object {
        private const val MAX_CACHED_DOC_TOKEN_SAMPLE_CHARS = 256 * 1024
    }
}
