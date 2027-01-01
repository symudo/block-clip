package com.symudo.blockclip

import com.intellij.openapi.vfs.VirtualFile
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import java.io.ByteArrayInputStream
import java.io.InputStream
import java.io.OutputStream
import java.util.Locale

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
    fun testEstimateTokensFromBytesBoundariesAndClamping() {
        assertEquals(0, MarkdownFormatter.estimateTokensFromBytes(0L))
        assertEquals(0, MarkdownFormatter.estimateTokensFromBytes(-100L))
        assertEquals(1, MarkdownFormatter.estimateTokensFromBytes(1L))
        assertEquals(1, MarkdownFormatter.estimateTokensFromBytes(4L))
        assertEquals(2, MarkdownFormatter.estimateTokensFromBytes(5L))
        assertEquals(100, MarkdownFormatter.estimateTokensFromBytes(400L))
        assertEquals(1001, MarkdownFormatter.estimateTokensFromBytes(4001L))
        assertEquals(Int.MAX_VALUE, MarkdownFormatter.estimateTokensFromBytes(4L * Int.MAX_VALUE + 1L))
        assertEquals(Int.MAX_VALUE, MarkdownFormatter.estimateTokensFromBytes(Long.MAX_VALUE))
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

    private class Utf8MockVirtualFile(
        private val fileName: String,
        private val content: String,
        private val failOnRead: Boolean = false
    ) : VirtualFile() {
        var readCount: Int = 0
            private set
        var headerStreamCount: Int = 0
            private set
        private val utf8Bytes: ByteArray = content.toByteArray(Charsets.UTF_8)

        override fun getName(): String = fileName
        override fun getFileSystem() = throw UnsupportedOperationException()
        override fun getPath(): String = "/project/$fileName"
        override fun isWritable(): Boolean = false
        override fun isDirectory(): Boolean = false
        override fun isValid(): Boolean = true
        override fun getParent(): VirtualFile? = null
        override fun getChildren(): Array<VirtualFile> = emptyArray()
        override fun getOutputStream(requestor: Any?, newModificationStamp: Long, newTimeStamp: Long): OutputStream =
            throw UnsupportedOperationException()

        override fun contentsToByteArray(): ByteArray {
            if (failOnRead) {
                throw AssertionError("Should not read oversized file bytes into memory")
            }
            readCount++
            return utf8Bytes
        }

        override fun getTimeStamp(): Long = 0
        override fun getLength(): Long = utf8Bytes.size.toLong()
        override fun refresh(asynchronous: Boolean, recursive: Boolean, postRunnable: Runnable?) {}
        override fun getInputStream(): InputStream {
            headerStreamCount++
            return ByteArrayInputStream(utf8Bytes)
        }

        override fun getExtension(): String = fileName.substringAfterLast('.', "")
    }

    @Test
    fun testOpenAndClosedMultiByteFilesShareExactUtf8ByteBoundary() {
        // 6 CJK chars (18 UTF-8 bytes) + 2 emojis (8 UTF-8 bytes) + 6 ASCII bytes = 32 UTF-8 bytes, 16 UTF-16 code units
        val content = "你好世界测试🚀🎉abcdef"
        val utf8Bytes = MarkdownFormatter.utf8ByteLength(content)
        assertEquals(32L, utf8Bytes)
        assertEquals(16, content.length)

        val closedFile = Utf8MockVirtualFile("cjk.kt", content)
        val openResultExact = MarkdownFormatter.readFileContentSafely(closedFile, utf8Bytes) { content }
        val closedResultExact = MarkdownFormatter.readFileContentSafely(closedFile, utf8Bytes) { null }
        assertEquals(MarkdownFormatter.FileReadResult.Ok(content), openResultExact)
        assertEquals(MarkdownFormatter.FileReadResult.Ok(content), closedResultExact)
        assertEquals(1, closedFile.readCount)
        assertEquals(0, closedFile.headerStreamCount)

        // One byte below UTF-8 length (still well above UTF-16 length 16): both return TooLarge and closed skips full read
        val oversizedClosed = Utf8MockVirtualFile("cjk_over.kt", content, failOnRead = true)
        val openResultUnder = MarkdownFormatter.readFileContentSafely(oversizedClosed, utf8Bytes - 1L) { content }
        val closedResultUnder = MarkdownFormatter.readFileContentSafely(oversizedClosed, utf8Bytes - 1L) { null }
        assertEquals(MarkdownFormatter.FileReadResult.TooLarge, openResultUnder)
        assertEquals(MarkdownFormatter.FileReadResult.TooLarge, closedResultUnder)
        assertEquals(0, oversizedClosed.readCount)
        assertEquals(1, oversizedClosed.headerStreamCount)
    }

    @Test
    fun testProcessFilesAndClipItemsEnforceUtf8ByteBudgetForMultiByteContent() {
        val cjk1 = "val msg = \"你好世界🚀\""
        val cjk2 = "val note = \"中文测试🎉\""
        val file1 = Utf8MockVirtualFile("a.kt", cjk1)
        val file2 = Utf8MockVirtualFile("b.kt", cjk2)

        val block1 = "File: a.kt\n\n```kotlin\n$cjk1\n```\n"
        val block2 = "File: b.kt\n\n```kotlin\n$cjk2\n```\n"
        val block1Bytes = MarkdownFormatter.utf8ByteLength(block1)
        val block2Bytes = MarkdownFormatter.utf8ByteLength(block2)
        val sepBytes = MarkdownFormatter.utf8ByteLength(MarkdownFormatter.BLOCK_SEPARATOR)
        val totalBytes = block1Bytes + sepBytes + block2Bytes

        assertTrue(totalBytes > (block1.length + MarkdownFormatter.BLOCK_SEPARATOR.length + block2.length).toLong())

        // 1) processFiles: one byte short truncates second file; exact UTF-8 byte budget includes both
        val filesTruncated = MarkdownFormatter.processFiles(listOf(file1, file2), null, maxLength = totalBytes - 1L)
        assertEquals(1, filesTruncated.processedCount)
        assertTrue(filesTruncated.stoppedEarly)
        assertTrue(MarkdownFormatter.utf8ByteLength(filesTruncated.content) <= totalBytes - 1L)
        assertEquals(block1Bytes, MarkdownFormatter.utf8ByteLength(filesTruncated.content))

        val filesExact = MarkdownFormatter.processFiles(listOf(file1, file2), null, maxLength = totalBytes)
        assertEquals(2, filesExact.processedCount)
        assertFalse(filesExact.stoppedEarly)
        assertEquals(totalBytes, MarkdownFormatter.utf8ByteLength(filesExact.content))
        assertTrue(MarkdownFormatter.formatStats(filesExact.content).startsWith("$totalBytes B,"))

        // 2) processClipItems: mix of CJK/emoji snippet and closed file enforces exact UTF-8 byte budget
        val item1 = ClipItem(
            file = file1,
            relativePath = "a.kt",
            language = "kotlin",
            isSnippet = true,
            snippetContent = cjk1
        )
        val item2 = ClipItem(
            file = file2,
            relativePath = "b.kt",
            language = "kotlin",
            isSnippet = false
        )

        val clipTruncated = MarkdownFormatter.processClipItems(listOf(item1, item2), null, maxLength = totalBytes - 1L)
        assertEquals(1, clipTruncated.processedCount)
        assertTrue(clipTruncated.stoppedEarly)
        assertTrue(MarkdownFormatter.utf8ByteLength(clipTruncated.content) <= totalBytes - 1L)

        val clipExact = MarkdownFormatter.processClipItems(listOf(item1, item2), null, maxLength = totalBytes)
        assertEquals(2, clipExact.processedCount)
        assertFalse(clipExact.stoppedEarly)
        assertEquals(totalBytes, MarkdownFormatter.utf8ByteLength(clipExact.content))
    }
}
