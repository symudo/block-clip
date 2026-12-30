package com.symudo.blockclip

import com.intellij.openapi.options.Configurable
import com.intellij.openapi.ui.ComboBox
import com.intellij.ui.SimpleListCellRenderer
import com.intellij.ui.components.JBLabel
import com.intellij.util.ui.FormBuilder
import com.intellij.util.ui.UIUtil
import javax.swing.JComponent
import javax.swing.JPanel
import javax.swing.JSpinner
import javax.swing.SpinnerNumberModel

class BlockClipConfigurable : Configurable {

    private var maxSizeSpinner: JSpinner? = null
    private var outputFormatComboBox: ComboBox<MarkdownFormatter.OutputFormat>? = null
    private var directoryTreeComboBox: ComboBox<MarkdownFormatter.DirectoryTreeMode>? = null

    override fun getDisplayName(): String = BlockClipBundle.message("settings.display.name")

    override fun createComponent(): JComponent {
        val currentVal = BlockClipSettings.getCurrentMaxSizeMB().coerceAtLeast(0)
        val maxVal = maxOf(DEFAULT_SPINNER_MAX_MB, currentVal)
        val spinner = JSpinner(SpinnerNumberModel(currentVal, 0, maxVal, 10))
        maxSizeSpinner = spinner

        val maxSizeHint = createHintLabel(BlockClipBundle.message("settings.maxSizeMB.hint"))

        val formatCombo = ComboBox(MarkdownFormatter.OutputFormat.entries.toTypedArray()).apply {
            selectedItem = BlockClipSettings.getCurrentOutputFormat()
            renderer = SimpleListCellRenderer.create("") { format ->
                format?.let { BlockClipBundle.message("settings.outputFormat.${it.id}") } ?: ""
            }
        }
        outputFormatComboBox = formatCombo
        val formatHint = createHintLabel(BlockClipBundle.message("settings.outputFormat.hint"))

        val treeCombo = ComboBox(MarkdownFormatter.DirectoryTreeMode.entries.toTypedArray()).apply {
            selectedItem = BlockClipSettings.getCurrentIncludeDirectoryTree()
            renderer = SimpleListCellRenderer.create("") { mode ->
                mode?.let { BlockClipBundle.message("settings.includeDirectoryTree.${it.id}") } ?: ""
            }
        }
        directoryTreeComboBox = treeCombo
        val treeHint = createHintLabel(BlockClipBundle.message("settings.includeDirectoryTree.hint"))

        return FormBuilder.createFormBuilder()
            .addLabeledComponent(JBLabel(BlockClipBundle.message("settings.maxSizeMB.label")), spinner, 1, false)
            .addComponent(maxSizeHint, 4)
            .addLabeledComponent(JBLabel(BlockClipBundle.message("settings.outputFormat.label")), formatCombo, 8, false)
            .addComponent(formatHint, 4)
            .addLabeledComponent(JBLabel(BlockClipBundle.message("settings.includeDirectoryTree.label")), treeCombo, 8, false)
            .addComponent(treeHint, 4)
            .addComponentFillVertically(JPanel(), 0)
            .panel
    }

    private fun createHintLabel(text: String): JBLabel {
        return JBLabel(text).apply {
            foreground = UIUtil.getContextHelpForeground()
            font = UIUtil.getLabelFont(UIUtil.FontSize.SMALL)
        }
    }

    override fun isModified(): Boolean {
        val spinnerVal = (maxSizeSpinner?.value as? Number)?.toInt() ?: return false
        val formatVal = (outputFormatComboBox?.selectedItem as? MarkdownFormatter.OutputFormat)
            ?: MarkdownFormatter.OutputFormat.MARKDOWN
        val treeVal = (directoryTreeComboBox?.selectedItem as? MarkdownFormatter.DirectoryTreeMode)
            ?: MarkdownFormatter.DirectoryTreeMode.AUTO
        return spinnerVal != BlockClipSettings.getCurrentMaxSizeMB() ||
            formatVal != BlockClipSettings.getCurrentOutputFormat() ||
            treeVal != BlockClipSettings.getCurrentIncludeDirectoryTree()
    }

    override fun apply() {
        val spinnerVal = (maxSizeSpinner?.value as? Number)?.toInt() ?: BlockClipSettings.DEFAULT_MAX_CONTENT_SIZE_MB
        val formatVal = (outputFormatComboBox?.selectedItem as? MarkdownFormatter.OutputFormat)
            ?: MarkdownFormatter.OutputFormat.MARKDOWN
        val treeVal = (directoryTreeComboBox?.selectedItem as? MarkdownFormatter.DirectoryTreeMode)
            ?: MarkdownFormatter.DirectoryTreeMode.AUTO
        val settings = BlockClipSettings.getInstance() ?: return
        settings.maxContentSizeMB = spinnerVal.coerceAtLeast(0)
        settings.outputFormat = formatVal.id
        settings.includeDirectoryTree = treeVal.id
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
        outputFormatComboBox?.selectedItem = BlockClipSettings.getCurrentOutputFormat()
        directoryTreeComboBox?.selectedItem = BlockClipSettings.getCurrentIncludeDirectoryTree()
    }

    override fun disposeUIResources() {
        maxSizeSpinner = null
        outputFormatComboBox = null
        directoryTreeComboBox = null
    }

    companion object {
        private const val DEFAULT_SPINNER_MAX_MB = 10000
    }
}
