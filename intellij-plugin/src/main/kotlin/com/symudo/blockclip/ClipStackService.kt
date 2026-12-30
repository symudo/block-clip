package com.symudo.blockclip

import com.intellij.openapi.application.ApplicationManager
import com.intellij.openapi.components.PersistentStateComponent
import com.intellij.openapi.components.Service
import com.intellij.openapi.components.State
import com.intellij.openapi.components.Storage
import com.intellij.openapi.components.StoragePathMacros
import com.intellij.openapi.progress.ProgressIndicator
import com.intellij.openapi.project.Project
import com.intellij.openapi.vfs.LocalFileSystem
import com.intellij.openapi.vfs.VirtualFile
import com.intellij.openapi.wm.WindowManager
import com.intellij.testFramework.LightVirtualFile
import java.io.File
import java.util.UUID

@Service(Service.Level.PROJECT)
@State(
    name = "com.symudo.blockclip.ClipStackService",
    storages = [Storage(StoragePathMacros.WORKSPACE_FILE)]
)
class ClipStackService(private val project: Project) : PersistentStateComponent<ClipStackService.StateData> {

    data class PersistedClipItem(
        var id: String = "",
        var path: String = "",
        var relativePath: String = "",
        var language: String = "plaintext",
        var isSnippet: Boolean = false,
        var lineRange: String? = null,
        var snippetContent: String? = null,
        var previewText: String = "",
        var addedAt: Long = 0L
    )

    data class StateData(
        var items: MutableList<PersistedClipItem> = mutableListOf()
    )

    private val items = mutableListOf<ClipItem>()

    private fun updateStatusBar() {
        val app = ApplicationManager.getApplication() ?: return
        if (project.isDisposed) return
        app.invokeLater {
            if (!project.isDisposed) {
                WindowManager.getInstance()
                    ?.getStatusBar(project)
                    ?.updateWidget(ClipStackStatusBarWidgetFactory.WIDGET_ID)
            }
        }
    }

    private fun isPersistableFile(file: VirtualFile): Boolean {
        if (file is LightVirtualFile) return false
        val path = file.path
        if (path.isBlank() || path.startsWith("untitled:", ignoreCase = true)) return false
        return true
    }

    @Synchronized
    override fun getState(): StateData {
        val persisted = mutableListOf<PersistedClipItem>()
        for (item in items) {
            if (!isPersistableFile(item.file) && !item.isSnippet) {
                continue
            }
            val filePath = item.file.path
            if (filePath.isBlank() || filePath.startsWith("untitled:", ignoreCase = true)) {
                continue
            }
            persisted.add(
                PersistedClipItem(
                    id = item.id,
                    path = filePath,
                    relativePath = item.relativePath,
                    language = item.language,
                    isSnippet = item.isSnippet,
                    lineRange = item.lineRange,
                    snippetContent = if (item.isSnippet) item.snippetContent ?: "" else null,
                    previewText = item.previewText,
                    addedAt = item.addedAt
                )
            )
        }
        return StateData(persisted)
    }

    override fun loadState(state: StateData) {
        loadStateWithResolver(state) { filePath ->
            try {
                LocalFileSystem.getInstance().findFileByPath(filePath)
            } catch (_: Throwable) {
                null
            }
        }
    }

    @Synchronized
    fun loadStateWithResolver(
        state: StateData,
        fileResolver: (String) -> VirtualFile?
    ): Int {
        val restored = mutableListOf<ClipItem>()
        for (entry in state.items) {
            val rawPath = entry.path.trim()
            if (rawPath.isEmpty() || rawPath.startsWith("untitled:", ignoreCase = true)) {
                continue
            }
            val resolvedFile = fileResolver(rawPath)
            if (!entry.isSnippet) {
                if (resolvedFile == null || !resolvedFile.isValid || resolvedFile.isDirectory) {
                    continue
                }
                restored.add(
                    ClipItem(
                        id = entry.id.ifBlank { UUID.randomUUID().toString() },
                        file = resolvedFile,
                        relativePath = entry.relativePath.ifBlank { MarkdownFormatter.getRelativePath(resolvedFile, project) },
                        language = entry.language.ifBlank { MarkdownFormatter.getLanguage(resolvedFile) },
                        isSnippet = false,
                        lineRange = null,
                        snippetContent = null,
                        previewText = entry.previewText,
                        addedAt = if (entry.addedAt > 0L) entry.addedAt else System.currentTimeMillis()
                    )
                )
            } else {
                val snippetFile = if (resolvedFile != null && resolvedFile.isValid && !resolvedFile.isDirectory) {
                    resolvedFile
                } else {
                    val fallbackName = File(entry.relativePath.ifBlank { rawPath }).name.ifBlank { "snippet" }
                    LightVirtualFile(fallbackName, entry.snippetContent ?: "")
                }
                restored.add(
                    ClipItem(
                        id = entry.id.ifBlank { UUID.randomUUID().toString() },
                        file = snippetFile,
                        relativePath = entry.relativePath.ifBlank { snippetFile.name },
                        language = entry.language.ifBlank { MarkdownFormatter.getLanguageByName(snippetFile.name) },
                        isSnippet = true,
                        lineRange = entry.lineRange?.takeIf { it.isNotBlank() },
                        snippetContent = entry.snippetContent ?: "",
                        previewText = entry.previewText,
                        addedAt = if (entry.addedAt > 0L) entry.addedAt else System.currentTimeMillis()
                    )
                )
            }
        }
        items.clear()
        val count = addItemsInternal(restored)
        updateStatusBar()
        return count
    }

    @Synchronized
    fun replaceItems(newItems: List<ClipItem>): Int {
        items.clear()
        val count = addItemsInternal(newItems)
        updateStatusBar()
        return count
    }

    private fun addItemsInternal(newItems: List<ClipItem>): Int {
        if (newItems.isEmpty()) return 0

        val wholeFileIndexMap = HashMap<String, Int>(items.size + newItems.size)
        items.forEachIndexed { idx, existing ->
            if (!existing.isSnippet) {
                wholeFileIndexMap[MarkdownFormatter.normalizePathKey(existing.file.path)] = idx
            }
        }

        val seenKeysInBatch = HashSet<String>(newItems.size)
        var uniqueCount = 0

        for (item in newItems) {
            if (!item.isSnippet) {
                val key = MarkdownFormatter.normalizePathKey(item.file.path)
                val existingIdx = wholeFileIndexMap[key]
                if (existingIdx != null) {
                    items[existingIdx] = item
                } else {
                    wholeFileIndexMap[key] = items.size
                    items.add(item)
                }
                if (seenKeysInBatch.add(key)) {
                    uniqueCount++
                }
            } else {
                items.add(item)
                uniqueCount++
            }
        }

        return uniqueCount
    }

    @Synchronized
    fun addItem(item: ClipItem) {
        if (!item.isSnippet) {
            val targetKey = MarkdownFormatter.normalizePathKey(item.file.path)
            val existingIndex = items.indexOfFirst {
                !it.isSnippet && MarkdownFormatter.normalizePathKey(it.file.path) == targetKey
            }
            if (existingIndex != -1) {
                items[existingIndex] = item
                updateStatusBar()
                return
            }
        }
        items.add(item)
        updateStatusBar()
    }

    /**
     * 批量入栈：单次加锁 + HashMap O(N) 去重 + 仅触发一次状态栏重绘，返回本次唯一添加/更新条目数。
     */
    @Synchronized
    fun addItems(newItems: List<ClipItem>): Int {
        val uniqueCount = addItemsInternal(newItems)
        if (uniqueCount > 0) {
            updateStatusBar()
        }
        return uniqueCount
    }

    @Synchronized
    fun popItem(): ClipItem? {
        return if (items.isNotEmpty()) {
            val popped = items.removeAt(items.size - 1)
            updateStatusBar()
            popped
        } else {
            null
        }
    }

    @Synchronized
    fun removeById(id: String): Boolean {
        val prevSize = items.size
        items.removeAll { it.id == id }
        val removed = items.size < prevSize
        if (removed) updateStatusBar()
        return removed
    }

    @Synchronized
    fun removeByFile(file: VirtualFile): Int {
        val targetKey = MarkdownFormatter.normalizePathKey(file.path)
        val prevSize = items.size
        items.removeAll { MarkdownFormatter.normalizePathKey(it.file.path) == targetKey }
        val removed = prevSize - items.size
        if (removed > 0) updateStatusBar()
        return removed
    }

    @Synchronized
    fun removeByDirectory(dir: VirtualFile): Int {
        val prevSize = items.size
        items.removeAll { item ->
            MarkdownFormatter.isPathUnderDirectory(item.file.path, dir.path)
        }
        val removed = prevSize - items.size
        if (removed > 0) updateStatusBar()
        return removed
    }

    @Synchronized
    fun clear() {
        items.clear()
        updateStatusBar()
    }

    @Synchronized
    fun getItems(): List<ClipItem> {
        return items.toList()
    }

    @Synchronized
    fun count(): Int {
        return items.size
    }

    fun formatAll(
        maxLength: Long = BlockClipSettings.getCurrentMaxLength(),
        indicator: ProgressIndicator? = null
    ): MarkdownFormatter.ProcessResult {
        val currentItems = getItems()
        return MarkdownFormatter.processClipItems(currentItems, project, maxLength, indicator)
    }

    companion object {
        fun getInstance(project: Project): ClipStackService {
            return project.getService(ClipStackService::class.java)
        }
    }
}
