package com.symudo.blockclip

import com.intellij.openapi.progress.ProcessCanceledException
import com.intellij.openapi.progress.ProgressIndicator
import com.intellij.openapi.vfs.VFileProperty
import com.intellij.openapi.vfs.VirtualFile
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertThrows
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import org.junit.jupiter.api.io.TempDir
import java.io.File
import java.io.InputStream
import java.io.OutputStream
import java.lang.reflect.Proxy
import java.nio.file.Files
import java.text.MessageFormat
import java.util.Properties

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
    fun testGitIgnoreEscapeAndWhitespaceParsing(@TempDir tempDir: File) {
        val gitignoreFile = File(tempDir, ".gitignore")
        gitignoreFile.writeText(
            listOf(
                " foo\\  ",
                " foo\\\\  ",
                "my\\ file.log",
                "   temp.log ",
                "\\#notes.txt",
                "\\!important.txt",
                "*.keep",
                "!  keep.keep",
                "a\\*b.txt",
                "a\\?b.txt",
                "a\\\\b",
                "escaped_slash\\/",
                "   "
            ).joinToString("\n")
        )

        val filter = GitIgnoreFilter(tempDir, includeDefaults = false)
        assertTrue(filter.loadGitIgnore(gitignoreFile))

        // Escaped trailing space with leading space and unescaped trailing space: " foo\  " -> " foo "
        assertTrue(filter.isIgnoredPath(" foo ", false))
        assertTrue(filter.isIgnoredPath("sub/ foo ", false))
        assertFalse(filter.isIgnoredPath("foo", false))
        assertFalse(filter.isIgnoredPath(" foo", false))
        assertFalse(filter.isIgnoredPath("foo ", false))
        assertFalse(filter.isIgnoredPath(" foo  ", false))

        // Even backslashes before trailing spaces strip the trailing spaces and do not treat \ as /
        assertFalse(filter.isIgnoredPath(" foo/", false))
        assertFalse(filter.isIgnoredPath(" foo\\", false))

        // Escaped internal space is not converted to / and does not anchor to root
        assertTrue(filter.isIgnoredPath("my file.log", false))
        assertTrue(filter.isIgnoredPath("sub/my file.log", false))
        assertFalse(filter.isIgnoredPath("my/ file.log", false))

        // Leading spaces are preserved while unescaped trailing spaces are stripped
        assertTrue(filter.isIgnoredPath("   temp.log", false))
        assertTrue(filter.isIgnoredPath("nested/   temp.log", false))
        assertFalse(filter.isIgnoredPath("temp.log", false))
        assertFalse(filter.isIgnoredPath("   temp.log ", false))

        // Escaped leading # and ! match literal filenames rather than comments or negations
        assertTrue(filter.isIgnoredPath("#notes.txt", false))
        assertTrue(filter.isIgnoredPath("sub/#notes.txt", false))
        assertFalse(filter.isIgnoredPath("notes.txt", false))
        assertTrue(filter.isIgnoredPath("!important.txt", false))
        assertTrue(filter.isIgnoredPath("sub/!important.txt", false))
        assertFalse(filter.isIgnoredPath("important.txt", false))

        // Negated rule preserves leading spaces after !
        assertFalse(filter.isIgnoredPath("  keep.keep", false))
        assertFalse(filter.isIgnoredPath("sub/  keep.keep", false))
        assertTrue(filter.isIgnoredPath("keep.keep", false))

        // Escaped wildcards match literally
        assertTrue(filter.isIgnoredPath("a*b.txt", false))
        assertTrue(filter.isIgnoredPath("sub/a*b.txt", false))
        assertFalse(filter.isIgnoredPath("axxb.txt", false))
        assertTrue(filter.isIgnoredPath("a?b.txt", false))
        assertTrue(filter.isIgnoredPath("sub/a?b.txt", false))
        assertFalse(filter.isIgnoredPath("axb.txt", false))

        // Escaped backslash does not turn into a path separator
        assertFalse(filter.isIgnoredPath("a/b", false))

        // Escaped trailing slash is not treated as a directory-only suffix
        assertFalse(filter.isIgnoredPath("escaped_slash", true))
        assertFalse(filter.isIgnoredPath("escaped_slash/file.txt", false))

        // Even backslashes before trailing spaces compile cleanly; dangling trailing backslash is rejected
        val evenBackslashFile = File(tempDir, ".gitignore-even")
        evenBackslashFile.writeText("\\\\\n")
        val evenFilter = GitIgnoreFilter(tempDir, includeDefaults = false)
        assertTrue(evenFilter.loadGitIgnore(evenBackslashFile))
        assertFalse(evenFilter.isIgnoredPath("/", false))

        val evenTrailingSpacesFile = File(tempDir, ".gitignore-even-spaces")
        evenTrailingSpacesFile.writeText(" foo\\\\  \n")
        val evenTrailingFilter = GitIgnoreFilter(tempDir, includeDefaults = false)
        assertTrue(evenTrailingFilter.loadGitIgnore(evenTrailingSpacesFile))
        assertFalse(evenTrailingFilter.isIgnoredPath(" foo ", false))
        assertFalse(evenTrailingFilter.isIgnoredPath(" foo", false))

        val danglingBackslashFile = File(tempDir, ".gitignore-dangling")
        danglingBackslashFile.writeText("trailing\\\nodd\\\\\\\n")
        val danglingFilter = GitIgnoreFilter(tempDir, includeDefaults = false)
        assertFalse(danglingFilter.loadGitIgnore(danglingBackslashFile))
        assertFalse(danglingFilter.isIgnoredPath("trailing", false))
        assertFalse(danglingFilter.isIgnoredPath("trailing/", true))
        assertFalse(danglingFilter.isIgnoredPath("odd", false))

        // UTF-8 BOM is stripped only from line 1, not subsequent lines
        val bomFile = File(tempDir, ".gitignore-bom")
        bomFile.writeText("\uFEFFfirst.tmp\n\uFEFFsecond.tmp\n")
        val bomFilter = GitIgnoreFilter(tempDir, includeDefaults = false)
        assertTrue(bomFilter.loadGitIgnore(bomFile))
        assertTrue(bomFilter.isIgnoredPath("first.tmp", false))
        assertFalse(bomFilter.isIgnoredPath("second.tmp", false))
        assertTrue(bomFilter.isIgnoredPath("\uFEFFsecond.tmp", false))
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

    private class PathVirtualFile(
        private val rawPath: String,
        private val dir: Boolean = false,
        private val valid: Boolean = true
    ) : VirtualFile() {
        override fun getName(): String = rawPath.replace('\\', '/').substringAfterLast('/')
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

    @Test
    fun testDeduplicateFilesPreservesOrderAndRespectsCaseSensitivity() {
        val winUpper = PathVirtualFile("D:\\Proj\\Src\\App.kt")
        val winLower = PathVirtualFile("d:/proj/src/app.kt")
        val other = PathVirtualFile("D:\\Proj\\Src\\Util.kt")

        val caseInsensitiveResult = GitIgnoreFilter.deduplicateFiles(
            listOf(winUpper, other, winLower),
            caseInsensitive = true
        )
        assertEquals(listOf(winUpper, other), caseInsensitiveResult)

        val unixUpper = PathVirtualFile("/proj/src/App.kt")
        val unixLower = PathVirtualFile("/proj/src/app.kt")
        val unixDup = PathVirtualFile("/proj/src/App.kt")

        val caseSensitiveResult = GitIgnoreFilter.deduplicateFiles(
            listOf(unixUpper, unixLower, unixDup),
            caseInsensitive = false
        )
        assertEquals(listOf(unixUpper, unixLower), caseSensitiveResult)
        assertEquals(emptyList<VirtualFile>(), GitIgnoreFilter.deduplicateFiles(emptyList()))
    }

    @Test
    fun testCollectFilesFromTargetsMultiFolderMixedAndOverlapDeduplication(@TempDir tempDir: File) {
        File(tempDir, ".gitignore").writeText("*.log\n")

        val srcDir = File(tempDir, "src").apply { mkdirs() }
        val subDir = File(srcDir, "sub").apply { mkdirs() }
        val docsDir = File(tempDir, "docs").apply { mkdirs() }
        val ignoredDir = File(srcDir, "node_modules/pkg").apply { mkdirs() }
        val distDir = File(tempDir, "dist").apply { mkdirs() }

        val mainKt = File(srcDir, "Main.kt").apply { writeText("fun main() {}") }
        val helperKt = File(subDir, "Helper.kt").apply { writeText("fun help() {}") }
        File(srcDir, "trace.log").writeText("ignored inside dir")
        File(srcDir, ".env").writeText("SECRET=1")
        File(ignoredDir, "dep.js").writeText("ignored dep")
        val guideMd = File(docsDir, "guide.md").apply { writeText("# Guide") }
        val explicitLog = File(tempDir, "explicit.log").apply { writeText("explicitly selected") }
        val explicitEnv = File(tempDir, ".env").apply { writeText("EXPLICIT_ENV=1") }
        val distBundle = File(distDir, "bundle.js").apply { writeText("console.log(1)") }

        // 1. 混合多选：显式文件 + 父目录 + 重叠子文件 + 重叠子目录 + 另一个目录 + 显式选中忽略目录 + 无效条目
        val invalidEntry = PathVirtualFile("${tempDir.absolutePath}/deleted.kt", valid = false)
        val targets = listOf(
            FsVirtualFile(explicitLog),
            FsVirtualFile(srcDir),
            FsVirtualFile(mainKt),
            FsVirtualFile(subDir),
            FsVirtualFile(docsDir),
            FsVirtualFile(explicitEnv),
            FsVirtualFile(distDir),
            invalidEntry
        )

        val collected = GitIgnoreFilter.collectFilesFromTargets(targets, tempDir)
        val collectedKeys = collected.map { MarkdownFormatter.normalizePathKey(it.path) }

        // 绝无重复路径
        assertEquals(collectedKeys.distinct(), collectedKeys)

        val expectedSet = setOf(
            MarkdownFormatter.normalizePathKey(explicitLog.absolutePath),
            MarkdownFormatter.normalizePathKey(mainKt.absolutePath),
            MarkdownFormatter.normalizePathKey(helperKt.absolutePath),
            MarkdownFormatter.normalizePathKey(guideMd.absolutePath),
            MarkdownFormatter.normalizePathKey(explicitEnv.absolutePath),
            MarkdownFormatter.normalizePathKey(distBundle.absolutePath)
        )
        assertEquals(expectedSet, collectedKeys.toSet())
        // 显式先选中的文件排在首位，保持选择顺序
        assertEquals(MarkdownFormatter.normalizePathKey(explicitLog.absolutePath), collectedKeys.first())

        // 2. 先选文件再选其父目录：保序保留首个且不重复
        val reverseCollected = GitIgnoreFilter.collectFilesFromTargets(
            listOf(FsVirtualFile(mainKt), FsVirtualFile(srcDir)),
            tempDir
        )
        val reverseKeys = reverseCollected.map { MarkdownFormatter.normalizePathKey(it.path) }
        assertEquals(reverseKeys.distinct(), reverseKeys)
        assertEquals(MarkdownFormatter.normalizePathKey(mainKt.absolutePath), reverseKeys.first())
        assertTrue(reverseKeys.contains(MarkdownFormatter.normalizePathKey(helperKt.absolutePath)))
        assertEquals(2, reverseKeys.size)
    }

    @Test
    fun testCollectFilesFromTargetsPropagatesCancellationAndReportsProgress(@TempDir tempDir: File) {
        val dirA = File(tempDir, "dirA").apply { mkdirs() }
        val dirB = File(tempDir, "dirB").apply { mkdirs() }
        for (i in 1..15) {
            File(dirA, "a$i.kt").writeText("val a$i = $i")
            File(dirB, "b$i.kt").writeText("val b$i = $i")
        }

        fun createTestIndicator(
            reportedTexts: MutableList<String> = mutableListOf(),
            cancelAfterChecks: Int? = null
        ): ProgressIndicator {
            var checkCount = 0
            return Proxy.newProxyInstance(
                ProgressIndicator::class.java.classLoader,
                arrayOf(ProgressIndicator::class.java)
            ) { _, method, args ->
                when (method.name) {
                    "checkCanceled" -> {
                        checkCount++
                        if (cancelAfterChecks != null && checkCount > cancelAfterChecks) {
                            throw ProcessCanceledException()
                        }
                        null
                    }
                    "isCanceled" -> cancelAfterChecks != null && checkCount >= cancelAfterChecks
                    "setText2" -> {
                        val text = args?.firstOrNull() as? String
                        if (text != null) reportedTexts.add(text)
                        null
                    }
                    "isIndeterminate", "isRunning", "isModal", "isPopupWasShown", "isShowing" -> false
                    "getFraction" -> 0.0
                    else -> null
                }
            } as ProgressIndicator
        }

        val reportedTexts = mutableListOf<String>()
        val trackingIndicator = createTestIndicator(reportedTexts = reportedTexts)
        val collected = GitIgnoreFilter.collectFilesFromTargets(
            listOf(FsVirtualFile(dirA), FsVirtualFile(dirB)),
            tempDir,
            indicator = trackingIndicator
        )
        assertEquals(30, collected.size)
        // 验证跨目录累计计数：首次在 1，第二次在 21（而非在 dirB 重置回 1）
        assertEquals(listOf("Scanning (1)...", "Scanning (21)..."), reportedTexts)

        // 验证立即取消与扫描中途取消均抛出 ProcessCanceledException，绝不吞掉
        assertThrows(ProcessCanceledException::class.java) {
            GitIgnoreFilter.collectFilesFromTargets(
                listOf(FsVirtualFile(dirA), FsVirtualFile(dirB)),
                tempDir,
                indicator = createTestIndicator(cancelAfterChecks = 0)
            )
        }
        assertThrows(ProcessCanceledException::class.java) {
            GitIgnoreFilter.collectFilesFromTargets(
                listOf(FsVirtualFile(dirA), FsVirtualFile(dirB)),
                tempDir,
                indicator = createTestIndicator(cancelAfterChecks = 5)
            )
        }
    }

    @Test
    fun testSkipsSymbolicLinksDuringRecursiveTraversal(@TempDir tempDir: File) {
        val workspaceDir = File(tempDir, "workspace").apply { mkdirs() }
        val docsDir = File(workspaceDir, "docs").apply { mkdirs() }
        val nestedDir = File(docsDir, "nested").apply { mkdirs() }
        val outsideDir = File(tempDir, "outside").apply { mkdirs() }
        val outsideSubDir = File(outsideDir, "sub").apply { mkdirs() }

        val legitFile = File(docsDir, "legit.txt").apply { writeText("legit_content") }
        val nestedFile = File(nestedDir, "inner.kt").apply { writeText("val inner = 1") }
        val envFile = File(workspaceDir, ".env").apply { writeText("SECRET_KEY=sensitive_env_symlink_bypass") }
        val outsideFile = File(outsideDir, "secret.txt").apply { writeText("outside_file_symlink") }
        File(outsideSubDir, "leak.txt").writeText("outside_dir_symlink")

        val fileSymlink = File(docsDir, "note.txt").toPath()
        val envSymlink = File(docsDir, "config.txt").toPath()
        val dirSymlink = File(docsDir, "ext").toPath()

        Files.createSymbolicLink(fileSymlink, outsideFile.toPath())
        Files.createSymbolicLink(envSymlink, envFile.toPath())
        Files.createSymbolicLink(dirSymlink, outsideSubDir.toPath())

        val collected = GitIgnoreFilter.collectAllFiles(FsVirtualFile(docsDir), workspaceDir)
        val collectedKeys = collected.map { MarkdownFormatter.normalizePathKey(it.path) }.toSet()

        assertEquals(
            setOf(
                MarkdownFormatter.normalizePathKey(legitFile.absolutePath),
                MarkdownFormatter.normalizePathKey(nestedFile.absolutePath)
            ),
            collectedKeys,
            "Only regular files inside docs should be collected; symlinks must be skipped"
        )

        val collectedViaTargets = GitIgnoreFilter.collectFilesFromTargets(listOf(FsVirtualFile(docsDir)), workspaceDir)
        val targetKeys = collectedViaTargets.map { MarkdownFormatter.normalizePathKey(it.path) }.toSet()
        assertEquals(collectedKeys, targetKeys)

        // Starting folder that is itself a symlink pointing outside the workspace root must be skipped
        val directSymlinkFolderCollected = GitIgnoreFilter.collectAllFiles(FsVirtualFile(dirSymlink.toFile()), workspaceDir)
        assertTrue(directSymlinkFolderCollected.isEmpty(), "Symlink starting folder must not be traversed")

        // Also verify VFileProperty.SYMLINK flag is respected even for virtual files
        val vfsSymlinkChild = object : VirtualFile() {
            override fun getName(): String = "virtual-link.txt"
            override fun getFileSystem() = throw UnsupportedOperationException()
            override fun getPath(): String = "${docsDir.absolutePath}/virtual-link.txt"
            override fun isWritable(): Boolean = false
            override fun isDirectory(): Boolean = false
            override fun isValid(): Boolean = true
            override fun `is`(property: VFileProperty): Boolean = property == VFileProperty.SYMLINK
            override fun getParent(): VirtualFile? = null
            override fun getChildren(): Array<VirtualFile> = emptyArray()
            override fun getOutputStream(requestor: Any?, newModificationStamp: Long, newTimeStamp: Long): OutputStream =
                throw UnsupportedOperationException()
            override fun contentsToByteArray(): ByteArray = "virtual_symlink".toByteArray()
            override fun getTimeStamp(): Long = 0
            override fun getLength(): Long = 0
            override fun refresh(asynchronous: Boolean, recursive: Boolean, postRunnable: Runnable?) {}
            override fun getInputStream(): InputStream = throw UnsupportedOperationException()
        }
        val dirWithVfsSymlink = object : VirtualFile() {
            override fun getName(): String = docsDir.name
            override fun getFileSystem() = throw UnsupportedOperationException()
            override fun getPath(): String = docsDir.absolutePath.replace('\\', '/')
            override fun isWritable(): Boolean = false
            override fun isDirectory(): Boolean = true
            override fun isValid(): Boolean = true
            override fun getParent(): VirtualFile? = null
            override fun getChildren(): Array<VirtualFile> = arrayOf(FsVirtualFile(legitFile), vfsSymlinkChild)
            override fun getOutputStream(requestor: Any?, newModificationStamp: Long, newTimeStamp: Long): OutputStream =
                throw UnsupportedOperationException()
            override fun contentsToByteArray(): ByteArray = ByteArray(0)
            override fun getTimeStamp(): Long = 0
            override fun getLength(): Long = 0
            override fun refresh(asynchronous: Boolean, recursive: Boolean, postRunnable: Runnable?) {}
            override fun getInputStream(): InputStream = throw UnsupportedOperationException()
        }
        val vfsCollected = GitIgnoreFilter.collectAllFiles(dirWithVfsSymlink, workspaceDir)
        assertEquals(listOf("legit.txt"), vfsCollected.map { it.name })
    }

    @Test
    fun testResourceBundlesKeysAndMessageFormatIntegrity() {
        val enProps = Properties()
        val zhProps = Properties()
        javaClass.classLoader.getResourceAsStream("messages/BlockClipBundle.properties")!!.reader(Charsets.UTF_8)
            .use { enProps.load(it) }
        javaClass.classLoader.getResourceAsStream("messages/BlockClipBundle_zh_CN.properties")!!.reader(Charsets.UTF_8)
            .use { zhProps.load(it) }

        assertEquals(enProps.stringPropertyNames(), zhProps.stringPropertyNames(), "EN and ZH bundle keys must match")

        // 校验每条含占位符的文案都可被 MessageFormat 正常格式化且不被裸单引号破坏
        val placeholderRegex = Regex("\\{(\\d+)}")
        for (key in enProps.stringPropertyNames()) {
            val enVal = enProps.getProperty(key)
            val zhVal = zhProps.getProperty(key)
            val enPlaceholders = placeholderRegex.findAll(enVal).map { it.groupValues[1] }.toSet()
            val zhPlaceholders = placeholderRegex.findAll(zhVal).map { it.groupValues[1] }.toSet()
            assertEquals(enPlaceholders, zhPlaceholders, "Placeholders mismatch for key: $key")

            if (enPlaceholders.isNotEmpty()) {
                val maxIdx = enPlaceholders.maxOf { it.toInt() }
                val args = Array<Any>(maxIdx + 1) { i -> "ARG_$i" }
                val formattedEn = MessageFormat.format(enVal, *args)
                val formattedZh = MessageFormat.format(zhVal, *args)
                for (i in 0..maxIdx) {
                    assertTrue(formattedEn.contains("ARG_$i"), "EN MessageFormat dropped placeholder {$i} for key: $key -> $formattedEn")
                    assertTrue(formattedZh.contains("ARG_$i"), "ZH MessageFormat dropped placeholder {$i} for key: $key -> $formattedZh")
                }
            }
        }
    }

    @Test
    fun testPathologicalGlobPatternsRunInLinearTime(@TempDir tempDir: File) {
        val gitignoreFile = File(tempDir, ".gitignore")
        val repeatedDoubleStarSlash = "**/".repeat(25) + "nonexistent.txt"
        val repeatedMixedDoubleStar = "**/".repeat(10) + "a/" + "**/".repeat(10) + "b/" + "**/".repeat(10) + "z.log"
        val alternatingSingleStar = "a*".repeat(24) + "b"
        val leadingSingleStarChain = "*a".repeat(24) + "*z"
        val collapsedStars = "*".repeat(40) + "target.tmp"
        val collapsedDoubleStarDir = "**/".repeat(30) + "snapshots/"

        gitignoreFile.writeText(
            listOf(
                repeatedDoubleStarSlash,
                repeatedMixedDoubleStar,
                alternatingSingleStar,
                leadingSingleStarChain,
                collapsedStars,
                collapsedDoubleStarDir
            ).joinToString("\n")
        )

        val filter = GitIgnoreFilter(tempDir, includeDefaults = false)
        assertTrue(filter.loadGitIgnore(gitignoreFile))

        val deepNonMatchingPath = (1..40).joinToString("/") { "dir$it" } + "/file.kt"
        val deepWithABNonMatching = "a/" + (1..25).joinToString("/") { "a" } + "/b/" + (1..25).joinToString("/") { "b" } + "/c.kt"
        val repeatedANonMatching = "a".repeat(80) + "c"
        val nestedRepeatedANonMatching = "pkg/sub/" + "a".repeat(80) + "c"

        val startNanos = System.nanoTime()
        assertFalse(filter.isIgnoredPath(deepNonMatchingPath, false))
        assertFalse(filter.isIgnoredPath(deepWithABNonMatching, false))
        assertFalse(filter.isIgnoredPath(repeatedANonMatching, false))
        assertFalse(filter.isIgnoredPath(nestedRepeatedANonMatching, false))
        val elapsedMs = (System.nanoTime() - startNanos) / 1_000_000L

        assertTrue(elapsedMs < 500L, "Glob evaluation should finish in linear time (<500ms), took ${elapsedMs}ms")

        // Collapsed wildcards still preserve expected matching semantics
        assertTrue(filter.isIgnoredPath("packages/ui/snapshots/btn.snap", false))
        assertTrue(filter.isIgnoredPath("snapshots", true))
        assertFalse(filter.isIgnoredPath("snapshots", false))
        assertTrue(filter.isIgnoredPath("foo/bar/my_target.tmp", false))
    }

    @Test
    fun testGlobMatcherSemanticsEdgeCases(@TempDir tempDir: File) {
        val gitignoreFile = File(tempDir, ".gitignore")
        gitignoreFile.writeText(
            """
            a/**/b
            foo/**
            file?.txt
            /root.log
            a+b(c)$^{1,2}.txt
            onlydir/
            """.trimIndent()
        )

        val filter = GitIgnoreFilter(tempDir, includeDefaults = false)
        assertTrue(filter.loadGitIgnore(gitignoreFile))

        // a/**/b matches 0 or more intermediate directories, anchored to root
        assertTrue(filter.isIgnoredPath("a/b", false))
        assertTrue(filter.isIgnoredPath("a/x/b", false))
        assertTrue(filter.isIgnoredPath("a/x/y/b", false))
        assertFalse(filter.isIgnoredPath("a/xb", false))
        assertFalse(filter.isIgnoredPath("prefix/a/b", false))

        // foo/** matches anything inside foo/, not foo itself
        assertTrue(filter.isIgnoredPath("foo/a.txt", false))
        assertTrue(filter.isIgnoredPath("foo/sub/b.txt", false))
        assertFalse(filter.isIgnoredPath("foo", true))
        assertFalse(filter.isIgnoredPath("bar/foo/a.txt", false))

        // ? matches exactly one non-slash character
        assertTrue(filter.isIgnoredPath("file1.txt", false))
        assertTrue(filter.isIgnoredPath("sub/fileA.txt", false))
        assertFalse(filter.isIgnoredPath("file.txt", false))
        assertFalse(filter.isIgnoredPath("file12.txt", false))
        assertFalse(filter.isIgnoredPath("file/.txt", false))

        // Leading slash anchors to root
        assertTrue(filter.isIgnoredPath("root.log", false))
        assertFalse(filter.isIgnoredPath("sub/root.log", false))

        // Regex metacharacters match literally
        assertTrue(filter.isIgnoredPath("a+b(c)$^{1,2}.txt", false))
        assertFalse(filter.isIgnoredPath("aaab(c).txt", false))

        // Directory-only rule matches directory & descendants, not same-named file
        assertTrue(filter.isIgnoredPath("onlydir", true))
        assertTrue(filter.isIgnoredPath("onlydir/child.txt", false))
        assertTrue(filter.isIgnoredPath("nested/onlydir/child.txt", false))
        assertFalse(filter.isIgnoredPath("onlydir", false))
        assertFalse(filter.isIgnoredPath("nested/onlydir", false))
    }

    @Test
    fun testDefensiveRuleLimitsPreventResourceExhaustion(@TempDir tempDir: File) {
        val gitignoreFile = File(tempDir, ".gitignore")
        val oversizedLine = "x".repeat(GitIgnoreFilter.MAX_LINE_LENGTH + 100) + ".tmp"
        val excessiveWildcards = "a?".repeat(GitIgnoreFilter.MAX_WILDCARDS_PER_PATTERN + 10)
        val lines = buildList {
            add(oversizedLine)
            add(excessiveWildcards)
            add("valid_first.tmp")
            for (i in 1..GitIgnoreFilter.MAX_RULES_PER_FILE + 50) {
                add("rule_$i.gen")
            }
        }
        gitignoreFile.writeText(lines.joinToString("\n"))

        val filter = GitIgnoreFilter(tempDir, includeDefaults = false)
        assertTrue(filter.loadGitIgnore(gitignoreFile))

        assertTrue(filter.isIgnoredPath("valid_first.tmp", false))
        assertTrue(filter.isIgnoredPath("rule_1.gen", false))
        assertFalse(filter.isIgnoredPath(oversizedLine, false))
        assertFalse(filter.isIgnoredPath("rule_${GitIgnoreFilter.MAX_RULES_PER_FILE + 50}.gen", false))
    }

    @Test
    fun testDirectoryNegationDoesNotLeakDescendants(@TempDir tempDir: File) {
        // 1. Allowlist .gitignore: *, !src/, !src/keep.ts
        val allowlistGi = File(tempDir, ".gitignore.allowlist")
        allowlistGi.writeText(
            """
            *
            !src/
            !src/keep.ts
            """.trimIndent()
        )
        val allowlistFilter = GitIgnoreFilter(tempDir, includeDefaults = false)
        assertTrue(allowlistFilter.loadGitIgnore(allowlistGi))

        assertFalse(allowlistFilter.isIgnoredPath("src", true))
        assertTrue(allowlistFilter.isIgnoredPath("src", false), "Directory-only negation !src/ must not un-ignore a regular file named src")
        assertTrue(allowlistFilter.isIgnoredPath("src/secret.tmp", false))
        assertFalse(allowlistFilter.isIgnoredPath("src/keep.ts", false))
        assertTrue(allowlistFilter.isIgnoredPath("src/sub", true))
        assertTrue(allowlistFilter.isIgnoredPath("src/sub/nested.ts", false))
        assertTrue(allowlistFilter.isIgnoredPath("src/.env", false))

        // 2. Allowlist missing !src/ keeps src/keep.ts ignored because parent directory src is ignored
        val missingParentNegationGi = File(tempDir, ".gitignore.missing-parent")
        missingParentNegationGi.writeText(
            """
            *
            !src/keep.ts
            """.trimIndent()
        )
        val missingParentFilter = GitIgnoreFilter(tempDir, includeDefaults = false)
        assertTrue(missingParentFilter.loadGitIgnore(missingParentNegationGi))

        assertTrue(missingParentFilter.isIgnoredPath("src", true))
        assertTrue(missingParentFilter.isIgnoredPath("src/keep.ts", false))

        // 3. Extension ignore with directory-only negation: *.log + !logs/
        val extDirNegGi = File(tempDir, ".gitignore.ext-dir")
        extDirNegGi.writeText(
            """
            *.log
            !logs/
            """.trimIndent()
        )
        val extDirNegFilter = GitIgnoreFilter(tempDir, includeDefaults = false)
        assertTrue(extDirNegFilter.loadGitIgnore(extDirNegGi))

        assertFalse(extDirNegFilter.isIgnoredPath("logs", true))
        assertTrue(extDirNegFilter.isIgnoredPath("logs/debug.log", false))
        assertFalse(extDirNegFilter.isIgnoredPath("logs/app.txt", false))

        // 4. Extension ignore with non-directory negation: *.log + !logs
        val extNonDirNegGi = File(tempDir, ".gitignore.ext-nondir")
        extNonDirNegGi.writeText(
            """
            *.log
            !logs
            """.trimIndent()
        )
        val extNonDirNegFilter = GitIgnoreFilter(tempDir, includeDefaults = false)
        assertTrue(extNonDirNegFilter.loadGitIgnore(extNonDirNegGi))

        assertFalse(extNonDirNegFilter.isIgnoredPath("logs", true))
        assertFalse(extNonDirNegFilter.isIgnoredPath("logs", false))
        assertTrue(extNonDirNegFilter.isIgnoredPath("logs/debug.log", false))
        assertFalse(extNonDirNegFilter.isIgnoredPath("logs/app.txt", false))

        // 5. Ignored parent directory without negation vs un-ignored parent directory
        val ignoredDirGi = File(tempDir, ".gitignore.ignored-dir")
        ignoredDirGi.writeText(
            """
            build/
            !build/keep.txt
            """.trimIndent()
        )
        val ignoredDirFilter = GitIgnoreFilter(tempDir, includeDefaults = false)
        assertTrue(ignoredDirFilter.loadGitIgnore(ignoredDirGi))
        assertTrue(ignoredDirFilter.isIgnoredPath("build", true))
        assertTrue(ignoredDirFilter.isIgnoredPath("build/keep.txt", false))

        val reIncludedDirGi = File(tempDir, ".gitignore.reincluded-dir")
        reIncludedDirGi.writeText(
            """
            build/
            !build/
            """.trimIndent()
        )
        val reIncludedDirFilter = GitIgnoreFilter(tempDir, includeDefaults = false)
        assertTrue(reIncludedDirFilter.loadGitIgnore(reIncludedDirGi))
        assertFalse(reIncludedDirFilter.isIgnoredPath("build", true))
        assertFalse(reIncludedDirFilter.isIgnoredPath("build/other.txt", false))
    }

    @Test
    fun testRecursiveCollectionMatchesGitForNegationScenarios(@TempDir tempDir: File) {
        // Scenario A: Allowlist repo (*, !src/, !src/keep.ts)
        val allowlistRepo = File(tempDir, "allowlist").apply { mkdirs() }
        File(allowlistRepo, ".gitignore").writeText("*\n!src/\n!src/keep.ts\n")
        val srcDir = File(allowlistRepo, "src").apply { mkdirs() }
        File(srcDir, "keep.ts").writeText("export const ok = true")
        File(srcDir, "secret.tmp").writeText("do not leak")
        File(srcDir, ".env").writeText("SECRET=1")
        File(allowlistRepo, "root.txt").writeText("ignored root")

        val allowlistCollected = GitIgnoreFilter.collectAllFiles(FsVirtualFile(allowlistRepo), allowlistRepo)
            .map { it.path.removePrefix("${allowlistRepo.absolutePath.replace('\\', '/')}/") }
            .toSet()
        assertEquals(setOf("src/keep.ts"), allowlistCollected)

        val allowlistFromTargets = GitIgnoreFilter.collectFilesFromTargets(listOf(FsVirtualFile(allowlistRepo)), allowlistRepo)
            .map { it.path.removePrefix("${allowlistRepo.absolutePath.replace('\\', '/')}/") }
            .toSet()
        assertEquals(setOf("src/keep.ts"), allowlistFromTargets)

        // Scenario B: Extension ignore + directory negation (*.log, !logs/) and non-directory negation (*.log, !notes)
        val logsRepo = File(tempDir, "logs-repo").apply { mkdirs() }
        File(logsRepo, ".gitignore").writeText("*.log\n!logs/\n!notes\n")
        val logsDir = File(logsRepo, "logs").apply { mkdirs() }
        File(logsDir, "debug.log").writeText("ignored log")
        File(logsDir, "readme.txt").writeText("keep readme")
        val notesDir = File(logsRepo, "notes").apply { mkdirs() }
        File(notesDir, "trace.log").writeText("ignored trace")
        File(notesDir, "todo.md").writeText("keep todo")

        val logsCollected = GitIgnoreFilter.collectAllFiles(FsVirtualFile(logsRepo), logsRepo)
            .map { it.path.removePrefix("${logsRepo.absolutePath.replace('\\', '/')}/") }
            .toSet()
        assertEquals(setOf(".gitignore", "logs/readme.txt", "notes/todo.md"), logsCollected)

        // Scenario C: Nested .gitignore with directory negation must not un-ignore parent-ignored log files or sensitive files
        val nestedRepo = File(tempDir, "nested-repo").apply { mkdirs() }
        File(nestedRepo, ".gitignore").writeText("*.log\n")
        val subDir = File(nestedRepo, "sub").apply { mkdirs() }
        File(subDir, ".gitignore").writeText("!logs/\n!logs/important.log\n!logs/.env\n")
        val subLogsDir = File(subDir, "logs").apply { mkdirs() }
        File(subLogsDir, "debug.log").writeText("must stay ignored")
        File(subLogsDir, "important.log").writeText("explicitly un-ignored")
        File(subLogsDir, "info.txt").writeText("regular file")
        File(subLogsDir, ".env").writeText("SECRET=1")

        val nestedCollected = GitIgnoreFilter.collectAllFiles(FsVirtualFile(nestedRepo), nestedRepo)
            .map { it.path.removePrefix("${nestedRepo.absolutePath.replace('\\', '/')}/") }
            .toSet()
        assertEquals(
            setOf(".gitignore", "sub/.gitignore", "sub/logs/important.log", "sub/logs/info.txt"),
            nestedCollected
        )
    }

    @Test
    fun testCrossLayerDirectoryNegationReIncludesDescendants(@TempDir tempDir: File) {
        // Scenario A: Root ignores build/ and *.log; sub/.gitignore re-includes !build/
        // Descendants inside sub/build/ must be collected while root *.log and sensitive .env stay blocked
        val repoA = File(tempDir, "cross-layer-build").apply { mkdirs() }
        File(repoA, ".gitignore").writeText("build/\n*.log\n")
        val rootBuild = File(repoA, "build").apply { mkdirs() }
        File(rootBuild, "drop.txt").writeText("ignored at root")
        val subDir = File(repoA, "sub").apply { mkdirs() }
        File(subDir, ".gitignore").writeText("!build/\n")
        val subBuild = File(subDir, "build").apply { mkdirs() }
        File(subBuild, "keep.txt").writeText("re-included via sub/.gitignore")
        File(subBuild, "debug.log").writeText("still ignored by root *.log")
        File(subBuild, ".env").writeText("SECRET=1")
        val subBuildNested = File(subBuild, "nested").apply { mkdirs() }
        File(subBuildNested, "deep.txt").writeText("deep re-included file")
        File(subBuildNested, "trace.log").writeText("deep ignored log")

        val collectedA = GitIgnoreFilter.collectAllFiles(FsVirtualFile(repoA), repoA)
            .map { it.path.removePrefix("${repoA.absolutePath.replace('\\', '/')}/") }
            .toSet()
        assertEquals(
            setOf(".gitignore", "sub/.gitignore", "sub/build/keep.txt", "sub/build/nested/deep.txt"),
            collectedA
        )

        // Copying a subdirectory inside the cross-layer un-ignored directory must keep parent filters (so root *.log still applies)
        val collectedNestedTarget = GitIgnoreFilter.collectAllFiles(FsVirtualFile(subBuildNested), repoA)
            .map { it.path.removePrefix("${repoA.absolutePath.replace('\\', '/')}/") }
            .toSet()
        assertEquals(setOf("sub/build/nested/deep.txt"), collectedNestedTarget)

        // Scenario B: Root default-ignored directory name (build) re-included by sub/.gitignore (!build/)
        val repoB = File(tempDir, "cross-layer-default").apply { mkdirs() }
        File(File(repoB, "build").apply { mkdirs() }, "root_drop.txt").writeText("default ignored")
        val subB = File(repoB, "sub").apply { mkdirs() }
        File(subB, ".gitignore").writeText("!build/\n")
        val subBuildB = File(subB, "build").apply { mkdirs() }
        File(subBuildB, "keep.txt").writeText("kept")
        File(subBuildB, ".env").writeText("SECRET=1")

        val collectedB = GitIgnoreFilter.collectAllFiles(FsVirtualFile(repoB), repoB)
            .map { it.path.removePrefix("${repoB.absolutePath.replace('\\', '/')}/") }
            .toSet()
        assertEquals(setOf("sub/.gitignore", "sub/build/keep.txt"), collectedB)

        // Scenario C: Cross-layer allowlist (root: *, !sub/; sub/.gitignore: !src/, !src/keep.ts)
        val repoC = File(tempDir, "cross-layer-allowlist").apply { mkdirs() }
        File(repoC, ".gitignore").writeText("*\n!sub/\n")
        val subC = File(repoC, "sub").apply { mkdirs() }
        File(subC, ".gitignore").writeText("!src/\n!src/keep.ts\n")
        File(subC, "other.txt").writeText("ignored by root *")
        val subSrcC = File(subC, "src").apply { mkdirs() }
        File(subSrcC, "keep.ts").writeText("kept")
        File(subSrcC, "drop.ts").writeText("ignored by root *")

        val collectedC = GitIgnoreFilter.collectAllFiles(FsVirtualFile(repoC), repoC)
            .map { it.path.removePrefix("${repoC.absolutePath.replace('\\', '/')}/") }
            .toSet()
        assertEquals(setOf("sub/src/keep.ts"), collectedC)

        // Scenario D: Cross-layer file negation without un-ignoring ignored parent dir keeps file ignored
        val repoD = File(tempDir, "cross-layer-no-parent-negation").apply { mkdirs() }
        File(repoD, ".gitignore").writeText("build/\n")
        val subD = File(repoD, "sub").apply { mkdirs() }
        File(subD, ".gitignore").writeText("!build/keep.txt\n")
        val subBuildD = File(subD, "build").apply { mkdirs() }
        File(subBuildD, "keep.txt").writeText("parent build/ still ignored")

        val collectedD = GitIgnoreFilter.collectAllFiles(FsVirtualFile(repoD), repoD)
            .map { it.path.removePrefix("${repoD.absolutePath.replace('\\', '/')}/") }
            .toSet()
        assertEquals(setOf(".gitignore", "sub/.gitignore"), collectedD)
    }

    @Test
    fun testFastPathMatchersParityWithNfa(@TempDir tempDir: File) {
        val rules = listOf(
            ".git",
            "node_modules",
            "dist",
            "build/",
            "out",
            "coverage",
            ".idea",
            ".vscode",
            "package-lock.json",
            "yarn.lock",
            "pnpm-lock.yaml",
            "bun.lockb",
            ".DS_Store",
            "/root.log",
            "src/generated",
            "src/generated/",
            "/a/b/c.txt",
            "a//",
            "temp",
            "temp/",
            "cache[1].dat",
            "a+b(c)$^{1,2}.txt",
            "\\#notes.txt",
            "foo\\ ",
            "a\\*b.txt",
            "*.log",
            "*.tmp",
            "*.min.js",
            "*.bak/",
            "!important.log",
            "!temp/keep.txt",
            "!src/generated/keep.ts",
            "!dir.bak/keep.txt",
            "a/**/b",
            "foo/**",
            "**/snapshots/",
            "file?.txt"
        )

        val fastFilter = GitIgnoreFilter(tempDir, includeDefaults = false)
        val nfaFilter = GitIgnoreFilter(tempDir, includeDefaults = false)
        for (rule in rules) {
            assertTrue(fastFilter.addRuleForTest(rule, forceNfa = false), "Fast filter should accept rule: $rule")
            assertTrue(nfaFilter.addRuleForTest(rule, forceNfa = true), "NFA filter should accept rule: $rule")
        }

        val (fastLiterals, fastSuffixes, fastNfas) = fastFilter.countMatchersForTest()
        val (nfaLiterals, nfaSuffixes, nfaNfas) = nfaFilter.countMatchersForTest()
        assertTrue(fastLiterals > 0, "Expected literal fast-path matchers")
        assertTrue(fastSuffixes > 0, "Expected suffix fast-path matchers")
        assertTrue(fastNfas > 0, "Expected NFA matchers for general globs")
        assertEquals(rules.size, fastLiterals + fastSuffixes + fastNfas)
        assertEquals(0, nfaLiterals)
        assertEquals(0, nfaSuffixes)
        assertEquals(rules.size, nfaNfas)

        val paths = listOf(
            "",
            ".git",
            ".git/config",
            "sub/.git/HEAD",
            "node_modules",
            "packages/web/node_modules/pkg/index.js",
            "dist",
            "dist/bundle.js",
            "packages/web/dist",
            "build",
            "build/output.jar",
            "sub/build",
            "sub/build/output.jar",
            "root.log",
            "sub/root.log",
            "src/generated",
            "src/generated/api.ts",
            "src/generated/keep.ts",
            "other/src/generated/api.ts",
            "a/b/c.txt",
            "a/b/c.txt/child",
            "x/a/b/c.txt",
            "a/",
            "a/bar",
            "a//bar",
            "temp",
            "temp/a.txt",
            "temp/keep.txt",
            "nested/temp",
            "nested/temp/a.txt",
            "cache[1].dat",
            "sub/cache[1].dat",
            "cache1.dat",
            "a+b(c)$^{1,2}.txt",
            "#notes.txt",
            "sub/#notes.txt",
            "foo ",
            "sub/foo ",
            "a*b.txt",
            "aXb.txt",
            "debug.log",
            "logs/error.log",
            ".log",
            "a.log.bak",
            "important.log",
            "sub/important.log",
            "bundle.min.js",
            "assets/app.min.js",
            "dir.bak",
            "dir.bak/file.txt",
            "dir.bak/keep.txt",
            "sub/dir.bak",
            "sub/dir.bak/file.txt",
            "a/b",
            "a/x/y/b",
            "a/xb",
            "foo",
            "foo/a.txt",
            "snapshots",
            "packages/ui/snapshots/btn.snap",
            "file1.txt",
            "sub/fileA.txt",
            "file12.txt",
            "src/Main.kt",
            ".env",
            ".env.example"
        )

        for (path in paths) {
            for (isDir in listOf(false, true)) {
                for (initialIgnored in listOf(false, true)) {
                    val fastResult = fastFilter.evaluatePath(path, isDir, initialIgnored)
                    val nfaResult = nfaFilter.evaluatePath(path, isDir, initialIgnored)
                    assertEquals(
                        nfaResult,
                        fastResult,
                        "Parity mismatch for path='$path', isDirectory=$isDir, initialIgnored=$initialIgnored"
                    )
                }
            }
        }
    }

    @Test
    fun testScratchBufferReuseAndZeroPerEvaluationAllocation(@TempDir tempDir: File) {
        val filter = GitIgnoreFilter(tempDir, includeDefaults = false)
        assertTrue(filter.addRuleForTest("a/**/b", forceNfa = false))
        assertTrue(filter.addRuleForTest("**/generated/v?/out/*.kt", forceNfa = false))
        assertTrue(filter.addRuleForTest("packages/*/dist/**/chunk-*.js", forceNfa = false))

        val scratch = GitIgnoreFilter.NfaScratch()
        assertFalse(filter.evaluatePathWithScratch("src/main/kotlin/App.kt", isDirectory = false, scratch = scratch))
        val allocationsAfterWarmup = scratch.bufferAllocations
        assertTrue(allocationsAfterWarmup > 0, "Expected initial scratch buffer allocation during warmup")

        for (i in 0 until 2_000) {
            val matching = i % 5 == 0
            val path = if (matching) {
                "packages/pkg$i/dist/sub/chunk-$i.js"
            } else {
                "packages/pkg$i/src/main/Service$i.kt"
            }
            assertEquals(matching, filter.evaluatePathWithScratch(path, isDirectory = false, scratch = scratch))
        }

        assertEquals(
            allocationsAfterWarmup,
            scratch.bufferAllocations,
            "Scratch buffers should perform zero BooleanArray allocations after reaching peak pattern state size"
        )
    }

    @Test
    fun testConcurrentEvaluatePathThreadSafety(@TempDir tempDir: File) {
        val filter = GitIgnoreFilter(tempDir, includeDefaults = true)
        listOf(
            "*.log",
            "!important.log",
            "src/**/generated/*.kt",
            "packages/*/tmp/",
            "file?.txt"
        ).forEach { assertTrue(filter.addRuleForTest(it, forceNfa = false)) }

        val samples = listOf(
            "src/Main.kt" to false,
            "logs/debug.log" to true,
            "logs/important.log" to false,
            "src/a/b/generated/Api.kt" to true,
            "packages/core/tmp/cache.bin" to true,
            "sub/file7.txt" to true,
            "node_modules/pkg/index.js" to true
        )

        val errors = java.util.concurrent.CopyOnWriteArrayList<Throwable>()
        val threads = (1..8).map { threadIdx ->
            Thread {
                try {
                    repeat(200) { iter ->
                        for ((path, expected) in samples) {
                            val actual = filter.evaluatePath(path, isDirectory = false)
                            if (actual != expected) {
                                throw AssertionError("Thread $threadIdx iter $iter mismatch for $path: expected=$expected actual=$actual")
                            }
                        }
                    }
                } catch (t: Throwable) {
                    errors.add(t)
                }
            }
        }
        threads.forEach { it.start() }
        threads.forEach { it.join() }
        assertTrue(errors.isEmpty(), "Concurrent evaluatePath encountered errors: ${errors.firstOrNull()}")
    }

    @Test
    fun testSyntheticRepositoryPerformanceBenchmark(@TempDir tempDir: File) {
        val rules = buildList {
            addAll(
                listOf(
                    ".git", "node_modules", "dist", "build", "out", "coverage",
                    ".idea", ".vscode", "package-lock.json", "yarn.lock", "pnpm-lock.yaml",
                    "bun.lockb", ".DS_Store", "target/", ".gradle/", ".next/", ".nuxt/",
                    "vendor/", "__pycache__/", ".pytest_cache/", "tmp/", "temp/"
                )
            )
            val extensions = listOf(
                "log", "tmp", "bak", "swp", "swo", "orig", "rej", "class", "jar", "war",
                "pyc", "pyo", "o", "obj", "so", "dll", "dylib", "exe", "map", "min.js",
                "min.css", "tsbuildinfo", "cache", "pid", "seed", "lcov", "prof", "dump",
                "hprof", "snap.bak"
            )
            for (ext in extensions) {
                add("*.$ext")
            }
            for (i in 1..60) {
                add("packages/pkg$i/generated/")
            }
            for (i in 1..50) {
                add("/artifacts/report_$i.json")
            }
            for (i in 1..28) {
                add("services/svc$i/**/cache/*.dat")
            }
            for (i in 1..10) {
                add("!packages/pkg$i/generated/keep.kt")
            }
        }
        assertEquals(200, rules.size)

        val fastFilter = GitIgnoreFilter(tempDir, includeDefaults = false)
        val nfaFilter = GitIgnoreFilter(tempDir, includeDefaults = false)
        for (rule in rules) {
            assertTrue(fastFilter.addRuleForTest(rule, forceNfa = false))
            assertTrue(nfaFilter.addRuleForTest(rule, forceNfa = true))
        }

        val paths = ArrayList<String>(10_000)
        for (i in 0 until 10_000) {
            val path = when (i % 10) {
                0 -> "packages/pkg${(i % 60) + 1}/src/main/kotlin/com/example/Service$i.kt"
                1 -> "packages/pkg${(i % 60) + 1}/src/test/kotlin/com/example/Service${i}Test.kt"
                2 -> "packages/pkg${(i % 60) + 1}/generated/Model$i.kt"
                3 -> "packages/pkg${(i % 10) + 1}/generated/keep.kt"
                4 -> "logs/app-$i.log"
                5 -> "services/svc${(i % 28) + 1}/a/b/cache/item$i.dat"
                6 -> "packages/pkg${(i % 60) + 1}/node_modules/dep/index.js"
                7 -> "artifacts/report_${(i % 50) + 1}.json"
                8 -> "web/assets/bundle-$i.min.js"
                else -> "docs/guides/section${i % 20}/page$i.md"
            }
            paths.add(path)
        }

        val fastScratch = GitIgnoreFilter.NfaScratch()
        val nfaScratch = GitIgnoreFilter.NfaScratch()

        var fastIgnored = 0
        var nfaIgnored = 0
        for (path in paths) {
            val f = fastFilter.evaluatePathWithScratch(path, isDirectory = false, scratch = fastScratch)
            val n = nfaFilter.evaluatePathWithScratch(path, isDirectory = false, scratch = nfaScratch)
            assertEquals(n, f, "Parity mismatch in 10k benchmark for $path")
            if (f) fastIgnored++
            if (n) nfaIgnored++
        }
        assertEquals(nfaIgnored, fastIgnored)

        val scratchAllocsBeforeMeasured = fastScratch.bufferAllocations

        val fastStart = System.nanoTime()
        var fastCount = 0
        for (path in paths) {
            if (fastFilter.evaluatePathWithScratch(path, isDirectory = false, scratch = fastScratch)) {
                fastCount++
            }
        }
        val fastElapsedMs = (System.nanoTime() - fastStart) / 1_000_000.0

        val nfaStart = System.nanoTime()
        var nfaCount = 0
        for (path in paths) {
            if (nfaFilter.evaluatePathWithScratch(path, isDirectory = false, scratch = nfaScratch)) {
                nfaCount++
            }
        }
        val nfaElapsedMs = (System.nanoTime() - nfaStart) / 1_000_000.0

        assertEquals(nfaCount, fastCount)
        assertEquals(
            scratchAllocsBeforeMeasured,
            fastScratch.bufferAllocations,
            "Zero scratch buffer allocations expected during measured 10k-file pass"
        )
        println(
            "GitIgnoreFilter 10k files x 200 rules: fast=%.2fms, nfa=%.2fms, speedup=%.2fx, ignored=%d, scratchAllocs=%d"
                .format(fastElapsedMs, nfaElapsedMs, nfaElapsedMs / fastElapsedMs.coerceAtLeast(0.01), fastCount, fastScratch.bufferAllocations)
        )
        assertTrue(
            fastElapsedMs < 2_000.0,
            "Fast-path + reverse-order evaluation of 10k files x 200 rules should stay well below 2000ms, took ${fastElapsedMs}ms"
        )
    }

    @Test
    fun testTraverseGatesGitIgnoreProbesAndSkipsSymlinkOrDirectoryGitIgnore(@TempDir tempDir: File) {
        val repo = File(tempDir, "repo").apply { mkdirs() }
        val outsideRules = File(tempDir, "outside.gitignore").apply { writeText("*.kt\n") }

        File(repo, ".gitignore").writeText("*.log\n")

        // Directory without .gitignore -> must trigger zero nested .gitignore loads
        val plainDir = File(repo, "plain").apply { mkdirs() }
        File(plainDir, "Keep.kt").writeText("class Keep")
        File(plainDir, "skip.log").writeText("ignored")

        // Directory with a valid nested .gitignore (including negation + sensitive file attempt)
        val nestedDir = File(repo, "nested").apply { mkdirs() }
        File(nestedDir, ".gitignore").writeText("!important.log\n!.env\n*.gen\n")
        File(nestedDir, "important.log").writeText("keep me")
        File(nestedDir, "other.log").writeText("ignore me")
        File(nestedDir, "auto.gen").writeText("ignore gen")
        File(nestedDir, ".env").writeText("SECRET=1")
        File(nestedDir, "App.kt").writeText("fun app() {}")

        // Directory with a symlinked .gitignore -> must NOT be loaded or collected
        val symlinkGiDir = File(repo, "symlink-gi").apply { mkdirs() }
        Files.createSymbolicLink(File(symlinkGiDir, ".gitignore").toPath(), outsideRules.toPath())
        File(symlinkGiDir, "Safe.kt").writeText("fun safe() {}")

        // Directory containing a subdirectory named .gitignore -> must NOT be loaded as a file
        val dirNamedGiParent = File(repo, "dir-gi").apply { mkdirs() }
        val dirNamedGi = File(dirNamedGiParent, ".gitignore").apply { mkdirs() }
        File(dirNamedGi, "Inside.kt").writeText("fun inside() {}")
        File(dirNamedGiParent, "Main.kt").writeText("fun main() {}")

        val loadedGitIgnores = mutableListOf<String>()
        val collected = GitIgnoreFilter.collectAllFilesForTest(
            folder = FsVirtualFile(repo),
            projectBaseDir = repo,
            gitIgnoreLoader = { filter, file ->
                loadedGitIgnores.add(file.absolutePath.replace('\\', '/'))
                filter.loadGitIgnore(file)
            }
        )

        val relPaths = collected.map { it.path.removePrefix("${repo.absolutePath.replace('\\', '/')}/") }.toSet()
        assertEquals(
            setOf(
                ".gitignore",
                "plain/Keep.kt",
                "nested/.gitignore",
                "nested/important.log",
                "nested/App.kt",
                "symlink-gi/Safe.kt",
                "dir-gi/.gitignore/Inside.kt",
                "dir-gi/Main.kt"
            ),
            relPaths
        )

        // Only nested/.gitignore should have been loaded dynamically during traverse()
        // (root .gitignore is already in filters; plain has none; symlink-gi is a symlink; dir-gi/.gitignore is a directory)
        assertEquals(
            listOf(File(nestedDir, ".gitignore").absolutePath.replace('\\', '/')),
            loadedGitIgnores
        )
    }

    @Test
    fun testTraverseFiltersInMemoryBeforeSymlinkChecksAndBatchesIdeReadLocks(@TempDir tempDir: File) {
        val repo = File(tempDir, "repo").apply { mkdirs() }
        val outside = File(tempDir, "outside.txt").apply { writeText("outside") }
        File(repo, ".gitignore").writeText("*.log\n*.tmp\n")

        // Ignored directories & files
        val nodeModules = File(repo, "node_modules/pkg").apply { mkdirs() }
        File(nodeModules, "index.js").writeText("ignored")
        val buildDir = File(repo, "build").apply { mkdirs() }
        File(buildDir, "out.jar").writeText("ignored")

        // Directory where ALL children are filtered out in memory -> must acquire ZERO IDE read locks
        val allIgnoredDir = File(repo, "all-ignored").apply { mkdirs() }
        File(allIgnoredDir, "a.log").writeText("log")
        File(allIgnoredDir, "b.tmp").writeText("tmp")
        File(allIgnoredDir, ".env").writeText("SECRET=1")
        Files.createSymbolicLink(File(allIgnoredDir, "ignored-link.log").toPath(), outside.toPath())

        // Directory with mixed valid, ignored, sensitive, symlink, and IDE-excluded entries
        val srcDir = File(repo, "src").apply { mkdirs() }
        File(srcDir, "Main.kt").writeText("fun main() {}")
        File(srcDir, "Helper.kt").writeText("fun help() {}")
        File(srcDir, "debug.log").writeText("ignored")
        File(srcDir, ".env").writeText("SECRET=1")
        Files.createSymbolicLink(File(srcDir, "link.kt").toPath(), outside.toPath())

        val ideExcludedDir = File(srcDir, "ide-excluded").apply { mkdirs() }
        File(ideExcludedDir, "Hidden.kt").writeText("hidden in IDE")
        File(srcDir, "IdeIgnored.kt").writeText("ignored in IDE")

        val symlinkCheckedNames = mutableListOf<String>()
        var ideBatchCallCount = 0
        val ideBatchSizes = mutableListOf<Int>()

        val collected = GitIgnoreFilter.collectAllFilesForTest(
            folder = FsVirtualFile(repo),
            projectBaseDir = repo,
            symlinkChecker = { vf ->
                symlinkCheckedNames.add(vf.name)
                vf.`is`(VFileProperty.SYMLINK) || Files.isSymbolicLink(File(vf.path).toPath())
            },
            ideBatchFilter = { candidates, _, skipProjectExcluded ->
                ideBatchCallCount++
                ideBatchSizes.add(candidates.size)
                BooleanArray(candidates.size) { i ->
                    val name = candidates[i].name
                    if (name == "IdeIgnored.kt") false
                    else if (skipProjectExcluded && name == "ide-excluded") false
                    else true
                }
            }
        )

        val relPaths = collected.map { it.path.removePrefix("${repo.absolutePath.replace('\\', '/')}/") }.toSet()
        assertEquals(
            setOf(".gitignore", "src/Main.kt", "src/Helper.kt"),
            relPaths
        )

        // Symlink checks must NOT run on ignored or sensitive entries
        assertFalse(symlinkCheckedNames.contains("node_modules"), "Ignored dir must not incur symlink check")
        assertFalse(symlinkCheckedNames.contains("build"), "Ignored dir must not incur symlink check")
        assertFalse(symlinkCheckedNames.contains("a.log"), "Ignored file must not incur symlink check")
        assertFalse(symlinkCheckedNames.contains("b.tmp"), "Ignored file must not incur symlink check")
        assertFalse(symlinkCheckedNames.contains("ignored-link.log"), "Ignored symlink must be filtered before lstat")
        assertFalse(symlinkCheckedNames.contains(".env"), "Sensitive file must be filtered before lstat")
        assertTrue(symlinkCheckedNames.contains("link.kt"), "Non-ignored symlink must still be checked and skipped")

        // Only 2 directories had surviving candidates: repo root (all-ignored, src, .gitignore) and src (Main.kt, Helper.kt, IdeIgnored.kt, ide-excluded).
        // all-ignored had 0 surviving candidates -> 0 IDE batch calls!
        // ide-excluded was filtered out by IDE batch check -> never recursed into!
        assertEquals(2, ideBatchCallCount, "Expected exactly 1 batched ReadAction per directory with surviving candidates")
        assertTrue(ideBatchSizes.all { it > 0 }, "Batch filter must never be invoked for empty candidate lists")
    }

    @Test
    fun testTraversalBenchmark500Dirs5000Entries(@TempDir tempDir: File) {
        val repo = File(tempDir, "bench-repo").apply { mkdirs() }
        File(repo, ".gitignore").writeText(
            """
            *.log
            *.tmp
            *.bak
            generated/
            """.trimIndent()
        )

        // Build a deterministic 500-directory, 5,000-entry visited tree:
        // - 20 module dirs + 280 active source subdirs = 300 active dirs (2,240 valid .kt + 560 ignored files)
        // - 200 all-ignored-children dirs (each with 8 .log/.tmp + 1 .env = 1,800 ignored/sensitive files)
        // - 100 ignored subtrees (node_modules/build/dist/generated/coverage under each module)
        // Total visited dirs = 521 (root + 20 mods + 280 active + 200 all-ignored + ...), ~5,000 direct entries evaluated
        var createdDirs = 0
        for (m in 0 until 20) {
            val modDir = File(repo, "mod_$m").apply { mkdirs() }
            createdDirs++
            // 14 active subdirs per module = 280 active subdirs
            for (s in 0 until 14) {
                val sub = File(modDir, "sub_$s").apply { mkdirs() }
                createdDirs++
                for (f in 0 until 8) {
                    File(sub, "Service_${m}_${s}_$f.kt").writeText("val x = $f")
                }
                File(sub, "trace_$s.log").writeText("log")
                File(sub, "cache_$s.tmp").writeText("tmp")
            }
            // 10 all-ignored-children dirs per module = 200 dirs
            for (g in 0 until 10) {
                val logsDir = File(modDir, "logs_$g").apply { mkdirs() }
                createdDirs++
                for (f in 0 until 8) {
                    File(logsDir, "app_$f.log").writeText("log")
                }
                File(logsDir, ".env").writeText("SECRET=1")
            }
            // 5 ignored subtrees per module = 100 dirs
            val ignoredNames = listOf("node_modules", "build", "dist", "generated", "coverage")
            for (ign in ignoredNames) {
                val ignDir = File(modDir, ign).apply { mkdirs() }
                createdDirs++
                for (f in 0 until 5) {
                    File(ignDir, "artifact_$f.js").writeText("ignored")
                }
            }
        }
        assertTrue(createdDirs >= 500, "Expected at least 500 directories, got $createdDirs")

        // Pre-load tree into memory-backed VirtualFiles (mirroring IntelliJ VFS where children/isDirectory/isValid are in-memory)
        class CachedVfsNode(
            private val file: File,
            private val dir: Boolean,
            private val childNodes: Array<VirtualFile>
        ) : VirtualFile() {
            private val cachedName = file.name
            private val cachedPath = file.absolutePath.replace('\\', '/')
            override fun getName(): String = cachedName
            override fun getFileSystem() = throw UnsupportedOperationException()
            override fun getPath(): String = cachedPath
            override fun isWritable(): Boolean = false
            override fun isDirectory(): Boolean = dir
            override fun isValid(): Boolean = true
            override fun getParent(): VirtualFile? = null
            override fun getChildren(): Array<VirtualFile> = childNodes
            override fun getOutputStream(requestor: Any?, newModificationStamp: Long, newTimeStamp: Long): OutputStream =
                throw UnsupportedOperationException()
            override fun contentsToByteArray(): ByteArray = ByteArray(0)
            override fun getTimeStamp(): Long = 0L
            override fun getLength(): Long = 0L
            override fun refresh(asynchronous: Boolean, recursive: Boolean, postRunnable: Runnable?) {}
            override fun getInputStream(): InputStream = throw UnsupportedOperationException()
        }

        fun buildVfsTree(dir: File): CachedVfsNode {
            val listed = dir.listFiles()?.sortedBy { it.name } ?: emptyList()
            val children = listed.map { f ->
                if (f.isDirectory) buildVfsTree(f) else CachedVfsNode(f, false, emptyArray())
            }.toTypedArray<VirtualFile>()
            return CachedVfsNode(dir, true, children)
        }

        val rootVfs = buildVfsTree(repo)

        // Baseline simulator matching pre-optimization GitIgnoreFilter.traverse() order:
        // 1. Probe File(dir, ".gitignore").exists() && isFile BEFORE dir.children
        // 2. For each child: Files.isSymbolicLink(lstat) -> isSensitiveFile -> per-child ReadAction lock -> evaluateLayers
        data class RunStats(
            val files: List<String>,
            val lockCount: Int,
            val gitIgnoreStats: Int,
            val lstatCount: Int,
            val elapsedNanos: Long
        )

        val rootFilter = GitIgnoreFilter(repo, includeDefaults = true).apply {
            loadGitIgnore(File(repo, ".gitignore"))
        }

        fun runBaseline(): RunStats {
            var locks = 0
            var giStats = 0
            var lstats = 0
            val out = mutableListOf<String>()
            val visited = mutableSetOf<String>()
            val scratch = GitIgnoreFilter.NfaScratch()
            val start = System.nanoTime()

            fun walk(dir: VirtualFile, filters: List<GitIgnoreFilter>) {
                val canonical = MarkdownFormatter.normalizePathKey(File(dir.path).canonicalPath)
                if (!visited.add(canonical)) return
                val dirFile = File(dir.path)
                val localGi = File(dirFile, ".gitignore")
                giStats++
                val active = if (localGi.exists() && localGi.isFile) {
                    val dirNorm = MarkdownFormatter.normalizePathKey(dirFile.path.replace('\\', '/').trimEnd('/'))
                    if (filters.none { it.rootNorm == dirNorm }) {
                        val sub = GitIgnoreFilter(dirFile, includeDefaults = false)
                        if (sub.loadGitIgnore(localGi)) filters + sub else filters
                    } else filters
                } else filters

                val children = dir.children ?: return
                for (child in children) {
                    if (!child.isValid) continue
                    lstats++
                    if (Files.isSymbolicLink(File(child.path).toPath())) continue
                    val isDir = child.isDirectory
                    if (!isDir && MarkdownFormatter.isSensitiveFile(child.name)) continue
                    // Per-child IDE ReadAction lock
                    locks++
                    val raw = child.path.replace('\\', '/')
                    val norm = MarkdownFormatter.normalizePathKey(raw)
                    var ignored = false
                    for (i in active.lastIndex downTo 0) {
                        val m = active[i].evaluatePathWithScratch(
                            raw.removePrefix("${repo.absolutePath.replace('\\', '/')}/"),
                            isDirectory = isDir,
                            scratch = scratch
                        )
                        if (m) {
                            ignored = true
                            break
                        }
                    }
                    if (ignored) continue
                    if (isDir) walk(child, active) else out.add(child.path)
                }
            }

            walk(rootVfs, listOf(rootFilter))
            return RunStats(out, locks, giStats, lstats, System.nanoTime() - start)
        }

        fun runOptimized(): RunStats {
            var locks = 0
            var giLoads = 0
            var lstats = 0
            val start = System.nanoTime()
            val collected = GitIgnoreFilter.collectAllFilesForTest(
                folder = rootVfs,
                projectBaseDir = repo,
                symlinkChecker = { vf ->
                    lstats++
                    Files.isSymbolicLink(File(vf.path).toPath())
                },
                ideBatchFilter = { candidates, _, _ ->
                    locks++
                    BooleanArray(candidates.size) { true }
                },
                gitIgnoreLoader = { filter, file ->
                    giLoads++
                    filter.loadGitIgnore(file)
                }
            )
            val elapsed = System.nanoTime() - start
            return RunStats(collected.map { it.path }, locks, giLoads, lstats, elapsed)
        }

        // Warmup
        repeat(2) {
            runBaseline()
            runOptimized()
        }

        val baselineRuns = (1..7).map { runBaseline() }
        val optimizedRuns = (1..7).map { runOptimized() }

        val baseSample = baselineRuns.first()
        val optSample = optimizedRuns.first()

        // Byte-for-byte identical collected file list (same paths in exact same order)
        assertEquals(baseSample.files, optSample.files, "Collected file list must match baseline byte-for-byte")
        assertEquals(20 * 14 * 8 + 1, optSample.files.size) // 2,240 .kt files + root .gitignore

        val lockReductionPct = (1.0 - optSample.lockCount.toDouble() / baseSample.lockCount) * 100.0
        val totalBaseSyscalls = baseSample.gitIgnoreStats + baseSample.lstatCount
        val totalOptSyscalls = optSample.gitIgnoreStats + optSample.lstatCount
        val syscallReductionPct = (1.0 - totalOptSyscalls.toDouble() / totalBaseSyscalls) * 100.0

        val baseMedianMs = baselineRuns.map { it.elapsedNanos }.sorted()[3] / 1_000_000.0
        val optMedianMs = optimizedRuns.map { it.elapsedNanos }.sorted()[3] / 1_000_000.0
        val speedup = baseMedianMs / optMedianMs.coerceAtLeast(0.01)

        println(
            "Traversal 500-dir benchmark: files=%d, locks=%d->%d (-%.1f%%), giStats=%d->%d, lstats=%d->%d, totalSyscalls=%d->%d (-%.1f%%), medianMs=%.2f->%.2f (%.2fx)"
                .format(
                    optSample.files.size,
                    baseSample.lockCount,
                    optSample.lockCount,
                    lockReductionPct,
                    baseSample.gitIgnoreStats,
                    optSample.gitIgnoreStats,
                    baseSample.lstatCount,
                    optSample.lstatCount,
                    totalBaseSyscalls,
                    totalOptSyscalls,
                    syscallReductionPct,
                    baseMedianMs,
                    optMedianMs,
                    speedup
                )
        )

        assertTrue(lockReductionPct >= 90.0, "Expected >=90% ReadAction lock reduction, got ${"%.1f".format(lockReductionPct)}%")
        assertEquals(0, optSample.gitIgnoreStats, "Expected 0 unnecessary nested .gitignore stat probes")
        assertTrue(syscallReductionPct >= 45.0, "Expected >=45% total stat/lstat syscall reduction, got ${"%.1f".format(syscallReductionPct)}%")
    }
}
