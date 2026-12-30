package com.symudo.blockclip

import com.intellij.openapi.application.ApplicationManager
import com.intellij.openapi.application.ReadAction
import com.intellij.openapi.fileTypes.FileTypeManager
import com.intellij.openapi.progress.ProcessCanceledException
import com.intellij.openapi.progress.ProgressIndicator
import com.intellij.openapi.project.Project
import com.intellij.openapi.roots.ProjectFileIndex
import com.intellij.openapi.vfs.VirtualFile
import java.io.File
import java.io.IOException

class GitIgnoreFilter(private val rootDir: File, includeDefaults: Boolean = true) {

    data class FilterOptions(
        val customIgnorePatterns: List<String> = emptyList(),
        val includePatterns: List<String> = emptyList(),
        val useDefaultIgnores: Boolean = true,
        val useGitignore: Boolean = true
    )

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

    private val patterns = mutableListOf<GitIgnoreRule>()

    data class GitIgnoreRule(
        val regex: Regex,
        val isDirectoryOnly: Boolean,
        val isNegation: Boolean
    )

    class IncludeMatcher(rawPatterns: Iterable<String>) {
        private val rules = mutableListOf<GitIgnoreRule>()

        init {
            for (raw in rawPatterns) {
                val line = sanitizeRawLine(raw) ?: continue
                if (line.startsWith("!") || isMalformedBracketPattern(line)) {
                    continue
                }
                var pattern = line.replace('\\', '/')
                val isDirectoryOnly = pattern.endsWith("/")
                if (isDirectoryOnly) {
                    pattern = pattern.removeSuffix("/")
                }
                if (pattern.isEmpty()) continue
                val regexStr = wildcardToRegex(pattern)
                try {
                    rules.add(GitIgnoreRule(Regex(regexStr), isDirectoryOnly, isNegation = false))
                } catch (_: Exception) {
                    // Skip malformed include pattern individually
                }
            }
        }

        val isActive: Boolean
            get() = rules.isNotEmpty()

        fun matches(relativePosixPath: String): Boolean {
            if (rules.isEmpty()) return true
            val normalized = relativePosixPath.replace('\\', '/').trimStart('/')
            if (normalized.isEmpty()) return false
            for (rule in rules) {
                if (rule.isDirectoryOnly) {
                    val match = rule.regex.find(normalized)
                    if (match != null && match.value.endsWith("/")) {
                        return true
                    }
                } else if (rule.regex.containsMatchIn(normalized)) {
                    return true
                }
            }
            return false
        }
    }

    init {
        if (includeDefaults) {
            for (name in defaultIgnoredNames) {
                addRule(name)
            }
        }
    }

    fun loadGitIgnore(file: File): Boolean = loadIgnoreFile(file)

    fun loadIgnoreFile(file: File): Boolean {
        if (!file.exists() || !file.isFile) return false
        var loadedAny = false
        try {
            file.forEachLine { rawLine ->
                if (addRule(rawLine)) {
                    loadedAny = true
                }
            }
        } catch (_: IOException) {
            return loadedAny
        }
        return loadedAny
    }

    fun addPatterns(rawPatterns: Iterable<String>): Boolean {
        var addedAny = false
        for (raw in rawPatterns) {
            if (addRule(raw)) {
                addedAny = true
            }
        }
        return addedAny
    }

    private fun addRule(rawRule: String): Boolean {
        val line = sanitizeRawLine(rawRule) ?: return false
        if (isMalformedBracketPattern(line)) return false

        var pattern = line.replace('\\', '/')
        val isNegation = pattern.startsWith("!")
        if (isNegation) {
            pattern = pattern.substring(1).trim()
        }
        val isDirectoryOnly = pattern.endsWith("/")
        if (isDirectoryOnly) {
            pattern = pattern.removeSuffix("/")
        }
        if (pattern.isEmpty()) return false

        val regexStr = wildcardToRegex(pattern)
        return try {
            patterns.add(GitIgnoreRule(Regex(regexStr), isDirectoryOnly, isNegation))
            true
        } catch (_: Exception) {
            false
        }
    }

    fun evaluatePath(relativePath: String, isDirectory: Boolean, initialIgnored: Boolean = false): Boolean {
        val normalized = relativePath.replace('\\', '/').trimStart('/')
        if (normalized.isEmpty()) return initialIgnored
        if (!isDirectory && MarkdownFormatter.isSensitiveFile(normalized)) {
            return true
        }
        var ignored = initialIgnored
        for (rule in patterns) {
            if (rule.isDirectoryOnly && !isDirectory) {
                // 目录规则（如 build/）同样忽略其内部文件（如 build/a.js），但不忽略同名普通文件（如 build）
                val match = rule.regex.find(normalized)
                if (match != null && match.value.endsWith("/")) {
                    ignored = !rule.isNegation
                }
                continue
            }
            if (rule.regex.containsMatchIn(normalized)) {
                ignored = !rule.isNegation
            }
        }
        return ignored
    }

    fun isIgnoredPath(relativePath: String, isDirectory: Boolean): Boolean {
        return evaluatePath(relativePath, isDirectory, initialIgnored = false)
    }

    fun evaluate(virtualFile: VirtualFile, initialIgnored: Boolean): Boolean {
        val relativePath = computeRelativeSubpath(rootDir.path, virtualFile.path) ?: return initialIgnored
        return evaluatePath(relativePath, virtualFile.isDirectory, initialIgnored)
    }

    fun isIgnored(virtualFile: VirtualFile): Boolean {
        return evaluate(virtualFile, initialIgnored = false)
    }

    companion object {
        const val BLOCKCLIP_IGNORE_FILENAME = ".blockclipignore"

        private fun sanitizeRawLine(rawLine: String): String? {
            val line = rawLine.trimStart('\uFEFF').trim()
            if (line.isEmpty() || line.startsWith("#") || line.contains('\u0000')) {
                return null
            }
            if (line.startsWith("!") && line.substring(1).trim().isEmpty()) {
                return null
            }
            return line
        }

        private fun isMalformedBracketPattern(pattern: String): Boolean {
            var inBracket = false
            var escaped = false
            for (ch in pattern) {
                if (escaped) {
                    escaped = false
                    continue
                }
                if (ch == '\\') {
                    escaped = true
                    continue
                }
                if (ch == '[') {
                    inBracket = true
                } else if (ch == ']' && inBracket) {
                    inBracket = false
                }
            }
            return inBracket
        }

        private fun wildcardToRegex(pattern: String): String {
            val sb = StringBuilder()
            val startsWithSlash = pattern.startsWith("/")
            val cleanPattern = if (startsWithSlash) pattern.substring(1) else pattern
            val hasInternalSlash = cleanPattern.contains('/')

            // gitignore 规范：含斜杠（除尾部斜杠外）的模式锚定在当前忽略文件所在目录根
            if (startsWithSlash || hasInternalSlash) {
                sb.append("^")
            } else {
                sb.append("(^|/)")
            }

            var i = 0
            while (i < cleanPattern.length) {
                val c = cleanPattern[i]
                when (c) {
                    '*' -> {
                        if (i + 1 < cleanPattern.length && cleanPattern[i + 1] == '*') {
                            if (i + 2 < cleanPattern.length && cleanPattern[i + 2] == '/') {
                                // **/ 同时匹配根目录（零层目录）与任意深层目录
                                sb.append("(?:.*/)?")
                                i += 2
                            } else {
                                sb.append(".*")
                                i++
                            }
                        } else {
                            sb.append("[^/]*")
                        }
                    }
                    '?' -> sb.append("[^/]")
                    '.', '(', ')', '+', '|', '^', '$', '@', '%', '{', '}', '[', ']', '\\' -> {
                        sb.append('\\').append(c)
                    }
                    else -> sb.append(c)
                }
                i++
            }
            sb.append("($|/)")
            return sb.toString()
        }

        private fun computeRelativeSubpath(baseDirPath: String, targetPath: String): String? {
            val rawRoot = baseDirPath.replace('\\', '/').trimEnd('/')
            val rawTarget = targetPath.replace('\\', '/')
            val rootNorm = MarkdownFormatter.normalizePathKey(rawRoot)
            val targetNorm = MarkdownFormatter.normalizePathKey(rawTarget)
            return if (targetNorm.startsWith("$rootNorm/") && rawTarget.length > rawRoot.length) {
                rawTarget.substring(rawRoot.length + 1)
            } else {
                null
            }
        }

        private fun buildRootFilter(dir: File, options: FilterOptions): GitIgnoreFilter? {
            val filter = GitIgnoreFilter(dir, includeDefaults = options.useDefaultIgnores)
            var hasRules = options.useDefaultIgnores

            if (options.useGitignore) {
                // Git 规范：.git/info/exclude 优先级高于仓库根 .gitignore，应后加载以允许覆盖
                if (filter.loadIgnoreFile(File(dir, ".gitignore"))) {
                    hasRules = true
                }
                if (filter.loadIgnoreFile(File(dir, ".git/info/exclude"))) {
                    hasRules = true
                }
            }

            // .blockclipignore 在 .gitignore 与 .git/info/exclude 之后加载，优先级更高
            if (filter.loadIgnoreFile(File(dir, BLOCKCLIP_IGNORE_FILENAME))) {
                hasRules = true
            }

            if (options.customIgnorePatterns.isNotEmpty() && filter.addPatterns(options.customIgnorePatterns)) {
                hasRules = true
            }

            return if (hasRules) filter else null
        }

        private fun buildSubdirFilter(dir: File, options: FilterOptions): GitIgnoreFilter? {
            val filter = GitIgnoreFilter(dir, includeDefaults = false)
            var hasRules = false

            if (options.useGitignore && filter.loadIgnoreFile(File(dir, ".gitignore"))) {
                hasRules = true
            }

            if (filter.loadIgnoreFile(File(dir, BLOCKCLIP_IGNORE_FILENAME))) {
                hasRules = true
            }

            return if (hasRules) filter else null
        }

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
            options: FilterOptions = BlockClipSettings.getCurrentFilterOptions()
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
                        options = options,
                        onFileFound = { child ->
                            val key = MarkdownFormatter.normalizePathKey(child.path)
                            if (!uniqueByPath.containsKey(key)) {
                                uniqueByPath[key] = child
                                reportFound(uniqueByPath.size)
                            }
                        }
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
            options: FilterOptions = BlockClipSettings.getCurrentFilterOptions()
        ): List<VirtualFile> {
            return collectAllFilesInternal(folder, projectBaseDir, indicator, project, options, onFileFound = null)
        }

        private fun collectAllFilesInternal(
            folder: VirtualFile,
            projectBaseDir: File?,
            indicator: ProgressIndicator?,
            project: Project?,
            options: FilterOptions,
            onFileFound: ((VirtualFile) -> Unit)?
        ): List<VirtualFile> {
            val folderFile = File(folder.path)
            val filters = mutableListOf<GitIgnoreFilter>()
            val includeMatcher = IncludeMatcher(options.includePatterns)
            var includeRootDir = folderFile

            // 1. 构建多层级过滤器链：仅当 folder 位于 projectBaseDir 之下时以项目根为起点，
            //    外部附加模块/目录则以 folder 自身为根，确保默认忽略规则、.git/info/exclude、.blockclipignore 与 customIgnorePatterns 生效
            val rawRoot = projectBaseDir?.path?.replace('\\', '/')?.trimEnd('/')
            val rawFolder = folderFile.path.replace('\\', '/').trimEnd('/')
            val rootNorm = rawRoot?.let { MarkdownFormatter.normalizePathKey(it) }
            val folderNorm = MarkdownFormatter.normalizePathKey(rawFolder)
            val isUnderProjectBase = projectBaseDir != null && projectBaseDir.exists() && rootNorm != null &&
                (folderNorm == rootNorm || folderNorm.startsWith("$rootNorm/"))

            if (isUnderProjectBase) {
                includeRootDir = projectBaseDir!!
                buildRootFilter(projectBaseDir, options)?.let { filters.add(it) }

                if (folderNorm.startsWith("$rootNorm/") && rawRoot != null && rawFolder.length > rawRoot.length) {
                    val relParts = rawFolder
                        .substring(rawRoot.length + 1)
                        .split('/')
                        .filter { it.isNotEmpty() }
                    var cur = projectBaseDir
                    // 先加载严格父级目录的忽略规则，不含目标目录自身
                    for (i in 0 until relParts.size - 1) {
                        cur = File(cur, relParts[i])
                        buildSubdirFilter(cur, options)?.let { filters.add(it) }
                    }

                    // 若用户主动复制一个自身已被父级规则/默认规则忽略的目录（如 dist / build / .vscode 或 .blockclipignore 忽略的目录），
                    // 改为以该目录为根应用忽略规则，避免因目录名命中父级规则而将其内部文件全部过滤为空（与 VS Code 对齐）
                    val folderIgnoredByParent = filters.fold(false) { ignored, filter ->
                        filter.evaluate(folder, ignored)
                    }
                    if (folderIgnoredByParent) {
                        filters.clear()
                        includeRootDir = folderFile
                        buildRootFilter(folderFile, options)?.let { filters.add(it) }
                    } else {
                        buildSubdirFilter(folderFile, options)?.let { filters.add(it) }
                    }
                }
            } else {
                buildRootFilter(folderFile, options)?.let { filters.add(it) }
            }

            // 若用户主动右键复制了一个本身被标为 Excluded 的目录，则不再因父级排除状态将其子文件过滤为空
            val skipProjectExcluded = !isProjectExcluded(folder, project)
            val result = mutableListOf<VirtualFile>()
            val visitedDirs = mutableSetOf<String>()
            traverse(
                dir = folder,
                includeRootDir = includeRootDir,
                filters = filters,
                includeMatcher = includeMatcher,
                options = options,
                result = result,
                visitedDirs = visitedDirs,
                indicator = indicator,
                project = project,
                skipProjectExcluded = skipProjectExcluded,
                onFileFound = onFileFound
            )
            return result
        }

        private fun traverse(
            dir: VirtualFile,
            includeRootDir: File,
            filters: List<GitIgnoreFilter>,
            includeMatcher: IncludeMatcher,
            options: FilterOptions,
            result: MutableList<VirtualFile>,
            visitedDirs: MutableSet<String>,
            indicator: ProgressIndicator?,
            project: Project?,
            skipProjectExcluded: Boolean,
            onFileFound: ((VirtualFile) -> Unit)?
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

            // 动态加载子目录自身的 .gitignore 和 .blockclipignore
            val dirFile = File(dir.path)
            val dirNorm = MarkdownFormatter.normalizePathKey(dirFile.path)
            val activeFilters = if (filters.none { MarkdownFormatter.normalizePathKey(it.rootDir.path) == dirNorm }) {
                val subFilter = buildSubdirFilter(dirFile, options)
                if (subFilter != null) filters + subFilter else filters
            } else {
                filters
            }

            val children = dir.children ?: return
            for (child in children) {
                indicator?.checkCanceled()
                if (!child.isValid) continue
                // 敏感文件属于安全红线，不可被任何 .gitignore / .blockclipignore 的 ! 规则或 includePatterns 放行
                if (!child.isDirectory && MarkdownFormatter.isSensitiveFile(child.name)) {
                    continue
                }
                // 尊重 IDE 目录树中的忽略与排除目录（例如插件生成并隐藏的数据/日志目录）
                if (isHiddenOrExcludedInIde(child, project, skipProjectExcluded)) {
                    continue
                }
                // 从外到内链式评估多层忽略规则，使子目录反选规则（!pattern）能够覆盖父级忽略规则
                val isIgnored = activeFilters.fold(false) { ignored, filter ->
                    filter.evaluate(child, ignored)
                }
                if (isIgnored) {
                    continue
                }
                if (child.isDirectory) {
                    // 不因目录不匹配 includePatterns 而剪枝，因为其内部子文件可能匹配
                    traverse(
                        dir = child,
                        includeRootDir = includeRootDir,
                        filters = activeFilters,
                        includeMatcher = includeMatcher,
                        options = options,
                        result = result,
                        visitedDirs = visitedDirs,
                        indicator = indicator,
                        project = project,
                        skipProjectExcluded = skipProjectExcluded,
                        onFileFound = onFileFound
                    )
                } else {
                    if (includeMatcher.isActive) {
                        val relToRoot = computeRelativeSubpath(includeRootDir.path, child.path)
                        if (relToRoot == null || !includeMatcher.matches(relToRoot)) {
                            continue
                        }
                    }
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
