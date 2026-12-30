package com.symudo.blockclip

import com.google.gson.GsonBuilder
import com.google.gson.JsonArray
import com.google.gson.JsonObject
import com.google.gson.JsonParser
import com.intellij.openapi.vfs.LocalFileSystem
import com.intellij.openapi.vfs.VirtualFile
import com.intellij.testFramework.LightVirtualFile
import java.io.File
import java.nio.charset.StandardCharsets
import java.nio.file.Files
import java.nio.file.Path
import java.nio.file.Paths
import java.time.Instant

object BundleStore {
    const val BUNDLE_DIR_NAME = ".blockclip"
    const val BUNDLE_FILE_NAME = "bundles.json"
    const val BUNDLE_SCHEMA_VERSION = 1

    private val gson = GsonBuilder().setPrettyPrinting().disableHtmlEscaping().create()
    private val windowsDriveRegex = Regex("^[a-zA-Z]:[\\\\/]")

    data class BundleEntry(
        val path: String,
        val isSnippet: Boolean,
        val language: String? = null,
        val lineRange: String? = null,
        val snippetContent: String? = null,
        val previewText: String? = null
    )

    data class ClipBundle(
        val name: String,
        val updatedAt: String,
        val entries: List<BundleEntry>
    )

    sealed class BundleReadResult {
        data class Ok(val bundles: List<ClipBundle>) : BundleReadResult()
        object NotFound : BundleReadResult()
        data class Error(val message: String) : BundleReadResult()
    }

    sealed class BundleWriteResult {
        data class Ok(val bundles: List<ClipBundle>) : BundleWriteResult()
        data class Error(val message: String) : BundleWriteResult()
    }

    sealed class BundleDeleteResult {
        data class Ok(val removed: Boolean, val bundles: List<ClipBundle>) : BundleDeleteResult()
        data class Error(val message: String) : BundleDeleteResult()
    }

    data class HydrateResult(
        val items: List<ClipItem>,
        val skippedMissingCount: Int
    )

    fun normalizeRelativePath(rawPath: String?): String? {
        if (rawPath == null) return null
        val trimmed = rawPath.trim()
        if (trimmed.isEmpty()) return null
        if (windowsDriveRegex.containsMatchIn(trimmed) || trimmed.startsWith("\\\\")) {
            return null
        }

        var normalized = trimmed.replace('\\', '/')
        while (normalized.startsWith("./")) {
            normalized = normalized.removePrefix("./")
        }
        if (normalized.startsWith("/")) {
            return null
        }

        val segments = normalized.split('/').filter { it.isNotEmpty() && it != "." }
        if (segments.isEmpty() || segments.any { it == ".." }) {
            return null
        }
        return segments.joinToString("/")
    }

    fun toWorkspaceRelativePath(workspaceRoot: String?, filePath: String?): String? {
        if (workspaceRoot.isNullOrBlank() || filePath.isNullOrBlank()) return null
        if (filePath.startsWith("untitled:", ignoreCase = true)) return null
        return try {
            val rootPath = Paths.get(workspaceRoot).toAbsolutePath().normalize()
            val targetPath = Paths.get(filePath).toAbsolutePath().normalize()
            if (!targetPath.startsWith(rootPath) || targetPath == rootPath) {
                return null
            }
            val rel = rootPath.relativize(targetPath).toString()
            normalizeRelativePath(rel)
        } catch (_: Exception) {
            null
        }
    }

    fun resolveWorkspacePath(workspaceRoot: String?, relativePath: String?): Path? {
        if (workspaceRoot.isNullOrBlank()) return null
        val normalized = normalizeRelativePath(relativePath) ?: return null
        return try {
            val rootPath = Paths.get(workspaceRoot).toAbsolutePath().normalize()
            val resolved = rootPath.resolve(normalized).normalize()
            if (!resolved.startsWith(rootPath) || resolved == rootPath) {
                null
            } else {
                resolved
            }
        } catch (_: Exception) {
            null
        }
    }

    fun getBundleFilePath(workspaceRoot: String): Path {
        return Paths.get(workspaceRoot, BUNDLE_DIR_NAME, BUNDLE_FILE_NAME)
    }

    fun createBundleEntries(workspaceRoot: String?, items: List<ClipItem>): List<BundleEntry> {
        if (workspaceRoot.isNullOrBlank()) return emptyList()
        val entries = mutableListOf<BundleEntry>()
        val seenWholeFileKeys = HashSet<String>()

        for (item in items) {
            if (!item.isSnippet && item.file is LightVirtualFile) {
                continue
            }
            val relPath = toWorkspaceRelativePath(workspaceRoot, item.file.path) ?: continue
            if (!item.isSnippet) {
                val key = MarkdownFormatter.normalizePathKey(relPath)
                if (seenWholeFileKeys.add(key)) {
                    entries.add(BundleEntry(path = relPath, isSnippet = false))
                }
            } else {
                entries.add(
                    BundleEntry(
                        path = relPath,
                        isSnippet = true,
                        language = item.language.takeIf { it.isNotBlank() },
                        lineRange = item.lineRange?.takeIf { it.isNotBlank() },
                        snippetContent = item.snippetContent ?: "",
                        previewText = item.previewText
                    )
                )
            }
        }
        return entries
    }

    fun parseBundleFile(rawJson: String): BundleReadResult {
        val rootElement = try {
            JsonParser.parseString(rawJson)
        } catch (ex: Exception) {
            return BundleReadResult.Error(ex.message ?: "Invalid JSON")
        }

        if (!rootElement.isJsonObject) {
            return BundleReadResult.Error("Bundle file root must be a JSON object.")
        }

        val rootObj = rootElement.asJsonObject
        val bundlesElem = rootObj.get("bundles")
        if (bundlesElem == null || !bundlesElem.isJsonArray) {
            return BundleReadResult.Error("Bundle file must contain a \"bundles\" array.")
        }

        val bundles = mutableListOf<ClipBundle>()
        val seenNames = HashSet<String>()

        for (elem in bundlesElem.asJsonArray) {
            if (!elem.isJsonObject) continue
            val obj = elem.asJsonObject
            val name = obj.getStringOrNull("name")?.trim().orEmpty()
            if (name.isEmpty() || !seenNames.add(name)) continue

            val entriesElem = obj.get("entries")
            if (entriesElem == null || !entriesElem.isJsonArray) continue

            val entries = mutableListOf<BundleEntry>()
            for (rawEntry in entriesElem.asJsonArray) {
                if (!rawEntry.isJsonObject) continue
                val entryObj = rawEntry.asJsonObject
                val normalizedPath = normalizeRelativePath(entryObj.getStringOrNull("path")) ?: continue
                val isSnippet = entryObj.getBooleanOrFalse("isSnippet")
                if (!isSnippet) {
                    entries.add(BundleEntry(path = normalizedPath, isSnippet = false))
                } else {
                    entries.add(
                        BundleEntry(
                            path = normalizedPath,
                            isSnippet = true,
                            language = entryObj.getStringOrNull("language")?.takeIf { it.isNotBlank() },
                            lineRange = entryObj.getStringOrNull("lineRange")?.takeIf { it.isNotBlank() },
                            snippetContent = entryObj.getStringOrNull("snippetContent") ?: "",
                            previewText = entryObj.getStringOrNull("previewText")
                        )
                    )
                }
            }

            val updatedAt = obj.getStringOrNull("updatedAt")?.takeIf { it.isNotBlank() }
                ?: Instant.EPOCH.toString()
            bundles.add(ClipBundle(name = name, updatedAt = updatedAt, entries = entries))
        }

        return BundleReadResult.Ok(bundles)
    }

    fun serializeBundleFile(bundles: List<ClipBundle>): String {
        val root = JsonObject()
        root.addProperty("version", BUNDLE_SCHEMA_VERSION)
        val bundlesArray = JsonArray()
        for (bundle in bundles) {
            val bundleObj = JsonObject()
            bundleObj.addProperty("name", bundle.name)
            bundleObj.addProperty("updatedAt", bundle.updatedAt)
            val entriesArray = JsonArray()
            for (entry in bundle.entries) {
                val entryObj = JsonObject()
                entryObj.addProperty("path", entry.path)
                entryObj.addProperty("isSnippet", entry.isSnippet)
                if (entry.isSnippet) {
                    entry.language?.let { entryObj.addProperty("language", it) }
                    entry.lineRange?.let { entryObj.addProperty("lineRange", it) }
                    entryObj.addProperty("snippetContent", entry.snippetContent ?: "")
                    entry.previewText?.let { entryObj.addProperty("previewText", it) }
                }
                entriesArray.add(entryObj)
            }
            bundleObj.add("entries", entriesArray)
            bundlesArray.add(bundleObj)
        }
        root.add("bundles", bundlesArray)
        return gson.toJson(root) + "\n"
    }

    fun readBundles(workspaceRoot: String?): BundleReadResult {
        if (workspaceRoot.isNullOrBlank()) return BundleReadResult.NotFound
        val filePath = getBundleFilePath(workspaceRoot)
        if (!Files.exists(filePath)) {
            return BundleReadResult.NotFound
        }
        return try {
            val content = Files.readString(filePath, StandardCharsets.UTF_8)
            parseBundleFile(content)
        } catch (ex: Exception) {
            BundleReadResult.Error(ex.message ?: "Failed to read bundles.json")
        }
    }

    fun saveBundle(
        workspaceRoot: String?,
        name: String,
        entries: List<BundleEntry>,
        updatedAt: String = Instant.now().toString()
    ): BundleWriteResult {
        if (workspaceRoot.isNullOrBlank()) {
            return BundleWriteResult.Error("Project base path is not available.")
        }
        val trimmedName = name.trim()
        if (trimmedName.isEmpty()) {
            return BundleWriteResult.Error("Bundle name cannot be empty.")
        }

        val existing = when (val readRes = readBundles(workspaceRoot)) {
            is BundleReadResult.Ok -> readRes.bundles
            is BundleReadResult.NotFound -> emptyList()
            is BundleReadResult.Error -> return BundleWriteResult.Error(readRes.message)
        }

        val nextBundle = ClipBundle(name = trimmedName, updatedAt = updatedAt, entries = entries)
        val idx = existing.indexOfFirst { it.name == trimmedName }
        val nextList = existing.toMutableList()
        if (idx >= 0) {
            nextList[idx] = nextBundle
        } else {
            nextList.add(nextBundle)
        }

        return try {
            val filePath = getBundleFilePath(workspaceRoot)
            Files.createDirectories(filePath.parent)
            Files.writeString(filePath, serializeBundleFile(nextList), StandardCharsets.UTF_8)
            BundleWriteResult.Ok(nextList)
        } catch (ex: Exception) {
            BundleWriteResult.Error(ex.message ?: "Failed to write bundles.json")
        }
    }

    fun deleteBundle(workspaceRoot: String?, name: String): BundleDeleteResult {
        if (workspaceRoot.isNullOrBlank()) {
            return BundleDeleteResult.Error("Project base path is not available.")
        }
        val existing = when (val readRes = readBundles(workspaceRoot)) {
            is BundleReadResult.Ok -> readRes.bundles
            is BundleReadResult.NotFound -> return BundleDeleteResult.Ok(false, emptyList())
            is BundleReadResult.Error -> return BundleDeleteResult.Error(readRes.message)
        }

        val trimmedName = name.trim()
        val nextList = existing.filter { it.name != trimmedName }
        if (nextList.size == existing.size) {
            return BundleDeleteResult.Ok(false, existing)
        }

        return try {
            val filePath = getBundleFilePath(workspaceRoot)
            Files.writeString(filePath, serializeBundleFile(nextList), StandardCharsets.UTF_8)
            BundleDeleteResult.Ok(true, nextList)
        } catch (ex: Exception) {
            BundleDeleteResult.Error(ex.message ?: "Failed to update bundles.json")
        }
    }

    fun hydrateBundleEntries(
        workspaceRoot: String?,
        bundle: ClipBundle,
        wholeFileLabel: String,
        fileResolver: (Path) -> VirtualFile? = { path ->
            try {
                LocalFileSystem.getInstance().refreshAndFindFileByPath(path.toString().replace('\\', '/'))
            } catch (_: Throwable) {
                null
            }
        }
    ): HydrateResult {
        val items = mutableListOf<ClipItem>()
        var skippedMissing = 0

        for (entry in bundle.entries) {
            val resolvedPath = resolveWorkspacePath(workspaceRoot, entry.path)
            if (resolvedPath == null) {
                skippedMissing++
                continue
            }

            val vf = fileResolver(resolvedPath)
            if (!entry.isSnippet) {
                if (vf == null || !vf.isValid || vf.isDirectory) {
                    skippedMissing++
                    continue
                }
                items.add(
                    ClipItem(
                        file = vf,
                        relativePath = entry.path,
                        language = MarkdownFormatter.getLanguage(vf),
                        isSnippet = false,
                        previewText = wholeFileLabel
                    )
                )
            } else {
                val snippetFile = if (vf != null && vf.isValid && !vf.isDirectory) {
                    vf
                } else {
                    val fileName = File(entry.path).name.ifBlank { "snippet" }
                    LightVirtualFile(fileName, entry.snippetContent ?: "")
                }
                val snippetText = entry.snippetContent ?: ""
                val preview = entry.previewText ?: snippetText.trim().replace(Regex("\\s+"), " ").take(60)
                items.add(
                    ClipItem(
                        file = snippetFile,
                        relativePath = entry.path,
                        language = entry.language ?: MarkdownFormatter.getLanguageByName(snippetFile.name),
                        isSnippet = true,
                        lineRange = entry.lineRange,
                        snippetContent = snippetText,
                        previewText = preview
                    )
                )
            }
        }

        return HydrateResult(items = items, skippedMissingCount = skippedMissing)
    }

    private fun JsonObject.getStringOrNull(key: String): String? {
        val elem = get(key) ?: return null
        return if (elem.isJsonPrimitive && elem.asJsonPrimitive.isString) elem.asString else null
    }

    private fun JsonObject.getBooleanOrFalse(key: String): Boolean {
        val elem = get(key) ?: return false
        return elem.isJsonPrimitive && elem.asJsonPrimitive.isBoolean && elem.asBoolean
    }
}
