package com.symudo.blockclip

import com.intellij.notification.NotificationType
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNotNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import java.io.InputStreamReader
import java.nio.charset.StandardCharsets
import java.text.MessageFormat
import java.util.Properties

class CopyNotificationHelperTest {

    private fun loadBundle(resourcePath: String): (String, Array<out Any>) -> String {
        val stream = requireNotNull(javaClass.classLoader.getResourceAsStream(resourcePath)) {
            "Missing resource bundle: $resourcePath"
        }
        val props = Properties()
        InputStreamReader(stream, StandardCharsets.UTF_8).use { reader ->
            props.load(reader)
        }
        return { key, args ->
            val pattern = props.getProperty(key)
            assertNotNull(pattern, "Missing key '$key' in $resourcePath")
            MessageFormat.format(pattern!!, *args)
        }
    }

    private val enMsg = loadBundle("messages/BlockClipBundle.properties")
    private val zhMsg = loadBundle("messages/BlockClipBundle_zh_CN.properties")

    @Test
    fun testOpenSettingsActionLabelLocalizedInBothBundles() {
        assertEquals("Open Settings", enMsg("action.OpenSettings.text", emptyArray()))
        assertEquals("打开设置", zhMsg("action.OpenSettings.text", emptyArray()))
    }

    @Test
    fun testSelectionCopyNotifications() {
        val okEn = CopyNotificationHelper.buildSelectionCopyNotification(
            exceededSizeLimit = false,
            fileName = "App.kt",
            lineRange = "lines 1-10",
            stats = "120 B, ~30 tokens",
            maxSizeMB = 50,
            msg = enMsg
        )
        assertEquals(NotificationType.INFORMATION, okEn.type)
        assertFalse(okEn.showOpenSettings)
        assertFalse(okEn.showClearStack)
        assertEquals("Snippet copied: App.kt (lines 1-10) [120 B, ~30 tokens]", okEn.message)

        val warnEn = CopyNotificationHelper.buildSelectionCopyNotification(
            exceededSizeLimit = true,
            fileName = "/repo/src/Huge.kt",
            maxSizeMB = 50,
            msg = enMsg
        )
        assertEquals(NotificationType.WARNING, warnEn.type)
        assertTrue(warnEn.showOpenSettings)
        assertEquals("Selected content in 'Huge.kt' exceeds the 50MB size limit.", warnEn.message)

        val warnZh = CopyNotificationHelper.buildSelectionCopyNotification(
            exceededSizeLimit = true,
            fileName = "/repo/src/Huge.kt",
            maxSizeMB = 50,
            msg = zhMsg
        )
        assertEquals(NotificationType.WARNING, warnZh.type)
        assertTrue(warnZh.showOpenSettings)
        assertEquals("'Huge.kt' 中选中的代码内容超出 50MB 大小限制。", warnZh.message)
    }

    @Test
    fun testFilesCopyNotificationsAllStates() {
        // Missing-only -> warning with exact missing count
        val missingOnly = CopyNotificationHelper.buildFilesCopyNotification(
            result = MarkdownFormatter.ProcessResult(
                content = "ok",
                processedCount = 2,
                stoppedEarly = false,
                skippedMissingCount = 3
            ),
            maxSizeMB = 50,
            stats = "2 KB, ~500 tokens",
            msg = enMsg
        )
        assertEquals(NotificationType.WARNING, missingOnly.type)
        assertFalse(missingOnly.showOpenSettings)
        assertEquals("Copied 2 file(s) [2 KB, ~500 tokens]. 3 missing file(s) skipped.", missingOnly.message)

        val missingOnlyZh = CopyNotificationHelper.buildFilesCopyNotification(
            result = MarkdownFormatter.ProcessResult(
                content = "ok",
                processedCount = 2,
                stoppedEarly = false,
                skippedMissingCount = 3
            ),
            maxSizeMB = 50,
            stats = "2 KB, ~500 tokens",
            msg = zhMsg
        )
        assertEquals("已复制 2 个文件 [2 KB, ~500 tokens]。已跳过 3 个缺失文件。", missingOnlyZh.message)

        // Size-limit-only -> warning with offending basename, omitted count, and Open Settings
        val sizeOnly = CopyNotificationHelper.buildFilesCopyNotification(
            result = MarkdownFormatter.ProcessResult(
                content = "ok",
                processedCount = 4,
                stoppedEarly = true,
                skippedMissingCount = 0,
                skippedBySizeCount = 2,
                stoppedAtPath = "nested/bundle.js"
            ),
            maxSizeMB = 50,
            stats = "48 MB, ~12M tokens",
            msg = enMsg
        )
        assertEquals(NotificationType.WARNING, sizeOnly.type)
        assertTrue(sizeOnly.showOpenSettings)
        assertEquals(
            "Copied 4 file(s) [48 MB, ~12M tokens]. Stopped at 'bundle.js' (2 skipped due to size).",
            sizeOnly.message
        )

        // Combined missing + size-limit
        val combinedZh = CopyNotificationHelper.buildFilesCopyNotification(
            result = MarkdownFormatter.ProcessResult(
                content = "ok",
                processedCount = 3,
                stoppedEarly = true,
                skippedMissingCount = 1,
                skippedBySizeCount = 5,
                stoppedAtPath = "db/big.sql"
            ),
            maxSizeMB = 10,
            stats = "9 MB, ~2M tokens",
            msg = zhMsg
        )
        assertEquals(NotificationType.WARNING, combinedZh.type)
        assertTrue(combinedZh.showOpenSettings)
        assertEquals(
            "已复制 3 个文件 [9 MB, ~2M tokens]。在 'big.sql' 处因大小限制停止（5 项因大小跳过，1 项缺失）。",
            combinedZh.message
        )

        // Zero-copied: all missing
        val zeroMissingEn = CopyNotificationHelper.buildFilesCopyNotification(
            result = MarkdownFormatter.ProcessResult(
                content = "",
                processedCount = 0,
                stoppedEarly = false,
                skippedMissingCount = 2
            ),
            maxSizeMB = 50,
            msg = enMsg
        )
        assertEquals(NotificationType.WARNING, zeroMissingEn.type)
        assertFalse(zeroMissingEn.showOpenSettings)
        assertEquals("No files copied. All 2 target file(s) were missing or unreadable.", zeroMissingEn.message)

        // Zero-copied: size limit with missing
        val zeroSizeEn = CopyNotificationHelper.buildFilesCopyNotification(
            result = MarkdownFormatter.ProcessResult(
                content = "",
                processedCount = 0,
                stoppedEarly = true,
                skippedMissingCount = 1,
                skippedBySizeCount = 3,
                stoppedAtPath = "dump.sql"
            ),
            maxSizeMB = 50,
            msg = enMsg
        )
        assertEquals(NotificationType.WARNING, zeroSizeEn.type)
        assertTrue(zeroSizeEn.showOpenSettings)
        assertEquals(
            "No files copied. 'dump.sql' exceeds the 50MB limit (3 skipped due to size, 1 missing).",
            zeroSizeEn.message
        )
    }

    @Test
    fun testFolderCopyNotificationsAllStates() {
        val missingEn = CopyNotificationHelper.buildFolderCopyNotification(
            folderName = "src",
            result = MarkdownFormatter.ProcessResult(
                content = "ok",
                processedCount = 5,
                stoppedEarly = false,
                skippedMissingCount = 2
            ),
            maxSizeMB = 50,
            stats = "4 KB, ~1k tokens",
            msg = enMsg
        )
        assertEquals(NotificationType.WARNING, missingEn.type)
        assertFalse(missingEn.showOpenSettings)
        assertEquals("Copied 5 item(s) from folder 'src' [4 KB, ~1k tokens]. 2 missing file(s) skipped.", missingEn.message)

        val combinedZh = CopyNotificationHelper.buildFolderCopyNotification(
            folderName = "src",
            result = MarkdownFormatter.ProcessResult(
                content = "ok",
                processedCount = 5,
                stoppedEarly = true,
                skippedMissingCount = 1,
                skippedBySizeCount = 4,
                stoppedAtPath = "large.json"
            ),
            maxSizeMB = 50,
            stats = "49 MB, ~12M tokens",
            msg = zhMsg
        )
        assertEquals(NotificationType.WARNING, combinedZh.type)
        assertTrue(combinedZh.showOpenSettings)
        assertEquals(
            "已复制 src 文件夹中 5 个项目 [49 MB, ~12M tokens]。在 'large.json' 处因大小限制停止（4 项因大小跳过，1 项缺失）。",
            combinedZh.message
        )

        val zeroMissingZh = CopyNotificationHelper.buildFolderCopyNotification(
            folderName = "src",
            result = MarkdownFormatter.ProcessResult(
                content = "",
                processedCount = 0,
                stoppedEarly = false,
                skippedMissingCount = 3
            ),
            maxSizeMB = 50,
            msg = zhMsg
        )
        assertEquals(NotificationType.WARNING, zeroMissingZh.type)
        assertEquals("未能复制任何文件。全部 3 个目标文件缺失或无法读取。", zeroMissingZh.message)
    }

    @Test
    fun testStackCopyNotificationsNeverReportCopiedAllWhenOmitted() {
        // Full copy
        val fullEn = CopyNotificationHelper.buildStackCopyNotification(
            result = MarkdownFormatter.ProcessResult(
                content = "ok",
                processedCount = 3,
                stoppedEarly = false,
                skippedMissingCount = 0
            ),
            maxSizeMB = 50,
            stats = "3 KB, ~750 tokens",
            msg = enMsg
        )
        assertEquals(NotificationType.INFORMATION, fullEn.type)
        assertTrue(fullEn.showClearStack)
        assertFalse(fullEn.showOpenSettings)
        assertEquals("Copied all 3 item(s) from clip stack [3 KB, ~750 tokens]!", fullEn.message)

        // Missing-only: warning, never "Copied all", preserves Clear Stack
        val missingEn = CopyNotificationHelper.buildStackCopyNotification(
            result = MarkdownFormatter.ProcessResult(
                content = "ok",
                processedCount = 2,
                stoppedEarly = false,
                skippedMissingCount = 1
            ),
            maxSizeMB = 50,
            stats = "2 KB, ~500 tokens",
            msg = enMsg
        )
        assertEquals(NotificationType.WARNING, missingEn.type)
        assertTrue(missingEn.showClearStack)
        assertFalse(missingEn.showOpenSettings)
        assertFalse(missingEn.message.contains("Copied all"))
        assertEquals("Copied 2 item(s) from clip stack [2 KB, ~500 tokens]. 1 missing item(s) skipped.", missingEn.message)

        val missingZh = CopyNotificationHelper.buildStackCopyNotification(
            result = MarkdownFormatter.ProcessResult(
                content = "ok",
                processedCount = 2,
                stoppedEarly = false,
                skippedMissingCount = 1
            ),
            maxSizeMB = 50,
            stats = "2 KB, ~500 tokens",
            msg = zhMsg
        )
        assertFalse(missingZh.message.contains("全部"))
        assertEquals("已复制暂存栈中 2 项内容 [2 KB, ~500 tokens]。已跳过 1 个缺失项。", missingZh.message)

        // Combined missing + size-limit: preserves Clear Stack AND adds Open Settings
        val combinedEn = CopyNotificationHelper.buildStackCopyNotification(
            result = MarkdownFormatter.ProcessResult(
                content = "ok",
                processedCount = 2,
                stoppedEarly = true,
                skippedMissingCount = 1,
                skippedBySizeCount = 3,
                stoppedAtPath = "seed.sql"
            ),
            maxSizeMB = 50,
            stats = "45 MB, ~11M tokens",
            msg = enMsg
        )
        assertEquals(NotificationType.WARNING, combinedEn.type)
        assertTrue(combinedEn.showClearStack)
        assertTrue(combinedEn.showOpenSettings)
        assertEquals(
            "Copied 2 item(s) from clip stack [45 MB, ~11M tokens]. Stopped at 'seed.sql' (3 skipped due to size, 1 missing).",
            combinedEn.message
        )

        // Zero-copied: all missing
        val zeroMissingEn = CopyNotificationHelper.buildStackCopyNotification(
            result = MarkdownFormatter.ProcessResult(
                content = "",
                processedCount = 0,
                stoppedEarly = false,
                skippedMissingCount = 2
            ),
            maxSizeMB = 50,
            msg = enMsg
        )
        assertEquals(NotificationType.WARNING, zeroMissingEn.type)
        assertFalse(zeroMissingEn.showOpenSettings)
        assertEquals("No readable files remain in the clip stack (2 missing).", zeroMissingEn.message)

        val zeroMissingZh = CopyNotificationHelper.buildStackCopyNotification(
            result = MarkdownFormatter.ProcessResult(
                content = "",
                processedCount = 0,
                stoppedEarly = false,
                skippedMissingCount = 2
            ),
            maxSizeMB = 50,
            msg = zhMsg
        )
        assertEquals("暂存栈中没有可读的有效文件（2 项缺失）。", zeroMissingZh.message)

        // Zero-copied: size limit
        val zeroSizeZh = CopyNotificationHelper.buildStackCopyNotification(
            result = MarkdownFormatter.ProcessResult(
                content = "",
                processedCount = 0,
                stoppedEarly = true,
                skippedMissingCount = 1,
                skippedBySizeCount = 2,
                stoppedAtPath = "huge.txt"
            ),
            maxSizeMB = 50,
            msg = zhMsg
        )
        assertEquals(NotificationType.WARNING, zeroSizeZh.type)
        assertTrue(zeroSizeZh.showOpenSettings)
        assertEquals("未能复制暂存栈内容。'huge.txt' 超出 50MB 限制（2 项因大小跳过，1 项缺失）。", zeroSizeZh.message)
    }
}
