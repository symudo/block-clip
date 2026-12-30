package com.symudo.blockclip

import com.intellij.notification.NotificationAction
import com.intellij.notification.NotificationGroupManager
import com.intellij.notification.NotificationType
import com.intellij.openapi.actionSystem.ActionPlaces
import com.intellij.openapi.actionSystem.AnActionEvent
import com.intellij.openapi.actionSystem.CommonDataKeys
import com.intellij.openapi.editor.Editor
import com.intellij.openapi.fileEditor.FileDocumentManager
import com.intellij.openapi.ide.CopyPasteManager
import com.intellij.openapi.options.ShowSettingsUtil
import com.intellij.openapi.project.Project
import com.intellij.openapi.vfs.VirtualFile
import java.awt.datatransfer.StringSelection

internal object ActionHelpers {
    const val NOTIFICATION_GROUP_ID = "BlockClip Notification"

    fun isPopupPlace(place: String): Boolean {
        return place == ActionPlaces.PROJECT_VIEW_POPUP ||
            place == ActionPlaces.EDITOR_TAB_POPUP ||
            place == ActionPlaces.EDITOR_POPUP
    }

    fun getSelectionEditor(e: AnActionEvent): Editor? {
        if (e.place == ActionPlaces.PROJECT_VIEW_POPUP || e.place == ActionPlaces.EDITOR_TAB_POPUP) {
            return null
        }
        val editor = e.getData(CommonDataKeys.EDITOR) ?: return null
        if (editor.isDisposed) return null
        return if (editor.selectionModel.hasSelection()) editor else null
    }

    fun getTargetEntries(e: AnActionEvent, requireValid: Boolean = true): List<VirtualFile> {
        val fileArray = e.getData(CommonDataKeys.VIRTUAL_FILE_ARRAY)
        if (!fileArray.isNullOrEmpty()) {
            return if (requireValid) fileArray.filter { it.isValid } else fileArray.toList()
        }

        val singleFile = e.getData(CommonDataKeys.VIRTUAL_FILE)
        if (singleFile != null && (!requireValid || singleFile.isValid)) {
            return listOf(singleFile)
        }

        if (e.place == ActionPlaces.PROJECT_VIEW_POPUP || e.place == ActionPlaces.EDITOR_TAB_POPUP) {
            return emptyList()
        }

        val editor = e.getData(CommonDataKeys.EDITOR)
        val document = editor?.document
        if (document != null) {
            val virtualFile = FileDocumentManager.getInstance().getFile(document)
            if (virtualFile != null && (!requireValid || virtualFile.isValid)) {
                return listOf(virtualFile)
            }
        }

        return emptyList()
    }

    fun createOpenSettingsAction(project: Project?): NotificationAction {
        return NotificationAction.createSimpleExpiring(BlockClipBundle.message("action.OpenSettings.text")) {
            if (project != null && project.isDisposed) return@createSimpleExpiring
            ShowSettingsUtil.getInstance().showSettingsDialog(project, BlockClipConfigurable::class.java)
        }
    }

    fun createCopyOmittedPathsAction(project: Project?, omittedSummary: String, omittedCount: Int): NotificationAction {
        return NotificationAction.createSimpleExpiring(BlockClipBundle.message("action.CopyOmittedPaths.text")) {
            if (project != null && project.isDisposed) return@createSimpleExpiring
            CopyPasteManager.getInstance().setContents(StringSelection(omittedSummary))
            notify(
                project,
                BlockClipBundle.message("notification.omitted.paths.copied", omittedCount),
                NotificationType.INFORMATION
            )
        }
    }

    fun notify(
        project: Project?,
        content: String,
        type: NotificationType,
        actions: List<NotificationAction> = emptyList()
    ) {
        if (project != null && project.isDisposed) return
        val notification = NotificationGroupManager.getInstance()
            .getNotificationGroup(NOTIFICATION_GROUP_ID)
            .createNotification(content, type)
        for (action in actions) {
            notification.addAction(action)
        }
        notification.notify(project)
    }

    fun notifyCopyResult(
        project: Project?,
        descriptor: CopyNotificationDescriptor,
        extraActions: List<NotificationAction> = emptyList()
    ) {
        val actions = mutableListOf<NotificationAction>()
        actions.addAll(extraActions)
        if (descriptor.showOpenSettings) {
            actions.add(createOpenSettingsAction(project))
        }
        if (!descriptor.omittedSummary.isNullOrEmpty()) {
            actions.add(createCopyOmittedPathsAction(project, descriptor.omittedSummary, descriptor.omittedCount))
        }
        notify(project, descriptor.message, descriptor.type, actions)
    }
}
