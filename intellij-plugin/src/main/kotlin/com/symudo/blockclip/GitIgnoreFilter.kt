package com.symudo.blockclip

import com.intellij.openapi.application.ApplicationManager
import com.intellij.openapi.application.ReadAction
import com.intellij.openapi.fileTypes.FileTypeManager
import com.intellij.openapi.progress.ProcessCanceledException
import com.intellij.openapi.progress.ProgressIndicator
import com.intellij.openapi.project.Project
import com.intellij.openapi.roots.ProjectFileIndex
import com.intellij.openapi.vfs.VFileProperty
import com.intellij.openapi.vfs.VirtualFile
import java.io.File
import java.io.IOException
import java.nio.file.Files
import java.nio.file.Path

class GitIgnoreFilter(private val rootDir: File, includeDefaults: Boolean = true) {

    private val defaultIgnoredNames = setOf(
        ".git",
        "node_modules",
        "dist",
        "build",
        "out",
        "coverage",
        ".idea",
        ".vscode",
        "package-lock.json",
        "yarn.lock",
        "pnpm-lock.yaml",
        "bun.lockb",
        ".DS_Store"
    )

    private val rawRoot: String = rootDir.path.replace('\\', '/').trimEnd('/')
    internal val rootNorm: String = MarkdownFormatter.normalizePathKey(rawRoot)
    private val rootNormPrefix: String = "$rootNorm/"

    private val patterns = mutableListOf<GitIgnoreRule>()

    private data class GitIgnoreRule(
        val matcher: PathMatcher,
        val isDirectoryOnly: Boolean,
        val isNegation: Boolean
    )

    internal class NfaScratch {
        var current: BooleanArray = EMPTY_BOOLEANS
        var next: BooleanArray = EMPTY_BOOLEANS
        internal var bufferAllocations: Int = 0
            private set

        fun ensureCapacity(minSize: Int) {
            if (current.size < minSize) {
                val newSize = maxOf(minSize, current.size * 2)
                current = BooleanArray(newSize)
                next = BooleanArray(newSize)
                bufferAllocations += 2
            }
        }
    }

    private interface PathMatcher {
        fun matches(path: String, scratch: NfaScratch): Boolean
    }

    private class LiteralMatcher(
        private val literal: String,
        private val anchored: Boolean
    ) : PathMatcher {
        override fun matches(path: String, scratch: NfaScratch): Boolean {
            val len = path.length
            val litLen = literal.length
            if (anchored) {
                return len == litLen && path.regionMatches(0, literal, 0, litLen)
            }
            val segStart = path.lastIndexOf('/') + 1
            return len - segStart == litLen && path.regionMatches(segStart, literal, 0, litLen)
        }
    }

    private class SuffixMatcher(
        private val suffix: String
    ) : PathMatcher {
        override fun matches(path: String, scratch: NfaScratch): Boolean {
            val len = path.length
            val sufLen = suffix.length
            val segStart = path.lastIndexOf('/') + 1
            return len - segStart >= sufLen && path.regionMatches(len - sufLen, suffix, 0, sufLen)
        }
    }

    private class GlobMatcher(
        private val ops: ByteArray,
        private val chars: CharArray,
        private val anchored: Boolean
    ) : PathMatcher {
        override fun matches(path: String, scratch: NfaScratch): Boolean {
            val acceptState = ops.size
            val stateCount = acceptState + 1
            scratch.ensureCapacity(stateCount)
            var current = scratch.current
            var next = scratch.next

            current.fill(false, 0, stateCount)
            current[0] = true
            applyEpsilonClosure(current)

            val len = path.length
            for (i in 0 until len) {
                val c = path[i]

                next.fill(false, 0, stateCount)
                for (s in 0 until acceptState) {
                    if (!current[s]) continue
                    when (ops[s]) {
                        OP_LITERAL -> if (c == chars[s]) next[s + 1] = true
                        OP_QUESTION -> if (c != '/') next[s + 1] = true
                        OP_SINGLE_STAR -> if (c != '/') next[s] = true
                        OP_DOUBLE_STAR -> next[s] = true
                        OP_ANY_UNTIL_SLASH -> {
                            next[s] = true
                            if (c == '/') next[s + 1] = true
                        }
                    }
                }

                if (!anchored && c == '/') {
                    next[0] = true
                }

                applyEpsilonClosure(next)

                if (anchored) {
                    var anyActive = false
                    for (s in 0..acceptState) {
                        if (next[s]) {
                            anyActive = true
                            break
                        }
                    }
                    if (!anyActive) return false
                }

                val tmp = current
                current = next
                next = tmp
            }

            return current[acceptState]
        }

        private fun applyEpsilonClosure(states: BooleanArray) {
            val acceptState = ops.size
            for (s in 0 until acceptState) {
                if (!states[s]) continue
                when (ops[s]) {
                    OP_SINGLE_STAR, OP_DOUBLE_STAR -> states[s + 1] = true
                    OP_SKIP_OR_ENTER -> {
                        states[s + 1] = true
                        states[s + 2] = true
                    }
                }
            }
        }
    }

    init {
        if (includeDefaults) {
            for (name in defaultIgnoredNames) {
                addRule(name)
            }
        }
    }

    fun loadGitIgnore(file: File): Boolean {
        if (!file.exists() || !file.isFile) return false
        var loadedAny = false
        var linesRead = 0
        var rulesLoaded = 0
        try {
            file.bufferedReader().use { reader ->
                while (linesRead < MAX_LINES_PER_FILE && rulesLoaded < MAX_RULES_PER_FILE) {
                    val rawLine = reader.readLine() ?: break
                    linesRead++
                    if (rawLine.length > MAX_LINE_LENGTH) continue
                    val withoutBom = if (linesRead == 1) rawLine.removePrefix("\uFEFF") else rawLine
                    val line = stripUnescapedTrailingSpaces(withoutBom)
                    if (line.isNotEmpty() && !line.startsWith("#")) {
                        if (addRule(line)) {
                            rulesLoaded++
                            loadedAny = true
                        }
                    }
                }
            }
        } catch (_: IOException) {
            return loadedAny
        }
        return loadedAny
    }

    fun loadCustomPatterns(rawPatterns: Iterable<String>): Boolean {
        var loadedAny = false
        var rulesLoaded = 0
        for (rawEntry in rawPatterns) {
            if (rulesLoaded >= MAX_RULES_PER_FILE) break
            val lines = rawEntry.split(Regex("\\r?\\n"))
            for (idx in lines.indices) {
                if (rulesLoaded >= MAX_RULES_PER_FILE) break
                val rawLine = lines[idx]
                if (rawLine.length > MAX_LINE_LENGTH || rawLine.indexOf('\u0000') >= 0) continue
                val withoutBom = if (idx == 0) rawLine.removePrefix("\uFEFF") else rawLine
                val line = stripUnescapedTrailingSpaces(withoutBom)
                if (line.isNotEmpty() && !line.startsWith("#")) {
                    if (addRule(line)) {
                        rulesLoaded++
                        loadedAny = true
                    }
                }
            }
        }
        return loadedAny
    }

    private fun isEscapedAt(text: String, index: Int): Boolean {
        var backslashes = 0
        var idx = index - 1
        while (idx >= 0 && text[idx] == '\\') {
            backslashes++
            idx--
        }
        return backslashes % 2 == 1
    }

    private fun stripUnescapedTrailingSpaces(line: String): String {
        var end = line.length
        while (end > 0 && line[end - 1] == ' ' && !isEscapedAt(line, end - 1)) {
            end--
        }
        return if (end == line.length) line else line.substring(0, end)
    }

    private fun addRule(rawRule: String, allowFastPaths: Boolean = true): Boolean {
        if (rawRule.length > MAX_LINE_LENGTH) return false
        var pattern = rawRule
        val isNegation = pattern.startsWith("!")
        if (isNegation) {
            pattern = pattern.substring(1)
        }
        val isDirectoryOnly = pattern.endsWith("/") && !isEscapedAt(pattern, pattern.lastIndex)
        if (isDirectoryOnly) {
            pattern = pattern.removeSuffix("/")
        }
        if (pattern.isEmpty() || pattern.length > MAX_PATTERN_LENGTH) return false

        val matcher = compileGlob(pattern, allowFastPaths) ?: return false
        patterns.add(GitIgnoreRule(matcher, isDirectoryOnly, isNegation))
        return true
    }

    internal fun addRuleForTest(rawRule: String, forceNfa: Boolean = false): Boolean {
        return addRule(rawRule, allowFastPaths = !forceNfa)
    }

    internal fun countMatchersForTest(): Triple<Int, Int, Int> {
        var literals = 0
        var suffixes = 0
        var nfas = 0
        for (rule in patterns) {
            when (rule.matcher) {
                is LiteralMatcher -> literals++
                is SuffixMatcher -> suffixes++
                is GlobMatcher -> nfas++
            }
        }
        return Triple(literals, suffixes, nfas)
    }

    private fun compileGlob(pattern: String, allowFastPaths: Boolean = true): PathMatcher? {
        val startsWithSlash = pattern.startsWith("/")
        val cleanPattern = if (startsWithSlash) pattern.substring(1) else pattern
        if (cleanPattern.isEmpty()) return null

        val tokenOps = ArrayList<Byte>(cleanPattern.length)
        val tokenChars = ArrayList<Char>(cleanPattern.length)
        var hasInternalSlash = false

        var i = 0
        while (i < cleanPattern.length) {
            val c = cleanPattern[i]
            when (c) {
                '\\' -> {
                    if (i + 1 >= cleanPattern.length) return null
                    tokenOps.add(OP_LITERAL)
                    tokenChars.add(cleanPattern[i + 1])
                    i++
                }
                '*' -> {
                    if (i + 1 < cleanPattern.length && cleanPattern[i + 1] == '*') {
                        if (i + 2 < cleanPattern.length && cleanPattern[i + 2] == '/') {
                            hasInternalSlash = true
                            // **/ 同时匹配根目录（零层目录）与任意深层目录；折叠连续 **/ 或 ** 后的 **/
                            val prev = tokenOps.lastOrNull()
                            if (prev != TOKEN_DOUBLE_STAR_SLASH && prev != OP_DOUBLE_STAR) {
                                tokenOps.add(TOKEN_DOUBLE_STAR_SLASH)
                                tokenChars.add('\u0000')
                            }
                            i += 2
                        } else {
                            val prev = tokenOps.lastOrNull()
                            when (prev) {
                                OP_DOUBLE_STAR -> {}
                                OP_SINGLE_STAR, TOKEN_DOUBLE_STAR_SLASH -> {
                                    tokenOps[tokenOps.lastIndex] = OP_DOUBLE_STAR
                                    tokenChars[tokenChars.lastIndex] = '\u0000'
                                }
                                else -> {
                                    tokenOps.add(OP_DOUBLE_STAR)
                                    tokenChars.add('\u0000')
                                }
                            }
                            i++
                        }
                    } else {
                        val prev = tokenOps.lastOrNull()
                        if (prev != OP_SINGLE_STAR && prev != OP_DOUBLE_STAR) {
                            tokenOps.add(OP_SINGLE_STAR)
                            tokenChars.add('\u0000')
                        }
                    }
                }
                '?' -> {
                    tokenOps.add(OP_QUESTION)
                    tokenChars.add('\u0000')
                }
                else -> {
                    if (c == '/') {
                        hasInternalSlash = true
                    }
                    tokenOps.add(OP_LITERAL)
                    tokenChars.add(c)
                }
            }
            i++
        }

        // gitignore 规范：含未转义斜杠（除尾部斜杠外）的模式锚定在当前 .gitignore 所在目录根
        val anchored = startsWithSlash || hasInternalSlash

        var wildcardCount = 0
        var stateCount = 0
        for (op in tokenOps) {
            when (op) {
                TOKEN_DOUBLE_STAR_SLASH -> {
                    wildcardCount++
                    stateCount += 2
                }
                OP_SINGLE_STAR, OP_DOUBLE_STAR, OP_QUESTION -> {
                    wildcardCount++
                    stateCount++
                }
                else -> stateCount++
            }
        }
        if (wildcardCount > MAX_WILDCARDS_PER_PATTERN) return null

        if (allowFastPaths) {
            if (wildcardCount == 0) {
                val literalChars = CharArray(tokenOps.size) { tokenChars[it] }
                if (anchored || literalChars.none { it == '/' }) {
                    return LiteralMatcher(String(literalChars), anchored)
                }
            }
            if (!anchored && wildcardCount == 1 && tokenOps.size >= 2 && tokenOps[0] == OP_SINGLE_STAR) {
                val suffixChars = CharArray(tokenOps.size - 1) { tokenChars[it + 1] }
                if (suffixChars.none { it == '/' }) {
                    return SuffixMatcher(String(suffixChars))
                }
            }
        }

        val ops = ByteArray(stateCount)
        val chars = CharArray(stateCount)
        var s = 0
        for (idx in tokenOps.indices) {
            val op = tokenOps[idx]
            if (op == TOKEN_DOUBLE_STAR_SLASH) {
                ops[s] = OP_SKIP_OR_ENTER
                chars[s] = '\u0000'
                ops[s + 1] = OP_ANY_UNTIL_SLASH
                chars[s + 1] = '\u0000'
                s += 2
            } else {
                ops[s] = op
                chars[s] = tokenChars[idx]
                s++
            }
        }

        return GlobMatcher(ops, chars, anchored)
    }

    internal fun evaluatePathWithScratch(
        relativePath: String,
        isDirectory: Boolean,
        initialIgnored: Boolean = false,
        scratch: NfaScratch
    ): Boolean {
        val normalized = relativePath.replace('\\', '/').trimStart('/').trimEnd('/')
        if (normalized.isEmpty()) return initialIgnored
        if (!isDirectory && MarkdownFormatter.isSensitiveFile(normalized)) {
            return true
        }

        // 按由外到内顺序评估父目录段：若任一父目录在当前过滤器中处于忽略状态，
        // 则其后代路径必须保持忽略，与递归遍历及 git check-ignore 行为保持一致
        var slashIdx = normalized.indexOf('/')
        while (slashIdx != -1) {
            if (slashIdx > 0) {
                val parentPath = normalized.substring(0, slashIdx)
                if (matchExactPath(parentPath, isDirectory = true, scratch = scratch) == MATCH_IGNORED) {
                    return true
                }
            }
            slashIdx = normalized.indexOf('/', slashIdx + 1)
        }

        return when (matchExactPath(normalized, isDirectory, scratch)) {
            MATCH_IGNORED -> true
            MATCH_NOT_IGNORED -> false
            else -> initialIgnored
        }
    }

    fun evaluatePath(relativePath: String, isDirectory: Boolean, initialIgnored: Boolean = false): Boolean {
        return evaluatePathWithScratch(relativePath, isDirectory, initialIgnored, NfaScratch())
    }

    private fun matchExactPath(normalizedPath: String, isDirectory: Boolean, scratch: NfaScratch): Int {
        // 逆序匹配规则并在首个命中时短路返回（最后一条匹配规则决定最终忽略状态）
        for (i in patterns.lastIndex downTo 0) {
            val rule = patterns[i]
            if (rule.isDirectoryOnly && !isDirectory) continue
            if (rule.matcher.matches(normalizedPath, scratch)) {
                return if (rule.isNegation) MATCH_NOT_IGNORED else MATCH_IGNORED
            }
        }
        return MATCH_NONE
    }

    fun isIgnoredPath(relativePath: String, isDirectory: Boolean): Boolean {
        return evaluatePath(relativePath, isDirectory, initialIgnored = false)
    }

    private fun toRelativePath(rawFile: String, fileNorm: String): String? {
        return if (fileNorm.startsWith(rootNormPrefix) && rawFile.length > rawRoot.length) {
            rawFile.substring(rawRoot.length + 1)
        } else {
            null
        }
    }

    private fun matchNormalizedExact(
        rawFile: String,
        fileNorm: String,
        isDirectory: Boolean,
        checkSensitive: Boolean,
        scratch: NfaScratch
    ): Int {
        val relativePath = toRelativePath(rawFile, fileNorm) ?: return MATCH_NONE
        val normalized = if (relativePath.isNotEmpty() && (relativePath[0] == '/' || relativePath[relativePath.length - 1] == '/')) {
            relativePath.trimStart('/').trimEnd('/')
        } else {
            relativePath
        }
        if (normalized.isEmpty()) return MATCH_NONE
        if (checkSensitive && !isDirectory && MarkdownFormatter.isSensitiveFile(normalized)) {
            return MATCH_IGNORED
        }
        return matchExactPath(normalized, isDirectory, scratch)
    }

    fun evaluate(virtualFile: VirtualFile, initialIgnored: Boolean): Boolean {
        val rawFile = virtualFile.path.replace('\\', '/')
        val fileNorm = MarkdownFormatter.normalizePathKey(rawFile)
        val relativePath = toRelativePath(rawFile, fileNorm) ?: return initialIgnored
        return evaluatePath(relativePath, virtualFile.isDirectory, initialIgnored)
    }

    companion object {
        private const val OP_LITERAL: Byte = 0
        private const val OP_QUESTION: Byte = 1
        private const val OP_SINGLE_STAR: Byte = 2
        private const val OP_DOUBLE_STAR: Byte = 3
        private const val OP_SKIP_OR_ENTER: Byte = 4
        private const val OP_ANY_UNTIL_SLASH: Byte = 5
        private const val TOKEN_DOUBLE_STAR_SLASH: Byte = 6

        private const val MATCH_NONE = 0
        private const val MATCH_NOT_IGNORED = 1
        private const val MATCH_IGNORED = 2

        private val EMPTY_BOOLEANS = BooleanArray(0)

        internal const val BLOCKCLIP_IGNORE_FILENAME = ".blockclipignore"
        internal const val MAX_LINE_LENGTH = 4096
        internal const val MAX_PATTERN_LENGTH = 1024
        internal const val MAX_WILDCARDS_PER_PATTERN = 128
        internal const val MAX_RULES_PER_FILE = 2000
        internal const val MAX_LINES_PER_FILE = 10_000

        private fun isProjectExcluded(file: VirtualFile, project: Project?): Boolean {
            if (ApplicationManager.getApplication() == null || project == null || project.isDisposed) {
                return false
            }
            return try {
                ReadAction.compute<Boolean, Throwable> {
                    file.isValid && ProjectFileIndex.getInstance(project).isExcluded(file)
                }
            } catch (ex: Exception) {
                if (ex is ProcessCanceledException) throw ex
                false
            }
        }

        private fun isHiddenOrExcludedInIde(
            child: VirtualFile,
            project: Project?,
            skipProjectExcluded: Boolean
        ): Boolean {
            if (ApplicationManager.getApplication() == null) return false
            return try {
                ReadAction.compute<Boolean, Throwable> {
                    if (!child.isValid) return@compute true
                    if (FileTypeManager.getInstance().isFileIgnored(child)) return@compute true
                    if (project != null && !project.isDisposed) {
                        val fileIndex = ProjectFileIndex.getInstance(project)
                        if (fileIndex.isUnderIgnored(child)) {
                            return@compute true
                        }
                        if (skipProjectExcluded && fileIndex.isExcluded(child)) {
                            return@compute true
                        }
                    }
                    false
                }
            } catch (ex: Exception) {
                if (ex is ProcessCanceledException) throw ex
                false
            }
        }

        /**
         * 按标准化路径保序去重（默认在 Windows 下大小写不敏感、Unix 下敏感），保留首次出现的条目。
         */
        fun deduplicateFiles(
            files: List<VirtualFile>,
            caseInsensitive: Boolean? = null
        ): List<VirtualFile> {
            val uniqueByPath = LinkedHashMap<String, VirtualFile>(files.size)
            for (file in files) {
                val key = if (caseInsensitive != null) {
                    MarkdownFormatter.normalizePathKey(file.path, caseInsensitive)
                } else {
                    MarkdownFormatter.normalizePathKey(file.path)
                }
                uniqueByPath.putIfAbsent(key, file)
            }
            return uniqueByPath.values.toList()
        }

        /**
         * 从混合目标（多个文件夹、普通文件或父子目录重叠）中递归收集文件并按标准化路径保序去重：
         * - 显式选中的普通文件直接保留；
         * - 选中的文件夹通过 collectAllFiles 递归扫描并应用忽略/敏感/排除规则；
         * - 跨多个目录共享累计发现文件数，实时更新进度并支持随时取消。
         */
        fun collectFilesFromTargets(
            targets: List<VirtualFile>,
            projectBaseDir: File?,
            indicator: ProgressIndicator? = null,
            project: Project? = null,
            useDefaultIgnores: Boolean = BlockClipSettings.getCurrentUseDefaultIgnores(),
            customIgnorePatterns: List<String> = BlockClipSettings.getCurrentCustomIgnorePatterns()
        ): List<VirtualFile> {
            val uniqueByPath = LinkedHashMap<String, VirtualFile>()
            var lastReportedCount = 0
            val reportFound: (Int) -> Unit = { totalFound ->
                if (indicator != null && (totalFound == 1 || totalFound - lastReportedCount >= 20)) {
                    lastReportedCount = totalFound
                    indicator.text2 = if (ApplicationManager.getApplication() != null) {
                        BlockClipBundle.message("progress.scanning.count", totalFound)
                    } else {
                        "Scanning ($totalFound)..."
                    }
                }
            }

            for (entry in targets) {
                indicator?.checkCanceled()
                if (!entry.isValid) continue
                if (entry.isDirectory) {
                    collectAllFilesInternal(
                        folder = entry,
                        projectBaseDir = projectBaseDir,
                        indicator = indicator,
                        project = project,
                        onFileFound = { child ->
                            val key = MarkdownFormatter.normalizePathKey(child.path)
                            if (!uniqueByPath.containsKey(key)) {
                                uniqueByPath[key] = child
                                reportFound(uniqueByPath.size)
                            }
                        },
                        useDefaultIgnores = useDefaultIgnores,
                        customIgnorePatterns = customIgnorePatterns
                    )
                } else {
                    val key = MarkdownFormatter.normalizePathKey(entry.path)
                    if (uniqueByPath.putIfAbsent(key, entry) == null) {
                        reportFound(uniqueByPath.size)
                    }
                }
            }

            return uniqueByPath.values.toList()
        }

        fun collectAllFiles(
            folder: VirtualFile,
            projectBaseDir: File?,
            indicator: ProgressIndicator? = null,
            project: Project? = null,
            useDefaultIgnores: Boolean = BlockClipSettings.getCurrentUseDefaultIgnores(),
            customIgnorePatterns: List<String> = BlockClipSettings.getCurrentCustomIgnorePatterns()
        ): List<VirtualFile> {
            return collectAllFilesInternal(
                folder = folder,
                projectBaseDir = projectBaseDir,
                indicator = indicator,
                project = project,
                onFileFound = null,
                useDefaultIgnores = useDefaultIgnores,
                customIgnorePatterns = customIgnorePatterns
            )
        }

        private fun isSymbolicLink(file: VirtualFile): Boolean {
            if (file.`is`(VFileProperty.SYMLINK)) {
                return true
            }
            return try {
                Files.isSymbolicLink(Path.of(file.path))
            } catch (_: Exception) {
                false
            }
        }

        private fun loadRootIgnoreFilter(rootDir: File, useDefaultIgnores: Boolean): GitIgnoreFilter {
            val filter = GitIgnoreFilter(rootDir, includeDefaults = useDefaultIgnores)
            // 固定优先级顺序：默认规则 -> .gitignore -> .git/info/exclude -> .blockclipignore
            filter.loadGitIgnore(File(rootDir, ".gitignore"))
            filter.loadGitIgnore(File(rootDir, ".git/info/exclude"))
            filter.loadGitIgnore(File(rootDir, BLOCKCLIP_IGNORE_FILENAME))
            return filter
        }

        private fun loadDirectoryIgnoreFilter(dir: File): GitIgnoreFilter? {
            val giFile = File(dir, ".gitignore")
            val bcFile = File(dir, BLOCKCLIP_IGNORE_FILENAME)
            val hasGi = giFile.exists() && giFile.isFile
            val hasBc = bcFile.exists() && bcFile.isFile
            if (!hasGi && !hasBc) return null
            val subFilter = GitIgnoreFilter(dir, includeDefaults = false)
            var loadedAny = false
            if (hasGi && subFilter.loadGitIgnore(giFile)) {
                loadedAny = true
            }
            if (hasBc && subFilter.loadGitIgnore(bcFile)) {
                loadedAny = true
            }
            return if (loadedAny) subFilter else null
        }

        private fun createCustomPatternsFilter(baseDir: File, customIgnorePatterns: List<String>): GitIgnoreFilter? {
            if (customIgnorePatterns.isEmpty()) return null
            val filter = GitIgnoreFilter(baseDir, includeDefaults = false)
            return if (filter.loadCustomPatterns(customIgnorePatterns)) filter else null
        }

        private fun collectAllFilesInternal(
            folder: VirtualFile,
            projectBaseDir: File?,
            indicator: ProgressIndicator?,
            project: Project?,
            onFileFound: ((VirtualFile) -> Unit)?,
            useDefaultIgnores: Boolean,
            customIgnorePatterns: List<String>
        ): List<VirtualFile> {
            val folderFile = File(folder.path)
            val filters = mutableListOf<GitIgnoreFilter>()

            // 1. 构建多层级过滤器链：仅当 folder 位于 projectBaseDir 之下时以项目根为起点，
            //    外部附加模块/目录则以 folder 自身为根，确保默认忽略规则与 .git/info/exclude/.blockclipignore 生效
            val rawRoot = projectBaseDir?.path?.replace('\\', '/')?.trimEnd('/')
            val rawFolder = folderFile.path.replace('\\', '/').trimEnd('/')
            val rootNorm = rawRoot?.let { MarkdownFormatter.normalizePathKey(it) }
            val folderNorm = MarkdownFormatter.normalizePathKey(rawFolder)
            val isProjectRoot = rootNorm != null && folderNorm == rootNorm
            if (!isProjectRoot && isSymbolicLink(folder)) {
                return emptyList()
            }
            val isUnderProjectBase = projectBaseDir != null && projectBaseDir.exists() && rootNorm != null &&
                (folderNorm == rootNorm || folderNorm.startsWith("$rootNorm/"))

            val scratch = NfaScratch()
            var userFilter: GitIgnoreFilter?

            if (isUnderProjectBase) {
                val rootFilter = loadRootIgnoreFilter(projectBaseDir!!, useDefaultIgnores)
                filters.add(rootFilter)
                userFilter = createCustomPatternsFilter(projectBaseDir, customIgnorePatterns)

                if (folderNorm.startsWith("$rootNorm/") && rawRoot != null && rawFolder.length > rawRoot.length) {
                    val relParts = rawFolder
                        .substring(rawRoot.length + 1)
                        .split('/')
                        .filter { it.isNotEmpty() }
                    var cur = projectBaseDir
                    var folderIgnoredByParent = false
                    for (part in relParts) {
                        cur = File(cur, part)
                        val rawCurPath = cur.path.replace('\\', '/')
                        val curPathNorm = MarkdownFormatter.normalizePathKey(rawCurPath)
                        // 按由外到内逐段链式评估目录状态，使子目录 .gitignore/.blockclipignore 的 !dir/ 能正确反选外层被忽略的目录，
                        // 同时在任一祖先目录未被反选而保持忽略时正确回退为本地根过滤器
                        val curIgnored = evaluateLayers(
                            activeFilters = filters,
                            userFilter = userFilter,
                            rawPath = rawCurPath,
                            normalizedPathKey = curPathNorm,
                            isDirectory = true,
                            scratch = scratch
                        )
                        if (curIgnored) {
                            folderIgnoredByParent = true
                            break
                        }
                        val midFilter = loadDirectoryIgnoreFilter(cur)
                        if (midFilter != null) {
                            filters.add(midFilter)
                        }
                    }

                    // 若用户主动复制一个自身已被父级规则/默认规则忽略的目录（如 dist / build / .vscode），
                    // 改为以该目录为根应用忽略规则，避免因目录名命中父级规则而将其内部文件全部过滤为空（与 VS Code 对齐）
                    if (folderIgnoredByParent) {
                        filters.clear()
                        filters.add(loadRootIgnoreFilter(folderFile, useDefaultIgnores))
                        userFilter = createCustomPatternsFilter(folderFile, customIgnorePatterns)
                    }
                }
            } else {
                filters.add(loadRootIgnoreFilter(folderFile, useDefaultIgnores))
                userFilter = createCustomPatternsFilter(folderFile, customIgnorePatterns)
            }

            // 若用户主动右键复制了一个本身被标为 Excluded 的目录，则不再因父级排除状态将其子文件过滤为空
            val skipProjectExcluded = !isProjectExcluded(folder, project)
            val result = mutableListOf<VirtualFile>()
            val visitedDirs = mutableSetOf<String>()
            traverse(
                dir = folder,
                filters = filters,
                userFilter = userFilter,
                result = result,
                visitedDirs = visitedDirs,
                indicator = indicator,
                project = project,
                skipProjectExcluded = skipProjectExcluded,
                onFileFound = onFileFound,
                scratch = scratch
            )
            return result
        }

        private fun evaluateLayers(
            activeFilters: List<GitIgnoreFilter>,
            userFilter: GitIgnoreFilter?,
            rawPath: String,
            normalizedPathKey: String,
            isDirectory: Boolean,
            scratch: NfaScratch
        ): Boolean {
            // 用户自定义忽略规则具有最高优先级（晚于 .gitignore 与 .blockclipignore 生效），
            // 因此逆序评估时优先检查 userFilter，随后从内层到外层做精确路径逆序评估
            if (userFilter != null) {
                when (
                    userFilter.matchNormalizedExact(
                        rawFile = rawPath,
                        fileNorm = normalizedPathKey,
                        isDirectory = isDirectory,
                        checkSensitive = false,
                        scratch = scratch
                    )
                ) {
                    MATCH_IGNORED -> return true
                    MATCH_NOT_IGNORED -> return false
                }
            }
            for (i in activeFilters.lastIndex downTo 0) {
                when (
                    activeFilters[i].matchNormalizedExact(
                        rawFile = rawPath,
                        fileNorm = normalizedPathKey,
                        isDirectory = isDirectory,
                        checkSensitive = false,
                        scratch = scratch
                    )
                ) {
                    MATCH_IGNORED -> return true
                    MATCH_NOT_IGNORED -> return false
                }
            }
            return false
        }

        private fun traverse(
            dir: VirtualFile,
            filters: List<GitIgnoreFilter>,
            userFilter: GitIgnoreFilter?,
            result: MutableList<VirtualFile>,
            visitedDirs: MutableSet<String>,
            indicator: ProgressIndicator?,
            project: Project?,
            skipProjectExcluded: Boolean,
            onFileFound: ((VirtualFile) -> Unit)?,
            scratch: NfaScratch
        ) {
            indicator?.checkCanceled()
            if (!dir.isValid) return
            val canonicalKey = try {
                MarkdownFormatter.normalizePathKey(File(dir.path).canonicalPath)
            } catch (_: Exception) {
                MarkdownFormatter.normalizePathKey(dir.path)
            }
            if (!visitedDirs.add(canonicalKey)) {
                return
            }

            // 动态加载子目录自身的 .gitignore 与 .blockclipignore
            val dirFile = File(dir.path)
            val dirNorm = MarkdownFormatter.normalizePathKey(dirFile.path.replace('\\', '/').trimEnd('/'))
            val activeFilters = if (filters.none { it.rootNorm == dirNorm }) {
                val subFilter = loadDirectoryIgnoreFilter(dirFile)
                if (subFilter != null) filters + subFilter else filters
            } else {
                filters
            }

            val children = dir.children ?: return
            for (child in children) {
                indicator?.checkCanceled()
                if (!child.isValid) continue
                if (isSymbolicLink(child)) continue
                val isDirectory = child.isDirectory
                // 敏感文件属于安全红线，不可被任何 .gitignore / .blockclipignore / 自定义规则的 ! 反选放行
                if (!isDirectory && MarkdownFormatter.isSensitiveFile(child.name)) {
                    continue
                }
                // 尊重 IDE 目录树中的忽略与排除目录（例如插件生成并隐藏的数据/日志目录）
                if (isHiddenOrExcludedInIde(child, project, skipProjectExcluded)) {
                    continue
                }
                val rawChildPath = child.path.replace('\\', '/')
                val childNorm = MarkdownFormatter.normalizePathKey(rawChildPath)
                if (evaluateLayers(activeFilters, userFilter, rawChildPath, childNorm, isDirectory, scratch)) {
                    continue
                }
                if (isDirectory) {
                    traverse(
                        dir = child,
                        filters = activeFilters,
                        userFilter = userFilter,
                        result = result,
                        visitedDirs = visitedDirs,
                        indicator = indicator,
                        project = project,
                        skipProjectExcluded = skipProjectExcluded,
                        onFileFound = onFileFound,
                        scratch = scratch
                    )
                } else {
                    result.add(child)
                    if (onFileFound != null) {
                        onFileFound(child)
                    } else if (indicator != null && (result.size == 1 || result.size % 20 == 0)) {
                        indicator.text2 = if (ApplicationManager.getApplication() != null) {
                            BlockClipBundle.message("progress.scanning.count", result.size)
                        } else {
                            "Scanning (${result.size})..."
                        }
                    }
                }
            }
        }
    }
}
