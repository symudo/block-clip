package com.symudo.blockclip

import com.intellij.openapi.options.Configurable
import com.intellij.ui.components.JBCheckBox
import com.intellij.ui.components.JBLabel
import com.intellij.ui.components.JBScrollPane
import com.intellij.ui.components.JBTextArea
import com.intellij.util.ui.FormBuilder
import com.intellij.util.ui.UIUtil
import javax.swing.JComponent
import javax.swing.JPanel
import javax.swing.JSpinner
import javax.swing.SpinnerNumberModel

class BlockClipConfigurable : Configurable {

    private var mainPanel: JPanel? = null
    private var maxSizeSpinner: JSpinner? = null
    private var useDefaultIgnoresCheckBox: JBCheckBox? = null
    private var useGitignoreCheckBox: JBCheckBox? = null
    private var customIgnorePatternsArea: JBTextArea? = null
    private var includePatternsArea: JBTextArea? = null

    override fun getDisplayName(): String = BlockClipBundle.message("settings.display.name")

    override fun createComponent(): JComponent {
        val currentVal = BlockClipSettings.getCurrentMaxSizeMB().coerceAtLeast(0)
        val maxVal = maxOf(DEFAULT_SPINNER_MAX_MB, currentVal)
        val spinner = JSpinner(SpinnerNumberModel(currentVal, 0, maxVal, 10))
        maxSizeSpinner = spinner

        val maxSizeHintLabel = createHintLabel(BlockClipBundle.message("settings.maxSizeMB.hint"))

        val defaultIgnoresBox = JBCheckBox(
            BlockClipBundle.message("settings.useDefaultIgnores.label"),
            BlockClipSettings.getCurrentUseDefaultIgnores()
        )
        useDefaultIgnoresCheckBox = defaultIgnoresBox

        val gitignoreBox = JBCheckBox(
            BlockClipBundle.message("settings.useGitignore.label"),
            BlockClipSettings.getCurrentUseGitignore()
        )
        useGitignoreCheckBox = gitignoreBox

        val customIgnoreArea = JBTextArea(4, 40).apply {
            text = formatPatternsText(BlockClipSettings.getCurrentCustomIgnorePatterns())
        }
        customIgnorePatternsArea = customIgnoreArea
        val customIgnoreHintLabel = createHintLabel(BlockClipBundle.message("settings.customIgnorePatterns.hint"))

        val includeArea = JBTextArea(4, 40).apply {
            text = formatPatternsText(BlockClipSettings.getCurrentIncludePatterns())
        }
        includePatternsArea = includeArea
        val includeHintLabel = createHintLabel(BlockClipBundle.message("settings.includePatterns.hint"))

        val panel = FormBuilder.createFormBuilder()
            .addLabeledComponent(JBLabel(BlockClipBundle.message("settings.maxSizeMB.label")), spinner, 1, false)
            .addComponent(maxSizeHintLabel, 4)
            .addVerticalGap(8)
            .addComponent(defaultIgnoresBox, 4)
            .addComponent(gitignoreBox, 4)
            .addVerticalGap(8)
            .addLabeledComponent(
                JBLabel(BlockClipBundle.message("settings.customIgnorePatterns.label")),
                JBScrollPane(customIgnoreArea),
                1,
                true
            )
            .addComponent(customIgnoreHintLabel, 4)
            .addVerticalGap(8)
            .addLabeledComponent(
                JBLabel(BlockClipBundle.message("settings.includePatterns.label")),
                JBScrollPane(includeArea),
                1,
                true
            )
            .addComponent(includeHintLabel, 4)
            .addComponentFillVertically(JPanel(), 0)
            .panel

        mainPanel = panel
        return panel
    }

    override fun isModified(): Boolean {
        val spinnerVal = (maxSizeSpinner?.value as? Number)?.toInt() ?: return false
        if (spinnerVal != BlockClipSettings.getCurrentMaxSizeMB()) return true

        val defaultIgnoresVal = useDefaultIgnoresCheckBox?.isSelected ?: return false
        if (defaultIgnoresVal != BlockClipSettings.getCurrentUseDefaultIgnores()) return true

        val gitignoreVal = useGitignoreCheckBox?.isSelected ?: return false
        if (gitignoreVal != BlockClipSettings.getCurrentUseGitignore()) return true

        val customIgnoreVal = parsePatternsText(customIgnorePatternsArea?.text.orEmpty())
        if (customIgnoreVal != BlockClipSettings.getCurrentCustomIgnorePatterns()) return true

        val includeVal = parsePatternsText(includePatternsArea?.text.orEmpty())
        if (includeVal != BlockClipSettings.getCurrentIncludePatterns()) return true

        return false
    }

    override fun apply() {
        val settings = BlockClipSettings.getInstance() ?: return
        val spinnerVal = (maxSizeSpinner?.value as? Number)?.toInt() ?: BlockClipSettings.DEFAULT_MAX_CONTENT_SIZE_MB
        settings.maxContentSizeMB = spinnerVal.coerceAtLeast(0)
        settings.useDefaultIgnores = useDefaultIgnoresCheckBox?.isSelected ?: BlockClipSettings.DEFAULT_USE_DEFAULT_IGNORES
        settings.useGitignore = useGitignoreCheckBox?.isSelected ?: BlockClipSettings.DEFAULT_USE_GITIGNORE
        settings.customIgnorePatterns = parsePatternsText(customIgnorePatternsArea?.text.orEmpty())
        settings.includePatterns = parsePatternsText(includePatternsArea?.text.orEmpty())
    }

    override fun reset() {
        val currentVal = BlockClipSettings.getCurrentMaxSizeMB().coerceAtLeast(0)
        val spinner = maxSizeSpinner
        if (spinner != null) {
            val model = spinner.model as? SpinnerNumberModel
            if (model != null) {
                val currentMax = (model.maximum as? Number)?.toInt() ?: DEFAULT_SPINNER_MAX_MB
                if (currentVal > currentMax) {
                    model.maximum = currentVal
                }
            }
            spinner.value = currentVal
        }
        useDefaultIgnoresCheckBox?.isSelected = BlockClipSettings.getCurrentUseDefaultIgnores()
        useGitignoreCheckBox?.isSelected = BlockClipSettings.getCurrentUseGitignore()
        customIgnorePatternsArea?.text = formatPatternsText(BlockClipSettings.getCurrentCustomIgnorePatterns())
        includePatternsArea?.text = formatPatternsText(BlockClipSettings.getCurrentIncludePatterns())
    }

    override fun disposeUIResources() {
        mainPanel = null
        maxSizeSpinner = null
        useDefaultIgnoresCheckBox = null
        useGitignoreCheckBox = null
        customIgnorePatternsArea = null
        includePatternsArea = null
    }

    private fun createHintLabel(text: String): JBLabel = JBLabel(text).apply {
        foreground = UIUtil.getContextHelpForeground()
        font = UIUtil.getLabelFont(UIUtil.FontSize.SMALL)
    }

    companion object {
        private const val DEFAULT_SPINNER_MAX_MB = 10000

        internal fun parsePatternsText(text: String): List<String> =
            text.lines().map { it.trim() }.filter { it.isNotEmpty() }

        internal fun formatPatternsText(patterns: List<String>): String =
            patterns.joinToString("\n")
    }
}
