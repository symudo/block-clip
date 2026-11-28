package com.symudo.blockclip

import com.intellij.openapi.vfs.VirtualFile
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import org.junit.jupiter.api.io.TempDir
import java.io.File
import java.io.InputStream
import java.io.OutputStream

class GitIgnoreFilterTest {

    private class FsVirtualFile(private val file: File) : VirtualFile() {
        override fun getName(): String = file.name
        override fun getFileSystem() = throw UnsupportedOperationException()
        override fun getPath(): String = file.absolutePath.replace('\\', '/')
        override fun isWritable(): Boolean = false
        override fun isDirectory(): Boolean = file.isDirectory
        override fun isValid(): Boolean = file.exists()
        override fun getParent(): VirtualFile? = file.parentFile?.let { FsVirtualFile(it) }
        override fun getChildren(): Array<VirtualFile> =
            file.listFiles()?.map { FsVirtualFile(it) }?.toTypedArray() ?: emptyArray()
        override fun getOutputStream(requestor: Any?, newModificationStamp: Long, newTimeStamp: Long): OutputStream =
            throw UnsupportedOperationException()
        override fun contentsToByteArray(): ByteArray = file.readBytes()
        override fun getTimeStamp(): Long = file.lastModified()
        override fun getLength(): Long = file.length()
        override fun refresh(asynchronous: Boolean, recursive: Boolean, postRunnable: Runnable?) {}
        override fun getInputStream(): InputStream = file.inputStream()
    }

    @Test
    fun testDefaultIgnoredAndSensitiveRules(@TempDir tempDir: File) {
        val filter = GitIgnoreFilter(tempDir)

        assertTrue(filter.isIgnoredPath(".git", true))
        assertTrue(filter.isIgnoredPath("node_modules", true))
        assertTrue(filter.isIgnoredPath("packages/web/dist", true))
        assertTrue(filter.isIgnoredPath(".idea", true))
        assertTrue(filter.isIgnoredPath("pnpm-lock.yaml", false))

        assertTrue(filter.isIgnoredPath(".env", false))
        assertTrue(filter.isIgnoredPath(".env.production", false))
        assertTrue(filter.isIgnoredPath("certs/private.key", false))
        assertFalse(filter.isIgnoredPath(".env.example", false))
        assertFalse(filter.isIgnoredPath("src/main.ts", false))
    }

    @Test
    fun testCustomGitIgnoreRulesWithBracketsAndPathAnchoring(@TempDir tempDir: File) {
        val gitignoreFile = File(tempDir, ".gitignore")
        gitignoreFile.writeText(
            """
            # Comments
            *.log
            temp/
            !important.log
            src/generated/
            cache[1].dat
            **/snapshots/
            """.trimIndent()
        )

        val filter = GitIgnoreFilter(tempDir)
        filter.loadGitIgnore(gitignoreFile)

        assertTrue(filter.isIgnoredPath("debug.log", false))
        assertTrue(filter.isIgnoredPath("logs/error.log", false))
        assertFalse(filter.isIgnoredPath("important.log", false))

        // 目录规则 temp/ 忽略目录本身及其内部文件，不误伤同名普通文件
        assertTrue(filter.isIgnoredPath("temp", true))
        assertTrue(filter.isIgnoredPath("temp/a.txt", false))
        assertFalse(filter.isIgnoredPath("temp", false))

        // 含斜杠规则锚定在根目录
        assertTrue(filter.isIgnoredPath("src/generated", true))
        assertTrue(filter.isIgnoredPath("src/generated/api.ts", false))
        assertFalse(filter.isIgnoredPath("other/src/generated", true))

        // 含方括号文件名正确转义匹配
        assertTrue(filter.isIgnoredPath("cache[1].dat", false))
        assertFalse(filter.isIgnoredPath("cache1.dat", false))

        // **/ 规则同时命中根目录与任意深层目录
        assertTrue(filter.isIgnoredPath("snapshots", true))
        assertTrue(filter.isIgnoredPath("snapshots/a.snap", false))
        assertTrue(filter.isIgnoredPath("packages/ui/snapshots", true))
        assertTrue(filter.isIgnoredPath("packages/ui/snapshots/btn.snap", false))
    }

    @Test
    fun testNestedGitIgnoreNegationOverridesParentButNotSensitiveFiles(@TempDir tempDir: File) {
        // 根目录忽略所有 *.log
        File(tempDir, ".gitignore").writeText("\uFEFF*.log\n")
        val subDir = File(tempDir, "sub").apply { mkdirs() }
        // 子目录反选 important.log，并尝试反选敏感文件 .env（敏感文件必须依然被拦截）
        File(subDir, ".gitignore").writeText("!important.log\n!.env\n")

        File(subDir, "important.log").writeText("keep me")
        File(subDir, "debug.log").writeText("ignore me")
        File(subDir, ".env").writeText("SECRET=123")
        File(subDir, "App.kt").writeText("fun main() {}")

        val collected = GitIgnoreFilter.collectAllFiles(FsVirtualFile(tempDir), tempDir)
        val names = collected.map { it.name }.toSet()

        assertTrue(names.contains("important.log"), "Subdirectory negation rule should override parent *.log")
        assertTrue(names.contains("App.kt"))
        assertFalse(names.contains("debug.log"), "Non-negated log should stay ignored")
        assertFalse(names.contains(".env"), "Sensitive file must never be re-included by negation")
    }

    @Test
    fun testExternalFolderOutsideProjectBaseStillAppliesDefaultsAndLocalExclude(@TempDir tempDir: File) {
        val projectBase = File(tempDir, "projectA").apply { mkdirs() }
        val externalLib = File(tempDir, "shared-lib").apply { mkdirs() }

        File(externalLib, "node_modules/pkg").mkdirs()
        File(externalLib, "node_modules/pkg/index.js").writeText("module.exports = {}")
        File(externalLib, ".git/info").mkdirs()
        File(externalLib, ".git/info/exclude").writeText("*.local\n")
        File(externalLib, "secret.local").writeText("local only")
        File(externalLib, "util.ts").writeText("export const ok = true")

        val collected = GitIgnoreFilter.collectAllFiles(FsVirtualFile(externalLib), projectBase)
        val names = collected.map { it.name }.toSet()

        assertEquals(setOf("util.ts"), names)
    }

    @Test
    fun testExplicitlyCopyingIgnoredFolderAndGitExcludePrecedence(@TempDir tempDir: File) {
        // 验证 .git/info/exclude 优先级高于根 .gitignore
        File(tempDir, ".gitignore").writeText("*.log\n")
        File(tempDir, ".git/info").mkdirs()
        File(tempDir, ".git/info/exclude").writeText("!override.log\n")
        File(tempDir, "override.log").writeText("keep")
        File(tempDir, "other.log").writeText("skip")

        val rootCollected = GitIgnoreFilter.collectAllFiles(FsVirtualFile(tempDir), tempDir).map { it.name }.toSet()
        assertTrue(rootCollected.contains("override.log"), ".git/info/exclude should override root .gitignore")
        assertFalse(rootCollected.contains("other.log"))

        // 验证主动复制自身被默认规则忽略的目录（如 dist）时，其内部有效代码不会被全部过滤为空
        val distDir = File(tempDir, "dist").apply { mkdirs() }
        File(distDir, "bundle.js").writeText("console.log(1)")
        File(distDir, "node_modules/a").mkdirs()
        File(distDir, "node_modules/a/b.js").writeText("ignored")

        val distCollected = GitIgnoreFilter.collectAllFiles(FsVirtualFile(distDir), tempDir).map { it.name }.toSet()
        assertEquals(setOf("bundle.js"), distCollected)
    }
}
