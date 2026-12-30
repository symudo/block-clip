package com.symudo.blockclip

import com.intellij.notification.NotificationType

internal data class CopyNotificationDescriptor(
    val type: NotificationType,
    val message: String,
    val showOpenSettings: Boolean,
    val omittedSummary: String? = null,
    val omittedCount: Int = 0
)

internal object CopyNotificationHelper {

    fun getDisplayFileName(filePath: String?): String {
        if (filePath.isNullOrEmpty()) return ""
        val segments = filePath.split('/', '\\').filter { it.isNotEmpty() }
        return segments.lastOrNull() ?: filePath
    }

    fun formatOmittedPathsSummary(
        skippedMissingPaths: List<String>,
        skippedLimitPaths: List<String>,
        messageResolver: (String, Array<out Any>) -> String = { key, args -> BlockClipBundle.message(key, *args) }
    ): String? {
        val sections = mutableListOf<String>()
        if (skippedMissingPaths.isNotEmpty()) {
            val header = messageResolver("omitted.header.missing", arrayOf(skippedMissingPaths.size))
            sections.add("$header\n${skippedMissingPaths.joinToString("\n") { "- $it" }}")
        }
        if (skippedLimitPaths.isNotEmpty()) {
            val header = messageResolver("omitted.header.limit", arrayOf(skippedLimitPaths.size))
            sections.add("$header\n${skippedLimitPaths.joinToString("\n") { "- $it" }}")
        }
        return if (sections.isNotEmpty()) sections.joinToString("\n\n") else null
    }

    fun buildSelectionTooLargeNotification(
        filePath: String,
        sizeMB: Int,
        messageResolver: (String, Array<out Any>) -> String = { key, args -> BlockClipBundle.message(key, *args) }
    ): CopyNotificationDescriptor {
        val fileName = getDisplayFileName(filePath)
        return CopyNotificationDescriptor(
            type = NotificationType.WARNING,
            message = messageResolver("notification.error.selection.too.large", arrayOf(fileName, sizeMB)),
            showOpenSettings = true
        )
    }

    fun buildFilesCopyNotification(
        result: MarkdownFormatter.ProcessResult,
        sizeMB: Int,
        contentStats: String = "",
        singleCopiedName: String = "",
        messageResolver: (String, Array<out Any>) -> String = { key, args -> BlockClipBundle.message(key, *args) }
    ): CopyNotificationDescriptor {
        val omittedSummary = formatOmittedPathsSummary(result.skippedMissingPaths, result.skippedLimitPaths, messageResolver)
        val omittedCount = result.skippedMissingPaths.size + result.skippedLimitPaths.size
        val blockingName = getDisplayFileName(result.blockingPath)
        val limitSkipped = if (result.skippedLimitCount > 0) result.skippedLimitCount else 1

        if (result.processedCount == 0) {
            if (result.stoppedEarly) {
                val message = when {
                    result.skippedMissingCount > 0 -> messageResolver(
                        "notification.error.too.large.missing.files",
                        arrayOf(result.skippedMissingCount, blockingName, sizeMB, limitSkipped)
                    )
                    limitSkipped > 1 -> messageResolver(
                        "notification.error.too.large.multiple.files",
                        arrayOf(blockingName, sizeMB, limitSkipped)
                    )
                    else -> messageResolver(
                        "notification.error.too.large.single.file",
                        arrayOf(blockingName, sizeMB)
                    )
                }
                return CopyNotificationDescriptor(
                    type = NotificationType.WARNING,
                    message = message,
                    showOpenSettings = true,
                    omittedSummary = omittedSummary,
                    omittedCount = omittedCount
                )
            }
            if (result.skippedMissingCount > 0) {
                return CopyNotificationDescriptor(
                    type = NotificationType.WARNING,
                    message = messageResolver("notification.error.all.missing.files", arrayOf(result.skippedMissingCount)),
                    showOpenSettings = false,
                    omittedSummary = omittedSummary,
                    omittedCount = omittedCount
                )
            }
            return CopyNotificationDescriptor(
                type = NotificationType.WARNING,
                message = messageResolver("notification.no.files", emptyArray()),
                showOpenSettings = false
            )
        }

        if (result.stoppedEarly && result.skippedMissingCount > 0) {
            return CopyNotificationDescriptor(
                type = NotificationType.WARNING,
                message = messageResolver(
                    "notification.copied.truncated.missing.files",
                    arrayOf(result.processedCount, contentStats, result.skippedMissingCount, limitSkipped, blockingName, sizeMB)
                ),
                showOpenSettings = true,
                omittedSummary = omittedSummary,
                omittedCount = omittedCount
            )
        }

        if (result.stoppedEarly) {
            return CopyNotificationDescriptor(
                type = NotificationType.WARNING,
                message = messageResolver(
                    "notification.copied.truncated.files.detail",
                    arrayOf(result.processedCount, contentStats, limitSkipped, blockingName, sizeMB)
                ),
                showOpenSettings = true,
                omittedSummary = omittedSummary,
                omittedCount = omittedCount
            )
        }

        if (result.skippedMissingCount > 0) {
            return CopyNotificationDescriptor(
                type = NotificationType.WARNING,
                message = messageResolver(
                    "notification.copied.missing.files",
                    arrayOf(result.processedCount, contentStats, result.skippedMissingCount)
                ),
                showOpenSettings = false,
                omittedSummary = omittedSummary,
                omittedCount = omittedCount
            )
        }

        if (result.processedCount > 1) {
            return CopyNotificationDescriptor(
                type = NotificationType.INFORMATION,
                message = messageResolver("notification.copied.multiple", arrayOf(result.processedCount, contentStats)),
                showOpenSettings = false
            )
        }

        return CopyNotificationDescriptor(
            type = NotificationType.INFORMATION,
            message = messageResolver("notification.copied.single", arrayOf(singleCopiedName, contentStats)),
            showOpenSettings = false
        )
    }

    fun buildFolderCopyNotification(
        result: MarkdownFormatter.ProcessResult,
        folderName: String,
        sizeMB: Int,
        contentStats: String = "",
        messageResolver: (String, Array<out Any>) -> String = { key, args -> BlockClipBundle.message(key, *args) }
    ): CopyNotificationDescriptor {
        val omittedSummary = formatOmittedPathsSummary(result.skippedMissingPaths, result.skippedLimitPaths, messageResolver)
        val omittedCount = result.skippedMissingPaths.size + result.skippedLimitPaths.size
        val blockingName = getDisplayFileName(result.blockingPath)
        val limitSkipped = if (result.skippedLimitCount > 0) result.skippedLimitCount else 1

        if (result.processedCount == 0) {
            if (result.stoppedEarly) {
                val message = when {
                    result.skippedMissingCount > 0 -> messageResolver(
                        "notification.error.too.large.missing.files",
                        arrayOf(result.skippedMissingCount, blockingName, sizeMB, limitSkipped)
                    )
                    limitSkipped > 1 -> messageResolver(
                        "notification.error.too.large.multiple.files",
                        arrayOf(blockingName, sizeMB, limitSkipped)
                    )
                    else -> messageResolver(
                        "notification.error.too.large.single.file",
                        arrayOf(blockingName, sizeMB)
                    )
                }
                return CopyNotificationDescriptor(
                    type = NotificationType.WARNING,
                    message = message,
                    showOpenSettings = true,
                    omittedSummary = omittedSummary,
                    omittedCount = omittedCount
                )
            }
            if (result.skippedMissingCount > 0) {
                return CopyNotificationDescriptor(
                    type = NotificationType.WARNING,
                    message = messageResolver(
                        "notification.error.all.missing.folder",
                        arrayOf(folderName, result.skippedMissingCount)
                    ),
                    showOpenSettings = false,
                    omittedSummary = omittedSummary,
                    omittedCount = omittedCount
                )
            }
            return CopyNotificationDescriptor(
                type = NotificationType.WARNING,
                message = messageResolver("notification.empty.folder", emptyArray()),
                showOpenSettings = false
            )
        }

        if (result.stoppedEarly && result.skippedMissingCount > 0) {
            return CopyNotificationDescriptor(
                type = NotificationType.WARNING,
                message = messageResolver(
                    "notification.copied.truncated.missing.folder",
                    arrayOf(folderName, result.processedCount, contentStats, result.skippedMissingCount, limitSkipped, blockingName, sizeMB)
                ),
                showOpenSettings = true,
                omittedSummary = omittedSummary,
                omittedCount = omittedCount
            )
        }

        if (result.stoppedEarly) {
            return CopyNotificationDescriptor(
                type = NotificationType.WARNING,
                message = messageResolver(
                    "notification.copied.truncated.folder.detail",
                    arrayOf(folderName, result.processedCount, contentStats, limitSkipped, blockingName, sizeMB)
                ),
                showOpenSettings = true,
                omittedSummary = omittedSummary,
                omittedCount = omittedCount
            )
        }

        if (result.skippedMissingCount > 0) {
            return CopyNotificationDescriptor(
                type = NotificationType.WARNING,
                message = messageResolver(
                    "notification.copied.missing.folder",
                    arrayOf(folderName, result.processedCount, contentStats, result.skippedMissingCount)
                ),
                showOpenSettings = false,
                omittedSummary = omittedSummary,
                omittedCount = omittedCount
            )
        }

        return CopyNotificationDescriptor(
            type = NotificationType.INFORMATION,
            message = messageResolver("notification.copied.folder", arrayOf(folderName, result.processedCount, contentStats)),
            showOpenSettings = false
        )
    }

    fun buildStackCopyNotification(
        result: MarkdownFormatter.ProcessResult,
        sizeMB: Int,
        contentStats: String = "",
        messageResolver: (String, Array<out Any>) -> String = { key, args -> BlockClipBundle.message(key, *args) }
    ): CopyNotificationDescriptor {
        val omittedSummary = formatOmittedPathsSummary(result.skippedMissingPaths, result.skippedLimitPaths, messageResolver)
        val omittedCount = result.skippedMissingPaths.size + result.skippedLimitPaths.size
        val blockingName = getDisplayFileName(result.blockingPath)
        val limitSkipped = if (result.skippedLimitCount > 0) result.skippedLimitCount else 1

        if (result.processedCount == 0) {
            if (result.stoppedEarly) {
                val message = when {
                    result.skippedMissingCount > 0 -> messageResolver(
                        "notification.stack.error.too.large.missing",
                        arrayOf(result.skippedMissingCount, blockingName, sizeMB, limitSkipped)
                    )
                    limitSkipped > 1 -> messageResolver(
                        "notification.stack.error.too.large.multiple",
                        arrayOf(blockingName, sizeMB, limitSkipped)
                    )
                    else -> messageResolver(
                        "notification.stack.error.too.large.single",
                        arrayOf(blockingName, sizeMB)
                    )
                }
                return CopyNotificationDescriptor(
                    type = NotificationType.WARNING,
                    message = message,
                    showOpenSettings = true,
                    omittedSummary = omittedSummary,
                    omittedCount = omittedCount
                )
            }
            if (result.skippedMissingCount > 0) {
                return CopyNotificationDescriptor(
                    type = NotificationType.WARNING,
                    message = messageResolver("notification.stack.no.readable.missing", arrayOf(result.skippedMissingCount)),
                    showOpenSettings = false,
                    omittedSummary = omittedSummary,
                    omittedCount = omittedCount
                )
            }
            return CopyNotificationDescriptor(
                type = NotificationType.WARNING,
                message = messageResolver("notification.stack.no.readable", emptyArray()),
                showOpenSettings = false
            )
        }

        if (result.stoppedEarly && result.skippedMissingCount > 0) {
            return CopyNotificationDescriptor(
                type = NotificationType.WARNING,
                message = messageResolver(
                    "notification.stack.copied.truncated.missing",
                    arrayOf(result.processedCount, contentStats, result.skippedMissingCount, limitSkipped, blockingName, sizeMB)
                ),
                showOpenSettings = true,
                omittedSummary = omittedSummary,
                omittedCount = omittedCount
            )
        }

        if (result.stoppedEarly) {
            return CopyNotificationDescriptor(
                type = NotificationType.WARNING,
                message = messageResolver(
                    "notification.stack.copied.truncated.detail",
                    arrayOf(result.processedCount, contentStats, limitSkipped, blockingName, sizeMB)
                ),
                showOpenSettings = true,
                omittedSummary = omittedSummary,
                omittedCount = omittedCount
            )
        }

        if (result.skippedMissingCount > 0) {
            return CopyNotificationDescriptor(
                type = NotificationType.WARNING,
                message = messageResolver(
                    "notification.stack.copied.missing",
                    arrayOf(result.processedCount, contentStats, result.skippedMissingCount)
                ),
                showOpenSettings = false,
                omittedSummary = omittedSummary,
                omittedCount = omittedCount
            )
        }

        return CopyNotificationDescriptor(
            type = NotificationType.INFORMATION,
            message = messageResolver("notification.stack.copied.all", arrayOf(result.processedCount, contentStats)),
            showOpenSettings = false
        )
    }
}
