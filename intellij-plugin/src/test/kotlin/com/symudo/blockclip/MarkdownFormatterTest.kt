package com.symudo.blockclip

import com.intellij.notification.NotificationType
import com.intellij.openapi.vfs.VirtualFile
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNotNull
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import java.io.InputStream
import java.io.OutputStream
import java.text.MessageFormat
import java.util.Locale
import java.util.Properties

class MarkdownFormatterTest {

    @Test
    fun testGetCodeFenceWithoutBackticks() {
        val content = "const a = 1;\nconsole.log(a);"
        assertEquals("```", MarkdownFormatter.getCodeFence(content))
    }

    @Test
    fun testGetCodeFenceWithThreeBackticks() {
        val content = "Here is some markdown:\n```js\nconst x = 10;\n```"
        assertEquals("````", MarkdownFormatter.getCodeFence(content))
    }

    @Test
    fun testGetCodeFenceWithFourBackticks() {
        val content = "Nested code:\n````markdown\n```js\nx = 1\n```\n````"
        assertEquals("`````", MarkdownFormatter.getCodeFence(content))
    }

    @Test
    fun testGetCodeFenceWithMixedBackticks() {
        val content = "Inline `code` and triple ```code``` and five `````fence`````."
        assertEquals("``````", MarkdownFormatter.getCodeFence(content))
    }

    @Test
    fun testExtensionlessLanguageDetection() {
        assertEquals("dockerfile", MarkdownFormatter.getLanguageByName("Dockerfile"))
        assertEquals("dockerfile", MarkdownFormatter.getLanguageByName("Dockerfile.prod"))
        assertEquals("makefile", MarkdownFormatter.getLanguageByName("Makefile"))
        assertEquals("cmake", MarkdownFormatter.getLanguageByName("CMakeLists.txt"))
        assertEquals("typescriptreact", MarkdownFormatter.getLanguageByName("App.tsx"))
        assertEquals("plaintext", MarkdownFormatter.getLanguageByName("README"))
    }

    @Test
    fun testNormalizePathKey() {
        assertEquals("d:/proj/src/app.kt", MarkdownFormatter.normalizePathKey("D:\\Proj\\Src\\App.kt", caseInsensitive = true))
        assertEquals("d:/proj/src/app.kt", MarkdownFormatter.normalizePathKey("d:/Proj/Src/App.kt", caseInsensitive = true))
        assertEquals("/proj/Src/App.kt", MarkdownFormatter.normalizePathKey("/proj/Src/App.kt", caseInsensitive = false))
    }

    @Test
    fun testIsPathUnderDirectory() {
        assertTrue(MarkdownFormatter.isPathUnderDirectory("D:\\Proj\\src\\app\\Main.kt", "d:/proj/src/app", caseInsensitive = true))
        assertTrue(MarkdownFormatter.isPathUnderDirectory("/proj/src/app/sub/A.kt", "/proj/src/app/", caseInsensitive = false))
        // 前缀相似但非子目录不得误匹配
        assertFalse(MarkdownFormatter.isPathUnderDirectory("/proj/src/app-v2/Main.kt", "/proj/src/app", caseInsensitive = false))
        assertFalse(MarkdownFormatter.isPathUnderDirectory("/proj/src/app", "/proj/src/app", caseInsensitive = false))
    }

    @Test
    fun testFormatLineRangeAndOffByOneFix() {
        assertEquals("line 1", MarkdownFormatter.formatLineRange(0, 0, 12))
        assertEquals("lines 10-15", MarkdownFormatter.formatLineRange(9, 14, 8))
        assertEquals("lines 10-15", MarkdownFormatter.formatLineRange(9, 15, 0))
        assertEquals("line 10", MarkdownFormatter.formatLineRange(9, 10, 0))
    }

    @Test
    fun testParseStartLineZeroBased() {
        assertEquals(0, MarkdownFormatter.parseStartLineZeroBased(null))
        assertEquals(0, MarkdownFormatter.parseStartLineZeroBased("line 1"))
        assertEquals(49, MarkdownFormatter.parseStartLineZeroBased("lines 50-82"))
    }

    @Test
    fun testIsSensitiveFile() {
        assertTrue(MarkdownFormatter.isSensitiveFile(".env"))
        assertTrue(MarkdownFormatter.isSensitiveFile(".env.local"))
        assertTrue(MarkdownFormatter.isSensitiveFile("config/.env.production"))
        assertTrue(MarkdownFormatter.isSensitiveFile("certs/server.pem"))
        assertTrue(MarkdownFormatter.isSensitiveFile("private.key"))
        assertTrue(MarkdownFormatter.isSensitiveFile("id_rsa"))

        assertFalse(MarkdownFormatter.isSensitiveFile(".env.example"))
        assertFalse(MarkdownFormatter.isSensitiveFile(".env.sample"))
        assertFalse(MarkdownFormatter.isSensitiveFile(".env.template"))
        assertFalse(MarkdownFormatter.isSensitiveFile(".env.dist"))
        assertFalse(MarkdownFormatter.isSensitiveFile("src/App.kt"))
    }

    @Test
    fun testTokenEstimationAndLocaleIndependentFormatting() {
        val originalLocale = Locale.getDefault()
        try {
            // 模拟德语等逗号小数点系统 Locale，确保始终输出标准小数点格式
            Locale.setDefault(Locale.GERMANY)
            assertEquals(0, MarkdownFormatter.estimateTokens(""))
            assertEquals(100, MarkdownFormatter.estimateTokens("a".repeat(400)))
            assertTrue(MarkdownFormatter.estimateTokens("你好世界测试代码") >= 5)

            assertEquals("512 B", MarkdownFormatter.formatBytes(512))
            assertEquals("2.0 KB", MarkdownFormatter.formatBytes(2048))
            assertEquals("2.00 MB", MarkdownFormatter.formatBytes(2L * 1024 * 1024))
            assertEquals("~1.5k tokens", MarkdownFormatter.formatTokenCount(1500))

            val stats = MarkdownFormatter.formatStats("console.log('hello world');")
            assertTrue(stats.contains("B, ~"))
            assertTrue(stats.endsWith("tokens"))
        } finally {
            Locale.setDefault(originalLocale)
        }
    }

    @Test
    fun testResolveMaxContentLengthNoOverflow() {
        assertEquals(50L * 1024L * 1024L, MarkdownFormatter.resolveMaxContentLength(50))
        // 验证 2048MB 不会发生 32 位 Int 溢出变成负数
        assertEquals(2048L * 1024L * 1024L, MarkdownFormatter.resolveMaxContentLength(2048))
        assertTrue(MarkdownFormatter.resolveMaxContentLength(2048) > 0L)
        assertEquals(Long.MAX_VALUE, MarkdownFormatter.resolveMaxContentLength(0))
        assertEquals(Long.MAX_VALUE, MarkdownFormatter.resolveMaxContentLength(-10))
    }

    @Test
    fun testBinaryBytesDetectionAndClipboardSanitization() {
        assertTrue(MarkdownFormatter.isBinaryBytes("SQLite format 3\u0000header".toByteArray(Charsets.UTF_8)))
        assertTrue(MarkdownFormatter.isBinaryBytes(byteArrayOf(0x41, 0x42, 0x00, 0x43)))
        assertFalse(MarkdownFormatter.isBinaryBytes("fun main() { println(\"你好世界\") }".toByteArray(Charsets.UTF_8)))

        assertEquals("abcdef", MarkdownFormatter.sanitizeForClipboard("abc\u0000def"))
        assertEquals("clean", MarkdownFormatter.sanitizeForClipboard("clean"))
    }

    @Test
    fun testUtf8ByteLengthMatchesStandardEncoding() {
        val samples = listOf(
            "",
            "hello world 123",
            "café résumé",
            "你好世界，BlockClip 测试！",
            "Emoji 🚀🎉👨‍👩‍👧‍👦 end",
            "unpaired high \uD83D and low \uDE80 surrogates"
        )
        for (sample in samples) {
            assertEquals(
                sample.toByteArray(Charsets.UTF_8).size.toLong(),
                MarkdownFormatter.utf8ByteLength(sample),
                "Mismatch for sample: $sample"
            )
        }
    }

    private class SimpleVirtualFile(
        private val fileName: String,
        private val rawContent: String = "",
        private val valid: Boolean = true,
        private val fakeLength: Long? = null
    ) : VirtualFile() {
        override fun getName(): String = fileName
        override fun getFileSystem() = throw UnsupportedOperationException()
        override fun getPath(): String = "/project/$fileName"
        override fun isWritable(): Boolean = false
        override fun isDirectory(): Boolean = false
        override fun isValid(): Boolean = valid
        override fun getParent(): VirtualFile? = null
        override fun getChildren(): Array<VirtualFile> = emptyArray()
        override fun getOutputStream(requestor: Any?, newModificationStamp: Long, newTimeStamp: Long): OutputStream =
            throw UnsupportedOperationException()
        override fun contentsToByteArray(): ByteArray = rawContent.toByteArray(Charsets.UTF_8)
        override fun getTimeStamp(): Long = 0
        override fun getLength(): Long = fakeLength ?: rawContent.length.toLong()
        override fun refresh(asynchronous: Boolean, recursive: Boolean, postRunnable: Runnable?) {}
        override fun getInputStream(): InputStream = throw UnsupportedOperationException()
        override fun getExtension(): String = fileName.substringAfterLast('.', "")
    }

    private fun loadBundleProperties(resourcePath: String): Properties {
        val stream = javaClass.classLoader.getResourceAsStream(resourcePath)
        assertNotNull(stream, "Missing resource bundle: $resourcePath")
        return Properties().apply {
            stream!!.reader(Charsets.UTF_8).use { load(it) }
        }
    }

    private fun makeMessageResolver(props: Properties, bundleName: String): (String, Array<out Any>) -> String {
        return { key, args ->
            val pattern = props.getProperty(key)
            assertNotNull(pattern, "Missing key '$key' in $bundleName")
            MessageFormat.format(pattern!!, *args)
        }
    }

    @Test
    fun testProcessFilesRecordsMissingAndSizeLimitOmissionMetadata() {
        val okFile = SimpleVirtualFile("a.kt", "fun a() = 1")
        val missingFile = SimpleVirtualFile("missing.kt", valid = false)
        val hugeFile = SimpleVirtualFile("huge.sql", fakeLength = 60L * 1024 * 1024)
        val tailFile = SimpleVirtualFile("tail.kt", "fun tail() = 2")

        val partial = MarkdownFormatter.processFiles(listOf(okFile, missingFile, hugeFile, tailFile), null, maxLength = 500L)
        assertEquals(1, partial.processedCount)
        assertEquals(1, partial.skippedMissingCount)
        assertEquals(listOf("missing.kt"), partial.skippedMissingPaths)
        assertTrue(partial.stoppedEarly)
        assertEquals(2, partial.skippedLimitCount)
        assertEquals("huge.sql", partial.blockingPath)
        assertEquals(listOf("huge.sql", "tail.kt"), partial.skippedLimitPaths)

        val zeroCopied = MarkdownFormatter.processFiles(listOf(hugeFile, tailFile), null, maxLength = 100L)
        assertEquals(0, zeroCopied.processedCount)
        assertTrue(zeroCopied.stoppedEarly)
        assertEquals(2, zeroCopied.skippedLimitCount)
        assertEquals("huge.sql", zeroCopied.blockingPath)
        assertEquals(listOf("huge.sql", "tail.kt"), zeroCopied.skippedLimitPaths)
    }

    @Test
    fun testResourceBundlesHaveMatchingKeysAndPlaceholders() {
        val enProps = loadBundleProperties("messages/BlockClipBundle.properties")
        val zhProps = loadBundleProperties("messages/BlockClipBundle_zh_CN.properties")

        assertEquals(enProps.stringPropertyNames(), zhProps.stringPropertyNames())

        val placeholderRegex = Regex("\\{\\d+\\}")
        for (key in enProps.stringPropertyNames()) {
            val enPlaceholders = placeholderRegex.findAll(enProps.getProperty(key)).map { it.value }.toSet()
            val zhPlaceholders = placeholderRegex.findAll(zhProps.getProperty(key)).map { it.value }.toSet()
            assertEquals(enPlaceholders, zhPlaceholders, "Placeholder mismatch for key: $key")
        }
    }

    @Test
    fun testCopyNotificationHelperInEnglishAndChinese() {
        val enProps = loadBundleProperties("messages/BlockClipBundle.properties")
        val zhProps = loadBundleProperties("messages/BlockClipBundle_zh_CN.properties")
        val resolvers = listOf(
            "en" to makeMessageResolver(enProps, "BlockClipBundle.properties"),
            "zh" to makeMessageResolver(zhProps, "BlockClipBundle_zh_CN.properties")
        )

        val cleanResult = MarkdownFormatter.ProcessResult(
            content = "ok",
            processedCount = 2,
            stoppedEarly = false,
            skippedMissingCount = 0
        )
        val missingOnly = MarkdownFormatter.ProcessResult(
            content = "ok",
            processedCount = 2,
            stoppedEarly = false,
            skippedMissingCount = 1,
            skippedMissingPaths = listOf("src/deleted.kt")
        )
        val partialLimit = MarkdownFormatter.ProcessResult(
            content = "ok",
            processedCount = 3,
            stoppedEarly = true,
            skippedMissingCount = 1,
            skippedMissingPaths = listOf("src/gone.kt"),
            skippedLimitCount = 2,
            skippedLimitPaths = listOf("data/dump.sql", "data/next.kt"),
            blockingPath = "data/dump.sql"
        )
        val zeroLimit = MarkdownFormatter.ProcessResult(
            content = "",
            processedCount = 0,
            stoppedEarly = true,
            skippedLimitCount = 1,
            skippedLimitPaths = listOf("data/giant.sql"),
            blockingPath = "data/giant.sql"
        )

        for ((lang, resolver) in resolvers) {
            // Clean copy stays INFORMATION with no recovery actions
            val cleanStack = CopyNotificationHelper.buildStackCopyNotification(cleanResult, 50, "2.0 KB", resolver)
            assertEquals(NotificationType.INFORMATION, cleanStack.type, "cleanStack $lang")
            assertFalse(cleanStack.showOpenSettings)
            assertNull(cleanStack.omittedSummary)

            // Missing files elevate to WARNING and never claim Copied all
            val missingStack = CopyNotificationHelper.buildStackCopyNotification(missingOnly, 50, "2.0 KB", resolver)
            assertEquals(NotificationType.WARNING, missingStack.type, "missingStack $lang")
            assertFalse(missingStack.message.contains("Copied all"))
            assertFalse(missingStack.message.contains("全部"))
            assertTrue(missingStack.message.contains("1"))
            assertFalse(missingStack.showOpenSettings)
            assertTrue(missingStack.omittedSummary?.contains("src/deleted.kt") == true)

            // Partial limit + missing includes blocking filename, counts, Open Settings, and omitted summary
            val partialFolder = CopyNotificationHelper.buildFolderCopyNotification(partialLimit, "repo", 50, "49 MB", resolver)
            assertEquals(NotificationType.WARNING, partialFolder.type, "partialFolder $lang")
            assertTrue(partialFolder.showOpenSettings)
            assertTrue(partialFolder.message.contains("'dump.sql'"), "Expected quotes around blocking file in $lang: ${partialFolder.message}")
            assertTrue(partialFolder.message.contains("50MB"))
            assertEquals(3, partialFolder.omittedCount)
            assertTrue(partialFolder.omittedSummary?.contains("src/gone.kt") == true)
            assertTrue(partialFolder.omittedSummary?.contains("data/dump.sql") == true)

            // Zero copied due to size limit
            val zeroFiles = CopyNotificationHelper.buildFilesCopyNotification(zeroLimit, 25, messageResolver = resolver)
            assertEquals(NotificationType.WARNING, zeroFiles.type, "zeroFiles $lang")
            assertTrue(zeroFiles.showOpenSettings)
            assertTrue(zeroFiles.message.contains("'giant.sql'"))
            assertTrue(zeroFiles.message.contains("25MB"))

            // Selection too large
            val selectionWarn = CopyNotificationHelper.buildSelectionTooLargeNotification("src/App.kt", 10, resolver)
            assertEquals(NotificationType.WARNING, selectionWarn.type, "selectionWarn $lang")
            assertTrue(selectionWarn.showOpenSettings)
            assertTrue(selectionWarn.message.contains("'App.kt'"))
            assertTrue(selectionWarn.message.contains("10MB"))
        }
    }
}
