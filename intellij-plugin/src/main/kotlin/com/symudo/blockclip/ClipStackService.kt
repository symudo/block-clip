package com.symudo.blockclip

import com.intellij.openapi.application.ApplicationManager
import com.intellij.openapi.components.Service
import com.intellij.openapi.progress.ProgressIndicator
import com.intellij.openapi.project.Project
import com.intellij.openapi.vfs.VirtualFile
import com.intellij.openapi.wm.WindowManager

@Service(Service.Level.PROJECT)
class ClipStackService(private val project: Project) {

    private val items = mutableListOf<ClipItem>()
    private var lastClearedSnapshot: List<ClipItem>? = null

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

    @Synchronized
    fun addItem(item: ClipItem) {
        lastClearedSnapshot = null
        if (!item.isSnippet) {
            val itemFile = item.file
            if (itemFile != null) {
                val targetKey = MarkdownFormatter.normalizePathKey(itemFile.path)
                val existingIndex = items.indexOfFirst {
                    !it.isSnippet && it.file != null && MarkdownFormatter.normalizePathKey(it.file.path) == targetKey
                }
                if (existingIndex != -1) {
                    items[existingIndex] = item
                    updateStatusBar()
                    return
                }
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
        if (newItems.isEmpty()) return 0

        lastClearedSnapshot = null
        val wholeFileIndexMap = HashMap<String, Int>(items.size + newItems.size)
        items.forEachIndexed { idx, existing ->
            val existingFile = existing.file
            if (!existing.isSnippet && existingFile != null) {
                wholeFileIndexMap[MarkdownFormatter.normalizePathKey(existingFile.path)] = idx
            }
        }

        val seenKeysInBatch = HashSet<String>(newItems.size)
        var uniqueCount = 0

        for (item in newItems) {
            val itemFile = item.file
            if (!item.isSnippet && itemFile != null) {
                val key = MarkdownFormatter.normalizePathKey(itemFile.path)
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

        if (uniqueCount > 0) {
            updateStatusBar()
        }
        return uniqueCount
    }

    @Synchronized
    fun popItem(): ClipItem? {
        return if (items.isNotEmpty()) {
            lastClearedSnapshot = null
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
        if (removed) {
            lastClearedSnapshot = null
            updateStatusBar()
        }
        return removed
    }

    @Synchronized
    fun removeByFile(file: VirtualFile): Int {
        val targetKey = MarkdownFormatter.normalizePathKey(file.path)
        val prevSize = items.size
        items.removeAll { it.file != null && MarkdownFormatter.normalizePathKey(it.file.path) == targetKey }
        val removed = prevSize - items.size
        if (removed > 0) {
            lastClearedSnapshot = null
            updateStatusBar()
        }
        return removed
    }

    @Synchronized
    fun removeByDirectory(dir: VirtualFile): Int {
        val prevSize = items.size
        items.removeAll { item ->
            val itemFile = item.file ?: return@removeAll false
            MarkdownFormatter.isPathUnderDirectory(itemFile.path, dir.path)
        }
        val removed = prevSize - items.size
        if (removed > 0) {
            lastClearedSnapshot = null
            updateStatusBar()
        }
        return removed
    }

    @Synchronized
    fun clear(): Int {
        if (items.isEmpty()) return 0
        lastClearedSnapshot = items.toList()
        val clearedCount = items.size
        items.clear()
        updateStatusBar()
        return clearedCount
    }

    @Synchronized
    fun restoreLastCleared(): Int {
        if (project.isDisposed) return 0
        val snapshot = lastClearedSnapshot
        if (snapshot.isNullOrEmpty() || items.isNotEmpty()) return 0
        items.addAll(snapshot)
        lastClearedSnapshot = null
        updateStatusBar()
        return snapshot.size
    }

    @Synchronized
    fun getItems(): List<ClipItem> {
        return items.toList()
    }

    @Synchronized
    fun count(): Int {
        return items.size
    }

    @Synchronized
    fun totalEstimatedTokens(): Int {
        var sum = 0L
        for (item in items) {
            sum += item.estimatedTokens.coerceAtLeast(0).toLong()
            if (sum >= Int.MAX_VALUE.toLong()) {
                return Int.MAX_VALUE
            }
        }
        return sum.toInt()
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
