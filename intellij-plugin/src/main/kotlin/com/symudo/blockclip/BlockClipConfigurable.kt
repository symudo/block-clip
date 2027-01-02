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

    private var maxSizeSpinner: JSpinner? = null
    private var useDefaultIgnoresCheckBox: JBCheckBox? = null
    private var customIgnorePatternsArea: JBTextArea? = null

    override fun getDisplayName(): String = BlockClipBundle.message("settings.display.name")

    override fun createComponent(): JComponent {
        val currentVal = BlockClipSettings.getCurrentMaxSizeMB().coerceAtLeast(0)
        val maxVal = maxOf(DEFAULT_SPINNER_MAX_MB, currentVal)
        val spinner = JSpinner(SpinnerNumberModel(currentVal, 0, maxVal, 10))
        maxSizeSpinner = spinner

        val hintLabel = JBLabel(BlockClipBundle.message("settings.maxSizeMB.hint")).apply {
            foreground = UIUtil.getContextHelpForeground()
            font = UIUtil.getLabelFont(UIUtil.FontSize.SMALL)
        }

        val defaultIgnoresCheckBox = JBCheckBox(
            BlockClipBundle.message("settings.useDefaultIgnores.label"),
            BlockClipSettings.getCurrentUseDefaultIgnores()
        )
        useDefaultIgnoresCheckBox = defaultIgnoresCheckBox

        val defaultIgnoresHint = JBLabel(BlockClipBundle.message("settings.useDefaultIgnores.hint")).apply {
            foreground = UIUtil.getContextHelpForeground()
            font = UIUtil.getLabelFont(UIUtil.FontSize.SMALL)
        }

        val patternsArea = JBTextArea(6, 40).apply {
            lineWrap = false
            text = formatPatterns(BlockClipSettings.getCurrentCustomIgnorePatterns())
        }
        customIgnorePatternsArea = patternsArea
        val patternsScrollPane = JBScrollPane(patternsArea)

        val patternsHint = JBLabel(BlockClipBundle.message("settings.customIgnorePatterns.hint")).apply {
            foreground = UIUtil.getContextHelpForeground()
            font = UIUtil.getLabelFont(UIUtil.FontSize.SMALL)
        }

        return FormBuilder.createFormBuilder()
            .addLabeledComponent(JBLabel(BlockClipBundle.message("settings.maxSizeMB.label")), spinner, 1, false)
            .addComponent(hintLabel, 4)
            .addComponent(defaultIgnoresCheckBox, 12)
            .addComponent(defaultIgnoresHint, 4)
            .addLabeledComponent(
                JBLabel(BlockClipBundle.message("settings.customIgnorePatterns.label")),
                patternsScrollPane,
                12,
                true
            )
            .addComponent(patternsHint, 4)
            .addComponentFillVertically(JPanel(), 0)
            .panel
    }

    override fun isModified(): Boolean {
        val spinnerVal = (maxSizeSpinner?.value as? Number)?.toInt()
        if (spinnerVal != null && spinnerVal != BlockClipSettings.getCurrentMaxSizeMB()) {
            return true
        }
        val checkBoxVal = useDefaultIgnoresCheckBox?.isSelected
        if (checkBoxVal != null && checkBoxVal != BlockClipSettings.getCurrentUseDefaultIgnores()) {
            return true
        }
        val areaText = customIgnorePatternsArea?.text
        if (areaText != null && parsePatterns(areaText) != BlockClipSettings.getCurrentCustomIgnorePatterns()) {
            return true
        }
        return false
    }

    override fun apply() {
        val settings = BlockClipSettings.getInstance() ?: return
        val spinnerVal = (maxSizeSpinner?.value as? Number)?.toInt() ?: BlockClipSettings.DEFAULT_MAX_CONTENT_SIZE_MB
        settings.maxContentSizeMB = spinnerVal.coerceAtLeast(0)
        settings.useDefaultIgnores = useDefaultIgnoresCheckBox?.isSelected ?: BlockClipSettings.DEFAULT_USE_DEFAULT_IGNORES
        settings.customIgnorePatterns = parsePatterns(customIgnorePatternsArea?.text.orEmpty())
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
        customIgnorePatternsArea?.text = formatPatterns(BlockClipSettings.getCurrentCustomIgnorePatterns())
    }

    override fun disposeUIResources() {
        maxSizeSpinner = null
        useDefaultIgnoresCheckBox = null
        customIgnorePatternsArea = null
    }

    companion object {
        private const val DEFAULT_SPINNER_MAX_MB = 10000

        internal fun parsePatterns(rawText: String): List<String> {
            return rawText
                .split(Regex("\\r?\\n"))
                .filter { it.isNotBlank() }
        }

        internal fun formatPatterns(patterns: List<String>): String {
            return patterns.joinToString("\n")
        }
    }
}
