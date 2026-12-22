package com.symudo.blockclip.bridge

import com.intellij.openapi.Disposable
import com.intellij.openapi.application.ApplicationInfo
import com.intellij.openapi.application.ReadAction
import com.intellij.openapi.components.Service
import com.intellij.openapi.fileEditor.FileDocumentManager
import com.intellij.openapi.fileEditor.FileEditorManager
import com.intellij.openapi.fileEditor.FileEditorManagerEvent
import com.intellij.openapi.fileEditor.FileEditorManagerListener
import com.intellij.openapi.project.Project
import com.intellij.openapi.vfs.VirtualFile
import com.symudo.blockclip.BlockClipSettings
import com.symudo.blockclip.ClipStackService
import com.symudo.blockclip.MarkdownFormatter
import java.nio.charset.StandardCharsets
import java.nio.file.FileSystems
import java.nio.file.Files
import java.nio.file.Path
import java.nio.file.StandardCopyOption
import java.nio.file.StandardWatchEventKinds
import java.util.UUID
import java.util.concurrent.Executors
import java.util.concurrent.ScheduledExecutorService
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean

@Service(Service.Level.PROJECT)
class IdeBridgeService(private val project: Project) : Disposable {

    private val running = AtomicBoolean(false)
    private val instanceId = "jetbrains-${ProcessHandle.current().pid()}-${UUID.randomUUID().toString().take(6)}"
    private var bridgeRoot: Path = BridgePathResolver.resolveBridgeRoot()
    private var instanceDir: Path = bridgeRoot.resolve("instances").resolve(instanceId)
    private var requestsDir: Path = instanceDir.resolve("requests")
    private var responsesDir: Path = instanceDir.resolve("responses")

    private var scheduler: ScheduledExecutorService? = null
    private var watchThread: Thread? = null
    private val stackListener: () -> Unit = { syncStateAsync() }

    fun startIfEnabled() {
        if (!BlockClipSettings.isBrowserBridgeEnabled()) {
            stop()
            return
        }
        if (!running.compareAndSet(false, true)) return

        bridgeRoot = BridgePathResolver.resolveBridgeRoot()
        instanceDir = bridgeRoot.resolve("instances").resolve(instanceId)
        requestsDir = instanceDir.resolve("requests")
        responsesDir = instanceDir.resolve("responses")

        try {
            Files.createDirectories(requestsDir)
            Files.createDirectories(responsesDir)
        } catch (_: Exception) {
            running.set(false)
            return
        }

        ClipStackService.getInstance(project).addChangeListener(stackListener)

        project.messageBus.connect(this).subscribe(
            FileEditorManagerListener.FILE_EDITOR_MANAGER,
            object : FileEditorManagerListener {
                override fun fileOpened(source: FileEditorManager, file: VirtualFile) = syncStateAsync()
                override fun fileClosed(source: FileEditorManager, file: VirtualFile) = syncStateAsync()
                override fun selectionChanged(event: FileEditorManagerEvent) = syncStateAsync()
            }
        )

        val exec = Executors.newSingleThreadScheduledExecutor { r ->
            Thread(r, "BlockClip-Bridge-Heartbeat").apply { isDaemon = true }
        }
        scheduler = exec
        exec.scheduleAtFixedRate({ writeStateNow() }, 0, 15, TimeUnit.SECONDS)

        val wt = Thread({ runWatchLoop() }, "BlockClip-Bridge-Watcher").apply { isDaemon = true }
        watchThread = wt
        wt.start()
    }

    fun stop() {
        if (!running.compareAndSet(true, false)) return
        ClipStackService.getInstance(project).removeChangeListener(stackListener)
        scheduler?.shutdownNow()
        scheduler = null
        watchThread?.interrupt()
        watchThread = null
        try {
            deleteRecursively(instanceDir)
        } catch (_: Exception) {
        }
    }

    fun syncStateAsync() {
        if (!running.get() || project.isDisposed) return
        scheduler?.execute { writeStateNow() }
    }

    private fun runWatchLoop() {
        val watchService = try {
            FileSystems.getDefault().newWatchService().also { ws ->
                requestsDir.register(ws, StandardWatchEventKinds.ENTRY_CREATE, StandardWatchEventKinds.ENTRY_MODIFY)
            }
        } catch (_: Exception) {
            null
        }

        try {
            while (running.get() && !project.isDisposed) {
                scanRequests()
                if (watchService != null) {
                    val key = watchService.poll(150, TimeUnit.MILLISECONDS)
                    if (key != null) {
                        key.pollEvents()
                        key.reset()
                    }
                } else {
                    Thread.sleep(150)
                }
            }
        } catch (_: InterruptedException) {
            // Shutdown requested
        } finally {
            try {
                watchService?.close()
            } catch (_: Exception) {
            }
        }
    }

    private fun scanRequests() {
        if (!Files.isDirectory(requestsDir)) return
        val files = try {
            Files.list(requestsDir).use { stream ->
                stream.filter { it.fileName.toString().endsWith(".json") }.toList()
            }
        } catch (_: Exception) {
            return
        }
        for (reqPath in files) {
            processRequestFile(reqPath)
        }
    }

    private fun processRequestFile(reqPath: Path) {
        val raw = try {
            Files.readString(reqPath, StandardCharsets.UTF_8)
        } catch (_: Exception) {
            return
        }
        val reqId = extractJsonString(raw, "reqId") ?: reqPath.fileName.toString().removeSuffix(".json")
        val action = extractJsonString(raw, "action") ?: ""
        val resPath = responsesDir.resolve("$reqId.json")

        try {
            val responseJson = when (action) {
                "ping" -> """{"reqId":${jsonStr(reqId)},"ok":true}"""
                "clearStack" -> {
                    ClipStackService.getInstance(project).clear()
                    writeStateNow()
                    """{"reqId":${jsonStr(reqId)},"ok":true}"""
                }
                "removeStackItem" -> {
                    val itemId = extractJsonString(raw, "id") ?: ""
                    val removed = if (itemId.isNotEmpty()) ClipStackService.getInstance(project).removeById(itemId) else false
                    writeStateNow()
                    """{"reqId":${jsonStr(reqId)},"ok":true,"removed":$removed}"""
                }
                "pack" -> handlePackRequest(reqId, raw)
                else -> """{"reqId":${jsonStr(reqId)},"ok":false,"error":${jsonStr("Unknown action: $action")}}"""
            }
            atomicWrite(resPath, responseJson.toByteArray(StandardCharsets.UTF_8))
        } catch (e: Exception) {
            val errJson = """{"reqId":${jsonStr(reqId)},"ok":false,"error":${jsonStr(e.message ?: "Pack failed")}}"""
            try {
                atomicWrite(resPath, errJson.toByteArray(StandardCharsets.UTF_8))
            } catch (_: Exception) {
            }
        } finally {
            try {
                Files.deleteIfExists(reqPath)
            } catch (_: Exception) {
            }
        }
    }

    private fun handlePackRequest(reqId: String, rawJson: String): String {
        val source = extractJsonString(rawJson, "source") ?: "stack"
        val format = extractJsonString(rawJson, "format") ?: "zip"
        val customFileName = extractJsonString(rawJson, "customFileName")
        val selectedIds = extractJsonStringArray(rawJson, "selectedIds").toSet()
        val excludePaths = extractJsonStringArray(rawJson, "excludePaths").toSet()
        val skipBinary = extractJsonBoolean(rawJson, "skipBinaryPlaceholders") ?: true

        val inputItems = ReadAction.compute<List<PackInputItem>, RuntimeException> {
            collectItemsForPack(source, selectedIds)
        }

        val artifact = BridgeZipPacker.pack(
            items = inputItems,
            format = format,
            workspaceName = project.name,
            excludePaths = excludePaths,
            skipBinaryPlaceholders = skipBinary,
            customFileName = customFileName
        )

        val binName = "$reqId.bin"
        atomicWrite(responsesDir.resolve(binName), artifact.bytes)

        return buildString {
            append('{')
            append("\"reqId\":").append(jsonStr(reqId)).append(',')
            append("\"ok\":true,")
            append("\"fileName\":").append(jsonStr(artifact.fileName)).append(',')
            append("\"mimeType\":").append(jsonStr(artifact.mimeType)).append(',')
            append("\"byteLength\":").append(artifact.bytes.size).append(',')
            append("\"fileCount\":").append(artifact.fileCount).append(',')
            append("\"engine\":").append(jsonStr(artifact.engine)).append(',')
            append("\"binaryFile\":").append(jsonStr(binName)).append(',')
            append("\"sensitiveExcluded\":").append(artifact.sensitiveExcluded)
            append('}')
        }
    }

    private fun readVirtualFilePreferDirty(vf: VirtualFile): Pair<String, Boolean>? {
        val cachedDoc = FileDocumentManager.getInstance().getCachedDocument(vf)
        if (cachedDoc != null) {
            return cachedDoc.text to false
        }
        if (MarkdownFormatter.isBinaryFile(vf)) {
            return "" to true
        }
        return try {
            val bytes = vf.contentsToByteArray()
            if (MarkdownFormatter.isBinaryBytes(bytes)) {
                "" to true
            } else {
                String(bytes, StandardCharsets.UTF_8) to false
            }
        } catch (_: Exception) {
            null
        }
    }

    private fun collectItemsForPack(source: String, selectedIds: Set<String>): List<PackInputItem> {
        val results = mutableListOf<PackInputItem>()
        val fem = FileEditorManager.getInstance(project)

        when (source) {
            "activeSelection" -> {
                val editor = fem.selectedTextEditor ?: return emptyList()
                val sel = editor.selectionModel
                if (!sel.hasSelection()) return emptyList()
                val vf = FileDocumentManager.getInstance().getFile(editor.document) ?: return emptyList()
                val rel = MarkdownFormatter.getRelativePath(vf, project)
                val startLine = editor.document.getLineNumber(sel.selectionStart) + 1
                val endLine = editor.document.getLineNumber(sel.selectionEnd) + 1
                val range = if (startLine == endLine) "line $startLine" else "lines $startLine-$endLine"
                results.add(
                    PackInputItem(
                        relativePath = rel,
                        language = MarkdownFormatter.getLanguage(vf),
                        content = sel.selectedText ?: "",
                        isBinary = false,
                        lineRange = range
                    )
                )
            }
            "activeFile" -> {
                val vf = fem.selectedFiles.firstOrNull() ?: return emptyList()
                val (text, isBin) = readVirtualFilePreferDirty(vf) ?: return emptyList()
                results.add(
                    PackInputItem(
                        relativePath = MarkdownFormatter.getRelativePath(vf, project),
                        language = MarkdownFormatter.getLanguage(vf),
                        content = text,
                        isBinary = isBin
                    )
                )
            }
            "openTabs" -> {
                for (vf in fem.openFiles) {
                    val tabId = "tab:${MarkdownFormatter.normalizePathKey(vf.path)}"
                    if (selectedIds.isNotEmpty() && tabId !in selectedIds) continue
                    val (text, isBin) = readVirtualFilePreferDirty(vf) ?: continue
                    results.add(
                        PackInputItem(
                            relativePath = MarkdownFormatter.getRelativePath(vf, project),
                            language = MarkdownFormatter.getLanguage(vf),
                            content = text,
                            isBinary = isBin
                        )
                    )
                }
            }
            else -> {
                val stack = ClipStackService.getInstance(project).getItems()
                for (item in stack) {
                    if (selectedIds.isNotEmpty() && item.id !in selectedIds) continue
                    if (item.isSnippet) {
                        results.add(
                            PackInputItem(
                                relativePath = item.relativePath,
                                language = item.language,
                                content = item.snippetContent ?: "",
                                isBinary = false,
                                lineRange = item.lineRange
                            )
                        )
                    } else {
                        val (text, isBin) = readVirtualFilePreferDirty(item.file) ?: continue
                        results.add(
                            PackInputItem(
                                relativePath = item.relativePath,
                                language = item.language,
                                content = text,
                                isBinary = isBin
                            )
                        )
                    }
                }
            }
        }
        return results
    }

    private fun writeStateNow() {
        if (!running.get() || project.isDisposed) return
        try {
            val stateJson = ReadAction.compute<String, RuntimeException> { buildStateJson() }
            atomicWrite(instanceDir.resolve("state.json"), stateJson.toByteArray(StandardCharsets.UTF_8))
        } catch (_: Exception) {
        }
    }

    private fun buildStateJson(): String {
        val fem = FileEditorManager.getInstance(project)
        val fdm = FileDocumentManager.getInstance()
        val stackItems = ClipStackService.getInstance(project).getItems()

        val activeEditorJson = run {
            val editor = fem.selectedTextEditor
            val vf = editor?.let { fdm.getFile(it.document) } ?: fem.selectedFiles.firstOrNull()
            if (vf == null) {
                "null"
            } else {
                val rel = MarkdownFormatter.getRelativePath(vf, project)
                val cachedDoc = fdm.getCachedDocument(vf)
                val isDirty = cachedDoc != null && fdm.isDocumentUnsaved(cachedDoc)
                val estBytes = cachedDoc?.text?.toByteArray(StandardCharsets.UTF_8)?.size ?: vf.length.toInt()
                val sel = editor?.selectionModel
                val hasSel = sel?.hasSelection() == true
                val selRange = if (hasSel && editor != null && sel != null) {
                    val s = editor.document.getLineNumber(sel.selectionStart) + 1
                    val e = editor.document.getLineNumber(sel.selectionEnd) + 1
                    if (s == e) "line $s" else "lines $s-$e"
                } else null
                val selText = if (hasSel) sel?.selectedText ?: "" else ""

                buildString {
                    append('{')
                    append("\"fsPath\":").append(jsonStr(vf.path)).append(',')
                    append("\"relativePath\":").append(jsonStr(rel)).append(',')
                    append("\"language\":").append(jsonStr(MarkdownFormatter.getLanguage(vf))).append(',')
                    append("\"isDirty\":").append(isDirty).append(',')
                    append("\"estimatedBytes\":").append(estBytes).append(',')
                    append("\"isSensitive\":").append(BridgeZipPacker.isSensitiveRelativePath(rel)).append(',')
                    append("\"hasSelection\":").append(hasSel)
                    if (selRange != null) {
                        append(",\"selectionLineRange\":").append(jsonStr(selRange))
                        append(",\"selectionBytes\":").append(selText.toByteArray(StandardCharsets.UTF_8).size)
                        append(",\"selectionPreview\":").append(jsonStr(selText.trim().take(80)))
                    }
                    append('}')
                }
            }
        }

        val stackJson = stackItems.joinToString(",", "[", "]") { item ->
            val cachedDoc = fdm.getCachedDocument(item.file)
            val isDirty = cachedDoc != null && fdm.isDocumentUnsaved(cachedDoc)
            val estBytes = if (item.isSnippet) {
                (item.snippetContent ?: "").toByteArray(StandardCharsets.UTF_8).size
            } else {
                cachedDoc?.text?.toByteArray(StandardCharsets.UTF_8)?.size ?: item.file.length.toInt()
            }
            buildString {
                append('{')
                append("\"id\":").append(jsonStr(item.id)).append(',')
                append("\"fsPath\":").append(jsonStr(item.file.path)).append(',')
                append("\"relativePath\":").append(jsonStr(item.relativePath)).append(',')
                append("\"language\":").append(jsonStr(item.language)).append(',')
                append("\"isSnippet\":").append(item.isSnippet).append(',')
                if (item.lineRange != null) append("\"lineRange\":").append(jsonStr(item.lineRange)).append(',')
                append("\"previewText\":").append(jsonStr(item.previewText)).append(',')
                append("\"estimatedBytes\":").append(estBytes).append(',')
                append("\"isSensitive\":").append(BridgeZipPacker.isSensitiveRelativePath(item.relativePath)).append(',')
                append("\"isDirty\":").append(isDirty).append(',')
                append("\"addedAt\":").append(item.addedAt)
                append('}')
            }
        }

        val tabsJson = fem.openFiles.distinctBy { MarkdownFormatter.normalizePathKey(it.path) }.joinToString(",", "[", "]") { vf ->
            val rel = MarkdownFormatter.getRelativePath(vf, project)
            val cachedDoc = fdm.getCachedDocument(vf)
            val isDirty = cachedDoc != null && fdm.isDocumentUnsaved(cachedDoc)
            val estBytes = cachedDoc?.text?.toByteArray(StandardCharsets.UTF_8)?.size ?: vf.length.toInt()
            val tabId = "tab:${MarkdownFormatter.normalizePathKey(vf.path)}"
            buildString {
                append('{')
                append("\"id\":").append(jsonStr(tabId)).append(',')
                append("\"fsPath\":").append(jsonStr(vf.path)).append(',')
                append("\"relativePath\":").append(jsonStr(rel)).append(',')
                append("\"language\":").append(jsonStr(MarkdownFormatter.getLanguage(vf))).append(',')
                append("\"isSnippet\":false,")
                append("\"estimatedBytes\":").append(estBytes).append(',')
                append("\"isSensitive\":").append(BridgeZipPacker.isSensitiveRelativePath(rel)).append(',')
                append("\"isDirty\":").append(isDirty)
                append('}')
            }
        }

        val ideVersion = try {
            ApplicationInfo.getInstance().fullVersion
        } catch (_: Exception) {
            "2024.1+"
        }

        return buildString {
            append('{')
            append("\"protocolVersion\":1,")
            append("\"instanceId\":").append(jsonStr(instanceId)).append(',')
            append("\"pid\":").append(ProcessHandle.current().pid()).append(',')
            append("\"ide\":\"jetbrains\",")
            append("\"ideVersion\":").append(jsonStr(ideVersion)).append(',')
            append("\"workspaceName\":").append(jsonStr(project.name)).append(',')
            append("\"workspacePath\":").append(jsonStr(project.basePath ?: "")).append(',')
            append("\"updatedAt\":").append(System.currentTimeMillis()).append(',')
            append("\"stackItems\":").append(stackJson).append(',')
            append("\"activeEditor\":").append(activeEditorJson).append(',')
            append("\"openTabs\":").append(tabsJson)
            append('}')
        }
    }

    override fun dispose() {
        stop()
    }

    companion object {
        fun getInstance(project: Project): IdeBridgeService {
            return project.getService(IdeBridgeService::class.java)
        }

        private fun atomicWrite(target: Path, bytes: ByteArray) {
            Files.createDirectories(target.parent)
            val tmp = target.resolveSibling("${target.fileName}.${UUID.randomUUID().toString().take(6)}.tmp")
            Files.write(tmp, bytes)
            try {
                Files.move(tmp, target, StandardCopyOption.REPLACE_EXISTING, StandardCopyOption.ATOMIC_MOVE)
            } catch (_: Exception) {
                Files.move(tmp, target, StandardCopyOption.REPLACE_EXISTING)
            }
        }

        private fun deleteRecursively(path: Path) {
            if (!Files.exists(path)) return
            Files.walk(path).sorted(Comparator.reverseOrder()).forEach { p ->
                try {
                    Files.deleteIfExists(p)
                } catch (_: Exception) {
                }
            }
        }

        internal fun jsonStr(value: String): String {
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
                    else -> if (ch.code < 0x20) {
                        sb.append(String.format("\\u%04x", ch.code))
                    } else {
                        sb.append(ch)
                    }
                }
            }
            sb.append('"')
            return sb.toString()
        }

        internal fun extractJsonString(json: String, key: String): String? {
            val regex = Regex(""""${Regex.escape(key)}"\s*:\s*"((?:[^"\\]|\\.)*)"""")
            val match = regex.find(json) ?: return null
            return unescapeJson(match.groupValues[1])
        }

        internal fun extractJsonBoolean(json: String, key: String): Boolean? {
            val regex = Regex(""""${Regex.escape(key)}"\s*:\s*(true|false)""")
            val match = regex.find(json) ?: return null
            return match.groupValues[1] == "true"
        }

        internal fun extractJsonStringArray(json: String, key: String): List<String> {
            val arrRegex = Regex(""""${Regex.escape(key)}"\s*:\s*\[(.*?)\]""", RegexOption.DOT_MATCHES_ALL)
            val body = arrRegex.find(json)?.groupValues?.get(1) ?: return emptyList()
            val itemRegex = Regex(""""((?:[^"\\]|\\.)*)"""")
            return itemRegex.findAll(body).map { unescapeJson(it.groupValues[1]) }.toList()
        }

        private fun unescapeJson(raw: String): String {
            val sb = StringBuilder(raw.length)
            var i = 0
            while (i < raw.length) {
                val c = raw[i]
                if (c == '\\' && i + 1 < raw.length) {
                    val next = raw[i + 1]
                    when (next) {
                        '"' -> sb.append('"')
                        '\\' -> sb.append('\\')
                        '/' -> sb.append('/')
                        'b' -> sb.append('\b')
                        'f' -> sb.append('\u000C')
                        'n' -> sb.append('\n')
                        'r' -> sb.append('\r')
                        't' -> sb.append('\t')
                        'u' -> if (i + 5 < raw.length) {
                            val code = raw.substring(i + 2, i + 6).toIntOrNull(16)
                            if (code != null) {
                                sb.append(code.toChar())
                                i += 6
                                continue
                            }
                        }
                        else -> sb.append(next)
                    }
                    i += 2
                } else {
                    sb.append(c)
                    i++
                }
            }
            return sb.toString()
        }
    }
}
