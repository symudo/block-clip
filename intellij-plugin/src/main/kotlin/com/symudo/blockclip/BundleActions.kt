package com.symudo.blockclip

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
import com.intellij.openapi.ui.Messages
import com.intellij.openapi.ui.popup.JBPopupFactory
import com.intellij.openapi.ui.popup.PopupStep
import com.intellij.openapi.ui.popup.util.BaseListPopupStep
import java.awt.datatransfer.StringSelection

class SaveBundleAction : AnAction(), DumbAware {
    override fun getActionUpdateThread(): ActionUpdateThread = ActionUpdateThread.BGT

    override fun update(e: AnActionEvent) {
        val project = e.project
        val count = if (project != null && !project.isDisposed) ClipStackService.getInstance(project).count() else 0
        e.presentation.isEnabled = count > 0
        e.presentation.text = BlockClipBundle.message("action.SaveBundle.text")
    }

    override fun actionPerformed(e: AnActionEvent) {
        val project = e.project ?: return
        if (project.isDisposed) return
        BundleActionHelper.executeSaveBundle(project)
    }
}

class LoadBundleAction : AnAction(), DumbAware {
    override fun getActionUpdateThread(): ActionUpdateThread = ActionUpdateThread.BGT

    override fun update(e: AnActionEvent) {
        val project = e.project
        e.presentation.isEnabledAndVisible = project != null && !project.isDisposed
        e.presentation.text = BlockClipBundle.message("action.LoadBundle.text")
    }

    override fun actionPerformed(e: AnActionEvent) {
        val project = e.project ?: return
        if (project.isDisposed) return
        BundleActionHelper.executeLoadBundle(project)
    }
}

class DeleteBundleAction : AnAction(), DumbAware {
    override fun getActionUpdateThread(): ActionUpdateThread = ActionUpdateThread.BGT

    override fun update(e: AnActionEvent) {
        val project = e.project
        e.presentation.isEnabledAndVisible = project != null && !project.isDisposed
        e.presentation.text = BlockClipBundle.message("action.DeleteBundle.text")
    }

    override fun actionPerformed(e: AnActionEvent) {
        val project = e.project ?: return
        if (project.isDisposed) return
        BundleActionHelper.executeDeleteBundle(project)
    }
}

object BundleActionHelper {

    fun executeSaveBundle(project: Project) {
        val stackService = ClipStackService.getInstance(project)
        if (stackService.count() == 0) {
            notify(project, BlockClipBundle.message("notification.stack.empty"), NotificationType.WARNING)
            return
        }

        val basePath = project.basePath
        if (basePath.isNullOrBlank()) {
            notify(project, BlockClipBundle.message("notification.error.no.path"), NotificationType.ERROR)
            return
        }

        val entries = BundleStore.createBundleEntries(basePath, stackService.getItems())
        if (entries.isEmpty()) {
            notify(project, BlockClipBundle.message("notification.bundle.no.workspace.files"), NotificationType.WARNING)
            return
        }

        val bundleName = Messages.showInputDialog(
            project,
            BlockClipBundle.message("dialog.save.bundle.message"),
            BlockClipBundle.message("dialog.save.bundle.title"),
            null
        )?.trim()

        if (bundleName.isNullOrEmpty()) {
            return
        }

        when (val res = BundleStore.saveBundle(basePath, bundleName, entries)) {
            is BundleStore.BundleWriteResult.Ok -> {
                notify(
                    project,
                    BlockClipBundle.message("notification.bundle.saved", bundleName, entries.size),
                    NotificationType.INFORMATION
                )
            }
            is BundleStore.BundleWriteResult.Error -> {
                notify(
                    project,
                    BlockClipBundle.message("notification.bundle.write.error", res.message),
                    NotificationType.WARNING
                )
            }
        }
    }

    fun executeLoadBundle(project: Project) {
        val bundles = loadBundlesWithWarning(project) ?: return
        if (bundles.isEmpty()) {
            notify(project, BlockClipBundle.message("notification.bundle.none"), NotificationType.INFORMATION)
            return
        }

        val step = object : BaseListPopupStep<BundleStore.ClipBundle>(
            BlockClipBundle.message("title.load.bundle"),
            bundles
        ) {
            override fun getTextFor(value: BundleStore.ClipBundle): String =
                "${value.name} (${BlockClipBundle.message("label.item.count", value.entries.size)})"

            override fun hasSubstep(selectedValue: BundleStore.ClipBundle?): Boolean = selectedValue != null

            override fun onChosen(selectedValue: BundleStore.ClipBundle?, finalChoice: Boolean): PopupStep<*>? {
                if (selectedValue == null) return FINAL_CHOICE
                return createBundleActionSubstep(project, selectedValue)
            }
        }

        JBPopupFactory.getInstance().createListPopup(step, 15).showCenteredInCurrentWindow(project)
    }

    fun executeDeleteBundle(project: Project) {
        val bundles = loadBundlesWithWarning(project) ?: return
        if (bundles.isEmpty()) {
            notify(project, BlockClipBundle.message("notification.bundle.none"), NotificationType.INFORMATION)
            return
        }

        val step = object : BaseListPopupStep<BundleStore.ClipBundle>(
            BlockClipBundle.message("title.delete.bundle"),
            bundles
        ) {
            override fun getTextFor(value: BundleStore.ClipBundle): String =
                "${value.name} (${BlockClipBundle.message("label.item.count", value.entries.size)})"

            override fun onChosen(selectedValue: BundleStore.ClipBundle?, finalChoice: Boolean): PopupStep<*>? {
                if (selectedValue == null) return FINAL_CHOICE
                return doFinalStep {
                    if (project.isDisposed) return@doFinalStep
                    deleteBundleAndNotify(project, selectedValue.name)
                }
            }
        }

        JBPopupFactory.getInstance().createListPopup(step, 15).showCenteredInCurrentWindow(project)
    }

    fun createBundleActionSubstep(project: Project, bundle: BundleStore.ClipBundle): PopupStep<*> {
        val replaceLabel = BlockClipBundle.message("action.bundle.replace")
        val appendLabel = BlockClipBundle.message("action.bundle.append")
        val copyLabel = BlockClipBundle.message("action.bundle.copy")
        val deleteLabel = BlockClipBundle.message("action.bundle.delete")

        return object : BaseListPopupStep<String>(
            bundle.name,
            listOf(replaceLabel, appendLabel, copyLabel, deleteLabel)
        ) {
            override fun onChosen(actionTitle: String?, finalChoice: Boolean): PopupStep<*>? {
                return doFinalStep {
                    if (project.isDisposed) return@doFinalStep
                    when (actionTitle) {
                        replaceLabel -> applyBundleToStack(project, bundle, replace = true)
                        appendLabel -> applyBundleToStack(project, bundle, replace = false)
                        copyLabel -> copyBundleDirectly(project, bundle)
                        deleteLabel -> deleteBundleAndNotify(project, bundle.name)
                    }
                }
            }
        }
    }

    fun applyBundleToStack(project: Project, bundle: BundleStore.ClipBundle, replace: Boolean) {
        val basePath = project.basePath
        val wholeFileLabel = BlockClipBundle.message("label.whole.file")
        val hydrated = BundleStore.hydrateBundleEntries(basePath, bundle, wholeFileLabel)

        if (hydrated.items.isEmpty()) {
            notify(
                project,
                BlockClipBundle.message("notification.bundle.no.readable", bundle.name),
                NotificationType.WARNING
            )
            return
        }

        val stackService = ClipStackService.getInstance(project)
        val loadedCount = if (replace) {
            stackService.replaceItems(hydrated.items)
        } else {
            stackService.addItems(hydrated.items)
        }

        if (hydrated.skippedMissingCount > 0) {
            notify(
                project,
                BlockClipBundle.message(
                    "notification.bundle.loaded.skipped",
                    bundle.name,
                    loadedCount,
                    hydrated.skippedMissingCount,
                    stackService.count()
                ),
                NotificationType.WARNING
            )
        } else {
            notify(
                project,
                BlockClipBundle.message(
                    "notification.bundle.loaded",
                    bundle.name,
                    loadedCount,
                    stackService.count()
                ),
                NotificationType.INFORMATION
            )
        }
    }

    fun copyBundleDirectly(project: Project, bundle: BundleStore.ClipBundle) {
        val basePath = project.basePath
        val wholeFileLabel = BlockClipBundle.message("label.whole.file")

        ProgressManager.getInstance().run(object : Task.Backgroundable(
            project,
            BlockClipBundle.message("progress.copying.bundle", bundle.name),
            true
        ) {
            override fun run(indicator: ProgressIndicator) {
                indicator.isIndeterminate = true
                try {
                    indicator.checkCanceled()
                    val hydrated = BundleStore.hydrateBundleEntries(basePath, bundle, wholeFileLabel)
                    if (hydrated.items.isEmpty()) {
                        notify(
                            project,
                            BlockClipBundle.message("notification.bundle.no.readable", bundle.name),
                            NotificationType.WARNING
                        )
                        return
                    }

                    val maxSizeMB = BlockClipSettings.getCurrentMaxSizeMB()
                    val maxLength = BlockClipSettings.getCurrentMaxLength()
                    val result = MarkdownFormatter.processClipItems(hydrated.items, project, maxLength, indicator)

                    if (result.processedCount == 0) {
                        val warnMsg = if (result.stoppedEarly) {
                            BlockClipBundle.message("notification.error.too.large", maxSizeMB)
                        } else {
                            BlockClipBundle.message("notification.bundle.no.readable", bundle.name)
                        }
                        notify(project, warnMsg, NotificationType.WARNING)
                        return
                    }

                    indicator.checkCanceled()
                    if (project.isDisposed) return
                    CopyPasteManager.getInstance().setContents(StringSelection(result.content))
                    val stats = MarkdownFormatter.formatStats(result.content)
                    val totalSkippedMissing = hydrated.skippedMissingCount + result.skippedMissingCount

                    when {
                        result.stoppedEarly -> {
                            notify(
                                project,
                                BlockClipBundle.message(
                                    "notification.bundle.copied.truncated",
                                    bundle.name,
                                    result.processedCount,
                                    stats
                                ),
                                NotificationType.WARNING
                            )
                        }
                        totalSkippedMissing > 0 -> {
                            notify(
                                project,
                                BlockClipBundle.message(
                                    "notification.bundle.copied.skipped",
                                    bundle.name,
                                    result.processedCount,
                                    stats,
                                    totalSkippedMissing
                                ),
                                NotificationType.WARNING
                            )
                        }
                        else -> {
                            notify(
                                project,
                                BlockClipBundle.message(
                                    "notification.bundle.copied",
                                    bundle.name,
                                    result.processedCount,
                                    stats
                                ),
                                NotificationType.INFORMATION
                            )
                        }
                    }
                } catch (ex: Exception) {
                    if (ex is ProcessCanceledException) throw ex
                    notify(
                        project,
                        BlockClipBundle.message("notification.error.file", ex.message ?: "Unknown error"),
                        NotificationType.ERROR
                    )
                }
            }
        })
    }

    fun deleteBundleAndNotify(project: Project, bundleName: String) {
        when (val res = BundleStore.deleteBundle(project.basePath, bundleName)) {
            is BundleStore.BundleDeleteResult.Ok -> {
                if (res.removed) {
                    notify(
                        project,
                        BlockClipBundle.message("notification.bundle.deleted", bundleName),
                        NotificationType.INFORMATION
                    )
                }
            }
            is BundleStore.BundleDeleteResult.Error -> {
                notify(
                    project,
                    BlockClipBundle.message("notification.bundle.write.error", res.message),
                    NotificationType.WARNING
                )
            }
        }
    }

    fun loadBundlesWithWarning(project: Project): List<BundleStore.ClipBundle>? {
        return when (val readRes = BundleStore.readBundles(project.basePath)) {
            is BundleStore.BundleReadResult.Ok -> readRes.bundles
            is BundleStore.BundleReadResult.NotFound -> emptyList()
            is BundleStore.BundleReadResult.Error -> {
                notify(
                    project,
                    BlockClipBundle.message("notification.bundle.read.error", readRes.message),
                    NotificationType.WARNING
                )
                null
            }
        }
    }

    private fun notify(project: Project?, content: String, type: NotificationType) {
        if (project != null && project.isDisposed) return
        NotificationGroupManager.getInstance()
            .getNotificationGroup("BlockClip Notification")
            .createNotification(content, type)
            .notify(project)
    }
}
