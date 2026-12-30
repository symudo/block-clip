package com.symudo.blockclip

import com.intellij.openapi.options.Configurable
import com.intellij.openapi.ui.ComboBox
import com.intellij.ui.SimpleListCellRenderer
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
    private var outputStyleComboBox: ComboBox<String>? = null
    private var includeDirectoryTreeCheckBox: JBCheckBox? = null
    private var showLineNumbersCheckBox: JBCheckBox? = null
    private var headerInstructionsArea: JBTextArea? = null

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

        val currentOptions = BlockClipSettings.getCurrentFormatOptions()
        val styleCombo = ComboBox(
            arrayOf(
                MarkdownFormatter.OutputStyle.MARKDOWN.id,
                MarkdownFormatter.OutputStyle.XML.id
            )
        ).apply {
            renderer = SimpleListCellRenderer.create("") { value ->
                when (value) {
                    MarkdownFormatter.OutputStyle.XML.id -> BlockClipBundle.message("settings.outputStyle.xml")
                    else -> BlockClipBundle.message("settings.outputStyle.markdown")
                }
            }
            selectedItem = currentOptions.outputStyle.id
        }
        outputStyleComboBox = styleCombo

        val styleHintLabel = JBLabel(BlockClipBundle.message("settings.outputStyle.hint")).apply {
            foreground = UIUtil.getContextHelpForeground()
            font = UIUtil.getLabelFont(UIUtil.FontSize.SMALL)
        }

        val treeCheckBox = JBCheckBox(
            BlockClipBundle.message("settings.includeDirectoryTree.label"),
            currentOptions.includeDirectoryTree
        )
        includeDirectoryTreeCheckBox = treeCheckBox

        val lineNumbersCheckBox = JBCheckBox(
            BlockClipBundle.message("settings.showLineNumbers.label"),
            currentOptions.showLineNumbers
        )
        showLineNumbersCheckBox = lineNumbersCheckBox

        val instructionsArea = JBTextArea(currentOptions.headerInstructions, 4, 40).apply {
            lineWrap = true
            wrapStyleWord = true
        }
        headerInstructionsArea = instructionsArea

        val instructionsHintLabel = JBLabel(BlockClipBundle.message("settings.headerInstructions.hint")).apply {
            foreground = UIUtil.getContextHelpForeground()
            font = UIUtil.getLabelFont(UIUtil.FontSize.SMALL)
        }

        val panel = FormBuilder.createFormBuilder()
            .addLabeledComponent(JBLabel(BlockClipBundle.message("settings.maxSizeMB.label")), spinner, 1, false)
            .addComponent(hintLabel, 4)
            .addSeparator(8)
            .addLabeledComponent(JBLabel(BlockClipBundle.message("settings.outputStyle.label")), styleCombo, 4, false)
            .addComponent(styleHintLabel, 4)
            .addComponent(treeCheckBox, 8)
            .addComponent(lineNumbersCheckBox, 4)
            .addLabeledComponent(
                JBLabel(BlockClipBundle.message("settings.headerInstructions.label")),
                JBScrollPane(instructionsArea),
                8,
                true
            )
            .addComponent(instructionsHintLabel, 4)
            .addComponentFillVertically(JPanel(), 0)
            .panel

        mainPanel = panel
        return panel
    }

    override fun isModified(): Boolean {
        val spinnerVal = (maxSizeSpinner?.value as? Number)?.toInt() ?: return false
        val selectedStyle = BlockClipSettings.normalizeOutputStyle(outputStyleComboBox?.selectedItem as? String)
        val includeTree = includeDirectoryTreeCheckBox?.isSelected ?: false
        val showLines = showLineNumbersCheckBox?.isSelected ?: false
        val instructions = headerInstructionsArea?.text ?: ""

        val currentOptions = BlockClipSettings.getCurrentFormatOptions()
        return spinnerVal != BlockClipSettings.getCurrentMaxSizeMB() ||
            selectedStyle != currentOptions.outputStyle.id ||
            includeTree != currentOptions.includeDirectoryTree ||
            showLines != currentOptions.showLineNumbers ||
            instructions != currentOptions.headerInstructions
    }

    override fun apply() {
        val settings = BlockClipSettings.getInstance() ?: return
        val spinnerVal = (maxSizeSpinner?.value as? Number)?.toInt() ?: BlockClipSettings.DEFAULT_MAX_CONTENT_SIZE_MB
        settings.maxContentSizeMB = spinnerVal.coerceAtLeast(0)
        settings.outputStyle = BlockClipSettings.normalizeOutputStyle(outputStyleComboBox?.selectedItem as? String)
        settings.includeDirectoryTree = includeDirectoryTreeCheckBox?.isSelected ?: false
        settings.showLineNumbers = showLineNumbersCheckBox?.isSelected ?: false
        settings.headerInstructions = headerInstructionsArea?.text ?: ""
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

        val currentOptions = BlockClipSettings.getCurrentFormatOptions()
        outputStyleComboBox?.selectedItem = currentOptions.outputStyle.id
        includeDirectoryTreeCheckBox?.isSelected = currentOptions.includeDirectoryTree
        showLineNumbersCheckBox?.isSelected = currentOptions.showLineNumbers
        headerInstructionsArea?.text = currentOptions.headerInstructions
    }

    override fun disposeUIResources() {
        mainPanel = null
        maxSizeSpinner = null
        outputStyleComboBox = null
        includeDirectoryTreeCheckBox = null
        showLineNumbersCheckBox = null
        headerInstructionsArea = null
    }

    companion object {
        private const val DEFAULT_SPINNER_MAX_MB = 10000
    }
}
