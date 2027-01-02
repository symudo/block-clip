package com.symudo.blockclip

import com.intellij.openapi.progress.ProcessCanceledException
import com.intellij.openapi.progress.util.AbstractProgressIndicatorBase
import com.intellij.openapi.project.Project
import com.intellij.openapi.vfs.VirtualFile
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNotNull
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertThrows
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import java.io.ByteArrayInputStream
import java.io.InputStream
import java.io.OutputStream
import java.lang.reflect.Proxy

class ClipStackTest {

    private class RecordingProgressIndicator(
        private val cancelOnCheckCall: Int? = null
    ) : AbstractProgressIndicatorBase() {
        var checkCanceledCalls = 0
        val indeterminateChanges = mutableListOf<Boolean>()
        val fractions = mutableListOf<Double>()
        val text2Updates = mutableListOf<String?>()

        override fun setIndeterminate(indeterminate: Boolean) {
            super.setIndeterminate(indeterminate)
            indeterminateChanges.add(indeterminate)
        }

        override fun setFraction(fraction: Double) {
            super.setFraction(fraction)
            fractions.add(fraction)
        }

        override fun setText2(text: String?) {
            super.setText2(text)
            text2Updates.add(text)
        }

        override fun checkCanceled() {
            checkCanceledCalls++
            if (cancelOnCheckCall != null && checkCanceledCalls >= cancelOnCheckCall) {
                throw ProcessCanceledException()
            }
        }
    }

    private fun toFileClipItems(files: List<VirtualFile>): List<ClipItem> =
        files.map { file ->
            ClipItem(
                file = file,
                relativePath = file.name,
                language = MarkdownFormatter.getLanguage(file),
                isSnippet = false
            )
        }

    private class DummyVirtualFile(
        private val fileName: String,
        private val rawContent: String = "",
        private val valid: Boolean = true,
        private val fakeLength: Long? = null,
        private val failOnRead: Boolean = false,
        private val headerBytes: ByteArray? = null,
        private val throwPceOnRead: Boolean = false,
        private val throwPceOnHeaderStream: Boolean = false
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
        override fun contentsToByteArray(): ByteArray {
            if (throwPceOnRead) {
                throw ProcessCanceledException()
            }
            if (failOnRead) {
                throw AssertionError("Should not read oversized file into memory!")
            }
            return rawContent.toByteArray(Charsets.UTF_8)
        }
        override fun getTimeStamp(): Long = 0
        override fun getLength(): Long = fakeLength ?: rawContent.length.toLong()
        override fun refresh(asynchronous: Boolean, recursive: Boolean, postRunnable: Runnable?) {}
        override fun getInputStream(): InputStream {
            if (throwPceOnHeaderStream) {
                throw ProcessCanceledException()
            }
            return headerBytes?.let { ByteArrayInputStream(it) } ?: throw UnsupportedOperationException()
        }
        override fun getExtension(): String = fileName.substringAfterLast('.', "")
    }

    @Test
    fun testFormatSelectionDirectCopy() {
        val mockFile = DummyVirtualFile("App.tsx")
        val formatted = MarkdownFormatter.formatSelection(mockFile, null, "return <div />;", "lines 12-14")
        assertTrue(formatted.startsWith("File: App.tsx (lines 12-14)\n\n```typescriptreact\n"))
        assertTrue(formatted.contains("return <div />;"))
        assertTrue(formatted.endsWith("```\n"))
    }

    @Test
    fun testFormatClipItemSnippet() {
        val mockFile = DummyVirtualFile("User.kt")
        val item = ClipItem(
            file = mockFile,
            relativePath = "src/User.kt",
            language = "kotlin",
            isSnippet = true,
            lineRange = "lines 10-25",
            snippetContent = "fun getUser(): User = User()",
            previewText = "fun getUser()..."
        )

        val formatted = MarkdownFormatter.formatClipItem(item, null)
        assertTrue(formatted.startsWith("File: src/User.kt (lines 10-25)\n\n```kotlin\n"))
        assertTrue(formatted.contains("fun getUser(): User = User()"))
        assertTrue(formatted.endsWith("```\n"))
    }

    @Test
    fun testFormatClipItemWithBackticks() {
        val mockFile = DummyVirtualFile("README.md")
        val item = ClipItem(
            file = mockFile,
            relativePath = "README.md",
            language = "markdown",
            isSnippet = true,
            lineRange = "lines 5-8",
            snippetContent = "```bash\npnpm install\n```",
            previewText = "```bash..."
        )

        val formatted = MarkdownFormatter.formatClipItem(item, null)
        assertTrue(formatted.startsWith("File: README.md (lines 5-8)\n\n````markdown\n"))
        assertTrue(formatted.endsWith("````\n"))
    }

    @Test
    fun testSkipsInvalidDeletedFilesAndPreChecksOversizedFiles() {
        val deletedFile = DummyVirtualFile("deleted.ts", valid = false)
        val aliveFile = DummyVirtualFile("alive.ts", rawContent = "export const ok = 1;")
        val res = MarkdownFormatter.processClipItems(
            listOf(
                ClipItem(file = deletedFile, relativePath = "deleted.ts", language = "typescript", isSnippet = false),
                ClipItem(file = aliveFile, relativePath = "alive.ts", language = "typescript", isSnippet = false)
            ),
            null
        )
        assertEquals(1, res.processedCount)
        assertEquals(1, res.skippedMissingCount)
        assertEquals("alive.ts", res.firstProcessedFileName)
        assertFalse(res.content.contains("deleted.ts"))
        assertTrue(res.content.contains("alive.ts"))

        // 验证超大文件在预检阶段即中止，不会触发 contentsToByteArray() 读取到内存
        val hugeFile = DummyVirtualFile("huge.sql", fakeLength = 60L * 1024 * 1024, failOnRead = true)
        val hugeRes = MarkdownFormatter.processFiles(listOf(hugeFile), null)
        assertEquals(0, hugeRes.processedCount)
        assertTrue(hugeRes.stoppedEarly)
        assertEquals("", hugeRes.content)

        // 验证设置为无限制（0MB -> Long.MAX_VALUE）时允许复制超过默认上限的文件
        val customAllowed = DummyVirtualFile("big.sql", rawContent = "SELECT 1;", fakeLength = 100L * 1024 * 1024)
        val unlimitedRes = MarkdownFormatter.processFiles(
            listOf(customAllowed),
            null,
            maxLength = MarkdownFormatter.resolveMaxContentLength(0)
        )
        assertEquals(1, unlimitedRes.processedCount)
        assertFalse(unlimitedRes.stoppedEarly)
    }

    @Test
    fun testProcessClipItemsAndMaxLengthTruncation() {
        val mockFile = DummyVirtualFile("A.ts", "export const a = 1;")
        val item1 = ClipItem(
            file = mockFile,
            relativePath = "src/A.ts",
            language = "typescript",
            isSnippet = false
        )
        val item2 = ClipItem(
            file = mockFile,
            relativePath = "src/A.ts",
            language = "typescript",
            isSnippet = true,
            lineRange = "line 5",
            snippetContent = "export const b = 2;"
        )

        val fullResult = MarkdownFormatter.processClipItems(listOf(item1, item2), null)
        assertEquals(2, fullResult.processedCount)
        assertFalse(fullResult.stoppedEarly)
        assertTrue(fullResult.content.contains("export const a = 1;"))
        assertTrue(fullResult.content.contains("File: src/A.ts (line 5)"))

        val truncated = MarkdownFormatter.processClipItems(listOf(item1, item2), null, maxLength = 70)
        assertEquals(1, truncated.processedCount)
        assertTrue(truncated.stoppedEarly)

        // 验证预算计算包含块间分隔符 "\n\n---\n\n"（7 字符），最终输出绝不超过 maxLength
        val block1Len = MarkdownFormatter.formatClipItem(item1, null).length
        val block2Len = MarkdownFormatter.formatClipItem(item2, null).length
        val exactWithoutSep = (block1Len + block2Len).toLong()
        val sepTruncated = MarkdownFormatter.processClipItems(listOf(item1, item2), null, maxLength = exactWithoutSep)
        assertEquals(1, sepTruncated.processedCount)
        assertTrue(sepTruncated.stoppedEarly)
        assertTrue(sepTruncated.content.length.toLong() <= exactWithoutSep)

        val exactWithSep = exactWithoutSep + MarkdownFormatter.BLOCK_SEPARATOR.length.toLong()
        val sepFits = MarkdownFormatter.processClipItems(listOf(item1, item2), null, maxLength = exactWithSep)
        assertEquals(2, sepFits.processedCount)
        assertFalse(sepFits.stoppedEarly)
        assertEquals(exactWithSep, sepFits.content.length.toLong())
    }

    @Test
    fun testUnknownExtensionBinaryFileDoesNotTruncateSubsequentFiles() {
        val pluginDataFile = DummyVirtualFile("cache_data", rawContent = "SQLite format 3\u0000\u0001\u0002binary")
        val normalCodeFile = DummyVirtualFile("Main.kt", rawContent = "fun main() = println(\"OK\")")

        val res = MarkdownFormatter.processFiles(listOf(pluginDataFile, normalCodeFile), null)
        assertEquals(2, res.processedCount)
        assertFalse(res.stoppedEarly)
        assertTrue(res.content.contains("File: cache_data\n"))
        assertTrue(res.content.contains("fun main() = println(\"OK\")"))
        assertFalse(res.content.contains("\u0000"))

        // 验证超大未知后缀二进制文件通过前 8KB 流式头探测跳过，不触发全量读盘，也不误中断后续正常源码
        val hugeBinary = DummyVirtualFile(
            fileName = "huge_unknown_cache",
            fakeLength = 80L * 1024 * 1024,
            failOnRead = true,
            headerBytes = byteArrayOf(0x53, 0x51, 0x4C, 0x00, 0x01, 0x02)
        )
        val resWithHuge = MarkdownFormatter.processFiles(listOf(hugeBinary, normalCodeFile), null, maxLength = 1024)
        assertEquals(2, resWithHuge.processedCount)
        assertFalse(resWithHuge.stoppedEarly)
        assertTrue(resWithHuge.content.contains("File: huge_unknown_cache\n"))
        assertTrue(resWithHuge.content.contains("fun main() = println(\"OK\")"))

        // 验证小于 8KB 但超过剩余预算的未知二进制文件同样通过流式头探测识别为 Binary，不误判 TooLarge 中断后续文件
        val smallOverBudgetBinary = DummyVirtualFile(
            fileName = "small_cache_blob",
            fakeLength = 4096L,
            failOnRead = true,
            headerBytes = byteArrayOf(0x00, 0x01, 0x02, 0x03)
        )
        val resWithSmallBinary = MarkdownFormatter.processFiles(
            listOf(smallOverBudgetBinary, normalCodeFile),
            null,
            maxLength = 100
        )
        assertEquals(2, resWithSmallBinary.processedCount)
        assertFalse(resWithSmallBinary.stoppedEarly)
        assertTrue(resWithSmallBinary.content.contains("File: small_cache_blob\n"))
        assertTrue(resWithSmallBinary.content.contains("fun main() = println(\"OK\")"))
    }

    @Test
    fun testProcessCanceledExceptionIsNeverSwallowedDuringFileRead() {
        val pceOnReadFile = DummyVirtualFile(
            fileName = "CancelRead.kt",
            rawContent = "fun a() {}",
            throwPceOnRead = true
        )
        assertThrows(ProcessCanceledException::class.java) {
            MarkdownFormatter.processFiles(listOf(pceOnReadFile), null)
        }

        val pceOnHeaderFile = DummyVirtualFile(
            fileName = "CancelHeader.bin_unknown",
            fakeLength = 2L * 1024 * 1024,
            throwPceOnHeaderStream = true
        )
        assertThrows(ProcessCanceledException::class.java) {
            MarkdownFormatter.processFiles(listOf(pceOnHeaderFile), null, maxLength = 1024)
        }
    }

    @Test
    fun testProcessFilesAndProcessClipItemsParityForMissingFiles() {
        val deletedFile = DummyVirtualFile("deleted.ts", valid = false)
        val aliveFile = DummyVirtualFile("alive.ts", rawContent = "export const ok = 1;")
        val files = listOf(deletedFile, aliveFile)

        val filesRes = MarkdownFormatter.processFiles(files, null)
        val itemsRes = MarkdownFormatter.processClipItems(toFileClipItems(files), null)

        assertEquals(filesRes, itemsRes)
        assertEquals(1, filesRes.processedCount)
        assertEquals(1, filesRes.skippedMissingCount)
        assertEquals("alive.ts", filesRes.firstProcessedFileName)
        assertFalse(filesRes.stoppedEarly)
    }

    @Test
    fun testProcessFilesAndProcessClipItemsParityForBinaryHeaders() {
        val knownBinary = DummyVirtualFile("logo.png", failOnRead = true)
        val unknownNulBinary = DummyVirtualFile("cache_data", rawContent = "SQLite\u0000binary")
        val hugeHeaderBinary = DummyVirtualFile(
            fileName = "huge_cache",
            fakeLength = 80L * 1024 * 1024,
            failOnRead = true,
            headerBytes = byteArrayOf(0x53, 0x51, 0x4C, 0x00, 0x01)
        )
        val textFile = DummyVirtualFile("Main.kt", rawContent = "fun main() = Unit")
        val files = listOf(knownBinary, unknownNulBinary, hugeHeaderBinary, textFile)

        val filesRes = MarkdownFormatter.processFiles(files, null, maxLength = 1024)
        val itemsRes = MarkdownFormatter.processClipItems(toFileClipItems(files), null, maxLength = 1024)

        assertEquals(filesRes, itemsRes)
        assertEquals(4, filesRes.processedCount)
        assertFalse(filesRes.stoppedEarly)
        assertEquals("logo.png", filesRes.firstProcessedFileName)
        assertTrue(filesRes.content.contains("File: logo.png\n"))
        assertTrue(filesRes.content.contains("File: cache_data\n"))
        assertTrue(filesRes.content.contains("File: huge_cache\n"))
        assertTrue(filesRes.content.contains("fun main() = Unit"))
    }

    @Test
    fun testProcessFilesAndProcessClipItemsParityForBlockSeparatorBoundaries() {
        val file1 = DummyVirtualFile("A.ts", rawContent = "export const a = 1;")
        val file2 = DummyVirtualFile("B.ts", rawContent = "export const b = 2;")
        val files = listOf(file1, file2)
        val items = toFileClipItems(files)

        val block1Len = MarkdownFormatter.processFiles(listOf(file1), null).content.length.toLong()
        val block2Len = MarkdownFormatter.processFiles(listOf(file2), null).content.length.toLong()

        val exactWithoutSep = block1Len + block2Len
        val filesTruncated = MarkdownFormatter.processFiles(files, null, maxLength = exactWithoutSep)
        val itemsTruncated = MarkdownFormatter.processClipItems(items, null, maxLength = exactWithoutSep)
        assertEquals(filesTruncated, itemsTruncated)
        assertEquals(1, filesTruncated.processedCount)
        assertTrue(filesTruncated.stoppedEarly)

        val exactWithSep = exactWithoutSep + MarkdownFormatter.BLOCK_SEPARATOR.length.toLong()
        val filesFit = MarkdownFormatter.processFiles(files, null, maxLength = exactWithSep)
        val itemsFit = MarkdownFormatter.processClipItems(items, null, maxLength = exactWithSep)
        assertEquals(filesFit, itemsFit)
        assertEquals(2, filesFit.processedCount)
        assertFalse(filesFit.stoppedEarly)
        assertEquals(exactWithSep, filesFit.content.length.toLong())

        // 验证首块恰好填满预算时，第二项在进入内容读取前即因 remaining <= 0 中止
        val unreadSecond = DummyVirtualFile("Unread.ts", rawContent = "x", failOnRead = true)
        val exactFirstOnlyFiles = listOf(file1, unreadSecond)
        val filesExactFirst = MarkdownFormatter.processFiles(exactFirstOnlyFiles, null, maxLength = block1Len)
        val itemsExactFirst = MarkdownFormatter.processClipItems(toFileClipItems(exactFirstOnlyFiles), null, maxLength = block1Len)
        assertEquals(filesExactFirst, itemsExactFirst)
        assertEquals(1, filesExactFirst.processedCount)
        assertTrue(filesExactFirst.stoppedEarly)
    }

    @Test
    fun testProcessFilesAndProcessClipItemsParityForProgressIndicator() {
        val file1 = DummyVirtualFile("First.kt", rawContent = "val a = 1")
        val file2 = DummyVirtualFile("Second.kt", rawContent = "val b = 2")
        val files = listOf(file1, file2)

        val filesIndicator = RecordingProgressIndicator()
        val itemsIndicator = RecordingProgressIndicator()

        val filesRes = MarkdownFormatter.processFiles(files, null, indicator = filesIndicator)
        val itemsRes = MarkdownFormatter.processClipItems(toFileClipItems(files), null, indicator = itemsIndicator)

        assertEquals(filesRes, itemsRes)
        assertEquals(listOf(false), filesIndicator.indeterminateChanges)
        assertEquals(filesIndicator.indeterminateChanges, itemsIndicator.indeterminateChanges)
        assertEquals(listOf(0.5, 1.0), filesIndicator.fractions)
        assertEquals(filesIndicator.fractions, itemsIndicator.fractions)
        assertEquals(listOf("(1/2) First.kt", "(2/2) Second.kt"), filesIndicator.text2Updates)
        assertEquals(filesIndicator.text2Updates, itemsIndicator.text2Updates)
    }

    @Test
    fun testProcessFilesAndProcessClipItemsParityForProcessCanceledException() {
        val file1 = DummyVirtualFile("First.kt", rawContent = "val a = 1")
        val unreadSecond = DummyVirtualFile("Second.kt", rawContent = "val b = 2", failOnRead = true)
        val files = listOf(file1, unreadSecond)
        val items = toFileClipItems(files)

        val filesIndicator = RecordingProgressIndicator(cancelOnCheckCall = 2)
        val itemsIndicator = RecordingProgressIndicator(cancelOnCheckCall = 2)

        assertThrows(ProcessCanceledException::class.java) {
            MarkdownFormatter.processFiles(files, null, indicator = filesIndicator)
        }
        assertThrows(ProcessCanceledException::class.java) {
            MarkdownFormatter.processClipItems(items, null, indicator = itemsIndicator)
        }
        assertEquals(listOf("(1/2) First.kt"), filesIndicator.text2Updates)
        assertEquals(filesIndicator.text2Updates, itemsIndicator.text2Updates)

        val pceOnReadFile = DummyVirtualFile("CancelRead.kt", rawContent = "fun a() {}", throwPceOnRead = true)
        assertThrows(ProcessCanceledException::class.java) {
            MarkdownFormatter.processClipItems(toFileClipItems(listOf(pceOnReadFile)), null)
        }

        val pceOnHeaderFile = DummyVirtualFile(
            fileName = "CancelHeader.bin_unknown",
            fakeLength = 2L * 1024 * 1024,
            throwPceOnHeaderStream = true
        )
        assertThrows(ProcessCanceledException::class.java) {
            MarkdownFormatter.processClipItems(toFileClipItems(listOf(pceOnHeaderFile)), null, maxLength = 1024)
        }
    }

    private fun createDummyProject(disposed: () -> Boolean = { false }): Project {
        return Proxy.newProxyInstance(
            Project::class.java.classLoader,
            arrayOf(Project::class.java)
        ) { _, method, _ ->
            when (method.name) {
                "isDisposed" -> disposed()
                "toString" -> "DummyProject"
                "hashCode" -> 0
                "equals" -> false
                else -> null
            }
        } as Project
    }

    @Test
    fun testClipStackServiceClearSnapshotAndRestore() {
        val project = createDummyProject()
        val service = ClipStackService(project)
        val file1 = DummyVirtualFile("A.kt", "fun a() = 1")
        val file2 = DummyVirtualFile("B.kt", "fun b() = 2")
        val item1 = ClipItem(id = "1", file = file1, relativePath = "src/A.kt", language = "kotlin", isSnippet = false)
        val item2 = ClipItem(
            id = "2",
            file = file2,
            relativePath = "src/B.kt",
            language = "kotlin",
            isSnippet = true,
            lineRange = "lines 1-3",
            snippetContent = "fun b() = 2"
        )

        service.addItems(listOf(item1, item2))
        assertEquals(2, service.clear())
        assertEquals(0, service.count())

        assertEquals(2, service.restoreLastCleared())
        assertEquals(2, service.count())
        assertEquals(listOf("1", "2"), service.getItems().map { it.id })
        assertEquals("fun b() = 2", service.getItems()[1].snippetContent)

        // Second restore is a no-op once snapshot is consumed
        assertEquals(0, service.restoreLastCleared())
    }

    @Test
    fun testClipStackServiceEmptyClearPreservesSnapshot() {
        val project = createDummyProject()
        val service = ClipStackService(project)
        assertEquals(0, service.clear())
        assertEquals(0, service.restoreLastCleared())

        val item = ClipItem(
            id = "1",
            file = DummyVirtualFile("A.kt"),
            relativePath = "src/A.kt",
            language = "kotlin",
            isSnippet = false
        )
        service.addItem(item)
        assertEquals(1, service.clear())
        assertEquals(0, service.clear())
        assertEquals(1, service.restoreLastCleared())
        assertEquals(listOf("1"), service.getItems().map { it.id })
    }

    @Test
    fun testClipStackServicePostClearMutationInvalidatesSnapshot() {
        val project = createDummyProject()
        val service = ClipStackService(project)
        val oldItem = ClipItem(
            id = "old",
            file = DummyVirtualFile("Old.kt"),
            relativePath = "src/Old.kt",
            language = "kotlin",
            isSnippet = false
        )
        val newItem = ClipItem(
            id = "new",
            file = DummyVirtualFile("New.kt"),
            relativePath = "src/New.kt",
            language = "kotlin",
            isSnippet = false
        )

        service.addItem(oldItem)
        assertEquals(1, service.clear())

        // Empty batch add should not invalidate snapshot
        assertEquals(0, service.addItems(emptyList()))

        service.addItem(newItem)
        assertEquals(0, service.restoreLastCleared())
        assertEquals(listOf("new"), service.getItems().map { it.id })

        // Clearing again replaces the snapshot with the newer stack
        assertEquals(1, service.clear())
        assertEquals(1, service.restoreLastCleared())
        assertEquals(listOf("new"), service.getItems().map { it.id })
    }

    @Test
    fun testClipStackServiceDoesNotRestoreWhenProjectDisposed() {
        var disposed = false
        val project = createDummyProject { disposed }
        val service = ClipStackService(project)
        service.addItem(
            ClipItem(
                id = "1",
                file = DummyVirtualFile("A.kt"),
                relativePath = "src/A.kt",
                language = "kotlin",
                isSnippet = false
            )
        )
        assertEquals(1, service.clear())

        disposed = true
        assertEquals(0, service.restoreLastCleared())
        assertEquals(0, service.count())
    }

    @Test
    fun testManageStackPopupPlacesClearAtBottomWithSeparator() {
        val project = createDummyProject()
        val service = ClipStackService(project)
        val item1 = ClipItem(
            id = "1",
            file = DummyVirtualFile("A.kt"),
            relativePath = "src/A.kt",
            language = "kotlin",
            isSnippet = false
        )
        val item2 = ClipItem(
            id = "2",
            file = DummyVirtualFile("B.kt"),
            relativePath = "src/B.kt",
            language = "kotlin",
            isSnippet = true,
            lineRange = "line 5",
            snippetContent = "val x = 1"
        )
        val items = listOf(item1, item2)
        val entries = ManageStackAction.buildPopupEntries(items, service.totalEstimatedTokens())

        assertEquals(4, entries.size)
        assertEquals("copy", entries[0].actionId)
        assertEquals("1", entries[1].item?.id)
        assertEquals("2", entries[2].item?.id)
        assertEquals("clear", entries[3].actionId)

        assertFalse(ManageStackAction.needsSeparatorAbove(0, entries[0]))
        assertTrue(ManageStackAction.needsSeparatorAbove(1, entries[1]))
        assertFalse(ManageStackAction.needsSeparatorAbove(2, entries[2]))
        assertTrue(ManageStackAction.needsSeparatorAbove(3, entries[3]))
    }

    @Test
    fun testClipStackServiceTotalEstimatedTokensLifecycle() {
        val service = ClipStackService(createDummyProject())
        assertEquals(0, service.totalEstimatedTokens())

        val fileA = DummyVirtualFile("A.kt")
        val fileB = DummyVirtualFile("B.kt")
        val fileC = DummyVirtualFile("C.kt")

        service.addItem(
            ClipItem(id = "a1", file = fileA, relativePath = "A.kt", language = "kotlin", isSnippet = false, estimatedTokens = 120)
        )
        assertEquals(120, service.totalEstimatedTokens())

        service.addItem(
            ClipItem(id = "a2", file = fileA, relativePath = "A.kt", language = "kotlin", isSnippet = false, estimatedTokens = 250)
        )
        assertEquals(1, service.count())
        assertEquals(250, service.totalEstimatedTokens())

        service.addItems(
            listOf(
                ClipItem(id = "b1", file = fileB, relativePath = "B.kt", language = "kotlin", isSnippet = false, estimatedTokens = 300),
                ClipItem(id = "b2", file = fileB, relativePath = "B.kt", language = "kotlin", isSnippet = false, estimatedTokens = 400),
                ClipItem(id = "c-default", file = fileC, relativePath = "C.kt", language = "kotlin", isSnippet = false),
                ClipItem(
                    id = "s1",
                    file = fileA,
                    relativePath = "A.kt",
                    language = "kotlin",
                    isSnippet = true,
                    lineRange = "lines 1-5",
                    snippetContent = "val x = 1",
                    estimatedTokens = 50
                )
            )
        )
        assertEquals(700, service.totalEstimatedTokens())

        service.popItem()
        assertEquals(650, service.totalEstimatedTokens())

        assertTrue(service.removeById("a2"))
        assertEquals(400, service.totalEstimatedTokens())

        assertEquals(1, service.removeByFile(fileB))
        assertEquals(0, service.totalEstimatedTokens())

        service.addItem(
            ClipItem(id = "max1", file = fileA, relativePath = "A.kt", language = "kotlin", isSnippet = true, estimatedTokens = Int.MAX_VALUE - 10)
        )
        service.addItem(
            ClipItem(id = "max2", file = fileB, relativePath = "B.kt", language = "kotlin", isSnippet = true, estimatedTokens = 100)
        )
        assertEquals(Int.MAX_VALUE, service.totalEstimatedTokens())

        service.clear()
        assertEquals(0, service.totalEstimatedTokens())
    }
}
