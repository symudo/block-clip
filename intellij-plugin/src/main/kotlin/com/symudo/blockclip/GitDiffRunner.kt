package com.symudo.blockclip

import com.intellij.openapi.progress.ProcessCanceledException
import com.intellij.openapi.progress.ProgressIndicator
import java.io.ByteArrayOutputStream
import java.io.File
import java.io.IOException
import java.nio.file.Path
import java.util.Locale
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean

enum class GitDiffScope {
    ALL,
    STAGED,
    UNSTAGED
}

data class FilteredDiffResult(
    val filteredDiff: String,
    val includedFileCount: Int,
    val skippedSensitiveCount: Int
)

sealed class GitExecResult {
    data class Ok(val stdout: String, val stderr: String) : GitExecResult()
    data class ExitError(val exitCode: Int, val stderr: String) : GitExecResult()
    object GitNotFound : GitExecResult()
    object Timeout : GitExecResult()
    object TooLarge : GitExecResult()
}

typealias GitCommandExecutor = (
    args: List<String>,
    cwd: File,
    timeoutMs: Long,
    maxBufferBytes: Int,
    indicator: ProgressIndicator?
) -> GitExecResult

sealed class GitDiffResult {
    data class Success(
        val content: String,
        val scope: GitDiffScope,
        val repoRoot: String,
        val includedFileCount: Int,
        val skippedSensitiveCount: Int,
        val scopedPaths: List<String>
    ) : GitDiffResult()

    data class Empty(
        val scope: GitDiffScope,
        val repoRoot: String,
        val skippedSensitiveCount: Int
    ) : GitDiffResult()

    data class TooLarge(
        val scope: GitDiffScope,
        val repoRoot: String
    ) : GitDiffResult()

    object GitNotFound : GitDiffResult()
    data class NotAGitRepo(val message: String) : GitDiffResult()
    object Timeout : GitDiffResult()
    data class GitError(val message: String) : GitDiffResult()
}

object GitDiffRunner {
    const val DEFAULT_TIMEOUT_MS = 15_000L
    const val MAX_BUFFER_BYTES = 128 * 1024 * 1024
    private const val MIN_BUFFER_BYTES = 2 * 1024 * 1024
    private const val BUFFER_HEADROOM_BYTES = 1024 * 1024
    private const val MAX_STDERR_BYTES = 64 * 1024
    private const val POLL_INTERVAL_MS = 50L

    fun resolveBufferLimit(maxLength: Long, explicitMaxBufferBytes: Int? = null): Int {
        if (explicitMaxBufferBytes != null && explicitMaxBufferBytes > 0) {
            return minOf(explicitMaxBufferBytes, MAX_BUFFER_BYTES)
        }
        if (maxLength == Long.MAX_VALUE || maxLength >= MAX_BUFFER_BYTES.toLong()) {
            return MAX_BUFFER_BYTES
        }
        val withHeadroom = maxLength.coerceAtLeast(0L) + BUFFER_HEADROOM_BYTES.toLong()
        return withHeadroom.coerceIn(MIN_BUFFER_BYTES.toLong(), MAX_BUFFER_BYTES.toLong()).toInt()
    }

    fun defaultGitExecutor(
        args: List<String>,
        cwd: File,
        timeoutMs: Long,
        maxBufferBytes: Int,
        indicator: ProgressIndicator?
    ): GitExecResult {
        indicator?.checkCanceled()
        val command = ArrayList<String>(args.size + 1)
        command.add("git")
        command.addAll(args)

        val process = try {
            ProcessBuilder(command)
                .directory(cwd)
                .start()
        } catch (ex: IOException) {
            val msg = (ex.message ?: "").lowercase(Locale.ROOT)
            if (msg.contains("error=2") || msg.contains("no such file") || msg.contains("cannot find the file") || msg.contains("createprocess error=2")) {
                return GitExecResult.GitNotFound
            }
            return GitExecResult.GitNotFound
        }

        val stdoutBuffer = ByteArrayOutputStream()
        val stderrBuffer = ByteArrayOutputStream()
        val overflowed = AtomicBoolean(false)

        val stdoutThread = Thread {
            try {
                process.inputStream.use { stream ->
                    val chunk = ByteArray(8192)
                    var total = 0
                    while (true) {
                        val read = stream.read(chunk)
                        if (read <= 0) break
                        if (total + read > maxBufferBytes) {
                            overflowed.set(true)
                            process.destroyForcibly()
                            break
                        }
                        stdoutBuffer.write(chunk, 0, read)
                        total += read
                    }
                }
            } catch (_: IOException) {
                // Process terminated or pipe closed
            }
        }
        stdoutThread.isDaemon = true

        val stderrThread = Thread {
            try {
                process.errorStream.use { stream ->
                    val chunk = ByteArray(4096)
                    var total = 0
                    while (true) {
                        val read = stream.read(chunk)
                        if (read <= 0) break
                        val allowed = minOf(read, MAX_STDERR_BYTES - total)
                        if (allowed > 0) {
                            stderrBuffer.write(chunk, 0, allowed)
                            total += allowed
                        }
                    }
                }
            } catch (_: IOException) {
                // Process terminated or pipe closed
            }
        }
        stderrThread.isDaemon = true

        stdoutThread.start()
        stderrThread.start()

        val deadline = System.nanoTime() + TimeUnit.MILLISECONDS.toNanos(timeoutMs)
        var timedOut = false
        try {
            while (true) {
                indicator?.checkCanceled()
                if (overflowed.get()) {
                    break
                }
                val remainingNs = deadline - System.nanoTime()
                if (remainingNs <= 0L) {
                    timedOut = true
                    process.destroyForcibly()
                    break
                }
                val waitMs = minOf(POLL_INTERVAL_MS, TimeUnit.NANOSECONDS.toMillis(remainingNs).coerceAtLeast(1L))
                if (process.waitFor(waitMs, TimeUnit.MILLISECONDS)) {
                    break
                }
            }
        } catch (ex: ProcessCanceledException) {
            process.destroyForcibly()
            throw ex
        } catch (_: InterruptedException) {
            Thread.currentThread().interrupt()
            process.destroyForcibly()
            throw ProcessCanceledException()
        } finally {
            if (process.isAlive) {
                process.destroyForcibly()
            }
            try {
                stdoutThread.join(1000)
                stderrThread.join(1000)
            } catch (_: InterruptedException) {
                Thread.currentThread().interrupt()
            }
        }

        if (overflowed.get()) {
            return GitExecResult.TooLarge
        }
        if (timedOut) {
            return GitExecResult.Timeout
        }

        val exitCode = process.exitValue()
        val stdout = stdoutBuffer.toString(Charsets.UTF_8)
        val stderr = stderrBuffer.toString(Charsets.UTF_8)
        return if (exitCode == 0) {
            GitExecResult.Ok(stdout, stderr)
        } else {
            GitExecResult.ExitError(exitCode, stderr.trim())
        }
    }

    private fun unquoteGitPath(raw: String): String {
        val trimmed = raw.trim()
        if (trimmed.length >= 2 && trimmed.startsWith("\"") && trimmed.endsWith("\"")) {
            val inner = trimmed.substring(1, trimmed.length - 1)
            val sb = StringBuilder(inner.length)
            var i = 0
            while (i < inner.length) {
                if (inner[i] == '\\' && i + 1 < inner.length) {
                    when (val next = inner[i + 1]) {
                        't' -> sb.append('\t')
                        'n' -> sb.append('\n')
                        'r' -> sb.append('\r')
                        '"', '\\' -> sb.append(next)
                        else -> sb.append(next)
                    }
                    i += 2
                } else {
                    sb.append(inner[i])
                    i++
                }
            }
            return sb.toString()
        }
        return trimmed
    }

    private fun stripDiffPrefix(filePath: String): String {
        return if (filePath.startsWith("a/") || filePath.startsWith("b/")) {
            filePath.substring(2)
        } else {
            filePath
        }
    }

    private fun parseQuotedPair(rest: String): Pair<String, String>? {
        val tokens = mutableListOf<String>()
        var i = 0
        while (i < rest.length && tokens.size < 2) {
            while (i < rest.length && rest[i] == ' ') i++
            if (i >= rest.length) break
            if (rest[i] == '"') {
                var end = i + 1
                while (end < rest.length) {
                    if (rest[end] == '\\') {
                        end += 2
                        continue
                    }
                    if (rest[end] == '"') {
                        end++
                        break
                    }
                    end++
                }
                tokens.add(unquoteGitPath(rest.substring(i, minOf(end, rest.length))))
                i = end
            } else {
                var end = i
                while (end < rest.length && rest[end] != ' ') end++
                tokens.add(rest.substring(i, end))
                i = end
            }
        }
        return if (tokens.size == 2) {
            Pair(stripDiffPrefix(tokens[0]), stripDiffPrefix(tokens[1]))
        } else {
            null
        }
    }

    fun parseDiffSectionFilePaths(section: String): List<String> {
        val lines = section.split(Regex("\\r?\\n"))
        val headerLine = lines.firstOrNull() ?: ""
        val paths = LinkedHashSet<String>()

        if (headerLine.startsWith("diff --git ")) {
            val rest = headerLine.removePrefix("diff --git ").trim()
            if (rest.contains('"')) {
                val pair = parseQuotedPair(rest)
                if (pair != null) {
                    if (pair.first.isNotEmpty()) paths.add(pair.first)
                    if (pair.second.isNotEmpty()) paths.add(pair.second)
                }
            } else {
                if (rest.length >= 5 && (rest.length - 1) % 2 == 0) {
                    val mid = (rest.length - 1) / 2
                    if (rest[mid] == ' ') {
                        val left = rest.substring(0, mid)
                        val right = rest.substring(mid + 1)
                        if (left.startsWith("a/") && right.startsWith("b/") && left.substring(2) == right.substring(2)) {
                            paths.add(left.substring(2))
                        }
                    }
                }
                if (paths.isEmpty()) {
                    val bMarkerIdx = rest.lastIndexOf(" b/")
                    if (rest.startsWith("a/") && bMarkerIdx > 2) {
                        paths.add(rest.substring(2, bMarkerIdx))
                        paths.add(rest.substring(bMarkerIdx + 3))
                    }
                }
            }
        }

        val limit = minOf(lines.size, 12)
        for (i in 1 until limit) {
            val line = lines[i]
            if (line.startsWith("@@ ")) break
            when {
                line.startsWith("rename from ") -> {
                    val p = unquoteGitPath(line.removePrefix("rename from "))
                    if (p.isNotEmpty()) paths.add(p)
                }
                line.startsWith("rename to ") -> {
                    val p = unquoteGitPath(line.removePrefix("rename to "))
                    if (p.isNotEmpty()) paths.add(p)
                }
                line.startsWith("copy from ") -> {
                    val p = unquoteGitPath(line.removePrefix("copy from "))
                    if (p.isNotEmpty()) paths.add(p)
                }
                line.startsWith("copy to ") -> {
                    val p = unquoteGitPath(line.removePrefix("copy to "))
                    if (p.isNotEmpty()) paths.add(p)
                }
                line.startsWith("--- ") -> {
                    val raw = line.substring(4).substringBefore('\t')
                    if (raw != "/dev/null") {
                        val p = stripDiffPrefix(unquoteGitPath(raw))
                        if (p.isNotEmpty()) paths.add(p)
                    }
                }
                line.startsWith("+++ ") -> {
                    val raw = line.substring(4).substringBefore('\t')
                    if (raw != "/dev/null") {
                        val p = stripDiffPrefix(unquoteGitPath(raw))
                        if (p.isNotEmpty()) paths.add(p)
                    }
                }
            }
        }

        return paths.toList()
    }

    fun filterSensitiveDiffSections(rawDiff: String): FilteredDiffResult {
        if (rawDiff.isBlank()) {
            return FilteredDiffResult("", 0, 0)
        }

        val lines = rawDiff.split(Regex("\\r?\\n"))
        val sections = mutableListOf<String>()
        val current = mutableListOf<String>()

        for (line in lines) {
            if (line.startsWith("diff --git ") && current.isNotEmpty()) {
                sections.add(current.joinToString("\n"))
                current.clear()
                current.add(line)
            } else {
                current.add(line)
            }
        }
        if (current.isNotEmpty()) {
            sections.add(current.joinToString("\n"))
        }

        val kept = mutableListOf<String>()
        var skippedSensitiveCount = 0

        for (section in sections) {
            if (section.isBlank()) continue
            val candidatePaths = parseDiffSectionFilePaths(section)
            if (candidatePaths.any { MarkdownFormatter.isSensitiveFile(it) }) {
                skippedSensitiveCount++
                continue
            }
            kept.add(section.trimEnd('\n'))
        }

        return FilteredDiffResult(
            filteredDiff = kept.joinToString("\n"),
            includedFileCount = kept.size,
            skippedSensitiveCount = skippedSensitiveCount
        )
    }

    fun validateRelativeGitPaths(repoRoot: String, filePaths: List<String>): List<String> {
        val rootPath: Path = File(repoRoot).toPath().toAbsolutePath().normalize()
        val seen = HashSet<String>()
        val result = mutableListOf<String>()

        for (candidate in filePaths) {
            if (candidate.isBlank()) continue
            val candidateFile = File(candidate)
            val resolved: Path = if (candidateFile.isAbsolute) {
                candidateFile.toPath().toAbsolutePath().normalize()
            } else {
                rootPath.resolve(candidate).normalize()
            }
            if (resolved == rootPath) {
                return emptyList()
            }
            if (!resolved.startsWith(rootPath)) {
                continue
            }
            val rel = rootPath.relativize(resolved).toString().replace('\\', '/')
            if (rel.isEmpty() || rel == "." || rel == ".." || rel.startsWith("../")) {
                continue
            }
            val dedupKey = MarkdownFormatter.normalizePathKey(rel)
            if (seen.add(dedupKey)) {
                result.add(rel)
            }
        }

        return result
    }

    fun buildGitDiffArgs(scope: GitDiffScope, relativePaths: List<String> = emptyList()): List<String> {
        val args = mutableListOf("-c", "core.quotepath=false", "diff", "--no-color", "--no-ext-diff")
        if (scope == GitDiffScope.STAGED) {
            args.add("--cached")
        }
        if (relativePaths.isNotEmpty()) {
            args.add("--")
            args.addAll(relativePaths)
        }
        return args
    }

    fun formatGitDiffSection(title: String, diffContent: String): String {
        val cleanDiff = MarkdownFormatter.sanitizeForClipboard(diffContent).trimEnd('\n')
        val fence = MarkdownFormatter.getCodeFence(cleanDiff)
        return "$title\n\n${fence}diff\n$cleanDiff\n$fence\n"
    }

    fun formatGitDiffOutput(
        scope: GitDiffScope,
        stagedDiff: String = "",
        unstagedDiff: String = "",
        scopedPaths: List<String> = emptyList()
    ): String {
        val suffix = if (scopedPaths.isNotEmpty()) " (${scopedPaths.joinToString(", ")})" else ""
        val sections = mutableListOf<String>()
        if ((scope == GitDiffScope.STAGED || scope == GitDiffScope.ALL) && stagedDiff.isNotBlank()) {
            sections.add(formatGitDiffSection("Git Diff: Staged Changes$suffix", stagedDiff))
        }
        if ((scope == GitDiffScope.UNSTAGED || scope == GitDiffScope.ALL) && unstagedDiff.isNotBlank()) {
            sections.add(formatGitDiffSection("Git Diff: Unstaged Changes$suffix", unstagedDiff))
        }
        return MarkdownFormatter.sanitizeForClipboard(sections.joinToString("\n"))
    }

    fun runGitDiff(
        cwd: File,
        scope: GitDiffScope,
        filePaths: List<String> = emptyList(),
        maxLength: Long = BlockClipSettings.getCurrentMaxLength(),
        timeoutMs: Long = DEFAULT_TIMEOUT_MS,
        maxBufferBytes: Int? = null,
        indicator: ProgressIndicator? = null,
        executor: GitCommandExecutor = ::defaultGitExecutor
    ): GitDiffResult {
        val effectiveBuffer = resolveBufferLimit(maxLength, maxBufferBytes)

        val rootExec = executor(listOf("rev-parse", "--show-toplevel"), cwd, timeoutMs, 1024 * 1024, indicator)
        val repoRoot = when (rootExec) {
            is GitExecResult.Ok -> rootExec.stdout.trim()
            is GitExecResult.GitNotFound -> return GitDiffResult.GitNotFound
            is GitExecResult.Timeout -> return GitDiffResult.Timeout
            is GitExecResult.TooLarge -> return GitDiffResult.TooLarge(scope, cwd.absolutePath)
            is GitExecResult.ExitError -> {
                val lower = rootExec.stderr.lowercase(Locale.ROOT)
                return if (lower.contains("not a git repository")) {
                    GitDiffResult.NotAGitRepo(rootExec.stderr)
                } else {
                    GitDiffResult.GitError(rootExec.stderr.ifBlank { "git exited with code ${rootExec.exitCode}" })
                }
            }
        }
        if (repoRoot.isEmpty()) {
            return GitDiffResult.NotAGitRepo("Not a git repository")
        }

        val repoRootFile = File(repoRoot)
        val scopedPaths = if (filePaths.isNotEmpty()) validateRelativeGitPaths(repoRoot, filePaths) else emptyList()

        fun executeSingle(singleScope: GitDiffScope): Pair<FilteredDiffResult?, GitDiffResult?> {
            val args = buildGitDiffArgs(singleScope, scopedPaths)
            return when (val execRes = executor(args, repoRootFile, timeoutMs, effectiveBuffer, indicator)) {
                is GitExecResult.Ok -> Pair(filterSensitiveDiffSections(execRes.stdout), null)
                is GitExecResult.GitNotFound -> Pair(null, GitDiffResult.GitNotFound)
                is GitExecResult.Timeout -> Pair(null, GitDiffResult.Timeout)
                is GitExecResult.TooLarge -> Pair(null, GitDiffResult.TooLarge(scope, repoRoot))
                is GitExecResult.ExitError -> {
                    val lower = execRes.stderr.lowercase(Locale.ROOT)
                    val err = if (lower.contains("not a git repository")) {
                        GitDiffResult.NotAGitRepo(execRes.stderr)
                    } else {
                        GitDiffResult.GitError(execRes.stderr.ifBlank { "git exited with code ${execRes.exitCode}" })
                    }
                    Pair(null, err)
                }
            }
        }

        var stagedDiff = ""
        var unstagedDiff = ""
        var includedFileCount = 0
        var skippedSensitiveCount = 0

        if (scope == GitDiffScope.STAGED || scope == GitDiffScope.ALL) {
            val (filtered, error) = executeSingle(GitDiffScope.STAGED)
            if (error != null) return error
            if (filtered != null) {
                stagedDiff = filtered.filteredDiff
                includedFileCount += filtered.includedFileCount
                skippedSensitiveCount += filtered.skippedSensitiveCount
            }
        }

        if (scope == GitDiffScope.UNSTAGED || scope == GitDiffScope.ALL) {
            val (filtered, error) = executeSingle(GitDiffScope.UNSTAGED)
            if (error != null) return error
            if (filtered != null) {
                unstagedDiff = filtered.filteredDiff
                includedFileCount += filtered.includedFileCount
                skippedSensitiveCount += filtered.skippedSensitiveCount
            }
        }

        if (stagedDiff.isBlank() && unstagedDiff.isBlank()) {
            return GitDiffResult.Empty(scope, repoRoot, skippedSensitiveCount)
        }

        val formatted = formatGitDiffOutput(scope, stagedDiff, unstagedDiff, scopedPaths)
        if (MarkdownFormatter.utf8ByteLength(formatted) > maxLength) {
            return GitDiffResult.TooLarge(scope, repoRoot)
        }

        return GitDiffResult.Success(
            content = formatted,
            scope = scope,
            repoRoot = repoRoot,
            includedFileCount = includedFileCount,
            skippedSensitiveCount = skippedSensitiveCount,
            scopedPaths = scopedPaths
        )
    }
}
