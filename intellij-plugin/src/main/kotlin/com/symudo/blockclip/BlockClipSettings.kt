package com.symudo.blockclip

import com.intellij.openapi.application.ApplicationManager
import com.intellij.openapi.components.PersistentStateComponent
import com.intellij.openapi.components.Service
import com.intellij.openapi.components.State
import com.intellij.openapi.components.Storage

@Service(Service.Level.APP)
@State(
    name = "com.symudo.blockclip.BlockClipSettings",
    storages = [Storage("BlockClipSettings.xml")]
)
class BlockClipSettings : PersistentStateComponent<BlockClipSettings.StateData> {

    data class StateData(
        var maxContentSizeMB: Int = DEFAULT_MAX_CONTENT_SIZE_MB,
        var outputFormat: String = DEFAULT_OUTPUT_FORMAT,
        var includeDirectoryTree: String = DEFAULT_INCLUDE_DIRECTORY_TREE
    )

    private var state = StateData()

    override fun getState(): StateData = state

    override fun loadState(state: StateData) {
        this.state = StateData(
            maxContentSizeMB = state.maxContentSizeMB.coerceAtLeast(0),
            outputFormat = MarkdownFormatter.OutputFormat.fromId(state.outputFormat).id,
            includeDirectoryTree = MarkdownFormatter.DirectoryTreeMode.fromId(state.includeDirectoryTree).id
        )
    }

    var maxContentSizeMB: Int
        get() = state.maxContentSizeMB
        set(value) {
            state.maxContentSizeMB = value.coerceAtLeast(0)
        }

    var outputFormat: String
        get() = MarkdownFormatter.OutputFormat.fromId(state.outputFormat).id
        set(value) {
            state.outputFormat = MarkdownFormatter.OutputFormat.fromId(value).id
        }

    var includeDirectoryTree: String
        get() = MarkdownFormatter.DirectoryTreeMode.fromId(state.includeDirectoryTree).id
        set(value) {
            state.includeDirectoryTree = MarkdownFormatter.DirectoryTreeMode.fromId(value).id
        }

    companion object {
        const val DEFAULT_MAX_CONTENT_SIZE_MB = 50
        const val DEFAULT_OUTPUT_FORMAT = "markdown"
        const val DEFAULT_INCLUDE_DIRECTORY_TREE = "auto"

        fun getInstance(): BlockClipSettings? {
            return ApplicationManager.getApplication()?.getService(BlockClipSettings::class.java)
        }

        fun getCurrentMaxSizeMB(): Int {
            return getInstance()?.maxContentSizeMB ?: DEFAULT_MAX_CONTENT_SIZE_MB
        }

        fun getCurrentMaxLength(): Long {
            return MarkdownFormatter.resolveMaxContentLength(getCurrentMaxSizeMB())
        }

        fun getCurrentOutputFormat(): MarkdownFormatter.OutputFormat {
            return MarkdownFormatter.OutputFormat.fromId(getInstance()?.outputFormat)
        }

        fun getCurrentIncludeDirectoryTree(): MarkdownFormatter.DirectoryTreeMode {
            return MarkdownFormatter.DirectoryTreeMode.fromId(getInstance()?.includeDirectoryTree)
        }
    }
}
