package com.symudo.blockclip.bridge

import com.symudo.blockclip.MarkdownFormatter
import java.io.ByteArrayOutputStream
import java.nio.charset.StandardCharsets
import java.time.LocalDateTime
import java.time.format.DateTimeFormatter
import java.util.zip.ZipEntry
import java.util.zip.ZipOutputStream

data class PackInputItem(
    val relativePath: String,
    val language: String,
    val content: String,
    val isBinary: Boolean = false,
    val lineRange: String? = null
)

data class PackedArtifact(
    val bytes: ByteArray,
    val fileName: String,
    val mimeType: String,
    val fileCount: Int,
    val engine: String,
    val sensitiveExcluded: Int
)

object BridgeZipPacker {
    private val timeFormatter = DateTimeFormatter.ofPattern("HHmmss")

    fun normalizeRelativePath(rawPath: String): String {
        var s = rawPath.trim().replace('\\', '/')
        if (s.length >= 2 && s[1] == ':' && s[0].isLetter()) {
            s = s.substring(2).trimStart('/')
        }
        val segs = ArrayList<String>()
        for (part in s.split('/')) {
            val trimmed = part.trim()
            if (trimmed.isEmpty() || trimmed == ".") continue
            if (trimmed == "..") {
                if (segs.isNotEmpty()) segs.removeAt(segs.size - 1)
                continue
            }
            val cleaned = trimmed.replace(Regex("[<>:\"|?*\\p{Cntrl}]"), "_")
            if (cleaned.isNotEmpty() && cleaned != "." && cleaned != "..") {
                segs.add(cleaned)
            }
        }
        return segs.joinToString("/")
    }

    fun isSensitiveRelativePath(relativePath: String): Boolean {
        val base = relativePath.substringAfterLast('/')
        return MarkdownFormatter.isSensitiveFile(base)
    }

    private fun commentLine(relativePath: String, language: String, label: String): String {
        val base = relativePath.substringAfterLast('/').lowercase()
        val ext = base.substringAfterLast('.', "").lowercase().ifEmpty { language.lowercase() }
        return when {
            ext in setOf("py", "pyi", "python", "sh", "bash", "zsh", "yaml", "yml", "rb", "toml", "ini", "properties") ||
                base == "dockerfile" || base == "makefile" || base.startsWith(".env") ->
                "# ==================== $label ===================="
            ext in setOf("html", "htm", "xml", "svg", "vue", "svelte", "md", "markdown") ->
                "<!-- ==================== $label ==================== -->"
            ext in setOf("sql", "lua") ->
                "-- ==================== $label ===================="
            ext in setOf("css", "scss", "less") ->
                "/* ==================== $label ==================== */"
            else ->
                "// ==================== $label ===================="
        }
    }

    fun buildDirectoryTree(paths: List<String>): String {
        class DirNode {
            val dirs = sortedMapOf<String, DirNode>()
            val files = sortedSetOf<String>()
        }

        val root = DirNode()
        for (raw in paths) {
            val clean = normalizeRelativePath(raw)
            if (clean.isEmpty()) continue
            val parts = clean.split('/')
            var node = root
            for (i in 0 until parts.size - 1) {
                node = node.dirs.getOrPut(parts[i]) { DirNode() }
            }
            node.files.add(parts.last())
        }

        val lines = mutableListOf(".")
        fun render(node: DirNode, prefix: String) {
            val entries = mutableListOf<Pair<String, Boolean>>()
            for (d in node.dirs.keys) entries.add(d to true)
            for (f in node.files) entries.add(f to false)
            entries.forEachIndexed { idx, (name, isDir) ->
                val isLast = idx == entries.lastIndex
                val conn = if (isLast) "└── " else "├── "
                lines.add("$prefix$conn$name${if (isDir) "/" else ""}")
                if (isDir) {
                    val nextPrefix = prefix + if (isLast) "    " else "│   "
                    render(node.dirs.getValue(name), nextPrefix)
                }
            }
        }
        render(root, "")
        return lines.joinToString("\n")
    }

    fun pack(
        items: List<PackInputItem>,
        format: String,
        workspaceName: String,
        excludePaths: Set<String> = emptySet(),
        skipBinaryPlaceholders: Boolean = true,
        customFileName: String? = null
    ): PackedArtifact {
        val normalizedExcludes = excludePaths.map { normalizeRelativePath(it) }.toSet()
        var sensitiveExcluded = 0

        data class Group(
            var language: String,
            var isBinary: Boolean,
            val parts: MutableList<Pair<String?, String>>
        )

        val grouped = LinkedHashMap<String, Group>()
        for (item in items) {
            val cleanPath = normalizeRelativePath(item.relativePath)
            if (cleanPath.isEmpty()) continue
            if (cleanPath in normalizedExcludes) {
                if (isSensitiveRelativePath(cleanPath)) sensitiveExcluded++
                continue
            }
            if (item.isBinary && skipBinaryPlaceholders) continue

            val existing = grouped[cleanPath]
            if (existing == null) {
                grouped[cleanPath] = Group(
                    language = item.language.ifBlank { "plaintext" },
                    isBinary = item.isBinary,
                    parts = mutableListOf(item.lineRange to item.content)
                )
            } else {
                existing.parts.add(item.lineRange to item.content)
                if (!item.isBinary) existing.isBinary = false
            }
        }

        if (grouped.isEmpty()) {
            throw IllegalStateException("No valid files available to pack")
        }

        val mergedEntries = grouped.entries.map { (relPath, grp) ->
            val mergedText = when {
                grp.isBinary -> "[Binary file omitted: $relPath]\n"
                grp.parts.size == 1 -> {
                    val (range, content) = grp.parts[0]
                    if (!range.isNullOrBlank()) {
                        "${commentLine(relPath, grp.language, "Snippet ($range)")}\n$content"
                    } else {
                        content
                    }
                }
                else -> grp.parts.mapIndexed { idx, (range, content) ->
                    val label = if (!range.isNullOrBlank()) "Snippet #${idx + 1} ($range)" else "Snippet #${idx + 1}"
                    "${commentLine(relPath, grp.language, label)}\n$content"
                }.joinToString("\n\n")
            }
            Triple(relPath, grp.language, mergedText to grp.isBinary)
        }

        val stamp = LocalDateTime.now().format(timeFormatter)
        val safeWs = workspaceName.replace(Regex("[\\\\/:*?\"<>|\\s]+"), "_").trim('_').ifEmpty { "blockclip" }

        if (format == "single_md") {
            val sb = StringBuilder()
            sb.append("# ").append(workspaceName.ifBlank { "BlockClip Context" }).append("\n\n")
            sb.append("> Files: ").append(mergedEntries.size).append("\n\n")
            sb.append("## Directory Tree\n\n```text\n")
            sb.append(buildDirectoryTree(mergedEntries.map { it.first }))
            sb.append("\n```\n\n## Files\n\n")
            for ((relPath, lang, bodyPair) in mergedEntries) {
                val (body, isBin) = bodyPair
                sb.append("### File: `").append(relPath).append("`\n\n")
                if (isBin) {
                    sb.append("> *(Binary file placeholder: `").append(relPath).append("`)*\n\n")
                } else {
                    val normalized = body.replace("\r\n", "\n").replace("\r", "\n")
                    val fence = MarkdownFormatter.getCodeFence(normalized)
                    sb.append(fence).append(lang).append('\n').append(normalized).append('\n').append(fence).append("\n\n")
                }
            }
            val bytes = sb.toString().toByteArray(StandardCharsets.UTF_8)
            val fileName = resolveFileName(customFileName, "${safeWs}_$stamp.md", ".md")
            return PackedArtifact(
                bytes = bytes,
                fileName = fileName,
                mimeType = "text/markdown",
                fileCount = mergedEntries.size,
                engine = "JetBrains Live Markdown",
                sensitiveExcluded = sensitiveExcluded
            )
        }

        val baos = ByteArrayOutputStream()
        ZipOutputStream(baos, StandardCharsets.UTF_8).use { zos ->
            for ((relPath, _, bodyPair) in mergedEntries) {
                val entry = ZipEntry(relPath)
                zos.putNextEntry(entry)
                zos.write(bodyPair.first.toByteArray(StandardCharsets.UTF_8))
                zos.closeEntry()
            }
        }
        val bytes = baos.toByteArray()
        val fileName = resolveFileName(customFileName, "${safeWs}_$stamp.zip", ".zip")
        return PackedArtifact(
            bytes = bytes,
            fileName = fileName,
            mimeType = "application/zip",
            fileCount = mergedEntries.size,
            engine = "JetBrains JVM DEFLATE",
            sensitiveExcluded = sensitiveExcluded
        )
    }

    private fun resolveFileName(custom: String?, fallback: String, ext: String): String {
        val cleaned = custom?.trim()?.replace(Regex("[\\\\/:*?\"<>|]+"), "_")?.trim('.') ?: ""
        if (cleaned.isEmpty()) return fallback
        return if (cleaned.lowercase().endsWith(ext)) cleaned else "$cleaned$ext"
    }
}
