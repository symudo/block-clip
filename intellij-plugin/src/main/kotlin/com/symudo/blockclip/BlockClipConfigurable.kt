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
    private var secretScanModeCombo: ComboBox<SecretScanMode>? = null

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

        val modeCombo = ComboBox(SecretScanMode.entries.toTypedArray()).apply {
            selectedItem = BlockClipSettings.getCurrentSecretScanMode()
            renderer = SimpleListCellRenderer.create("") { mode ->
                if (mode != null) localizedModeLabel(mode) else ""
            }
        }
        secretScanModeCombo = modeCombo

        val secretHintLabel = JBLabel(BlockClipBundle.message("settings.secretScanMode.hint")).apply {
            foreground = UIUtil.getContextHelpForeground()
            font = UIUtil.getLabelFont(UIUtil.FontSize.SMALL)
        }

        return FormBuilder.createFormBuilder()
            .addLabeledComponent(JBLabel(BlockClipBundle.message("settings.maxSizeMB.label")), spinner, 1, false)
            .addComponent(hintLabel, 4)
            .addLabeledComponent(JBLabel(BlockClipBundle.message("settings.secretScanMode.label")), modeCombo, 10, false)
            .addComponent(secretHintLabel, 4)
            .addComponentFillVertically(JPanel(), 0)
            .panel
    }

    override fun isModified(): Boolean {
        val spinnerVal = (maxSizeSpinner?.value as? Number)?.toInt()
        val sizeModified = spinnerVal != null && spinnerVal != BlockClipSettings.getCurrentMaxSizeMB()
        val selectedMode = secretScanModeCombo?.selectedItem as? SecretScanMode
        val modeModified = selectedMode != null && selectedMode != BlockClipSettings.getCurrentSecretScanMode()
        return sizeModified || modeModified
    }

    override fun apply() {
        val spinnerVal = (maxSizeSpinner?.value as? Number)?.toInt() ?: BlockClipSettings.DEFAULT_MAX_CONTENT_SIZE_MB
        val selectedMode = (secretScanModeCombo?.selectedItem as? SecretScanMode) ?: SecretScanMode.REDACT
        BlockClipSettings.getInstance()?.let { settings ->
            settings.maxContentSizeMB = spinnerVal.coerceAtLeast(0)
            settings.secretScanMode = selectedMode
        }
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
        secretScanModeCombo?.selectedItem = BlockClipSettings.getCurrentSecretScanMode()
    }

    override fun disposeUIResources() {
        maxSizeSpinner = null
        secretScanModeCombo = null
    }

    companion object {
        private const val DEFAULT_SPINNER_MAX_MB = 10000

        internal fun localizedModeLabel(mode: SecretScanMode): String {
            return when (mode) {
                SecretScanMode.REDACT -> BlockClipBundle.message("settings.secretScanMode.option.redact")
                SecretScanMode.WARN -> BlockClipBundle.message("settings.secretScanMode.option.warn")
                SecretScanMode.SKIP -> BlockClipBundle.message("settings.secretScanMode.option.skip")
                SecretScanMode.OFF -> BlockClipBundle.message("settings.secretScanMode.option.off")
            }
        }
    }
}
