package com.symudo.blockclip

import com.intellij.openapi.vfs.VirtualFile
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import java.io.File
import java.io.InputStream
import java.io.OutputStream
import java.nio.file.Files

class GitDiffRunnerTest {

    private fun runGit(dir: File, vararg args: String) {
        val process = ProcessBuilder(listOf("git") + args)
            .directory(dir)
            .redirectErrorStream(true)
            .start()
        val output = process.inputStream.bufferedReader().readText()
        val code = process.waitFor()
        assertEquals(0, code, "git ${args.joinToString(" ")} failed: $output")
    }

    private fun createTempGitRepo(): File {
        val dir = Files.createTempDirectory("blockclip-gitdiff-kt-").toFile()
        runGit(dir, "init")
        runGit(dir, "config", "user.email", "test@example.com")
        runGit(dir, "config", "user.name", "BlockClip Test")
        return dir
    }

    private class SimpleVirtualFile(
        private val fileName: String,
        private val rawContent: String
    ) : VirtualFile() {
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
        override fun contentsToByteArray(): ByteArray = rawContent.toByteArray(Charsets.UTF_8)
        override fun getTimeStamp(): Long = 0
        override fun getLength(): Long = rawContent.toByteArray(Charsets.UTF_8).size.toLong()
        override fun refresh(asynchronous: Boolean, recursive: Boolean, postRunnable: Runnable?) {}
        override fun getInputStream(): InputStream = rawContent.byteInputStream(Charsets.UTF_8)
        override fun getExtension(): String = fileName.substringAfterLast('.', "")
    }

    @Test
    fun testParseDiffSectionFilePaths() {
        val simple = "diff --git a/src/App.kt b/src/App.kt\n--- a/src/App.kt\n+++ b/src/App.kt\n@@ -1 +1 @@\n-a\n+b"
        assertEquals(listOf("src/App.kt"), GitDiffRunner.parseDiffSectionFilePaths(simple))

        val withSpaces = "diff --git a/my dir/my file.kt b/my dir/my file.kt\n--- a/my dir/my file.kt\n+++ b/my dir/my file.kt"
        assertEquals(listOf("my dir/my file.kt"), GitDiffRunner.parseDiffSectionFilePaths(withSpaces))

        val renamed = "diff --git a/.env b/config.txt\nsimilarity index 100%\nrename from .env\nrename to config.txt"
        assertEquals(setOf(".env", "config.txt"), GitDiffRunner.parseDiffSectionFilePaths(renamed).toSet())
    }

    @Test
    fun testFilterSensitiveDiffSections() {
        val rawDiff = listOf(
            "diff --git a/src/Main.kt b/src/Main.kt",
            "--- a/src/Main.kt",
            "+++ b/src/Main.kt",
            "@@ -1 +1 @@",
            "-val a = 1",
            "+val a = 2",
            "diff --git a/.env b/.env",
            "--- a/.env",
            "+++ b/.env",
            "@@ -1 +1 @@",
            "+API_KEY=secret-value",
            "diff --git a/.env.example b/.env.example",
            "--- a/.env.example",
            "+++ b/.env.example",
            "@@ -1 +1 @@",
            "+API_KEY=example",
            "diff --git a/certs/server.pem b/certs/server.pem",
            "--- a/certs/server.pem",
            "+++ b/certs/server.pem",
            "@@ -1 +1 @@",
            "+-----BEGIN PRIVATE KEY-----"
        ).joinToString("\n")

        val filtered = GitDiffRunner.filterSensitiveDiffSections(rawDiff)
        assertEquals(2, filtered.includedFileCount)
        assertEquals(2, filtered.skippedSensitiveCount)
        assertTrue(filtered.filteredDiff.contains("src/Main.kt"))
        assertTrue(filtered.filteredDiff.contains(".env.example"))
        assertFalse(filtered.filteredDiff.contains("secret-value"))
        assertFalse(filtered.filteredDiff.contains("BEGIN PRIVATE KEY"))
    }

    @Test
    fun testAdaptiveFencesAndNulSanitization() {
        val formatted = GitDiffRunner.formatGitDiffOutput(
            scope = GitDiffScope.ALL,
            stagedDiff = "diff --git a/README.md b/README.md\n+```kt\n+val x = 1\u0000\n+```",
            unstagedDiff = "diff --git a/src/A.kt b/src/A.kt\n+val y = 2"
        )
        assertTrue(formatted.contains("Git Diff: Staged Changes\n\n````diff\n"))
        assertTrue(formatted.contains("Git Diff: Unstaged Changes\n\n```diff\n"))
        assertFalse(formatted.contains("\u0000"))
    }

    @Test
    fun testValidateRelativeGitPathsAndArgs() {
        val rootDir = Files.createTempDirectory("blockclip-root-").toFile()
        try {
            val validated = GitDiffRunner.validateRelativeGitPaths(
                rootDir.absolutePath,
                listOf(
                    File(rootDir, "src/A.kt").absolutePath,
                    File(rootDir, "src/A.kt").absolutePath,
                    File(rootDir, "../outside.kt").absolutePath,
                    "src/B.kt",
                    "../../etc/passwd"
                )
            )
            assertEquals(listOf("src/A.kt", "src/B.kt"), validated)
            assertEquals(
                listOf("-c", "core.quotepath=false", "diff", "--no-color", "--no-ext-diff", "--cached", "--", "src/A.kt", "src/B.kt"),
                GitDiffRunner.buildGitDiffArgs(GitDiffScope.STAGED, validated)
            )
        } finally {
            rootDir.deleteRecursively()
        }
    }

    @Test
    fun testRunGitDiffAgainstRealGitRepository() {
        val repoDir = createTempGitRepo()
        try {
            File(repoDir, "app.kt").writeText("val v = 1\n")
            File(repoDir, "other.kt").writeText("val o = 1\n")
            File(repoDir, ".env").writeText("TOKEN=init\n")
            runGit(repoDir, "add", ".")
            runGit(repoDir, "commit", "-m", "init")

            File(repoDir, "app.kt").writeText("val v = 2\n")
            File(repoDir, ".env").writeText("TOKEN=leaked\n")
            runGit(repoDir, "add", "app.kt", ".env")
            File(repoDir, "other.kt").writeText("val o = 2\n")

            val staged = GitDiffRunner.runGitDiff(repoDir, GitDiffScope.STAGED, maxLength = MarkdownFormatter.MAX_CONTENT_LENGTH)
            assertTrue(staged is GitDiffResult.Success)
            staged as GitDiffResult.Success
            assertEquals(1, staged.includedFileCount)
            assertEquals(1, staged.skippedSensitiveCount)
            assertTrue(staged.content.contains("Git Diff: Staged Changes"))
            assertTrue(staged.content.contains("val v = 2"))
            assertFalse(staged.content.contains("TOKEN=leaked"))

            val unstaged = GitDiffRunner.runGitDiff(repoDir, GitDiffScope.UNSTAGED, maxLength = MarkdownFormatter.MAX_CONTENT_LENGTH)
            assertTrue(unstaged is GitDiffResult.Success)
            unstaged as GitDiffResult.Success
            assertEquals(1, unstaged.includedFileCount)
            assertTrue(unstaged.content.contains("val o = 2"))

            val all = GitDiffRunner.runGitDiff(repoDir, GitDiffScope.ALL, maxLength = MarkdownFormatter.MAX_CONTENT_LENGTH)
            assertTrue(all is GitDiffResult.Success)
            all as GitDiffResult.Success
            assertEquals(2, all.includedFileCount)
            assertEquals(1, all.skippedSensitiveCount)
            assertTrue(all.content.contains("Git Diff: Staged Changes"))
            assertTrue(all.content.contains("Git Diff: Unstaged Changes"))

            val scoped = GitDiffRunner.runGitDiff(
                repoDir,
                GitDiffScope.ALL,
                filePaths = listOf(File(repoDir, "other.kt").absolutePath),
                maxLength = MarkdownFormatter.MAX_CONTENT_LENGTH
            )
            assertTrue(scoped is GitDiffResult.Success)
            scoped as GitDiffResult.Success
            assertEquals(1, scoped.includedFileCount)
            assertTrue(scoped.content.contains("other.kt"))
            assertFalse(scoped.content.contains("app.kt"))

            val tooLarge = GitDiffRunner.runGitDiff(repoDir, GitDiffScope.ALL, maxLength = 32L)
            assertTrue(tooLarge is GitDiffResult.TooLarge)
        } finally {
            repoDir.deleteRecursively()
        }
    }

    @Test
    fun testRunGitDiffNonGitDirectoryAndGitNotFound() {
        val nonGit = Files.createTempDirectory("blockclip-nongit-kt-").toFile()
        try {
            val res = GitDiffRunner.runGitDiff(nonGit, GitDiffScope.ALL, maxLength = MarkdownFormatter.MAX_CONTENT_LENGTH)
            assertTrue(res is GitDiffResult.NotAGitRepo)
        } finally {
            nonGit.deleteRecursively()
        }

        val notFound = GitDiffRunner.runGitDiff(
            cwd = File("."),
            scope = GitDiffScope.ALL,
            maxLength = MarkdownFormatter.MAX_CONTENT_LENGTH,
            executor = { _, _, _, _, _ -> GitExecResult.GitNotFound }
        )
        assertTrue(notFound is GitDiffResult.GitNotFound)
    }

    @Test
    fun testClipStackCombinesGitDiffSnapshotWithRegularFiles() {
        val diffBlock = GitDiffRunner.formatGitDiffOutput(
            scope = GitDiffScope.STAGED,
            stagedDiff = "diff --git a/src/A.kt b/src/A.kt\n+val ok = true"
        )
        val diffItem = ClipItem(
            id = "git-diff-1",
            file = null,
            relativePath = "Git Diff (Staged Changes)",
            language = "diff",
            isSnippet = true,
            lineRange = "Git Diff",
            snippetContent = diffBlock,
            previewText = "1 file(s)",
            estimatedTokens = MarkdownFormatter.estimateTokens(diffBlock),
            isRawBlock = true
        )
        val fileItem = ClipItem(
            id = "file-1",
            file = SimpleVirtualFile("Types.kt", "interface Foo { val id: String }"),
            relativePath = "src/Types.kt",
            language = "kotlin",
            isSnippet = false
        )

        val result = MarkdownFormatter.processClipItems(
            listOf(diffItem, fileItem),
            project = null,
            maxLength = MarkdownFormatter.MAX_CONTENT_LENGTH
        )
        assertEquals(2, result.processedCount)
        assertFalse(result.stoppedEarly)
        assertTrue(result.content.startsWith("Git Diff: Staged Changes\n\n```diff\n"))
        assertFalse(result.content.contains("File: Git Diff"))
        assertTrue(result.content.contains(MarkdownFormatter.BLOCK_SEPARATOR))
        assertTrue(result.content.contains("File: src/Types.kt\n\n```kotlin\ninterface Foo { val id: String }\n```\n"))
    }
}
