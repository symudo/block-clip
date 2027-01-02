package com.symudo.blockclip

import com.intellij.notification.NotificationType
import com.intellij.openapi.actionSystem.ActionUpdateThread
import com.intellij.openapi.actionSystem.AnAction
import com.intellij.openapi.actionSystem.AnActionEvent
import com.intellij.openapi.application.ApplicationManager
import com.intellij.openapi.fileEditor.FileEditorManager
import com.intellij.openapi.fileEditor.OpenFileDescriptor
import com.intellij.openapi.project.DumbAware
import com.intellij.openapi.project.Project
import com.intellij.openapi.ui.popup.JBPopupFactory
import com.intellij.openapi.ui.popup.ListSeparator
import com.intellij.openapi.ui.popup.PopupStep
import com.intellij.openapi.ui.popup.util.BaseListPopupStep

class ManageStackAction : AnAction(), DumbAware {

    override fun getActionUpdateThread(): ActionUpdateThread = ActionUpdateThread.BGT

    override fun update(e: AnActionEvent) {
        val count = ActionHelpers.getStackCount(e.project)
        e.presentation.isEnabledAndVisible = count > 0
        e.presentation.text = BlockClipBundle.message("action.ManageStack.text")
    }

    override fun actionPerformed(e: AnActionEvent) {
        val project = e.project ?: return
        if (project.isDisposed) return
        showManagePopup(project)
    }

    companion object {
        internal fun shouldReopenAfterRemoval(remainingCount: Int, isProjectDisposed: Boolean): Boolean {
            return !isProjectDisposed && remainingCount > 0
        }

        internal fun removeItemAndMaybeReopen(
            stackService: ClipStackService,
            itemId: String,
            isProjectDisposed: () -> Boolean,
            notifyRemoved: () -> Unit,
            scheduleReopen: (Runnable) -> Unit,
            reopenPopup: () -> Unit
        ) {
            stackService.removeById(itemId)
            notifyRemoved()
            if (shouldReopenAfterRemoval(stackService.count(), isProjectDisposed())) {
                scheduleReopen(Runnable {
                    if (shouldReopenAfterRemoval(stackService.count(), isProjectDisposed())) {
                        reopenPopup()
                    }
                })
            }
        }

        internal data class PopupEntry(val title: String, val item: ClipItem?, val actionId: String? = null)

        internal fun buildPopupEntries(items: List<ClipItem>): List<PopupEntry> {
            val entries = mutableListOf<PopupEntry>()
            entries.add(PopupEntry(BlockClipBundle.message("action.CopyStack.text"), null, "copy"))

            items.forEachIndexed { index, item ->
                val tag = if (item.isSnippet) "(${item.lineRange})" else "(${BlockClipBundle.message("label.whole.file")})"
                val itemTokenLabel = MarkdownFormatter.formatTokenCount(item.estimatedTokens)
                val desc = if (item.previewText.isNotBlank()) "$itemTokenLabel · ${item.previewText}" else itemTokenLabel
                entries.add(PopupEntry("${index + 1}. ${item.relativePath} $tag · $desc", item))
            }

            entries.add(PopupEntry(BlockClipBundle.message("action.ClearStack.text"), null, "clear"))
            return entries
        }

        internal fun createManagePopupStep(
            project: Project,
            stackService: ClipStackService,
            items: List<ClipItem>
        ): BaseListPopupStep<PopupEntry> {
            val entries = buildPopupEntries(items)
            val firstItemEntry = entries.firstOrNull { it.item != null }
            val totalTokensLabel = MarkdownFormatter.formatTokenCount(stackService.totalEstimatedTokens())

            return object : BaseListPopupStep<PopupEntry>(
                BlockClipBundle.message("title.manage.stack", items.size, totalTokensLabel),
                entries
            ) {
                override fun getTextFor(value: PopupEntry): String = value.title

                override fun getSeparatorAbove(value: PopupEntry?): ListSeparator? {
                    return when {
                        value?.actionId == "clear" -> ListSeparator()
                        value != null && value === firstItemEntry -> ListSeparator()
                        else -> null
                    }
                }

                // 必须覆写 hasSubstep，否则 IntelliJ Popup 框架不会展开二级“跳转 / 删除”子菜单
                override fun hasSubstep(selectedValue: PopupEntry?): Boolean = selectedValue?.item != null

                override fun onChosen(selectedValue: PopupEntry?, finalChoice: Boolean): PopupStep<*>? {
                    if (selectedValue == null) return FINAL_CHOICE

                    if (selectedValue.item == null) {
                        return doFinalStep {
                            if (project.isDisposed) return@doFinalStep
                            when (selectedValue.actionId) {
                                "copy" -> CopyStackAction.executeCopyStack(project)
                                "clear" -> ClearStackAction.executeClearStack(project)
                            }
                        }
                    }

                    val item = selectedValue.item
                    val itemFile = item.file
                    val jumpLabel = BlockClipBundle.message("action.jump.to.item")
                    val removeLabel = BlockClipBundle.message("action.remove.item")
                    val substepActions = if (itemFile != null) listOf(jumpLabel, removeLabel) else listOf(removeLabel)

                    return object : BaseListPopupStep<String>(
                        item.relativePath,
                        substepActions
                    ) {
                        override fun onChosen(actionTitle: String?, finalChoice2: Boolean): PopupStep<*>? {
                            return doFinalStep {
                                if (project.isDisposed) return@doFinalStep
                                if (actionTitle == removeLabel) {
                                    removeItemAndMaybeReopen(
                                        stackService = stackService,
                                        itemId = item.id,
                                        isProjectDisposed = { project.isDisposed },
                                        notifyRemoved = {
                                            ActionHelpers.notify(
                                                project,
                                                BlockClipBundle.message("notification.stack.item.removed"),
                                                NotificationType.INFORMATION
                                            )
                                        },
                                        scheduleReopen = { runnable ->
                                            ApplicationManager.getApplication()?.invokeLater(runnable)
                                        },
                                        reopenPopup = { showManagePopup(project) }
                                    )
                                } else if (actionTitle == jumpLabel && itemFile != null) {
                                    if (!itemFile.isValid) {
                                        ActionHelpers.notify(
                                            project,
                                            BlockClipBundle.message("notification.file.not.found", item.relativePath),
                                            NotificationType.WARNING
                                        )
                                    } else {
                                        val editorManager = FileEditorManager.getInstance(project)
                                        val startLineZeroBased = MarkdownFormatter.parseStartLineZeroBased(item.lineRange)
                                        val descriptor = OpenFileDescriptor(project, itemFile, startLineZeroBased, 0)
                                        if (editorManager.openTextEditor(descriptor, true) == null) {
                                            editorManager.openFile(itemFile, true)
                                        }
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }

        fun showManagePopup(project: Project) {
            if (project.isDisposed) return
            val stackService = ClipStackService.getInstance(project)
            val items = stackService.getItems()

            if (items.isEmpty()) {
                ActionHelpers.notify(project, BlockClipBundle.message("notification.stack.empty"), NotificationType.WARNING)
                return
            }

            val step = createManagePopupStep(project, stackService, items)
            val popup = JBPopupFactory.getInstance().createListPopup(step, 15)
            popup.showCenteredInCurrentWindow(project)
        }
    }
}
