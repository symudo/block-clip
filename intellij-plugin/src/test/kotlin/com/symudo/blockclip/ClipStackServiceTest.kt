package com.symudo.blockclip

import com.intellij.openapi.project.Project
import com.intellij.openapi.vfs.VirtualFile
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Test
import java.io.InputStream
import java.io.OutputStream
import java.lang.reflect.Proxy

class ClipStackServiceTest {

    private class PathVirtualFile(
        private val rawPath: String,
        private val dir: Boolean = false,
        private val valid: Boolean = true
    ) : VirtualFile() {
        override fun getName(): String = rawPath.replace('\\', '/').trimEnd('/').substringAfterLast('/')
        override fun getFileSystem() = throw UnsupportedOperationException()
        override fun getPath(): String = rawPath
        override fun isWritable(): Boolean = false
        override fun isDirectory(): Boolean = dir
        override fun isValid(): Boolean = valid
        override fun getParent(): VirtualFile? = null
        override fun getChildren(): Array<VirtualFile> = emptyArray()
        override fun getOutputStream(requestor: Any?, newModificationStamp: Long, newTimeStamp: Long): OutputStream =
            throw UnsupportedOperationException()
        override fun contentsToByteArray(): ByteArray = ByteArray(0)
        override fun getTimeStamp(): Long = 0
        override fun getLength(): Long = 0
        override fun refresh(asynchronous: Boolean, recursive: Boolean, postRunnable: Runnable?) {}
        override fun getInputStream(): InputStream = throw UnsupportedOperationException()
    }

    private fun createTestProject(): Project {
        return Proxy.newProxyInstance(
            Project::class.java.classLoader,
            arrayOf(Project::class.java)
        ) { proxy, method, args ->
            when (method.name) {
                "isDisposed" -> false
                "toString" -> "TestProject"
                "hashCode" -> System.identityHashCode(proxy)
                "equals" -> proxy === args?.firstOrNull()
                else -> null
            }
        } as Project
    }

    private fun wholeFileItem(id: String, path: String, preview: String = "Whole file"): ClipItem {
        return ClipItem(
            id = id,
            file = PathVirtualFile(path),
            relativePath = path.replace('\\', '/').removePrefix("/proj/"),
            language = "kotlin",
            isSnippet = false,
            previewText = preview
        )
    }

    private fun snippetItem(id: String, path: String, lineRange: String, content: String): ClipItem {
        return ClipItem(
            id = id,
            file = PathVirtualFile(path),
            relativePath = path.replace('\\', '/').removePrefix("/proj/"),
            language = "kotlin",
            isSnippet = true,
            lineRange = lineRange,
            snippetContent = content,
            previewText = content
        )
    }

    @Test
    fun testAddItemsBatchDeduplicationInPlaceReplacementAndSnippetCoexistence() {
        val service = ClipStackService(createTestProject())

        val wholeFileA1 = wholeFileItem("a1", "/proj/src/A.kt", preview = "v1")
        val wholeFileA2 = wholeFileItem("a2", "/proj/src/A.kt", preview = "v2")
        val wholeFileB = wholeFileItem("b1", "/proj/src/B.kt", preview = "b")
        val snippetA = snippetItem("s1", "/proj/src/A.kt", "lines 1-5", "val a = 1")

        val uniqueCount = service.addItems(listOf(wholeFileA1, wholeFileA2, wholeFileB, snippetA))
        assertEquals(3, uniqueCount)
        assertEquals(3, service.count())
        assertEquals(wholeFileA2, service.getItems().first())
        assertEquals(listOf(wholeFileA2, wholeFileB, snippetA), service.getItems())

        val wholeFileA3 = wholeFileItem("a3", "/proj/src/A.kt", preview = "v3")
        val updateCount = service.addItems(listOf(wholeFileA3))
        assertEquals(1, updateCount)
        assertEquals(3, service.count())
        assertEquals(wholeFileA3, service.getItems().first())
        assertEquals(listOf(wholeFileA3, wholeFileB, snippetA), service.getItems())

        assertEquals(0, service.addItems(emptyList()))
        assertEquals(3, service.count())
    }

    @Test
    fun testAddItemsNormalizesMixedSlashSeparators() {
        val service = ClipStackService(createTestProject())

        val forwardSlash = wholeFileItem("f1", "/proj/src/A.kt", preview = "forward")
        val backSlash = wholeFileItem("f2", "\\proj\\src\\A.kt", preview = "backslash")
        val laterBackSlash = wholeFileItem("f3", "\\proj\\src\\A.kt", preview = "later")

        val batchCount = service.addItems(listOf(forwardSlash, backSlash))
        assertEquals(1, batchCount)
        assertEquals(1, service.count())
        assertEquals(backSlash, service.getItems().single())

        val secondCount = service.addItems(listOf(laterBackSlash))
        assertEquals(1, secondCount)
        assertEquals(1, service.count())
        assertEquals(laterBackSlash, service.getItems().single())
    }

    @Test
    fun testRemoveByDirectoryIsPrefixSafe() {
        val service = ClipStackService(createTestProject())

        val appFile = wholeFileItem("a", "/proj/src/app/A.kt")
        val nestedAppFile = wholeFileItem("c", "/proj/src/app/nested/C.kt")
        val siblingPrefixFile = wholeFileItem("b", "/proj/src/app-v2/B.kt")

        service.addItems(listOf(appFile, nestedAppFile, siblingPrefixFile))
        assertEquals(3, service.count())

        val removed = service.removeByDirectory(PathVirtualFile("/proj/src/app", dir = true))
        assertEquals(2, removed)
        assertEquals(1, service.count())
        assertEquals(listOf(siblingPrefixFile), service.getItems())
    }

    @Test
    fun testRemoveByDirectoryHandlesTrailingSlashAndMixedSeparators() {
        val service = ClipStackService(createTestProject())

        val slashFile = wholeFileItem("a", "/proj/src/app/A.kt")
        val backslashNestedFile = wholeFileItem("c", "\\proj\\src\\app\\nested\\C.kt")
        val siblingFile = wholeFileItem("b", "/proj/src/app-v2/B.kt")

        service.addItems(listOf(slashFile, backslashNestedFile, siblingFile))

        val removed = service.removeByDirectory(PathVirtualFile("/proj/src/app/", dir = true))
        assertEquals(2, removed)
        assertEquals(1, service.count())
        assertEquals(listOf(siblingFile), service.getItems())
    }
}
