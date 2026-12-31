package com.symudo.blockclip

import com.intellij.openapi.fileTypes.FileType
import com.intellij.openapi.fileTypes.UnknownFileType
import com.intellij.openapi.progress.ProcessCanceledException
import com.intellij.openapi.progress.util.AbstractProgressIndicatorBase
import com.intellij.openapi.vfs.VirtualFile
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertThrows
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import java.io.ByteArrayInputStream
import java.io.IOException
import java.io.InputStream
import java.io.OutputStream
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger
import javax.swing.Icon

class MarkdownFormatterConcurrencyTest {

    private class TestFileType(
        private val typeName: String,
        private val binary: Boolean
    ) : FileType {
        override fun getName(): String = typeName
        override fun getDescription(): String = typeName
        override fun getDefaultExtension(): String = ""
        override fun getIcon(): Icon? = null
        override fun isBinary(): Boolean = binary
    }

    private class TestVirtualFile(
        private val fileName: String,
        private val rawContent: String = "",
        private val valid: Boolean = true,
        private val fakeLength: Long? = null,
        private val failOnRead: Boolean = false,
        private val throwIoOnRead: Boolean = false,
        private val headerBytes: ByteArray? = null,
        private val customFileType: FileType = TestFileType("PLAIN_TEXT", binary = false),
        private val readDelayMs: Long = 0L,
        private val onBeforeRead: (() -> Unit)? = null,
        private val onAfterRead: (() -> Unit)? = null
    ) : VirtualFile() {
        val readCount = AtomicInteger(0)

        override fun getName(): String = fileName
        override fun getFileSystem() = throw UnsupportedOperationException()
        override fun getPath(): String = "/project/src/$fileName"
        override fun isWritable(): Boolean = false
        override fun isDirectory(): Boolean = false
        override fun isValid(): Boolean = valid
        override fun getParent(): VirtualFile? = null
        override fun getChildren(): Array<VirtualFile> = emptyArray()
        override fun getOutputStream(requestor: Any?, newModificationStamp: Long, newTimeStamp: Long): OutputStream =
            throw UnsupportedOperationException()

        override fun getFileType(): FileType = customFileType

        override fun contentsToByteArray(): ByteArray {
            readCount.incrementAndGet()
            onBeforeRead?.invoke()
            try {
                if (failOnRead) {
                    throw AssertionError("Unexpected contentsToByteArray() call for $fileName")
                }
                if (readDelayMs > 0) {
                    Thread.sleep(readDelayMs)
                }
                if (throwIoOnRead) {
                    throw IOException("Simulated read error for $fileName")
                }
                return rawContent.toByteArray(Charsets.UTF_8)
            } finally {
                onAfterRead?.invoke()
            }
        }

        override fun getTimeStamp(): Long = 0
        override fun getLength(): Long = fakeLength ?: rawContent.toByteArray(Charsets.UTF_8).size.toLong()
        override fun refresh(asynchronous: Boolean, recursive: Boolean, postRunnable: Runnable?) {}

        override fun getInputStream(): InputStream {
            onBeforeRead?.invoke()
            try {
                return headerBytes?.let { ByteArrayInputStream(it) }
                    ?: ByteArrayInputStream(rawContent.toByteArray(Charsets.UTF_8))
            } finally {
                onAfterRead?.invoke()
            }
        }

        override fun getExtension(): String = fileName.substringAfterLast('.', "")
    }

    @Test
    fun testDeterministicOutputOrderWhenReadsCompleteOutOfOrder() {
        val count = 20
        // 靠前文件延迟更长、靠后文件延迟更短，确保工作线程完成顺序与输入顺序相反
        val files = (0 until count).map { idx ->
            TestVirtualFile(
                fileName = "File_${"%02d".format(idx)}.kt",
                rawContent = "val index = $idx",
                readDelayMs = ((count - idx) * 2).toLong()
            )
        }

        val fileRes = MarkdownFormatter.processFiles(files, null)
        assertEquals(count, fileRes.processedCount)
        assertFalse(fileRes.stoppedEarly)
        assertEquals(0, fileRes.skippedMissingCount)
        assertEquals("File_00.kt", fileRes.firstProcessedFileName)

        val expectedBlocks = files.mapIndexed { idx, file ->
            "File: ${file.name}\n\n```kotlin\nval index = $idx\n```\n"
        }
        assertEquals(expectedBlocks.joinToString(MarkdownFormatter.BLOCK_SEPARATOR), fileRes.content)

        // 混合代码片段（同步解析）与整文件（并发预取）的 Clip Stack 也必须严格保持入栈顺序
        val clipItems = files.mapIndexed { idx, file ->
            if (idx % 3 == 0) {
                ClipItem(
                    file = file,
                    relativePath = "src/${file.name}",
                    language = "kotlin",
                    isSnippet = true,
                    lineRange = "line ${idx + 1}",
                    snippetContent = "// snippet $idx"
                )
            } else {
                ClipItem(
                    file = file,
                    relativePath = "src/${file.name}",
                    language = "kotlin",
                    isSnippet = false
                )
            }
        }

        val clipRes = MarkdownFormatter.processClipItems(clipItems, null)
        assertEquals(count, clipRes.processedCount)
        assertFalse(clipRes.stoppedEarly)
        assertEquals("File_00.kt", clipRes.firstProcessedFileName)

        val expectedClipBlocks = clipItems.mapIndexed { idx, item ->
            if (item.isSnippet) {
                "File: src/${item.file.name} (line ${idx + 1})\n\n```kotlin\n// snippet $idx\n```\n"
            } else {
                "File: src/${item.file.name}\n\n```kotlin\nval index = $idx\n```\n"
            }
        }
        assertEquals(expectedClipBlocks.joinToString(MarkdownFormatter.BLOCK_SEPARATOR), clipRes.content)
    }

    @Test
    fun testMaxLengthEarlyTruncationStopsSchedulingAndCancelsPendingWork() {
        val files = (0 until 40).map { idx ->
            TestVirtualFile(
                fileName = "Item_${"%02d".format(idx)}.ts",
                rawContent = "export const v$idx = '${"x".repeat(40)}';",
                readDelayMs = if (idx < 3) 2L else 20L
            )
        }

        // 计算前 3 个块加上 2 个分隔符的精确长度，确保在第 4 个文件处提前截断
        val singleBlockLen = "File: Item_00.ts\n\n```typescript\nexport const v0 = '${"x".repeat(40)}';\n```\n".length.toLong()
        val budgetForThree = singleBlockLen * 3 + MarkdownFormatter.BLOCK_SEPARATOR.length.toLong() * 2 + 5L

        val res = MarkdownFormatter.processFiles(files, null, maxLength = budgetForThree)
        assertEquals(3, res.processedCount)
        assertTrue(res.stoppedEarly)
        assertTrue(res.content.length.toLong() <= budgetForThree)
        assertTrue(res.content.contains("Item_00.ts"))
        assertTrue(res.content.contains("Item_02.ts"))
        assertFalse(res.content.contains("Item_03.ts"))

        // 滑动窗口之外的远端文件（如索引 >= 25）绝不应被调度读取
        for (idx in 25 until files.size) {
            assertEquals(0, files[idx].readCount.get(), "File $idx beyond prefetch window should not be read")
        }
    }

    @Test
    fun testBinaryHeaderDetectionAndMissingFileSkippingUnderConcurrency() {
        val missingInvalid = TestVirtualFile("deleted.kt", valid = false)
        val binaryExtFile = TestVirtualFile("logo.png", failOnRead = true)
        val hugeHeaderBinary = TestVirtualFile(
            fileName = "huge_unknown_blob",
            fakeLength = 80L * 1024 * 1024,
            failOnRead = true,
            headerBytes = byteArrayOf(0x53, 0x51, 0x4C, 0x00, 0x01)
        )
        val bodyBinary = TestVirtualFile(
            fileName = "cache_blob",
            rawContent = "header\u0000binary",
            readDelayMs = 10L
        )
        val ioErrorFile = TestVirtualFile("broken.kt", throwIoOnRead = true, readDelayMs = 5L)
        val normalA = TestVirtualFile("A.kt", rawContent = "fun a() = 1", readDelayMs = 15L)
        val normalB = TestVirtualFile("B.kt", rawContent = "fun b() = 2", readDelayMs = 2L)

        val res = MarkdownFormatter.processFiles(
            listOf(missingInvalid, binaryExtFile, hugeHeaderBinary, bodyBinary, ioErrorFile, normalA, normalB),
            null,
            maxLength = 4096
        )

        assertEquals(5, res.processedCount)
        assertEquals(2, res.skippedMissingCount)
        assertFalse(res.stoppedEarly)
        assertEquals("logo.png", res.firstProcessedFileName)
        assertEquals(0, binaryExtFile.readCount.get())
        assertFalse(res.content.contains("\u0000"))

        val expected = listOf(
            "File: logo.png\n",
            "File: huge_unknown_blob\n",
            "File: cache_blob\n",
            "File: A.kt\n\n```kotlin\nfun a() = 1\n```\n",
            "File: B.kt\n\n```kotlin\nfun b() = 2\n```\n"
        ).joinToString(MarkdownFormatter.BLOCK_SEPARATOR)
        assertEquals(expected, res.content)
    }

    private class TestProgressIndicator : AbstractProgressIndicatorBase() {
        private val canceledFlag = java.util.concurrent.atomic.AtomicBoolean(false)

        override fun cancel() {
            canceledFlag.set(true)
        }

        override fun isCanceled(): Boolean = canceledFlag.get()

        override fun checkCanceled() {
            if (canceledFlag.get()) {
                throw ProcessCanceledException()
            }
        }
    }

    @Test
    fun testCancellationViaProgressIndicatorStopsPendingReads() {
        val indicator = TestProgressIndicator()
        val files = (0 until 32).map { idx ->
            TestVirtualFile(
                fileName = "Slow_${"%02d".format(idx)}.kt",
                rawContent = "fun f$idx() = $idx",
                readDelayMs = 40L,
                onBeforeRead = {
                    if (idx == 0) {
                        indicator.cancel()
                    }
                }
            )
        }

        assertThrows(ProcessCanceledException::class.java) {
            MarkdownFormatter.processFiles(files, null, indicator = indicator)
        }

        // 取消后窗口外的远端文件不应继续调度读取
        for (idx in 20 until files.size) {
            assertEquals(0, files[idx].readCount.get(), "File $idx should not be read after cancellation")
        }

        val clipIndicator = TestProgressIndicator()
        val clipFiles = (0 until 32).map { idx ->
            TestVirtualFile(
                fileName = "ClipSlow_${"%02d".format(idx)}.kt",
                rawContent = "fun c$idx() = $idx",
                readDelayMs = 40L,
                onBeforeRead = {
                    if (idx == 0) {
                        clipIndicator.cancel()
                    }
                }
            )
        }
        val clipItems = clipFiles.map { f ->
            ClipItem(file = f, relativePath = f.name, language = "kotlin", isSnippet = false)
        }

        assertThrows(ProcessCanceledException::class.java) {
            MarkdownFormatter.processClipItems(clipItems, null, indicator = clipIndicator)
        }
        for (idx in 20 until clipFiles.size) {
            assertEquals(0, clipFiles[idx].readCount.get(), "Clip file $idx should not be read after cancellation")
        }
    }

    @Test
    fun testSingleReadActionPerFileCachedDocumentPriorityAndNoReadLockDuringVfsIo() {
        val readActionCount = AtomicInteger(0)
        val inReadAction = ThreadLocal.withInitial { false }
        val vfsIoDuringReadAction = AtomicInteger(0)

        val cachedDocs = mutableMapOf<String, String>()
        val originalBridge = MarkdownFormatter.readActionBridge

        MarkdownFormatter.readActionBridge = object : MarkdownFormatter.ReadActionBridge {
            override fun isApplicationAvailable(): Boolean = true

            override fun <T> compute(action: () -> T): T {
                readActionCount.incrementAndGet()
                val prev = inReadAction.get()
                inReadAction.set(true)
                try {
                    return action()
                } finally {
                    inReadAction.set(prev)
                }
            }

            override fun getCachedDocumentText(file: VirtualFile): String? = cachedDocs[file.name]
        }

        try {
            val assertNotInReadAction: () -> Unit = {
                if (inReadAction.get()) {
                    vfsIoDuringReadAction.incrementAndGet()
                }
            }

            val cachedFile = TestVirtualFile(
                fileName = "OpenInEditor.kt",
                rawContent = "stale disk content",
                failOnRead = true,
                onBeforeRead = assertNotInReadAction
            )
            cachedDocs["OpenInEditor.kt"] = "unsaved editor buffer"

            val binaryExtFile = TestVirtualFile(
                fileName = "icon.png",
                failOnRead = true,
                onBeforeRead = assertNotInReadAction
            )
            val ideBinaryTypeFile = TestVirtualFile(
                fileName = "compiled.custombin",
                failOnRead = true,
                customFileType = TestFileType("CUSTOM_BIN", binary = true),
                onBeforeRead = assertNotInReadAction
            )
            val unknownTypeTextFile = TestVirtualFile(
                fileName = "script.unknown_lang",
                rawContent = "echo hello",
                customFileType = UnknownFileType.INSTANCE,
                onBeforeRead = assertNotInReadAction
            )
            val normalFiles = (0 until 10).map { idx ->
                TestVirtualFile(
                    fileName = "Normal_$idx.kt",
                    rawContent = "val n = $idx",
                    onBeforeRead = assertNotInReadAction
                )
            }

            val allFiles = listOf(cachedFile, binaryExtFile, ideBinaryTypeFile, unknownTypeTextFile) + normalFiles
            val fileRes = MarkdownFormatter.processFiles(allFiles, null)

            assertEquals(allFiles.size, fileRes.processedCount)
            assertFalse(fileRes.stoppedEarly)
            assertTrue(fileRes.content.contains("unsaved editor buffer"))
            assertFalse(fileRes.content.contains("stale disk content"))
            assertTrue(fileRes.content.contains("File: icon.png\n"))
            assertTrue(fileRes.content.contains("File: compiled.custombin\n"))
            assertTrue(fileRes.content.contains("echo hello"))
            assertEquals(0, cachedFile.readCount.get())
            assertEquals(0, binaryExtFile.readCount.get())
            assertEquals(0, ideBinaryTypeFile.readCount.get())
            assertEquals(0, vfsIoDuringReadAction.get(), "VFS I/O must never run while holding ReadAction")

            // 非二进制后缀文件共 13 个（cachedFile + ideBinaryTypeFile + unknownTypeTextFile + 10 normalFiles），
            // 每个文件最多获取 1 次 ReadAction；binaryExtFile 为 0 次。若退化为每文件 2 次锁则此处必失败。
            val nonBinaryExtCount = allFiles.size - 1
            assertEquals(
                nonBinaryExtCount,
                readActionCount.get(),
                "Expected exactly 1 ReadAction per non-binary-extension file"
            )

            // 验证 processClipItems：snippet 为 0 次 ReadAction，整文件同样严格 <= 1 次
            readActionCount.set(0)
            val snippetItem = ClipItem(
                file = normalFiles[0],
                relativePath = "src/Normal_0.kt",
                language = "kotlin",
                isSnippet = true,
                lineRange = "line 1",
                snippetContent = "val snippet = true"
            )
            val clipItems = listOf(snippetItem) + allFiles.map { f ->
                ClipItem(file = f, relativePath = "src/${f.name}", language = "kotlin", isSnippet = false)
            }
            val clipRes = MarkdownFormatter.processClipItems(clipItems, null)
            assertEquals(clipItems.size, clipRes.processedCount)
            assertEquals(0, vfsIoDuringReadAction.get())
            assertEquals(
                nonBinaryExtCount,
                readActionCount.get(),
                "Expected 0 ReadActions for snippets/binary extensions and 1 per non-binary whole file"
            )
        } finally {
            MarkdownFormatter.readActionBridge = originalBridge
        }
    }

    @Test
    fun testConcurrentPrefetchOverlapsReadsAndRespectsConcurrencyBound() {
        val activeReads = AtomicInteger(0)
        val peakActiveReads = AtomicInteger(0)
        val overlapLatch = CountDownLatch(2)

        fun buildOverlappingFiles(prefix: String): List<TestVirtualFile> = (0 until 24).map { idx ->
            TestVirtualFile(
                fileName = "${prefix}_${"%02d".format(idx)}.kt",
                rawContent = "fun f$idx() = $idx",
                onBeforeRead = {
                    val current = activeReads.incrementAndGet()
                    peakActiveReads.accumulateAndGet(current, ::maxOf)
                    overlapLatch.countDown()
                    // 等待至少 2 个读取同时在执行（若退化为串行则超时且 peakActiveReads == 1）
                    overlapLatch.await(300, TimeUnit.MILLISECONDS)
                    Thread.sleep(10)
                },
                onAfterRead = {
                    activeReads.decrementAndGet()
                }
            )
        }

        val files = buildOverlappingFiles("Conc")
        val res = MarkdownFormatter.processFiles(files, null)
        assertEquals(files.size, res.processedCount)
        assertTrue(
            peakActiveReads.get() >= 2,
            "Expected concurrent overlapping VFS reads (peakActiveReads=${peakActiveReads.get()})"
        )
        assertTrue(
            peakActiveReads.get() <= MarkdownFormatter.DEFAULT_FILE_READ_CONCURRENCY,
            "Peak concurrent reads (${peakActiveReads.get()}) exceeded bound (${MarkdownFormatter.DEFAULT_FILE_READ_CONCURRENCY})"
        )

        // 同样验证 processClipItems 触发有界并发预取
        val clipActive = AtomicInteger(0)
        val clipPeak = AtomicInteger(0)
        val clipLatch = CountDownLatch(2)
        val clipItems = (0 until 24).map { idx ->
            val file = TestVirtualFile(
                fileName = "ClipConc_${"%02d".format(idx)}.kt",
                rawContent = "fun c$idx() = $idx",
                onBeforeRead = {
                    val current = clipActive.incrementAndGet()
                    clipPeak.accumulateAndGet(current, ::maxOf)
                    clipLatch.countDown()
                    clipLatch.await(300, TimeUnit.MILLISECONDS)
                    Thread.sleep(10)
                },
                onAfterRead = {
                    clipActive.decrementAndGet()
                }
            )
            ClipItem(file = file, relativePath = file.name, language = "kotlin", isSnippet = false)
        }
        val clipRes = MarkdownFormatter.processClipItems(clipItems, null)
        assertEquals(clipItems.size, clipRes.processedCount)
        assertTrue(
            clipPeak.get() >= 2,
            "Expected concurrent overlapping VFS reads in processClipItems (clipPeak=${clipPeak.get()})"
        )
        assertTrue(
            clipPeak.get() <= MarkdownFormatter.DEFAULT_FILE_READ_CONCURRENCY,
            "Peak concurrent reads in processClipItems (${clipPeak.get()}) exceeded bound (${MarkdownFormatter.DEFAULT_FILE_READ_CONCURRENCY})"
        )
    }
}
