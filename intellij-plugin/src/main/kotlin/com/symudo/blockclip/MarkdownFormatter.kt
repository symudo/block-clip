package com.symudo.blockclip

import com.intellij.openapi.application.ApplicationManager
import com.intellij.openapi.application.ReadAction
import com.intellij.openapi.fileEditor.FileDocumentManager
import com.intellij.openapi.fileTypes.UnknownFileType
import com.intellij.openapi.progress.ProcessCanceledException
import com.intellij.openapi.progress.ProgressIndicator
import com.intellij.openapi.project.Project
import com.intellij.openapi.vfs.VirtualFile
import java.io.File
import java.util.Locale
import kotlin.math.ceil
import kotlin.math.max

object MarkdownFormatter {
    const val DEFAULT_MAX_CONTENT_SIZE_MB = 50
    const val MAX_CONTENT_LENGTH: Long = DEFAULT_MAX_CONTENT_SIZE_MB.toLong() * 1024L * 1024L
    const val BLOCK_SEPARATOR = "\n\n---\n\n"
    private const val XML_WRAPPER_PREFIX = "<blockclip>\n<files>\n"
    private const val XML_WRAPPER_SUFFIX = "\n</files>\n</blockclip>\n"
    private const val JSON_WRAPPER_PREFIX = "{\n  \"files\": [\n"
    private const val JSON_WRAPPER_SUFFIX = "\n  ]\n}\n"
    private const val PLAIN_DIVIDER = "================"

    enum class OutputFormat(val id: String) {
        MARKDOWN("markdown"),
        XML("xml"),
        JSON("json"),
        PLAIN("plain");

        companion object {
            fun fromId(id: String?): OutputFormat {
                return when (id?.lowercase(Locale.ROOT)) {
                    "xml" -> XML
                    "json" -> JSON
                    "plain" -> PLAIN
                    else -> MARKDOWN
                }
            }
        }
    }

    enum class DirectoryTreeMode(val id: String) {
        AUTO("auto"),
        ALWAYS("always"),
        NEVER("never");

        companion object {
            fun fromId(id: String?): DirectoryTreeMode {
                return when (id?.lowercase(Locale.ROOT)) {
                    "always" -> ALWAYS
                    "never" -> NEVER
                    else -> AUTO
                }
            }
        }
    }

    data class ExportEntry(
        val relativePath: String,
        val language: String,
        val content: String,
        val lineRange: String? = null,
        val binary: Boolean = false
    )

    fun shouldIncludeDirectoryTree(
        mode: DirectoryTreeMode,
        itemCount: Int,
        isFolderCopy: Boolean = false
    ): Boolean {
        if (itemCount <= 0) return false
        return when (mode) {
            DirectoryTreeMode.ALWAYS -> true
            DirectoryTreeMode.NEVER -> false
            DirectoryTreeMode.AUTO -> isFolderCopy || itemCount >= 2
        }
    }

    private class DirectoryTreeNode(val name: String) {
        val children = LinkedHashMap<String, DirectoryTreeNode>()
    }

    private fun renderTreeChildren(
        childrenMap: Map<String, DirectoryTreeNode>,
        prefix: String,
        lines: MutableList<String>
    ) {
        val sorted = childrenMap.values.sortedWith(
            Comparator { a, b ->
                val aIsDir = a.children.isNotEmpty()
                val bIsDir = b.children.isNotEmpty()
                if (aIsDir != bIsDir) {
                    if (aIsDir) -1 else 1
                } else {
                    a.name.compareTo(b.name)
                }
            }
        )
        for (i in sorted.indices) {
            val child = sorted[i]
            val isLast = i == sorted.size - 1
            val connector = if (isLast) "└── " else "├── "
            val isDir = child.children.isNotEmpty()
            lines.add("$prefix$connector${if (isDir) "${child.name}/" else child.name}")
            if (isDir) {
                renderTreeChildren(child.children, "$prefix${if (isLast) "    " else "│   "}", lines)
            }
        }
    }

    /**
     * 根据实际包含的相对路径列表生成确定性、按目录优先字典序排列的 ASCII 目录树。
     */
    fun buildDirectoryTree(relativePaths: List<String>): String {
        val root = DirectoryTreeNode("")
        for (rawPath in relativePaths) {
            val segments = rawPath.replace('\\', '/').split('/').filter { it.isNotEmpty() && it != "." }
            if (segments.isEmpty()) continue
            var current = root
            for (seg in segments) {
                current = current.children.getOrPut(seg) { DirectoryTreeNode(seg) }
            }
        }
        if (root.children.isEmpty()) {
            return ""
        }
        val lines = mutableListOf<String>()
        renderTreeChildren(root.children, "", lines)
        return lines.joinToString("\n")
    }

    private fun stripInvalidXmlChars(text: String): String {
        val sb = StringBuilder(text.length)
        var changed = false
        for (ch in text) {
            val code = ch.code
            val isInvalid = code <= 0x08 || code == 0x0B || code == 0x0C || (code in 0x0E..0x1F)
            if (isInvalid) {
                changed = true
            } else {
                sb.append(ch)
            }
        }
        return if (changed) sb.toString() else text
    }

    fun escapeXmlText(text: String): String {
        val cleaned = stripInvalidXmlChars(text)
        val sb = StringBuilder(cleaned.length)
        for (ch in cleaned) {
            when (ch) {
                '&' -> sb.append("&amp;")
                '<' -> sb.append("&lt;")
                '>' -> sb.append("&gt;")
                else -> sb.append(ch)
            }
        }
        return sb.toString()
    }

    fun escapeXmlAttr(value: String): String {
        val cleaned = stripInvalidXmlChars(value)
        val sb = StringBuilder(cleaned.length)
        for (ch in cleaned) {
            when (ch) {
                '&' -> sb.append("&amp;")
                '<' -> sb.append("&lt;")
                '>' -> sb.append("&gt;")
                '"' -> sb.append("&quot;")
                '\'' -> sb.append("&apos;")
                else -> sb.append(ch)
            }
        }
        return sb.toString()
    }

    fun escapeJsonString(value: String): String {
        val sb = StringBuilder(value.length + 2)
        sb.append('"')
        for (ch in value) {
            when (ch) {
                '"' -> sb.append("\\\"")
                '\\' -> sb.append("\\\\")
                '\b' -> sb.append("\\b")
                '\u000C' -> sb.append("\\f")
                '\n' -> sb.append("\\n")
                '\r' -> sb.append("\\r")
                '\t' -> sb.append("\\t")
                else -> {
                    val code = ch.code
                    if (code < 0x20) {
                        sb.append(String.format(Locale.ROOT, "\\u%04x", code))
                    } else {
                        sb.append(ch)
                    }
                }
            }
        }
        sb.append('"')
        return sb.toString()
    }

    fun getDocumentWrapperOverhead(outputFormat: OutputFormat): Long {
        return when (outputFormat) {
            OutputFormat.MARKDOWN -> 0L
            OutputFormat.PLAIN -> 1L
            OutputFormat.XML -> (XML_WRAPPER_PREFIX.length + XML_WRAPPER_SUFFIX.length).toLong()
            OutputFormat.JSON -> (JSON_WRAPPER_PREFIX.length + JSON_WRAPPER_SUFFIX.length).toLong()
        }
    }

    fun getItemSeparator(outputFormat: OutputFormat): String {
        return when (outputFormat) {
            OutputFormat.MARKDOWN -> BLOCK_SEPARATOR
            OutputFormat.PLAIN -> "\n\n"
            OutputFormat.XML -> "\n"
            OutputFormat.JSON -> ",\n"
        }
    }

    fun formatFileBlock(
        relativePath: String,
        language: String,
        content: String,
        lineRange: String? = null
    ): String {
        val header = if (lineRange != null) "File: $relativePath ($lineRange)" else "File: $relativePath"
        val fence = getCodeFence(content)
        return "$header\n\n$fence$language\n$content\n$fence\n"
    }

    fun formatEntry(entry: ExportEntry, outputFormat: OutputFormat = OutputFormat.MARKDOWN): String {
        val cleanContent = sanitizeForClipboard(entry.content)
        return when (outputFormat) {
            OutputFormat.MARKDOWN -> {
                if (entry.binary) {
                    "File: ${entry.relativePath}\n"
                } else {
                    formatFileBlock(entry.relativePath, entry.language, cleanContent, entry.lineRange)
                }
            }
            OutputFormat.XML -> {
                val pathAttr = escapeXmlAttr(entry.relativePath)
                val linesAttr = if (entry.lineRange != null) " lines=\"${escapeXmlAttr(entry.lineRange)}\"" else ""
                if (entry.binary) {
                    "<file path=\"$pathAttr\"$linesAttr binary=\"true\" />"
                } else {
                    val langAttr = escapeXmlAttr(entry.language)
                    "<file path=\"$pathAttr\" language=\"$langAttr\"$linesAttr>\n${escapeXmlText(cleanContent)}\n</file>"
                }
            }
            OutputFormat.JSON -> {
                val sb = StringBuilder()
                sb.append("    {\n")
                sb.append("      \"path\": ").append(escapeJsonString(entry.relativePath)).append(",\n")
                sb.append("      \"language\": ").append(escapeJsonString(entry.language)).append(",\n")
                if (entry.lineRange != null) {
                    sb.append("      \"lineRange\": ").append(escapeJsonString(entry.lineRange)).append(",\n")
                }
                sb.append("      \"binary\": ").append(if (entry.binary) "true" else "false").append(",\n")
                sb.append("      \"content\": ").append(escapeJsonString(if (entry.binary) "" else cleanContent)).append('\n')
                sb.append("    }")
                sb.toString()
            }
            OutputFormat.PLAIN -> {
                if (entry.binary) {
                    "$PLAIN_DIVIDER\nFile: ${entry.relativePath} (binary)\n$PLAIN_DIVIDER"
                } else {
                    val header = if (entry.lineRange != null) {
                        "File: ${entry.relativePath} (${entry.lineRange})"
                    } else {
                        "File: ${entry.relativePath}"
                    }
                    "$PLAIN_DIVIDER\n$header\n$PLAIN_DIVIDER\n$cleanContent"
                }
            }
        }
    }

    fun formatDirectoryTreeSection(tree: String, outputFormat: OutputFormat): String {
        if (tree.isEmpty()) return ""
        return when (outputFormat) {
            OutputFormat.MARKDOWN -> {
                val fence = getCodeFence(tree)
                "Directory Structure:\n\n${fence}text\n$tree\n$fence\n"
            }
            OutputFormat.XML -> "<directory_structure>\n${escapeXmlText(tree)}\n</directory_structure>"
            OutputFormat.JSON -> "  \"directoryTree\": ${escapeJsonString(tree)},"
            OutputFormat.PLAIN -> "$PLAIN_DIVIDER\nDirectory Structure\n$PLAIN_DIVIDER\n$tree"
        }
    }

    fun getDirectoryTreeOverhead(relativePaths: List<String>, outputFormat: OutputFormat): Long {
        val tree = buildDirectoryTree(relativePaths)
        if (tree.isEmpty()) return 0L
        val section = formatDirectoryTreeSection(tree, outputFormat)
        return when (outputFormat) {
            OutputFormat.MARKDOWN -> section.length.toLong() + BLOCK_SEPARATOR.length.toLong()
            OutputFormat.PLAIN -> section.length.toLong() + 2L
            OutputFormat.XML, OutputFormat.JSON -> section.length.toLong() + 1L
        }
    }

    private fun estimatePathTreeUpperBound(relativePath: String): Long {
        val segCount = relativePath.replace('\\', '/').split('/').count { it.isNotEmpty() && it != "." }
        if (segCount == 0) return 0L
        return segCount.toLong() * (4L * segCount + 12L) + relativePath.length.toLong() * 6L
    }

    fun assembleFormattedDocument(
        formattedEntries: List<String>,
        relativePaths: List<String>,
        outputFormat: OutputFormat = OutputFormat.MARKDOWN,
        includeDirectoryTree: DirectoryTreeMode = DirectoryTreeMode.AUTO,
        isFolderCopy: Boolean = false
    ): String {
        if (formattedEntries.isEmpty()) return ""
        val includeTree = shouldIncludeDirectoryTree(includeDirectoryTree, formattedEntries.size, isFolderCopy)
        val tree = if (includeTree) buildDirectoryTree(relativePaths) else ""
        val treeSection = if (tree.isNotEmpty()) formatDirectoryTreeSection(tree, outputFormat) else ""
        val body = formattedEntries.joinToString(getItemSeparator(outputFormat))

        val output = when (outputFormat) {
            OutputFormat.MARKDOWN -> if (treeSection.isNotEmpty()) "$treeSection$BLOCK_SEPARATOR$body" else body
            OutputFormat.PLAIN -> "${if (treeSection.isNotEmpty()) "$treeSection\n\n$body" else body}\n"
            OutputFormat.XML -> buildString {
                append("<blockclip>\n")
                if (treeSection.isNotEmpty()) {
                    append(treeSection).append('\n')
                }
                append("<files>\n")
                append(body)
                append("\n</files>\n</blockclip>\n")
            }
            OutputFormat.JSON -> buildString {
                append("{\n")
                if (treeSection.isNotEmpty()) {
                    append(treeSection).append('\n')
                }
                append("  \"files\": [\n")
                append(body)
                append("\n  ]\n}\n")
            }
        }
        return sanitizeForClipboard(output)
    }

    fun formatDocument(
        entries: List<ExportEntry>,
        outputFormat: OutputFormat = OutputFormat.MARKDOWN,
        includeDirectoryTree: DirectoryTreeMode = DirectoryTreeMode.AUTO,
        isFolderCopy: Boolean = false
    ): String {
        if (entries.isEmpty()) return ""
        val formattedEntries = entries.map { formatEntry(it, outputFormat) }
        val relativePaths = entries.map { it.relativePath }
        return assembleFormattedDocument(formattedEntries, relativePaths, outputFormat, includeDirectoryTree, isFolderCopy)
    }

    /**
     * 将用户配置的 MB 上限换算为最大字符/字节数（使用 Long 避免大数值 Int 溢出）。
     * <= 0 表示无限制（Long.MAX_VALUE）。
     */
    fun resolveMaxContentLength(sizeMB: Int): Long {
        if (sizeMB <= 0) {
            return Long.MAX_VALUE
        }
        return sizeMB.toLong() * 1024L * 1024L
    }

    private val isWindows = System.getProperty("os.name").lowercase(Locale.ROOT).contains("win")

    private val binaryExtensions = setOf(
        "png", "jpg", "jpeg", "gif", "webp", "ico", "bmp", "svg",
        "mp3", "wav", "ogg", "flac",
        "mp4", "webm", "mkv", "avi", "mov",
        "pdf", "doc", "docx", "xls", "xlsx", "ppt", "pptx",
        "zip", "rar", "7z", "gz", "tar", "bz2",
        "exe", "dll", "so", "dylib", "app", "dmg",
        "class", "jar", "war", "ear",
        "woff", "woff2", "ttf", "otf", "eot",
        "db", "sqlite", "sqlite3", "bin", "dat", "ldb", "sst", "wal", "shm",
        "idx", "pack", "wasm", "node", "pyc", "pyo", "o", "a", "lib", "pdb",
        "hprof", "parquet", "avro", "pb",
        "lockb", "ds_store"
    )

    private val sensitiveExtensions = setOf("pem", "key", "p12", "pfx", "jks", "keystore")

    private val sensitiveExactNames = setOf(
        "id_rsa", "id_dsa", "id_ecdsa", "id_ed25519",
        ".npmrc", ".pypirc", ".netrc"
    )

    private val safeEnvSuffixes = listOf(".example", ".sample", ".template", ".dist")

    private val fileNameToLanguageMap = mapOf(
        "dockerfile" to "dockerfile",
        "makefile" to "makefile",
        "gnumakefile" to "makefile",
        "cmakelists.txt" to "cmake",
        "gemfile" to "ruby",
        "rakefile" to "ruby",
        "vagrantfile" to "ruby",
        "jenkinsfile" to "groovy",
        "justfile" to "just"
    )

    private val extensionToLanguageMap = mapOf(
        "js" to "javascript",
        "mjs" to "javascript",
        "cjs" to "javascript",
        "ts" to "typescript",
        "mts" to "typescript",
        "cts" to "typescript",
        "jsx" to "javascriptreact",
        "tsx" to "typescriptreact",
        "py" to "python",
        "rs" to "rust",
        "rb" to "ruby",
        "cs" to "csharp",
        "sh" to "bash",
        "bash" to "bash",
        "zsh" to "bash",
        "yml" to "yaml",
        "yaml" to "yaml",
        "json" to "json",
        "jsonc" to "jsonc",
        "html" to "html",
        "htm" to "html",
        "css" to "css",
        "scss" to "scss",
        "sass" to "sass",
        "less" to "less",
        "vue" to "vue",
        "svelte" to "svelte",
        "go" to "go",
        "java" to "java",
        "kt" to "kotlin",
        "kts" to "kotlin",
        "cpp" to "cpp",
        "c" to "c",
        "h" to "c",
        "hpp" to "cpp",
        "sql" to "sql",
        "md" to "markdown",
        "xml" to "xml",
        "toml" to "toml",
        "dockerfile" to "dockerfile"
    )

    fun normalizePathKey(path: String, caseInsensitive: Boolean = isWindows): String {
        val normalized = path.replace('\\', '/')
        return if (caseInsensitive) normalized.lowercase(Locale.ROOT) else normalized
    }

    fun isPathUnderDirectory(filePath: String, dirPath: String, caseInsensitive: Boolean = isWindows): Boolean {
        val dirPrefix = normalizePathKey(dirPath, caseInsensitive).trimEnd('/') + "/"
        return normalizePathKey(filePath, caseInsensitive).startsWith(dirPrefix)
    }

    fun isBinaryFile(file: VirtualFile): Boolean {
        val extension = file.extension?.lowercase(Locale.ROOT)
        if (extension != null && binaryExtensions.contains(extension)) {
            return true
        }
        // 在真实 IDE 环境下于 ReadAction 中借助 IntelliJ 自身文件类型系统判定已知二进制文件；
        // 排除 UnknownFileType（其 isBinary 恒为 true，否则未装语言插件的纯文本源码会被误判为二进制），
        // 未知类型交由后续前 8KB 流式 NUL 探测按内容准确判定。
        if (ApplicationManager.getApplication() != null) {
            try {
                val isBinary = ReadAction.compute<Boolean, Throwable> {
                    if (!file.isValid) return@compute false
                    val fileType = file.fileType
                    fileType !== UnknownFileType.INSTANCE && fileType.isBinary
                }
                if (isBinary) {
                    return true
                }
            } catch (ex: Exception) {
                if (ex is ProcessCanceledException) throw ex
            }
        }
        return false
    }

    /**
     * 与 Git 相同的内容级二进制探测：扫描前 sampleSize（默认 8KB）字节中是否包含 NUL (0x00) 空字节。
     * 彻底识别未知扩展名或无后缀的数据库/缓存/索引二进制文件，杜绝 Windows 剪贴板 NUL 截断。
     */
    fun isBinaryBytes(bytes: ByteArray, sampleSize: Int = 8192): Boolean {
        val limit = minOf(bytes.size, sampleSize)
        for (i in 0 until limit) {
            if (bytes[i] == 0.toByte()) {
                return true
            }
        }
        return false
    }

    /**
     * 写入系统剪贴板前的兜底清洗：移除任何 NUL (\0) 字符，防止 Windows CF_UNICODETEXT 截断后续代码。
     */
    fun sanitizeForClipboard(text: String): String {
        return if (text.indexOf('\u0000') >= 0) text.replace("\u0000", "") else text
    }

    /**
     * 判断是否为常见敏感文件（如 .env、密钥证书等）。
     * 保留 .env.example / .env.sample / .env.template / .env.dist 模板文件。
     */
    fun isSensitiveFile(fileName: String): Boolean {
        val lower = File(fileName).name.lowercase(Locale.ROOT)
        if (sensitiveExactNames.contains(lower)) {
            return true
        }
        if (lower == ".env" || lower.startsWith(".env.")) {
            return safeEnvSuffixes.none { lower.endsWith(it) }
        }
        val ext = lower.substringAfterLast('.', "")
        return sensitiveExtensions.contains(ext)
    }

    fun getLanguageByName(fileName: String): String {
        val lower = File(fileName).name.lowercase(Locale.ROOT)
        fileNameToLanguageMap[lower]?.let { return it }
        if (lower.startsWith("dockerfile.")) {
            return "dockerfile"
        }
        val dotIndex = lower.lastIndexOf('.')
        if (dotIndex > 0 && dotIndex < lower.length - 1) {
            val ext = lower.substring(dotIndex + 1)
            return extensionToLanguageMap[ext] ?: ext
        }
        return "plaintext"
    }

    fun getLanguage(file: VirtualFile): String {
        return getLanguageByName(file.name)
    }

    fun getCodeFence(content: String): String {
        val regex = Regex("`{3,}")
        val matches = regex.findAll(content)
        var maxBackticks = 3
        for (match in matches) {
            if (match.value.length >= maxBackticks) {
                maxBackticks = match.value.length + 1
            }
        }
        return "`".repeat(maxBackticks)
    }

    /**
     * 计算人类可读的行号范围（1-based），自动修正跨行选区停在下一行第 0 列导致的 Off-by-one 问题。
     */
    fun formatLineRange(startLineZeroBased: Int, endLineZeroBased: Int, endColumn: Int): String {
        val startLine = startLineZeroBased + 1
        var endLine = endLineZeroBased + 1
        if (endLineZeroBased > startLineZeroBased && endColumn == 0) {
            endLine -= 1
        }
        if (endLine < startLine) {
            endLine = startLine
        }
        return if (startLine == endLine) "line $startLine" else "lines $startLine-$endLine"
    }

    /**
     * 解析 lineRange 字符串中的起始 0-based 行号（用于编辑器跳转定位）。
     */
    fun parseStartLineZeroBased(lineRange: String?): Int {
        if (lineRange.isNullOrBlank()) return 0
        val match = Regex("\\d+").find(lineRange) ?: return 0
        val oneBased = match.value.toIntOrNull() ?: return 0
        return max(0, oneBased - 1)
    }

    /**
     * 轻量级 Token 粗略估算（零外部依赖）：
     * ASCII 约 4 字符 ≈ 1 token，非 ASCII（如中文）约 1.5 字符 ≈ 1 token。
     */
    fun estimateTokens(text: String): Int {
        if (text.isEmpty()) return 0
        var asciiCount = 0
        var nonAsciiCount = 0
        for (ch in text) {
            if (ch.code <= 0x7F) {
                asciiCount++
            } else {
                nonAsciiCount++
            }
        }
        return max(1, ceil(asciiCount / 4.0 + nonAsciiCount / 1.5).toInt())
    }

    fun formatBytes(bytes: Long): String {
        return when {
            bytes < 1024L -> "$bytes B"
            bytes < 1024L * 1024L -> String.format(Locale.US, "%.1f KB", bytes / 1024.0)
            else -> String.format(Locale.US, "%.2f MB", bytes / (1024.0 * 1024.0))
        }
    }

    fun formatTokenCount(tokens: Int): String {
        return if (tokens >= 1000) {
            String.format(Locale.US, "~%.1fk tokens", tokens / 1000.0)
        } else {
            "~$tokens tokens"
        }
    }

    /**
     * 零分配计算字符串的 UTF-8 字节长度（与 String.toByteArray(Charsets.UTF_8).size 字节级等价），
     * 避免大文本统计时额外分配整份临时 ByteArray。
     */
    fun utf8ByteLength(text: String): Long {
        var bytes = 0L
        var i = 0
        val len = text.length
        while (i < len) {
            val ch = text[i]
            val code = ch.code
            when {
                code <= 0x7F -> bytes += 1L
                code <= 0x7FF -> bytes += 2L
                Character.isHighSurrogate(ch) && i + 1 < len && Character.isLowSurrogate(text[i + 1]) -> {
                    bytes += 4L
                    i++
                }
                Character.isSurrogate(ch) -> bytes += 1L
                else -> bytes += 3L
            }
            i++
        }
        return bytes
    }

    fun formatStats(text: String): String {
        val byteSize = utf8ByteLength(text)
        val tokens = estimateTokens(text)
        return "${formatBytes(byteSize)}, ${formatTokenCount(tokens)}"
    }

    fun getRelativePath(file: VirtualFile, project: Project?): String {
        val basePath = project?.basePath
        if (basePath != null) {
            val rawBase = basePath.replace('\\', '/').trimEnd('/')
            val rawFile = file.path.replace('\\', '/')
            val baseNorm = normalizePathKey(rawBase)
            val fileNorm = normalizePathKey(rawFile)
            if (fileNorm.startsWith("$baseNorm/") && rawFile.length > rawBase.length) {
                return rawFile.substring(rawBase.length + 1)
            }
        }
        return file.name
    }

    sealed class FileReadResult {
        data class Ok(val content: String) : FileReadResult()
        object Binary : FileReadResult()
        object Missing : FileReadResult()
        object TooLarge : FileReadResult()
    }

    private fun readFileContentSafely(file: VirtualFile, remainingBudget: Long): FileReadResult {
        if (!file.isValid) {
            return FileReadResult.Missing
        }

        // 优先在 ReadAction 中仅读取已缓存/已打开的 Document（绝不用 getDocument 强行加载未打开文件，
        // 避免绕过前 8KB 二进制探测与物理大小预检，同时排除超大文件的截断预览文档）
        val app = ApplicationManager.getApplication()
        if (app != null) {
            val docText = ReadAction.compute<String?, Throwable> {
                if (!file.isValid) return@compute null
                val fdm = FileDocumentManager.getInstance()
                val doc = fdm.getCachedDocument(file) ?: return@compute null
                if (fdm.isPartialPreviewOfALargeFile(doc)) null else doc.text
            }
            if (docText != null) {
                return if (docText.length.toLong() > remainingBudget) {
                    FileReadResult.TooLarge
                } else {
                    FileReadResult.Ok(docText)
                }
            }
        }

        // 超出剩余预算时先流式读取前 8KB 探测二进制，避免未知二进制文件误报 TooLarge 中断后续复制；
        // 对大于 1MB 的未超限大文件也先做前 8KB 头探测，防止无限制模式下将超大未知二进制整份读入内存
        if (file.length > remainingBudget) {
            return if (isFileHeaderBinary(file)) FileReadResult.Binary else FileReadResult.TooLarge
        }
        if (file.length > 1024L * 1024L && isFileHeaderBinary(file)) {
            return FileReadResult.Binary
        }

        return try {
            val bytes = file.contentsToByteArray()
            if (isBinaryBytes(bytes)) {
                return FileReadResult.Binary
            }
            val text = String(bytes, Charsets.UTF_8)
            if (text.length.toLong() > remainingBudget) {
                FileReadResult.TooLarge
            } else {
                FileReadResult.Ok(text)
            }
        } catch (ex: Exception) {
            if (ex is ProcessCanceledException) throw ex
            FileReadResult.Missing
        }
    }

    private fun isFileHeaderBinary(file: VirtualFile, sampleSize: Int = 8192): Boolean {
        return try {
            file.inputStream.use { stream ->
                val buffer = ByteArray(sampleSize)
                var totalRead = 0
                while (totalRead < sampleSize) {
                    val read = stream.read(buffer, totalRead, sampleSize - totalRead)
                    if (read <= 0) break
                    totalRead += read
                }
                for (i in 0 until totalRead) {
                    if (buffer[i] == 0.toByte()) {
                        return true
                    }
                }
                false
            }
        } catch (ex: Exception) {
            if (ex is ProcessCanceledException) throw ex
            false
        }
    }

    fun formatSelection(
        file: VirtualFile,
        project: Project?,
        selectedText: String,
        lineRange: String,
        outputFormat: OutputFormat = BlockClipSettings.getCurrentOutputFormat(),
        includeDirectoryTree: DirectoryTreeMode = BlockClipSettings.getCurrentIncludeDirectoryTree()
    ): String {
        val relativePath = getRelativePath(file, project)
        val language = getLanguage(file)
        val entry = ExportEntry(
            relativePath = relativePath,
            language = language,
            content = selectedText,
            lineRange = lineRange,
            binary = false
        )
        return formatDocument(listOf(entry), outputFormat, includeDirectoryTree, isFolderCopy = false)
    }

    data class ProcessResult(
        val content: String,
        val processedCount: Int,
        val stoppedEarly: Boolean,
        val skippedMissingCount: Int = 0,
        val firstProcessedFileName: String? = null
    )

    fun processFiles(
        files: List<VirtualFile>,
        project: Project?,
        maxLength: Long = BlockClipSettings.getCurrentMaxLength(),
        indicator: ProgressIndicator? = null,
        outputFormat: OutputFormat = BlockClipSettings.getCurrentOutputFormat(),
        includeDirectoryTree: DirectoryTreeMode = BlockClipSettings.getCurrentIncludeDirectoryTree(),
        isFolderCopy: Boolean = false
    ): ProcessResult {
        val formattedContents = mutableListOf<String>()
        val acceptedPaths = mutableListOf<String>()
        val isUnlimited = maxLength == Long.MAX_VALUE
        val wrapperOverhead = getDocumentWrapperOverhead(outputFormat)
        val itemSeparatorLen = getItemSeparator(outputFormat).length.toLong()
        var currentBodyLength = 0L
        var currentTreeOverhead = 0L
        var cumulativeTreeUpperBound = 128L
        var stoppedEarly = false
        var skippedMissing = 0
        var firstProcessedFileName: String? = null
        val total = files.size

        if (indicator != null && total > 0) {
            indicator.isIndeterminate = false
        }

        for ((index, file) in files.withIndex()) {
            indicator?.checkCanceled()
            if (indicator != null && total > 0) {
                indicator.fraction = (index + 1).toDouble() / total.toDouble()
                indicator.text2 = "(${index + 1}/$total) ${file.name}"
            }

            val separatorLen = if (formattedContents.isEmpty()) 0L else itemSeparatorLen
            val remaining = if (isUnlimited) {
                Long.MAX_VALUE
            } else {
                maxLength - wrapperOverhead - currentBodyLength - separatorLen - currentTreeOverhead
            }
            if (remaining <= 0L) {
                stoppedEarly = true
                break
            }
            val relativePath = getRelativePath(file, project)
            val entry = if (isBinaryFile(file)) {
                ExportEntry(relativePath = relativePath, language = getLanguage(file), content = "", binary = true)
            } else {
                when (val read = readFileContentSafely(file, remaining)) {
                    is FileReadResult.Missing -> {
                        skippedMissing++
                        continue
                    }
                    is FileReadResult.TooLarge -> {
                        stoppedEarly = true
                        break
                    }
                    is FileReadResult.Binary -> {
                        ExportEntry(relativePath = relativePath, language = getLanguage(file), content = "", binary = true)
                    }
                    is FileReadResult.Ok -> {
                        ExportEntry(relativePath = relativePath, language = getLanguage(file), content = read.content, binary = false)
                    }
                }
            }

            val formattedBlock = formatEntry(entry, outputFormat)
            val nextBodyLength = currentBodyLength + separatorLen + formattedBlock.length.toLong()
            val nextCount = formattedContents.size + 1
            val willIncludeTree = shouldIncludeDirectoryTree(includeDirectoryTree, nextCount, isFolderCopy)
            val nextTreeUpperBound = cumulativeTreeUpperBound + estimatePathTreeUpperBound(entry.relativePath)

            if (!isUnlimited) {
                if (wrapperOverhead + nextBodyLength > maxLength) {
                    stoppedEarly = true
                    break
                }
                if (willIncludeTree && wrapperOverhead + nextBodyLength + nextTreeUpperBound > maxLength) {
                    val candidatePaths = ArrayList<String>(acceptedPaths.size + 1)
                    candidatePaths.addAll(acceptedPaths)
                    candidatePaths.add(entry.relativePath)
                    val exactTreeOverhead = getDirectoryTreeOverhead(candidatePaths, outputFormat)
                    if (wrapperOverhead + nextBodyLength + exactTreeOverhead > maxLength) {
                        stoppedEarly = true
                        break
                    }
                    currentTreeOverhead = exactTreeOverhead
                }
            }

            if (firstProcessedFileName == null) {
                firstProcessedFileName = file.name
            }
            formattedContents.add(formattedBlock)
            acceptedPaths.add(entry.relativePath)
            currentBodyLength = nextBodyLength
            cumulativeTreeUpperBound = nextTreeUpperBound
        }

        val finalContent = assembleFormattedDocument(
            formattedContents,
            acceptedPaths,
            outputFormat,
            includeDirectoryTree,
            isFolderCopy
        )
        return ProcessResult(finalContent, formattedContents.size, stoppedEarly, skippedMissing, firstProcessedFileName)
    }

    fun formatClipItem(
        item: ClipItem,
        project: Project?,
        outputFormat: OutputFormat = BlockClipSettings.getCurrentOutputFormat()
    ): String {
        val relativePath = item.relativePath.ifEmpty { getRelativePath(item.file, project) }
        if (!item.isSnippet && isBinaryFile(item.file)) {
            return formatEntry(
                ExportEntry(relativePath = relativePath, language = item.language, content = "", binary = true),
                outputFormat
            )
        }

        val fileContent = if (item.isSnippet) {
            item.snippetContent ?: ""
        } else {
            when (val read = readFileContentSafely(item.file, BlockClipSettings.getCurrentMaxLength())) {
                is FileReadResult.Binary -> {
                    return formatEntry(
                        ExportEntry(relativePath = relativePath, language = item.language, content = "", binary = true),
                        outputFormat
                    )
                }
                is FileReadResult.Ok -> read.content
                else -> ""
            }
        }

        return formatEntry(
            ExportEntry(
                relativePath = relativePath,
                language = item.language,
                content = fileContent,
                lineRange = item.lineRange,
                binary = false
            ),
            outputFormat
        )
    }

    fun processClipItems(
        items: List<ClipItem>,
        project: Project?,
        maxLength: Long = BlockClipSettings.getCurrentMaxLength(),
        indicator: ProgressIndicator? = null,
        outputFormat: OutputFormat = BlockClipSettings.getCurrentOutputFormat(),
        includeDirectoryTree: DirectoryTreeMode = BlockClipSettings.getCurrentIncludeDirectoryTree(),
        isFolderCopy: Boolean = false
    ): ProcessResult {
        val formattedContents = mutableListOf<String>()
        val acceptedPaths = mutableListOf<String>()
        val isUnlimited = maxLength == Long.MAX_VALUE
        val wrapperOverhead = getDocumentWrapperOverhead(outputFormat)
        val itemSeparatorLen = getItemSeparator(outputFormat).length.toLong()
        var currentBodyLength = 0L
        var currentTreeOverhead = 0L
        var cumulativeTreeUpperBound = 128L
        var stoppedEarly = false
        var skippedMissing = 0
        var firstProcessedFileName: String? = null
        val total = items.size

        if (indicator != null && total > 0) {
            indicator.isIndeterminate = false
        }

        for ((index, item) in items.withIndex()) {
            indicator?.checkCanceled()
            if (indicator != null && total > 0) {
                indicator.fraction = (index + 1).toDouble() / total.toDouble()
                indicator.text2 = "(${index + 1}/$total) ${item.file.name}"
            }

            val separatorLen = if (formattedContents.isEmpty()) 0L else itemSeparatorLen
            val remaining = if (isUnlimited) {
                Long.MAX_VALUE
            } else {
                maxLength - wrapperOverhead - currentBodyLength - separatorLen - currentTreeOverhead
            }
            if (remaining <= 0L) {
                stoppedEarly = true
                break
            }
            val relativePath = item.relativePath.ifEmpty { getRelativePath(item.file, project) }
            val entry = if (!item.isSnippet && isBinaryFile(item.file)) {
                ExportEntry(relativePath = relativePath, language = item.language, content = "", binary = true)
            } else if (item.isSnippet) {
                ExportEntry(
                    relativePath = relativePath,
                    language = item.language,
                    content = item.snippetContent ?: "",
                    lineRange = item.lineRange,
                    binary = false
                )
            } else {
                when (val read = readFileContentSafely(item.file, remaining)) {
                    is FileReadResult.Missing -> {
                        skippedMissing++
                        continue
                    }
                    is FileReadResult.TooLarge -> {
                        stoppedEarly = true
                        break
                    }
                    is FileReadResult.Binary -> {
                        ExportEntry(relativePath = relativePath, language = item.language, content = "", binary = true)
                    }
                    is FileReadResult.Ok -> {
                        ExportEntry(
                            relativePath = relativePath,
                            language = item.language,
                            content = read.content,
                            lineRange = item.lineRange,
                            binary = false
                        )
                    }
                }
            }

            val formattedBlock = formatEntry(entry, outputFormat)
            val nextBodyLength = currentBodyLength + separatorLen + formattedBlock.length.toLong()
            val nextCount = formattedContents.size + 1
            val willIncludeTree = shouldIncludeDirectoryTree(includeDirectoryTree, nextCount, isFolderCopy)
            val nextTreeUpperBound = cumulativeTreeUpperBound + estimatePathTreeUpperBound(entry.relativePath)

            if (!isUnlimited) {
                if (wrapperOverhead + nextBodyLength > maxLength) {
                    stoppedEarly = true
                    break
                }
                if (willIncludeTree && wrapperOverhead + nextBodyLength + nextTreeUpperBound > maxLength) {
                    val candidatePaths = ArrayList<String>(acceptedPaths.size + 1)
                    candidatePaths.addAll(acceptedPaths)
                    candidatePaths.add(entry.relativePath)
                    val exactTreeOverhead = getDirectoryTreeOverhead(candidatePaths, outputFormat)
                    if (wrapperOverhead + nextBodyLength + exactTreeOverhead > maxLength) {
                        stoppedEarly = true
                        break
                    }
                    currentTreeOverhead = exactTreeOverhead
                }
            }

            if (firstProcessedFileName == null) {
                firstProcessedFileName = item.file.name
            }
            formattedContents.add(formattedBlock)
            acceptedPaths.add(entry.relativePath)
            currentBodyLength = nextBodyLength
            cumulativeTreeUpperBound = nextTreeUpperBound
        }

        val finalContent = assembleFormattedDocument(
            formattedContents,
            acceptedPaths,
            outputFormat,
            includeDirectoryTree,
            isFolderCopy
        )
        return ProcessResult(finalContent, formattedContents.size, stoppedEarly, skippedMissing, firstProcessedFileName)
    }
}
