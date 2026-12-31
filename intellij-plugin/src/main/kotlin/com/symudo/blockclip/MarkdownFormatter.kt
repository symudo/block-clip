package com.symudo.blockclip

import com.intellij.openapi.application.ApplicationManager
import com.intellij.openapi.application.ReadAction
import com.intellij.openapi.fileEditor.FileDocumentManager
import com.intellij.openapi.fileTypes.UnknownFileType
import com.intellij.openapi.progress.ProcessCanceledException
import com.intellij.openapi.progress.ProgressIndicator
import com.intellij.openapi.project.Project
import com.intellij.openapi.vfs.VirtualFile
import com.intellij.util.concurrency.AppExecutorUtil
import java.io.File
import java.util.Locale
import java.util.concurrent.Callable
import java.util.concurrent.CancellationException
import java.util.concurrent.ExecutionException
import java.util.concurrent.ExecutorService
import java.util.concurrent.Future
import java.util.concurrent.TimeUnit
import java.util.concurrent.TimeoutException
import java.util.concurrent.atomic.AtomicBoolean
import kotlin.math.ceil
import kotlin.math.max

object MarkdownFormatter {
    const val DEFAULT_MAX_CONTENT_SIZE_MB = 50
    const val MAX_CONTENT_LENGTH: Long = DEFAULT_MAX_CONTENT_SIZE_MB.toLong() * 1024L * 1024L
    const val BLOCK_SEPARATOR = "\n\n---\n\n"
    const val DEFAULT_FILE_READ_CONCURRENCY = 16
    private const val LARGE_FILE_HEADER_PROBE_THRESHOLD = 1024L * 1024L
    private const val CANCEL_POLL_INTERVAL_MS = 50L

    internal interface ReadActionBridge {
        fun isApplicationAvailable(): Boolean
        fun <T> compute(action: () -> T): T
        fun getCachedDocumentText(file: VirtualFile): String?
    }

    internal object DefaultReadActionBridge : ReadActionBridge {
        override fun isApplicationAvailable(): Boolean = ApplicationManager.getApplication() != null

        override fun <T> compute(action: () -> T): T {
            return ReadAction.compute<T, Throwable> { action() }
        }

        override fun getCachedDocumentText(file: VirtualFile): String? {
            val fdm = FileDocumentManager.getInstance()
            val doc = fdm.getCachedDocument(file) ?: return null
            return if (fdm.isPartialPreviewOfALargeFile(doc)) null else doc.text
        }
    }

    @Volatile
    internal var readActionBridge: ReadActionBridge = DefaultReadActionBridge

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

    private fun hasBinaryExtension(file: VirtualFile): Boolean {
        val extension = file.extension?.lowercase(Locale.ROOT)
        return extension != null && binaryExtensions.contains(extension)
    }

    fun isBinaryFile(file: VirtualFile): Boolean {
        if (hasBinaryExtension(file)) {
            return true
        }
        // 在真实 IDE 环境下于 ReadAction 中借助 IntelliJ 自身文件类型系统判定已知二进制文件；
        // 排除 UnknownFileType（其 isBinary 恒为 true，否则未装语言插件的纯文本源码会被误判为二进制），
        // 未知类型交由后续前 8KB 流式 NUL 探测按内容准确判定。
        val bridge = readActionBridge
        if (bridge.isApplicationAvailable()) {
            try {
                val isBinary = bridge.compute {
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

    internal sealed class FileMetadataProbe {
        object Binary : FileMetadataProbe()
        object Missing : FileMetadataProbe()
        data class CachedDocument(val text: String) : FileMetadataProbe()
        object NeedsVfsRead : FileMetadataProbe()
    }

    sealed class FileReadResult {
        data class Ok(val content: String) : FileReadResult()
        object Binary : FileReadResult()
        object Missing : FileReadResult()
        object TooLarge : FileReadResult()
    }

    internal sealed class ItemResolution {
        data class Block(val block: String) : ItemResolution()
        object Missing : ItemResolution()
        object TooLarge : ItemResolution()
    }

    internal sealed class PreparedItem {
        data class Ready(val resolution: ItemResolution) : PreparedItem()
        data class CachedText(val text: String) : PreparedItem()
        data class UncachedVfs(val file: VirtualFile, val relativePath: String) : PreparedItem()
    }

    private sealed class WindowEntry {
        data class Resolved(val resolution: ItemResolution) : WindowEntry()
        data class CachedText(val text: String) : WindowEntry()
        data class Pending(val future: Future<ItemResolution>) : WindowEntry()
    }

    /**
     * 将二进制文件类型判定与已打开/已缓存 Document 读取合并至单次 ReadAction.compute，
     * 避免每个非二进制后缀文件获取两次读锁；绝不在 ReadAction 内执行 VFS 磁盘 I/O。
     */
    private fun inspectFileMetadata(file: VirtualFile): FileMetadataProbe {
        if (hasBinaryExtension(file)) {
            return FileMetadataProbe.Binary
        }
        val bridge = readActionBridge
        if (bridge.isApplicationAvailable()) {
            return bridge.compute {
                if (!file.isValid) return@compute FileMetadataProbe.Missing
                val isKnownBinary = try {
                    val fileType = file.fileType
                    fileType !== UnknownFileType.INSTANCE && fileType.isBinary
                } catch (ex: Exception) {
                    if (ex is ProcessCanceledException) throw ex
                    false
                }
                if (isKnownBinary) {
                    return@compute FileMetadataProbe.Binary
                }
                val docText = bridge.getCachedDocumentText(file)
                if (docText != null) {
                    FileMetadataProbe.CachedDocument(docText)
                } else {
                    FileMetadataProbe.NeedsVfsRead
                }
            }
        }
        return if (!file.isValid) FileMetadataProbe.Missing else FileMetadataProbe.NeedsVfsRead
    }

    /**
     * 在 ReadAction 之外读取未缓存的 VFS 文件内容（支持工作线程并发预取）。
     */
    private fun readUncachedVfsContent(
        file: VirtualFile,
        remainingBudget: Long,
        isAborted: () -> Boolean = { false }
    ): FileReadResult {
        if (isAborted()) {
            throw ProcessCanceledException()
        }
        if (!file.isValid) {
            return FileReadResult.Missing
        }

        // 超出剩余预算时先流式读取前 8KB 探测二进制，避免未知二进制文件误报 TooLarge 中断后续复制；
        // 对大于 1MB 的未超限大文件也先做前 8KB 头探测，防止无限制模式下将超大未知二进制整份读入内存
        val length = file.length
        if (length > remainingBudget) {
            return if (isFileHeaderBinary(file)) FileReadResult.Binary else FileReadResult.TooLarge
        }
        if (length > LARGE_FILE_HEADER_PROBE_THRESHOLD && isFileHeaderBinary(file)) {
            return FileReadResult.Binary
        }

        if (isAborted()) {
            throw ProcessCanceledException()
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
        lineRange: String
    ): String {
        val cleanText = sanitizeForClipboard(selectedText)
        val relativePath = getRelativePath(file, project)
        val language = getLanguage(file)
        val fence = getCodeFence(cleanText)
        return "File: $relativePath ($lineRange)\n\n$fence$language\n$cleanText\n$fence\n"
    }

    data class ProcessResult(
        val content: String,
        val processedCount: Int,
        val stoppedEarly: Boolean,
        val skippedMissingCount: Int = 0,
        val firstProcessedFileName: String? = null
    )

    /**
     * 有界并发滑动窗口处理器：
     * - 最多预取 concurrency 个未缓存 VFS 读取任务，控制内存与文件句柄占用；
     * - 严格按原始下标顺序提交结果、报告进度、计算 BLOCK_SEPARATOR 与 maxLength 预算；
     * - 一旦遇到 TooLarge、预算耗尽或用户取消，立即停止调度并取消所有待执行预取任务。
     */
    internal fun <T> processItemsWithBoundedConcurrency(
        items: List<T>,
        maxLength: Long,
        indicator: ProgressIndicator?,
        concurrency: Int = DEFAULT_FILE_READ_CONCURRENCY,
        executor: ExecutorService = AppExecutorUtil.getAppExecutorService(),
        getFileName: (T) -> String,
        prepareItem: (T) -> PreparedItem,
        formatTextBlock: (T, String) -> String
    ): ProcessResult {
        val formattedContents = mutableListOf<String>()
        var currentLength = 0L
        var stoppedEarly = false
        var skippedMissing = 0
        var firstProcessedFileName: String? = null
        val total = items.size

        if (indicator != null && total > 0) {
            indicator.isIndeterminate = false
        }

        val effectiveConcurrency = max(1, concurrency)
        val useAsyncPrefetch = total > 1 && effectiveConcurrency > 1
        val aborted = AtomicBoolean(false)
        val window = HashMap<Int, WindowEntry>(minOf(total, effectiveConcurrency) + 1)
        var inFlightCount = 0
        var nextToSchedule = 0

        fun computeBudget(): Long {
            val sep = if (formattedContents.isEmpty()) 0L else BLOCK_SEPARATOR.length.toLong()
            return if (maxLength == Long.MAX_VALUE) Long.MAX_VALUE else maxLength - currentLength - sep
        }

        fun resolveUncachedSync(item: T, uncached: PreparedItem.UncachedVfs, budget: Long): ItemResolution {
            return when (val read = readUncachedVfsContent(uncached.file, budget) { aborted.get() || indicator?.isCanceled == true }) {
                is FileReadResult.Missing -> ItemResolution.Missing
                is FileReadResult.TooLarge -> ItemResolution.TooLarge
                is FileReadResult.Binary -> ItemResolution.Block("File: ${uncached.relativePath}\n")
                is FileReadResult.Ok -> ItemResolution.Block(formatTextBlock(item, read.content))
            }
        }

        fun fillWindow(commitIndex: Int) {
            if (!useAsyncPrefetch || aborted.get() || indicator?.isCanceled == true) {
                return
            }
            val budget = computeBudget()
            if (budget <= 0L) {
                return
            }
            if (nextToSchedule < commitIndex) {
                nextToSchedule = commitIndex
            }
            while (
                nextToSchedule < total &&
                inFlightCount < effectiveConcurrency &&
                nextToSchedule - commitIndex < effectiveConcurrency
            ) {
                if (aborted.get() || indicator?.isCanceled == true) {
                    return
                }
                val idx = nextToSchedule++
                val item = items[idx]
                when (val prepared = prepareItem(item)) {
                    is PreparedItem.Ready -> {
                        window[idx] = WindowEntry.Resolved(prepared.resolution)
                    }
                    is PreparedItem.CachedText -> {
                        window[idx] = WindowEntry.CachedText(prepared.text)
                    }
                    is PreparedItem.UncachedVfs -> {
                        val future = executor.submit(Callable {
                            resolveUncachedSync(item, prepared, budget)
                        })
                        window[idx] = WindowEntry.Pending(future)
                        inFlightCount++
                    }
                }
            }
        }

        fun awaitFuture(future: Future<ItemResolution>): ItemResolution {
            while (true) {
                try {
                    return if (indicator != null) {
                        future.get(CANCEL_POLL_INTERVAL_MS, TimeUnit.MILLISECONDS)
                    } else {
                        future.get()
                    }
                } catch (_: TimeoutException) {
                    indicator?.checkCanceled()
                } catch (ex: ExecutionException) {
                    when (val cause = ex.cause) {
                        is ProcessCanceledException -> throw cause
                        is Error -> throw cause
                        is RuntimeException -> throw cause
                        else -> throw RuntimeException(cause ?: ex)
                    }
                } catch (_: CancellationException) {
                    indicator?.checkCanceled()
                    throw ProcessCanceledException()
                } catch (_: InterruptedException) {
                    Thread.currentThread().interrupt()
                    indicator?.checkCanceled()
                    throw ProcessCanceledException()
                }
            }
        }

        try {
            for ((index, item) in items.withIndex()) {
                indicator?.checkCanceled()
                if (indicator != null && total > 0) {
                    indicator.fraction = (index + 1).toDouble() / total.toDouble()
                    indicator.text2 = "(${index + 1}/$total) ${getFileName(item)}"
                }

                val separatorLen = if (formattedContents.isEmpty()) 0L else BLOCK_SEPARATOR.length.toLong()
                val remaining = if (maxLength == Long.MAX_VALUE) Long.MAX_VALUE else maxLength - currentLength - separatorLen
                if (remaining <= 0L) {
                    stoppedEarly = true
                    break
                }

                if (useAsyncPrefetch) {
                    fillWindow(index)
                }

                val entry = window.remove(index)
                val resolution = when (entry) {
                    is WindowEntry.Pending -> {
                        inFlightCount--
                        awaitFuture(entry.future)
                    }
                    is WindowEntry.Resolved -> entry.resolution
                    is WindowEntry.CachedText -> {
                        if (entry.text.length.toLong() > remaining) {
                            ItemResolution.TooLarge
                        } else {
                            ItemResolution.Block(formatTextBlock(item, entry.text))
                        }
                    }
                    null -> {
                        when (val prepared = prepareItem(item)) {
                            is PreparedItem.Ready -> prepared.resolution
                            is PreparedItem.CachedText -> {
                                if (prepared.text.length.toLong() > remaining) {
                                    ItemResolution.TooLarge
                                } else {
                                    ItemResolution.Block(formatTextBlock(item, prepared.text))
                                }
                            }
                            is PreparedItem.UncachedVfs -> resolveUncachedSync(item, prepared, remaining)
                        }
                    }
                }

                indicator?.checkCanceled()

                when (resolution) {
                    is ItemResolution.Missing -> {
                        skippedMissing++
                        if (useAsyncPrefetch && inFlightCount > 0) {
                            fillWindow(index + 1)
                        }
                        continue
                    }
                    is ItemResolution.TooLarge -> {
                        stoppedEarly = true
                        break
                    }
                    is ItemResolution.Block -> {
                        if (resolution.block.length.toLong() > remaining) {
                            stoppedEarly = true
                            break
                        }
                        if (firstProcessedFileName == null) {
                            firstProcessedFileName = getFileName(item)
                        }
                        formattedContents.add(resolution.block)
                        currentLength += separatorLen + resolution.block.length.toLong()
                        if (useAsyncPrefetch && inFlightCount > 0) {
                            fillWindow(index + 1)
                        }
                    }
                }
            }
        } finally {
            aborted.set(true)
            for (entry in window.values) {
                if (entry is WindowEntry.Pending) {
                    entry.future.cancel(true)
                }
            }
            window.clear()
        }

        val finalContent = sanitizeForClipboard(formattedContents.joinToString(BLOCK_SEPARATOR))
        return ProcessResult(finalContent, formattedContents.size, stoppedEarly, skippedMissing, firstProcessedFileName)
    }

    fun processFiles(
        files: List<VirtualFile>,
        project: Project?,
        maxLength: Long = BlockClipSettings.getCurrentMaxLength(),
        indicator: ProgressIndicator? = null
    ): ProcessResult {
        return processItemsWithBoundedConcurrency(
            items = files,
            maxLength = maxLength,
            indicator = indicator,
            getFileName = { it.name },
            prepareItem = { file ->
                val relativePath = getRelativePath(file, project)
                when (val probe = inspectFileMetadata(file)) {
                    is FileMetadataProbe.Binary -> PreparedItem.Ready(ItemResolution.Block("File: $relativePath\n"))
                    is FileMetadataProbe.Missing -> PreparedItem.Ready(ItemResolution.Missing)
                    is FileMetadataProbe.CachedDocument -> PreparedItem.CachedText(probe.text)
                    is FileMetadataProbe.NeedsVfsRead -> PreparedItem.UncachedVfs(file, relativePath)
                }
            },
            formatTextBlock = { file, content ->
                val relativePath = getRelativePath(file, project)
                val language = getLanguage(file)
                val fence = getCodeFence(content)
                "File: $relativePath\n\n$fence$language\n$content\n$fence\n"
            }
        )
    }

    fun formatClipItem(item: ClipItem, project: Project?): String {
        val relativePath = item.relativePath.ifEmpty { getRelativePath(item.file, project) }
        val fileContent = if (item.isSnippet) {
            item.snippetContent ?: ""
        } else {
            val maxLength = BlockClipSettings.getCurrentMaxLength()
            when (val probe = inspectFileMetadata(item.file)) {
                is FileMetadataProbe.Binary -> return "File: $relativePath\n"
                is FileMetadataProbe.Missing -> ""
                is FileMetadataProbe.CachedDocument -> if (probe.text.length.toLong() > maxLength) "" else probe.text
                is FileMetadataProbe.NeedsVfsRead -> when (val read = readUncachedVfsContent(item.file, maxLength)) {
                    is FileReadResult.Binary -> return "File: $relativePath\n"
                    is FileReadResult.Ok -> read.content
                    else -> ""
                }
            }
        }

        val cleanContent = sanitizeForClipboard(fileContent)
        val language = item.language
        val fence = getCodeFence(cleanContent)
        val header = if (item.lineRange != null) {
            "File: $relativePath (${item.lineRange})"
        } else {
            "File: $relativePath"
        }
        return "$header\n\n$fence$language\n$cleanContent\n$fence\n"
    }

    fun processClipItems(
        items: List<ClipItem>,
        project: Project?,
        maxLength: Long = BlockClipSettings.getCurrentMaxLength(),
        indicator: ProgressIndicator? = null
    ): ProcessResult {
        return processItemsWithBoundedConcurrency(
            items = items,
            maxLength = maxLength,
            indicator = indicator,
            getFileName = { it.file.name },
            prepareItem = { item ->
                val relativePath = item.relativePath.ifEmpty { getRelativePath(item.file, project) }
                if (item.isSnippet) {
                    val content = item.snippetContent ?: ""
                    val fence = getCodeFence(content)
                    val header = if (item.lineRange != null) "File: $relativePath (${item.lineRange})" else "File: $relativePath"
                    PreparedItem.Ready(ItemResolution.Block("$header\n\n$fence${item.language}\n$content\n$fence\n"))
                } else {
                    when (val probe = inspectFileMetadata(item.file)) {
                        is FileMetadataProbe.Binary -> PreparedItem.Ready(ItemResolution.Block("File: $relativePath\n"))
                        is FileMetadataProbe.Missing -> PreparedItem.Ready(ItemResolution.Missing)
                        is FileMetadataProbe.CachedDocument -> PreparedItem.CachedText(probe.text)
                        is FileMetadataProbe.NeedsVfsRead -> PreparedItem.UncachedVfs(item.file, relativePath)
                    }
                }
            },
            formatTextBlock = { item, content ->
                val relativePath = item.relativePath.ifEmpty { getRelativePath(item.file, project) }
                val fence = getCodeFence(content)
                "File: $relativePath\n\n$fence${item.language}\n$content\n$fence\n"
            }
        )
    }
}
