package com.symudo.blockclip

import com.intellij.openapi.project.Project
import com.intellij.openapi.vfs.VirtualFile
import com.intellij.testFramework.LightVirtualFile
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import org.junit.jupiter.api.io.TempDir
import java.io.InputStream
import java.io.OutputStream
import java.lang.reflect.Proxy
import java.nio.charset.StandardCharsets
import java.nio.file.Files
import java.nio.file.Path

class ClipStackPersistenceAndBundleTest {

    private class FakeVirtualFile(
        private val filePath: String,
        private val rawContent: String = "",
        private val valid: Boolean = true,
        private val dir: Boolean = false
    ) : VirtualFile() {
        override fun getName(): String = filePath.substringAfterLast('/')
        override fun getFileSystem() = throw UnsupportedOperationException()
        override fun getPath(): String = filePath
        override fun isWritable(): Boolean = false
        override fun isDirectory(): Boolean = dir
        override fun isValid(): Boolean = valid
        override fun getParent(): VirtualFile? = null
        override fun getChildren(): Array<VirtualFile> = emptyArray()
        override fun getOutputStream(requestor: Any?, newModificationStamp: Long, newTimeStamp: Long): OutputStream =
            throw UnsupportedOperationException()
        override fun contentsToByteArray(): ByteArray = rawContent.toByteArray(StandardCharsets.UTF_8)
        override fun getTimeStamp(): Long = 0
        override fun getLength(): Long = rawContent.length.toLong()
        override fun refresh(asynchronous: Boolean, recursive: Boolean, postRunnable: Runnable?) {}
        override fun getInputStream(): InputStream = throw UnsupportedOperationException()
        override fun getExtension(): String = name.substringAfterLast('.', "")
    }

    private fun fakeProject(basePath: String): Project {
        return Proxy.newProxyInstance(
            Project::class.java.classLoader,
            arrayOf(Project::class.java)
        ) { _, method, _ ->
            when (method.name) {
                "getBasePath" -> basePath
                "isDisposed" -> false
                "toString" -> "FakeProject($basePath)"
                else -> null
            }
        } as Project
    }

    @Test
    fun testClipStackServicePersistsAndRestoresStateSkippingUntitledAndMissingFiles() {
        val project = fakeProject("/workspace")
        val service = ClipStackService(project)

        val fileA = FakeVirtualFile("/workspace/src/A.kt", "class A")
        val fileDeleted = FakeVirtualFile("/workspace/src/Deleted.kt", "class Deleted")
        val untitled = LightVirtualFile("Scratch.kt", "val x = 1")

        service.addItems(
            listOf(
                ClipItem(
                    id = "a-id",
                    file = fileA,
                    relativePath = "src/A.kt",
                    language = "kotlin",
                    isSnippet = false,
                    previewText = "Whole file",
                    addedAt = 1000L
                ),
                ClipItem(
                    id = "deleted-id",
                    file = fileDeleted,
                    relativePath = "src/Deleted.kt",
                    language = "kotlin",
                    isSnippet = false,
                    previewText = "Whole file",
                    addedAt = 1001L
                ),
                ClipItem(
                    id = "untitled-id",
                    file = untitled,
                    relativePath = "Scratch.kt",
                    language = "kotlin",
                    isSnippet = false,
                    previewText = "Whole file",
                    addedAt = 1002L
                ),
                ClipItem(
                    id = "snippet-id",
                    file = fileDeleted,
                    relativePath = "src/Deleted.kt",
                    language = "kotlin",
                    isSnippet = true,
                    lineRange = "lines 2-4",
                    snippetContent = "fun keepMe() = 42",
                    previewText = "fun keepMe() = 42",
                    addedAt = 1003L
                )
            )
        )

        val savedState = service.getState()
        // Untitled whole-file buffer must not be persisted
        assertEquals(3, savedState.items.size)
        assertTrue(savedState.items.none { it.id == "untitled-id" })

        // Simulate project reopen where Deleted.kt no longer exists on disk
        val restoredService = ClipStackService(project)
        val restoredCount = restoredService.loadStateWithResolver(savedState) { path ->
            if (path == "/workspace/src/A.kt") fileA else null
        }

        assertEquals(2, restoredCount)
        val restoredItems = restoredService.getItems()
        assertEquals(2, restoredItems.size)
        assertEquals("src/A.kt", restoredItems[0].relativePath)
        assertEquals(false, restoredItems[0].isSnippet)
        assertEquals("src/Deleted.kt", restoredItems[1].relativePath)
        assertEquals(true, restoredItems[1].isSnippet)
        assertEquals("fun keepMe() = 42", restoredItems[1].snippetContent)
    }

    @Test
    fun testBundleStoreNormalizesPathsAndRejectsTraversal() {
        assertEquals("src/auth/login.ts", BundleStore.normalizeRelativePath("src\\auth\\login.ts"))
        assertEquals("src/index.ts", BundleStore.normalizeRelativePath("./src/index.ts"))
        assertEquals("src/utils/a.ts", BundleStore.normalizeRelativePath("src//utils/./a.ts"))

        assertNull(BundleStore.normalizeRelativePath(""))
        assertNull(BundleStore.normalizeRelativePath("/etc/passwd"))
        assertNull(BundleStore.normalizeRelativePath("C:\\Users\\dev\\a.ts"))
        assertNull(BundleStore.normalizeRelativePath("../secret.ts"))
        assertNull(BundleStore.normalizeRelativePath("src/../../secret.ts"))
    }

    @Test
    fun testBundleStoreSaveReadDeleteAndCrossIdeCompatibility(@TempDir tempDir: Path) {
        val root = tempDir.toAbsolutePath().toString()
        assertTrue(BundleStore.readBundles(root) is BundleStore.BundleReadResult.NotFound)

        val saveRes = BundleStore.saveBundle(
            root,
            "auth-flow",
            listOf(
                BundleStore.BundleEntry(path = "src/auth/login.ts", isSnippet = false),
                BundleStore.BundleEntry(
                    path = "src/auth/token.ts",
                    isSnippet = true,
                    language = "typescript",
                    lineRange = "lines 10-20",
                    snippetContent = "export const ok = true;",
                    previewText = "export const ok = true;"
                )
            ),
            updatedAt = "2026-12-29T10:00:00.000Z"
        )
        assertTrue(saveRes is BundleStore.BundleWriteResult.Ok)

        val bundleFile = BundleStore.getBundleFilePath(root)
        assertTrue(Files.exists(bundleFile))
        val rawJson = Files.readString(bundleFile, StandardCharsets.UTF_8)
        assertTrue(rawJson.contains("\"version\": 1"))
        assertTrue(rawJson.contains("\"auth-flow\""))
        assertTrue(rawJson.contains("\"src/auth/login.ts\""))

        val readRes = BundleStore.readBundles(root)
        assertTrue(readRes is BundleStore.BundleReadResult.Ok)
        val bundles = (readRes as BundleStore.BundleReadResult.Ok).bundles
        assertEquals(1, bundles.size)
        assertEquals(2, bundles[0].entries.size)

        // Hydrate with one existing file and one missing file (for a whole-file entry)
        val existingFile = FakeVirtualFile(tempDir.resolve("src/auth/login.ts").toString(), "export {}")
        val bundleWithMissing = BundleStore.ClipBundle(
            name = "mixed",
            updatedAt = "2026-12-29T10:00:00.000Z",
            entries = listOf(
                BundleStore.BundleEntry(path = "src/auth/login.ts", isSnippet = false),
                BundleStore.BundleEntry(path = "src/auth/missing.ts", isSnippet = false)
            )
        )
        val hydrated = BundleStore.hydrateBundleEntries(
            root,
            bundleWithMissing,
            "Whole file"
        ) { path ->
            if (path.endsWith("login.ts")) existingFile else null
        }
        assertEquals(1, hydrated.items.size)
        assertEquals(1, hydrated.skippedMissingCount)
        assertEquals("src/auth/login.ts", hydrated.items[0].relativePath)

        // Delete bundle
        val delRes = BundleStore.deleteBundle(root, "auth-flow")
        assertTrue(delRes is BundleStore.BundleDeleteResult.Ok)
        assertEquals(true, (delRes as BundleStore.BundleDeleteResult.Ok).removed)
        assertEquals(0, delRes.bundles.size)
    }

    @Test
    fun testBundleStoreFailsSafelyOnMalformedJson(@TempDir tempDir: Path) {
        val root = tempDir.toAbsolutePath().toString()
        val bundleFile = BundleStore.getBundleFilePath(root)
        Files.createDirectories(bundleFile.parent)
        Files.writeString(bundleFile, "{ not valid json", StandardCharsets.UTF_8)

        val readRes = BundleStore.readBundles(root)
        assertTrue(readRes is BundleStore.BundleReadResult.Error)
    }

    @Test
    fun testCollectValidOpenFilesFiltersDirectoriesInvalidAndUntitledAndDeduplicates() {
        val fileA = FakeVirtualFile("/workspace/src/A.kt")
        val fileADup = FakeVirtualFile("/workspace/src/A.kt")
        val fileB = FakeVirtualFile("/workspace/src/B.kt")
        val invalidFile = FakeVirtualFile("/workspace/src/Invalid.kt", valid = false)
        val dirFile = FakeVirtualFile("/workspace/src", dir = true)
        val lightFile = LightVirtualFile("Scratch.kt", "println(1)")

        val collected = AddAllOpenTabsAction.collectValidOpenFiles(
            arrayOf(fileA, dirFile, invalidFile, lightFile, fileADup, fileB)
        )

        assertEquals(2, collected.size)
        assertEquals("/workspace/src/A.kt", collected[0].path)
        assertEquals("/workspace/src/B.kt", collected[1].path)
    }
}
