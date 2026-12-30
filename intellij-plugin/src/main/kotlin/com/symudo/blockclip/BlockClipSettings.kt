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
        var outputStyle: String = DEFAULT_OUTPUT_STYLE,
        var includeDirectoryTree: Boolean = false,
        var showLineNumbers: Boolean = false,
        var headerInstructions: String = ""
    )

    private var state = StateData()

    override fun getState(): StateData = state

    override fun loadState(state: StateData) {
        this.state = StateData(
            maxContentSizeMB = state.maxContentSizeMB.coerceAtLeast(0),
            outputStyle = normalizeOutputStyle(state.outputStyle),
            includeDirectoryTree = state.includeDirectoryTree,
            showLineNumbers = state.showLineNumbers,
            headerInstructions = state.headerInstructions
        )
    }

    var maxContentSizeMB: Int
        get() = state.maxContentSizeMB
        set(value) {
            state.maxContentSizeMB = value.coerceAtLeast(0)
        }

    var outputStyle: String
        get() = normalizeOutputStyle(state.outputStyle)
        set(value) {
            state.outputStyle = normalizeOutputStyle(value)
        }

    var includeDirectoryTree: Boolean
        get() = state.includeDirectoryTree
        set(value) {
            state.includeDirectoryTree = value
        }

    var showLineNumbers: Boolean
        get() = state.showLineNumbers
        set(value) {
            state.showLineNumbers = value
        }

    var headerInstructions: String
        get() = state.headerInstructions
        set(value) {
            state.headerInstructions = value
        }

    companion object {
        const val DEFAULT_MAX_CONTENT_SIZE_MB = 50
        const val DEFAULT_OUTPUT_STYLE = "markdown"

        fun normalizeOutputStyle(style: String?): String {
            return if (style == MarkdownFormatter.OutputStyle.XML.id) {
                MarkdownFormatter.OutputStyle.XML.id
            } else {
                DEFAULT_OUTPUT_STYLE
            }
        }

        fun getInstance(): BlockClipSettings? {
            return ApplicationManager.getApplication()?.getService(BlockClipSettings::class.java)
        }

        fun getCurrentMaxSizeMB(): Int {
            return getInstance()?.maxContentSizeMB ?: DEFAULT_MAX_CONTENT_SIZE_MB
        }

        fun getCurrentMaxLength(): Long {
            return MarkdownFormatter.resolveMaxContentLength(getCurrentMaxSizeMB())
        }

        fun getCurrentFormatOptions(): MarkdownFormatter.OutputFormatOptions {
            val settings = getInstance() ?: return MarkdownFormatter.DEFAULT_OUTPUT_FORMAT_OPTIONS
            return MarkdownFormatter.OutputFormatOptions(
                outputStyle = MarkdownFormatter.OutputStyle.fromId(settings.outputStyle),
                includeDirectoryTree = settings.includeDirectoryTree,
                showLineNumbers = settings.showLineNumbers,
                headerInstructions = settings.headerInstructions
            )
        }
    }
}
