package com.symudo.blockclip

import com.intellij.openapi.progress.ProcessCanceledException
import com.intellij.openapi.progress.ProgressIndicator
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

    private fun toSortedRelPaths(rootDir: File, files: List<VirtualFile>): List<String> {
        val rootPath = rootDir.absolutePath.replace('\\', '/').trimEnd('/')
        return files.map { vf ->
            val p = vf.path.replace('\\', '/')
            if (p.startsWith("$rootPath/")) p.substring(rootPath.length + 1) else p
        }.sorted()
    }

    @Test
    fun testBlockClipIgnoreRootAndNestedNegationCascade(@TempDir tempDir: File) {
        File(tempDir, ".blockclipignore").writeText("**/*.test.ts\n")
        File(tempDir, "app.ts").writeText("export const app = 1")
        File(tempDir, "root.test.ts").writeText("test('root')")
        val srcDir = File(tempDir, "src").apply { mkdirs() }
        File(srcDir, "index.ts").writeText("export const idx = 1")
        File(srcDir, "index.test.ts").writeText("test('idx')")
        val criticalDir = File(srcDir, "critical").apply { mkdirs() }
        File(criticalDir, ".blockclipignore").writeText("!important.test.ts\n")
        File(criticalDir, "important.test.ts").writeText("test('important')")
        File(criticalDir, "other.test.ts").writeText("test('other')")

        val collected = GitIgnoreFilter.collectAllFiles(FsVirtualFile(tempDir), tempDir)
        assertEquals(
            listOf(
                ".blockclipignore",
                "app.ts",
                "src/critical/.blockclipignore",
                "src/critical/important.test.ts",
                "src/index.ts"
            ),
            toSortedRelPaths(tempDir, collected)
        )
    }

    @Test
    fun testBlockClipIgnorePrecedenceOverGitIgnoreExcludeAndDefaults(@TempDir tempDir: File) {
        File(tempDir, ".gitignore").writeText("*.log\nkeep-via-blockclip.txt\n")
        File(tempDir, ".git/info").mkdirs()
        File(tempDir, ".git/info/exclude").writeText("local-secret.txt\n")
        File(tempDir, ".blockclipignore").writeText("!keep-via-blockclip.txt\n!local-secret.txt\n!pnpm-lock.yaml\n")
        File(tempDir, "debug.log").writeText("ignored")
        File(tempDir, "keep-via-blockclip.txt").writeText("kept")
        File(tempDir, "local-secret.txt").writeText("kept")
        File(tempDir, "pnpm-lock.yaml").writeText("lockfileVersion: 9")
        File(tempDir, "package-lock.json").writeText("{}")

        val collected = GitIgnoreFilter.collectAllFiles(FsVirtualFile(tempDir), tempDir)
        assertEquals(
            listOf(
                ".blockclipignore",
                ".gitignore",
                "keep-via-blockclip.txt",
                "local-secret.txt",
                "pnpm-lock.yaml"
            ),
            toSortedRelPaths(tempDir, collected)
        )
    }

    @Test
    fun testCustomIgnorePatternsAtRootScope(@TempDir tempDir: File) {
        File(tempDir, ".gitignore").writeText("*.log\n")
        File(tempDir, "src").mkdirs()
        File(tempDir, "src/app.ts").writeText("export const a = 1")
        File(tempDir, "docs/api").mkdirs()
        File(tempDir, "docs/guide.md").writeText("# Guide")
        File(tempDir, "docs/api/ref.md").writeText("# API")
        File(tempDir, "debug.log").writeText("log")

        val collected = GitIgnoreFilter.collectAllFiles(
            FsVirtualFile(tempDir),
            tempDir,
            options = GitIgnoreFilter.FilterOptions(customIgnorePatterns = listOf("docs/"))
        )
        assertEquals(listOf(".gitignore", "src/app.ts"), toSortedRelPaths(tempDir, collected))
    }

    @Test
    fun testIncludePatternsTraversesDirectoriesAndFiltersFiles(@TempDir tempDir: File) {
        File(tempDir, "README.md").writeText("# Readme")
        File(tempDir, "src/nested").mkdirs()
        File(tempDir, "src/index.ts").writeText("export const a = 1")
        File(tempDir, "src/nested/util.ts").writeText("export const b = 2")
        File(tempDir, "src/nested/notes.md").writeText("notes")
        File(tempDir, "src/nested/ignored.test.ts").writeText("test()")
        File(tempDir, "other").mkdirs()
        File(tempDir, "other/extra.ts").writeText("export const c = 3")
        File(tempDir, ".blockclipignore").writeText("**/*.test.ts\n")

        val collected = GitIgnoreFilter.collectAllFiles(
            FsVirtualFile(tempDir),
            tempDir,
            options = GitIgnoreFilter.FilterOptions(includePatterns = listOf("src/**/*.ts"))
        )
        assertEquals(listOf("src/index.ts", "src/nested/util.ts"), toSortedRelPaths(tempDir, collected))
    }

    @Test
    fun testUseDefaultIgnoresAndUseGitignoreToggles(@TempDir tempDir: File) {
        File(tempDir, ".gitignore").writeText("ignored-by-git.txt\n")
        File(tempDir, ".git/info").mkdirs()
        File(tempDir, ".git/info/exclude").writeText("ignored-by-exclude.txt\n")
        File(tempDir, ".blockclipignore").writeText("ignored-by-blockclip.txt\n")
        File(tempDir, "package-lock.json").writeText("{}")
        File(tempDir, "dist").mkdirs()
        File(tempDir, "dist/bundle.js").writeText("console.log(1)")
        File(tempDir, "ignored-by-git.txt").writeText("git")
        File(tempDir, "ignored-by-exclude.txt").writeText("exclude")
        File(tempDir, "ignored-by-blockclip.txt").writeText("bc")
        File(tempDir, "src").mkdirs()
        File(tempDir, "src/app.ts").writeText("export const ok = true")

        val noDefaults = toSortedRelPaths(
            tempDir,
            GitIgnoreFilter.collectAllFiles(
                FsVirtualFile(tempDir),
                tempDir,
                options = GitIgnoreFilter.FilterOptions(useDefaultIgnores = false)
            )
        )
        assertTrue(noDefaults.contains("package-lock.json"))
        assertTrue(noDefaults.contains("dist/bundle.js"))
        assertFalse(noDefaults.contains("ignored-by-git.txt"))
        assertFalse(noDefaults.contains("ignored-by-blockclip.txt"))

        val noGitignore = toSortedRelPaths(
            tempDir,
            GitIgnoreFilter.collectAllFiles(
                FsVirtualFile(tempDir),
                tempDir,
                options = GitIgnoreFilter.FilterOptions(
                    useGitignore = false,
                    customIgnorePatterns = listOf("src/app.ts")
                )
            )
        )
        assertTrue(noGitignore.contains("ignored-by-git.txt"))
        assertTrue(noGitignore.contains("ignored-by-exclude.txt"))
        assertFalse(noGitignore.contains("ignored-by-blockclip.txt"))
        assertFalse(noGitignore.contains("src/app.ts"))
        assertFalse(noGitignore.contains("package-lock.json"))
    }

    @Test
    fun testSensitiveFilesRemainExcludedDespiteNegationAndIncludePatterns(@TempDir tempDir: File) {
        File(tempDir, ".blockclipignore").writeText("!.env\n!.env.production\n!private.key\n")
        File(tempDir, ".env").writeText("SECRET=123")
        File(tempDir, ".env.production").writeText("SECRET=456")
        File(tempDir, ".env.example").writeText("SECRET=placeholder")
        File(tempDir, "certs").mkdirs()
        File(tempDir, "certs/private.key").writeText("KEY")
        File(tempDir, "src").mkdirs()
        File(tempDir, "src/app.ts").writeText("export const ok = true")

        val collected = GitIgnoreFilter.collectAllFiles(
            FsVirtualFile(tempDir),
            tempDir,
            options = GitIgnoreFilter.FilterOptions(
                useDefaultIgnores = false,
                useGitignore = false,
                includePatterns = listOf(".env", ".env.*", "**/*.key", "src/**/*.ts")
            )
        )
        assertEquals(listOf(".env.example", "src/app.ts"), toSortedRelPaths(tempDir, collected))
    }

    @Test
    fun testExplicitlySelectedIgnoredFolderReRootsAndLoadsInnerBlockClipIgnore(@TempDir tempDir: File) {
        File(tempDir, ".blockclipignore").writeText("fixtures/\n")
        val fixturesDir = File(tempDir, "fixtures").apply { mkdirs() }
        File(fixturesDir, ".blockclipignore").writeText("skip.json\n")
        File(fixturesDir, "keep.json").writeText("{\"ok\":true}")
        File(fixturesDir, "skip.json").writeText("{\"skip\":true}")
        File(fixturesDir, ".env").writeText("SECRET=1")

        val collected = GitIgnoreFilter.collectAllFiles(FsVirtualFile(fixturesDir), tempDir)
        assertEquals(listOf("fixtures/.blockclipignore", "fixtures/keep.json"), toSortedRelPaths(tempDir, collected))
    }

    @Test
    fun testInvalidAndMalformedPatternsAreSkippedIndividually(@TempDir tempDir: File) {
        File(tempDir, ".blockclipignore").writeText("\uFEFF[unclosed\n!\n   \n# comment\n*.skip\n")
        File(tempDir, "a.skip").writeText("skip me")
        File(tempDir, "b.ts").writeText("keep me")
        File(tempDir, "c.drop").writeText("drop me via custom")

        val collected = GitIgnoreFilter.collectAllFiles(
            FsVirtualFile(tempDir),
            tempDir,
            options = GitIgnoreFilter.FilterOptions(
                customIgnorePatterns = listOf("[invalid", "!", "\u0000bad", "*.drop"),
                includePatterns = listOf("[unclosed", "!negated.ts", "**/*.ts", "*.skip", "*.drop")
            )
        )
        assertEquals(listOf("b.ts"), toSortedRelPaths(tempDir, collected))
    }

    @Test
    fun testBlockClipSettingsPersistenceAndPatternParsing() {
        val settings = BlockClipSettings()
        assertEquals(true, settings.useDefaultIgnores)
        assertEquals(true, settings.useGitignore)
        assertEquals(emptyList<String>(), settings.customIgnorePatterns)
        assertEquals(emptyList<String>(), settings.includePatterns)

        settings.loadState(
            BlockClipSettings.StateData(
                maxContentSizeMB = -5,
                customIgnorePatterns = mutableListOf("  docs/  ", "", "   ", "**/*.test.ts"),
                includePatterns = mutableListOf("src/**/*.ts", "  "),
                useDefaultIgnores = false,
                useGitignore = false
            )
        )
        assertEquals(0, settings.maxContentSizeMB)
        assertEquals(listOf("docs/", "**/*.test.ts"), settings.customIgnorePatterns)
        assertEquals(listOf("src/**/*.ts"), settings.includePatterns)
        assertEquals(false, settings.useDefaultIgnores)
        assertEquals(false, settings.useGitignore)

        assertEquals(
            listOf("docs/", "**/*.test.ts"),
            BlockClipConfigurable.parsePatternsText("  docs/ \n\n **/*.test.ts \n   ")
        )
        assertEquals("docs/\n**/*.test.ts", BlockClipConfigurable.formatPatternsText(listOf("docs/", "**/*.test.ts")))
    }
}
