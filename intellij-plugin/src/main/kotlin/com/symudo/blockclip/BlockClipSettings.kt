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
        var customIgnorePatterns: MutableList<String> = mutableListOf(),
        var includePatterns: MutableList<String> = mutableListOf(),
        var useDefaultIgnores: Boolean = DEFAULT_USE_DEFAULT_IGNORES,
        var useGitignore: Boolean = DEFAULT_USE_GITIGNORE
    )

    private var state = StateData()

    override fun getState(): StateData = state

    override fun loadState(state: StateData) {
        this.state = StateData(
            maxContentSizeMB = state.maxContentSizeMB.coerceAtLeast(0),
            customIgnorePatterns = sanitizePatternList(state.customIgnorePatterns),
            includePatterns = sanitizePatternList(state.includePatterns),
            useDefaultIgnores = state.useDefaultIgnores,
            useGitignore = state.useGitignore
        )
    }

    var maxContentSizeMB: Int
        get() = state.maxContentSizeMB
        set(value) {
            state.maxContentSizeMB = value.coerceAtLeast(0)
        }

    var customIgnorePatterns: List<String>
        get() = state.customIgnorePatterns.toList()
        set(value) {
            state.customIgnorePatterns = sanitizePatternList(value)
        }

    var includePatterns: List<String>
        get() = state.includePatterns.toList()
        set(value) {
            state.includePatterns = sanitizePatternList(value)
        }

    var useDefaultIgnores: Boolean
        get() = state.useDefaultIgnores
        set(value) {
            state.useDefaultIgnores = value
        }

    var useGitignore: Boolean
        get() = state.useGitignore
        set(value) {
            state.useGitignore = value
        }

    companion object {
        const val DEFAULT_MAX_CONTENT_SIZE_MB = 50
        const val DEFAULT_USE_DEFAULT_IGNORES = true
        const val DEFAULT_USE_GITIGNORE = true

        private fun sanitizePatternList(raw: Iterable<String>?): MutableList<String> {
            if (raw == null) return mutableListOf()
            return raw.map { it.trim() }.filter { it.isNotEmpty() }.toMutableList()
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

        fun getCurrentCustomIgnorePatterns(): List<String> {
            return getInstance()?.customIgnorePatterns ?: emptyList()
        }

        fun getCurrentIncludePatterns(): List<String> {
            return getInstance()?.includePatterns ?: emptyList()
        }

        fun getCurrentUseDefaultIgnores(): Boolean {
            return getInstance()?.useDefaultIgnores ?: DEFAULT_USE_DEFAULT_IGNORES
        }

        fun getCurrentUseGitignore(): Boolean {
            return getInstance()?.useGitignore ?: DEFAULT_USE_GITIGNORE
        }

        fun getCurrentFilterOptions(): GitIgnoreFilter.FilterOptions {
            val instance = getInstance() ?: return GitIgnoreFilter.FilterOptions()
            return GitIgnoreFilter.FilterOptions(
                customIgnorePatterns = instance.customIgnorePatterns,
                includePatterns = instance.includePatterns,
                useDefaultIgnores = instance.useDefaultIgnores,
                useGitignore = instance.useGitignore
            )
        }
    }
}
