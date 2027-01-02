package com.symudo.blockclip

import com.intellij.notification.NotificationType
import com.intellij.openapi.actionSystem.ActionUpdateThread
import com.intellij.openapi.actionSystem.AnAction
import com.intellij.openapi.actionSystem.AnActionEvent
import com.intellij.openapi.actionSystem.CommonDataKeys
import com.intellij.openapi.actionSystem.DefaultActionGroup
import com.intellij.openapi.ide.CopyPasteManager
import com.intellij.openapi.progress.ProcessCanceledException
import com.intellij.openapi.progress.ProgressIndicator
import com.intellij.openapi.progress.ProgressManager
import com.intellij.openapi.progress.Task
import com.intellij.openapi.project.DumbAware
import com.intellij.openapi.project.Project
import java.awt.datatransfer.StringSelection
import java.io.File

class GitDiffActionGroup : DefaultActionGroup(), DumbAware {
    override fun getActionUpdateThread(): ActionUpdateThread = ActionUpdateThread.BGT

    override fun update(e: AnActionEvent) {
        val project = e.project
        e.presentation.isEnabledAndVisible = project != null && !project.isDisposed
        e.presentation.text = BlockClipBundle.message("group.GitDiff.text")
    }
}

abstract class BaseGitDiffAction(
    private val scope: GitDiffScope,
    private val addToStack: Boolean,
    private val textKey: String,
    private val descriptionKey: String
) : AnAction(), DumbAware {

    override fun getActionUpdateThread(): ActionUpdateThread = ActionUpdateThread.BGT

    override fun update(e: AnActionEvent) {
        val project = e.project
        e.presentation.isEnabledAndVisible = project != null && !project.isDisposed
        e.presentation.text = BlockClipBundle.message(textKey)
        e.presentation.description = BlockClipBundle.message(descriptionKey)
    }

    override fun actionPerformed(e: AnActionEvent) {
        val project = e.project ?: return
        if (project.isDisposed) return

        val selectedPaths = extractSelectedFilePaths(e)
        val cwd = resolveWorkingDirectory(project, selectedPaths)
        if (cwd == null) {
            ActionHelpers.notify(
                project,
                BlockClipBundle.message("notification.git.no.workspace"),
                NotificationType.WARNING
            )
            return
        }

        ProgressManager.getInstance().run(object : Task.Backgroundable(
            project,
            BlockClipBundle.message("progress.git.diff"),
            true
        ) {
            override fun run(indicator: ProgressIndicator) {
                indicator.isIndeterminate = true
                try {
                    indicator.checkCanceled()
                    val maxSizeMB = BlockClipSettings.getCurrentMaxSizeMB()
                    val maxLength = BlockClipSettings.getCurrentMaxLength()
                    val result = GitDiffRunner.runGitDiff(
                        cwd = cwd,
                        scope = scope,
                        filePaths = selectedPaths,
                        maxLength = maxLength,
                        indicator = indicator
                    )

                    indicator.checkCanceled()
                    if (project.isDisposed) return

                    when (result) {
                        is GitDiffResult.Success -> {
                            val scopeLabel = getScopeLabel(result.scope)
                            if (addToStack) {
                                val stackService = ClipStackService.getInstance(project)
                                val label = if (result.scopedPaths.isNotEmpty()) {
                                    "Git Diff ($scopeLabel: ${result.scopedPaths.joinToString(", ")})"
                                } else {
                                    "Git Diff ($scopeLabel)"
                                }
                                val preview = BlockClipBundle.message("label.git.diff.files", result.includedFileCount)
                                stackService.addItem(
                                    ClipItem(
                                        file = null,
                                        relativePath = label,
                                        language = "diff",
                                        isSnippet = true,
                                        lineRange = BlockClipBundle.message("label.git.diff"),
                                        snippetContent = result.content,
                                        previewText = preview,
                                        estimatedTokens = MarkdownFormatter.estimateTokens(result.content),
                                        isRawBlock = true
                                    )
                                )
                                val msg = if (result.skippedSensitiveCount > 0) {
                                    BlockClipBundle.message(
                                        "notification.git.diff.stack.added.skipped",
                                        scopeLabel,
                                        result.skippedSensitiveCount,
                                        stackService.count()
                                    )
                                } else {
                                    BlockClipBundle.message(
                                        "notification.git.diff.stack.added",
                                        scopeLabel,
                                        stackService.count()
                                    )
                                }
                                ActionHelpers.notify(project, msg, NotificationType.INFORMATION)
                            } else {
                                CopyPasteManager.getInstance().setContents(StringSelection(result.content))
                                val stats = MarkdownFormatter.formatStats(result.content)
                                val msg = if (result.skippedSensitiveCount > 0) {
                                    BlockClipBundle.message(
                                        "notification.git.diff.copied.skipped",
                                        scopeLabel,
                                        result.includedFileCount,
                                        stats,
                                        result.skippedSensitiveCount
                                    )
                                } else {
                                    BlockClipBundle.message(
                                        "notification.git.diff.copied",
                                        scopeLabel,
                                        result.includedFileCount,
                                        stats
                                    )
                                }
                                ActionHelpers.notify(project, msg, NotificationType.INFORMATION)
                            }
                        }
                        is GitDiffResult.Empty -> {
                            val warnMsg = when {
                                result.skippedSensitiveCount > 0 ->
                                    BlockClipBundle.message("notification.git.diff.all.sensitive", result.skippedSensitiveCount)
                                result.scope == GitDiffScope.STAGED ->
                                    BlockClipBundle.message("notification.git.diff.empty.staged")
                                result.scope == GitDiffScope.UNSTAGED ->
                                    BlockClipBundle.message("notification.git.diff.empty.unstaged")
                                else ->
                                    BlockClipBundle.message("notification.git.diff.empty.all")
                            }
                            ActionHelpers.notify(project, warnMsg, NotificationType.WARNING)
                        }
                        is GitDiffResult.TooLarge -> {
                            ActionHelpers.notify(
                                project,
                                BlockClipBundle.message("notification.git.diff.too.large", maxSizeMB),
                                NotificationType.WARNING
                            )
                        }
                        is GitDiffResult.GitNotFound -> {
                            ActionHelpers.notify(
                                project,
                                BlockClipBundle.message("notification.git.not.found"),
                                NotificationType.WARNING
                            )
                        }
                        is GitDiffResult.NotAGitRepo -> {
                            ActionHelpers.notify(
                                project,
                                BlockClipBundle.message("notification.git.not.repo"),
                                NotificationType.WARNING
                            )
                        }
                        is GitDiffResult.Timeout -> {
                            ActionHelpers.notify(
                                project,
                                BlockClipBundle.message("notification.git.timeout"),
                                NotificationType.WARNING
                            )
                        }
                        is GitDiffResult.GitError -> {
                            ActionHelpers.notify(
                                project,
                                BlockClipBundle.message("notification.git.error", result.message),
                                NotificationType.ERROR
                            )
                        }
                    }
                } catch (ex: Exception) {
                    if (ex is ProcessCanceledException) throw ex
                    ActionHelpers.notify(
                        project,
                        BlockClipBundle.message("notification.git.error", ex.message ?: "Unknown error"),
                        NotificationType.ERROR
                    )
                }
            }
        })
    }

    companion object {
        internal fun extractSelectedFilePaths(e: AnActionEvent): List<String> {
            val files = e.getData(CommonDataKeys.VIRTUAL_FILE_ARRAY)
            if (!files.isNullOrEmpty()) {
                return files.filter { it.isValid && it.isInLocalFileSystem }.map { it.path }
            }
            val single = e.getData(CommonDataKeys.VIRTUAL_FILE)
            if (single != null && single.isValid && single.isInLocalFileSystem) {
                return listOf(single.path)
            }
            return emptyList()
        }

        internal fun resolveWorkingDirectory(project: Project, selectedPaths: List<String>): File? {
            if (selectedPaths.isNotEmpty()) {
                val first = File(selectedPaths.first())
                val dir = if (first.isDirectory) first else first.parentFile
                if (dir != null && dir.exists()) {
                    return dir
                }
            }
            val basePath = project.basePath ?: return null
            val baseDir = File(basePath)
            return if (baseDir.exists()) baseDir else null
        }

        internal fun getScopeLabel(scope: GitDiffScope): String {
            return when (scope) {
                GitDiffScope.STAGED -> BlockClipBundle.message("label.git.diff.staged")
                GitDiffScope.UNSTAGED -> BlockClipBundle.message("label.git.diff.unstaged")
                GitDiffScope.ALL -> BlockClipBundle.message("label.git.diff.all")
            }
        }
    }
}

class CopyGitDiffAction : BaseGitDiffAction(
    scope = GitDiffScope.ALL,
    addToStack = false,
    textKey = "action.CopyGitDiff.text",
    descriptionKey = "action.CopyGitDiff.description"
)

class CopyStagedGitDiffAction : BaseGitDiffAction(
    scope = GitDiffScope.STAGED,
    addToStack = false,
    textKey = "action.CopyStagedGitDiff.text",
    descriptionKey = "action.CopyStagedGitDiff.description"
)

class CopyUnstagedGitDiffAction : BaseGitDiffAction(
    scope = GitDiffScope.UNSTAGED,
    addToStack = false,
    textKey = "action.CopyUnstagedGitDiff.text",
    descriptionKey = "action.CopyUnstagedGitDiff.description"
)

class AddGitDiffToStackAction : BaseGitDiffAction(
    scope = GitDiffScope.ALL,
    addToStack = true,
    textKey = "action.AddGitDiffToStack.text",
    descriptionKey = "action.AddGitDiffToStack.description"
)
