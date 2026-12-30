package com.symudo.blockclip

import com.intellij.notification.NotificationGroupManager
import com.intellij.notification.NotificationType
import com.intellij.openapi.actionSystem.ActionUpdateThread
import com.intellij.openapi.actionSystem.AnAction
import com.intellij.openapi.actionSystem.AnActionEvent
import com.intellij.openapi.fileEditor.FileEditorManager
import com.intellij.openapi.fileEditor.OpenFileDescriptor
import com.intellij.openapi.project.DumbAware
import com.intellij.openapi.project.Project
import com.intellij.openapi.ui.popup.JBPopupFactory
import com.intellij.openapi.ui.popup.PopupStep
import com.intellij.openapi.ui.popup.util.BaseListPopupStep

class ManageStackAction : AnAction(), DumbAware {

    override fun getActionUpdateThread(): ActionUpdateThread = ActionUpdateThread.BGT

    override fun update(e: AnActionEvent) {
        val project = e.project
        e.presentation.isEnabled = project != null && !project.isDisposed
        e.presentation.text = BlockClipBundle.message("action.ManageStack.text")
    }

    override fun actionPerformed(e: AnActionEvent) {
        val project = e.project ?: return
        showManagePopup(project)
    }

    companion object {
        fun showManagePopup(project: Project) {
            val stackService = ClipStackService.getInstance(project)
            val items = stackService.getItems()
            val bundles = BundleActionHelper.loadBundlesWithWarning(project) ?: emptyList()

            data class PopupEntry(
                val title: String,
                val item: ClipItem? = null,
                val bundle: BundleStore.ClipBundle? = null,
                val actionId: String? = null
            )

            val entries = mutableListOf<PopupEntry>()
            if (items.isNotEmpty()) {
                entries.add(PopupEntry(BlockClipBundle.message("action.CopyStack.text"), actionId = "copy"))
                entries.add(PopupEntry(BlockClipBundle.message("action.SaveBundle.text"), actionId = "saveBundle"))
                entries.add(PopupEntry(BlockClipBundle.message("action.ClearStack.text"), actionId = "clear"))
            }
            entries.add(PopupEntry(BlockClipBundle.message("action.AddAllOpenTabs.text"), actionId = "addOpenTabs"))

            for (bundle in bundles) {
                val bundleCount = BlockClipBundle.message("label.item.count", bundle.entries.size)
                entries.add(
                    PopupEntry(
                        title = "${BlockClipBundle.message("label.bundle.prefix")} ${bundle.name} ($bundleCount)",
                        bundle = bundle
                    )
                )
            }

            items.forEachIndexed { index, item ->
                val tag = if (item.isSnippet) "(${item.lineRange})" else "(${BlockClipBundle.message("label.whole.file")})"
                entries.add(PopupEntry("${index + 1}. ${item.relativePath} $tag - ${item.previewText}", item = item))
            }

            val step = object : BaseListPopupStep<PopupEntry>(
                BlockClipBundle.message("title.manage.stack", items.size),
                entries
            ) {
                override fun getTextFor(value: PopupEntry): String = value.title

                // 必须覆写 hasSubstep，否则 IntelliJ Popup 框架不会展开二级子菜单
                override fun hasSubstep(selectedValue: PopupEntry?): Boolean =
                    selectedValue?.item != null || selectedValue?.bundle != null

                override fun onChosen(selectedValue: PopupEntry?, finalChoice: Boolean): PopupStep<*>? {
                    if (selectedValue == null) return FINAL_CHOICE

                    if (selectedValue.bundle != null) {
                        return BundleActionHelper.createBundleActionSubstep(project, selectedValue.bundle)
                    }

                    if (selectedValue.item == null) {
                        return doFinalStep {
                            if (project.isDisposed) return@doFinalStep
                            when (selectedValue.actionId) {
                                "copy" -> CopyStackAction.executeCopyStack(project)
                                "saveBundle" -> BundleActionHelper.executeSaveBundle(project)
                                "clear" -> ClearStackAction.executeClearStack(project)
                                "addOpenTabs" -> AddAllOpenTabsAction.executeAddAllOpenTabs(project)
                            }
                        }
                    }

                    val item = selectedValue.item
                    val jumpLabel = BlockClipBundle.message("action.jump.to.item")
                    val removeLabel = BlockClipBundle.message("action.remove.item")

                    return object : BaseListPopupStep<String>(
                        item.relativePath,
                        listOf(jumpLabel, removeLabel)
                    ) {
                        override fun onChosen(actionTitle: String?, finalChoice2: Boolean): PopupStep<*>? {
                            return doFinalStep {
                                if (project.isDisposed) return@doFinalStep
                                if (actionTitle == removeLabel) {
                                    stackService.removeById(item.id)
                                    notify(
                                        project,
                                        BlockClipBundle.message("notification.stack.item.removed"),
                                        NotificationType.INFORMATION
                                    )
                                } else if (actionTitle == jumpLabel) {
                                    if (!item.file.isValid) {
                                        notify(
                                            project,
                                            BlockClipBundle.message("notification.file.not.found", item.relativePath),
                                            NotificationType.WARNING
                                        )
                                    } else {
                                        val editorManager = FileEditorManager.getInstance(project)
                                        val startLineZeroBased = MarkdownFormatter.parseStartLineZeroBased(item.lineRange)
                                        val descriptor = OpenFileDescriptor(project, item.file, startLineZeroBased, 0)
                                        if (editorManager.openTextEditor(descriptor, true) == null) {
                                            editorManager.openFile(item.file, true)
                                        }
                                    }
                                }
                            }
                        }
                    }
                }
            }

            val popup = JBPopupFactory.getInstance().createListPopup(step, 15)
            popup.showCenteredInCurrentWindow(project)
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
