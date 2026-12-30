package com.symudo.blockclip

import com.intellij.notification.NotificationAction
import com.intellij.notification.NotificationGroupManager
import com.intellij.notification.NotificationType
import com.intellij.openapi.options.ShowSettingsUtil
import com.intellij.openapi.project.Project

object CopyNotificationHelper {

    const val NOTIFICATION_GROUP_ID = "BlockClip Notification"

    data class NotificationPlan(
        val type: NotificationType,
        val message: String,
        val showOpenSettings: Boolean = false,
        val showClearStack: Boolean = false
    )

    private fun extractBasename(path: String?): String {
        val trimmed = path?.trim().orEmpty()
        if (trimmed.isEmpty()) return ""
        return trimmed.split('/', '\\').lastOrNull { it.isNotEmpty() } ?: trimmed
    }

    fun buildSelectionCopyNotification(
        exceededSizeLimit: Boolean,
        fileName: String,
        lineRange: String = "",
        stats: String = "",
        maxSizeMB: Int,
        msg: (String, Array<out Any>) -> String = { key, args -> BlockClipBundle.message(key, *args) }
    ): NotificationPlan {
        val displayName = extractBasename(fileName)
        if (exceededSizeLimit) {
            val message = if (displayName.isNotEmpty()) {
                msg("notification.selection.too.large.file", arrayOf(displayName, maxSizeMB))
            } else {
                msg("notification.error.too.large", arrayOf(maxSizeMB))
            }
            return NotificationPlan(
                type = NotificationType.WARNING,
                message = message,
                showOpenSettings = true
            )
        }

        return NotificationPlan(
            type = NotificationType.INFORMATION,
            message = msg("notification.copied.snippet", arrayOf(displayName, lineRange, stats))
        )
    }

    fun buildFilesCopyNotification(
        result: MarkdownFormatter.ProcessResult,
        maxSizeMB: Int,
        fallbackFirstFileName: String? = null,
        stats: String = "",
        msg: (String, Array<out Any>) -> String = { key, args -> BlockClipBundle.message(key, *args) }
    ): NotificationPlan {
        val offender = extractBasename(result.stoppedAtPath)
        val sizeSkipped = maxOf(1, result.skippedBySizeCount)

        if (result.processedCount == 0) {
            if (result.stoppedEarly) {
                val message = when {
                    offender.isNotEmpty() && result.skippedMissingCount > 0 ->
                        msg(
                            "notification.error.too.large.file.missing",
                            arrayOf(offender, maxSizeMB, sizeSkipped, result.skippedMissingCount)
                        )
                    offender.isNotEmpty() && sizeSkipped > 1 ->
                        msg("notification.error.too.large.file.skipped", arrayOf(offender, maxSizeMB, sizeSkipped))
                    offender.isNotEmpty() ->
                        msg("notification.error.too.large.file", arrayOf(offender, maxSizeMB))
                    else ->
                        msg("notification.error.too.large", arrayOf(maxSizeMB))
                }
                return NotificationPlan(
                    type = NotificationType.WARNING,
                    message = message,
                    showOpenSettings = true
                )
            }

            if (result.skippedMissingCount > 0) {
                return NotificationPlan(
                    type = NotificationType.WARNING,
                    message = msg("notification.files.all.missing", arrayOf(result.skippedMissingCount))
                )
            }

            return NotificationPlan(
                type = NotificationType.WARNING,
                message = msg("notification.no.files", emptyArray())
            )
        }

        if (result.stoppedEarly) {
            val message = when {
                offender.isNotEmpty() && result.skippedMissingCount > 0 ->
                    msg(
                        "notification.copied.truncated.files.detail.missing",
                        arrayOf(result.processedCount, stats, offender, sizeSkipped, result.skippedMissingCount)
                    )
                offender.isNotEmpty() ->
                    msg(
                        "notification.copied.truncated.files.detail",
                        arrayOf(result.processedCount, stats, offender, sizeSkipped)
                    )
                else ->
                    msg("notification.copied.truncated.files", arrayOf(result.processedCount, stats))
            }
            return NotificationPlan(
                type = NotificationType.WARNING,
                message = message,
                showOpenSettings = true
            )
        }

        if (result.skippedMissingCount > 0) {
            return NotificationPlan(
                type = NotificationType.WARNING,
                message = msg(
                    "notification.copied.files.missing",
                    arrayOf(result.processedCount, stats, result.skippedMissingCount)
                )
            )
        }

        if (result.processedCount > 1) {
            return NotificationPlan(
                type = NotificationType.INFORMATION,
                message = msg("notification.copied.multiple", arrayOf(result.processedCount, stats))
            )
        }

        val displayName = extractBasename(result.firstProcessedFileName ?: fallbackFirstFileName)
        return NotificationPlan(
            type = NotificationType.INFORMATION,
            message = msg("notification.copied.single", arrayOf(displayName, stats))
        )
    }

    fun buildFolderCopyNotification(
        folderName: String,
        result: MarkdownFormatter.ProcessResult,
        maxSizeMB: Int,
        stats: String = "",
        msg: (String, Array<out Any>) -> String = { key, args -> BlockClipBundle.message(key, *args) }
    ): NotificationPlan {
        val offender = extractBasename(result.stoppedAtPath)
        val sizeSkipped = maxOf(1, result.skippedBySizeCount)

        if (result.processedCount == 0) {
            if (result.stoppedEarly) {
                val message = when {
                    offender.isNotEmpty() && result.skippedMissingCount > 0 ->
                        msg(
                            "notification.error.too.large.file.missing",
                            arrayOf(offender, maxSizeMB, sizeSkipped, result.skippedMissingCount)
                        )
                    offender.isNotEmpty() && sizeSkipped > 1 ->
                        msg("notification.error.too.large.file.skipped", arrayOf(offender, maxSizeMB, sizeSkipped))
                    offender.isNotEmpty() ->
                        msg("notification.error.too.large.file", arrayOf(offender, maxSizeMB))
                    else ->
                        msg("notification.error.too.large", arrayOf(maxSizeMB))
                }
                return NotificationPlan(
                    type = NotificationType.WARNING,
                    message = message,
                    showOpenSettings = true
                )
            }

            if (result.skippedMissingCount > 0) {
                return NotificationPlan(
                    type = NotificationType.WARNING,
                    message = msg("notification.files.all.missing", arrayOf(result.skippedMissingCount))
                )
            }

            return NotificationPlan(
                type = NotificationType.WARNING,
                message = msg("notification.empty.folder", emptyArray())
            )
        }

        if (result.stoppedEarly) {
            val message = when {
                offender.isNotEmpty() && result.skippedMissingCount > 0 ->
                    msg(
                        "notification.copied.truncated.folder.detail.missing",
                        arrayOf(folderName, result.processedCount, stats, offender, sizeSkipped, result.skippedMissingCount)
                    )
                offender.isNotEmpty() ->
                    msg(
                        "notification.copied.truncated.folder.detail",
                        arrayOf(folderName, result.processedCount, stats, offender, sizeSkipped)
                    )
                else ->
                    msg("notification.copied.truncated.folder", arrayOf(folderName, result.processedCount, stats))
            }
            return NotificationPlan(
                type = NotificationType.WARNING,
                message = message,
                showOpenSettings = true
            )
        }

        if (result.skippedMissingCount > 0) {
            return NotificationPlan(
                type = NotificationType.WARNING,
                message = msg(
                    "notification.copied.folder.missing",
                    arrayOf(folderName, result.processedCount, stats, result.skippedMissingCount)
                )
            )
        }

        return NotificationPlan(
            type = NotificationType.INFORMATION,
            message = msg("notification.copied.folder", arrayOf(folderName, result.processedCount, stats))
        )
    }

    fun buildStackCopyNotification(
        result: MarkdownFormatter.ProcessResult,
        maxSizeMB: Int,
        stats: String = "",
        msg: (String, Array<out Any>) -> String = { key, args -> BlockClipBundle.message(key, *args) }
    ): NotificationPlan {
        val offender = extractBasename(result.stoppedAtPath)
        val sizeSkipped = maxOf(1, result.skippedBySizeCount)

        if (result.processedCount == 0) {
            if (result.stoppedEarly) {
                val message = when {
                    offender.isNotEmpty() && result.skippedMissingCount > 0 ->
                        msg(
                            "notification.stack.too.large.file.missing",
                            arrayOf(offender, maxSizeMB, sizeSkipped, result.skippedMissingCount)
                        )
                    offender.isNotEmpty() && sizeSkipped > 1 ->
                        msg("notification.stack.too.large.file.skipped", arrayOf(offender, maxSizeMB, sizeSkipped))
                    offender.isNotEmpty() ->
                        msg("notification.stack.too.large.file", arrayOf(offender, maxSizeMB))
                    else ->
                        msg("notification.error.too.large", arrayOf(maxSizeMB))
                }
                return NotificationPlan(
                    type = NotificationType.WARNING,
                    message = message,
                    showOpenSettings = true
                )
            }

            if (result.skippedMissingCount > 0) {
                return NotificationPlan(
                    type = NotificationType.WARNING,
                    message = msg("notification.stack.no.readable.missing", arrayOf(result.skippedMissingCount))
                )
            }

            return NotificationPlan(
                type = NotificationType.WARNING,
                message = msg("notification.stack.no.readable", emptyArray())
            )
        }

        if (result.stoppedEarly) {
            val message = when {
                offender.isNotEmpty() && result.skippedMissingCount > 0 ->
                    msg(
                        "notification.stack.copied.truncated.detail.missing",
                        arrayOf(result.processedCount, stats, offender, sizeSkipped, result.skippedMissingCount)
                    )
                offender.isNotEmpty() ->
                    msg(
                        "notification.stack.copied.truncated.detail",
                        arrayOf(result.processedCount, stats, offender, sizeSkipped)
                    )
                else ->
                    msg("notification.stack.copied.truncated", arrayOf(result.processedCount, stats))
            }
            return NotificationPlan(
                type = NotificationType.WARNING,
                message = message,
                showOpenSettings = true,
                showClearStack = true
            )
        }

        if (result.skippedMissingCount > 0) {
            return NotificationPlan(
                type = NotificationType.WARNING,
                message = msg(
                    "notification.stack.copied.missing",
                    arrayOf(result.processedCount, stats, result.skippedMissingCount)
                ),
                showClearStack = true
            )
        }

        return NotificationPlan(
            type = NotificationType.INFORMATION,
            message = msg("notification.stack.copied.all", arrayOf(result.processedCount, stats)),
            showClearStack = true
        )
    }

    fun notify(project: Project?, content: String, type: NotificationType) {
        if (project != null && project.isDisposed) return
        NotificationGroupManager.getInstance()
            .getNotificationGroup(NOTIFICATION_GROUP_ID)
            .createNotification(content, type)
            .notify(project)
    }

    fun notify(
        project: Project?,
        plan: NotificationPlan,
        onClearStack: (() -> Unit)? = null
    ) {
        if (project != null && project.isDisposed) return
        val notification = NotificationGroupManager.getInstance()
            .getNotificationGroup(NOTIFICATION_GROUP_ID)
            .createNotification(plan.message, plan.type)

        if (plan.showClearStack && onClearStack != null) {
            notification.addAction(
                NotificationAction.createSimpleExpiring(BlockClipBundle.message("action.ClearStack.short.text")) {
                    if (project != null && project.isDisposed) return@createSimpleExpiring
                    onClearStack()
                }
            )
        }

        if (plan.showOpenSettings) {
            notification.addAction(
                NotificationAction.createSimpleExpiring(BlockClipBundle.message("action.OpenSettings.text")) {
                    if (project != null && project.isDisposed) return@createSimpleExpiring
                    ShowSettingsUtil.getInstance().showSettingsDialog(project, BlockClipConfigurable::class.java)
                }
            )
        }

        notification.notify(project)
    }
}
