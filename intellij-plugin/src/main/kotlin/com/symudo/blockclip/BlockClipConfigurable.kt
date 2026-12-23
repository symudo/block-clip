package com.symudo.blockclip

import com.intellij.openapi.options.Configurable
import com.intellij.openapi.project.ProjectManager
import com.intellij.ui.components.JBCheckBox
import com.intellij.ui.components.JBLabel
import com.intellij.util.ui.FormBuilder
import com.intellij.util.ui.UIUtil
import com.symudo.blockclip.bridge.IdeBridgeService
import javax.swing.JComponent
import javax.swing.JPanel
import javax.swing.JSpinner
import javax.swing.SpinnerNumberModel

class BlockClipConfigurable : Configurable {

    private var mainPanel: JPanel? = null
    private var maxSizeSpinner: JSpinner? = null
    private var bridgeCheckBox: JBCheckBox? = null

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

        val checkBox = JBCheckBox(
            BlockClipBundle.message("settings.browserBridge.label"),
            BlockClipSettings.isBrowserBridgeEnabled()
        )
        bridgeCheckBox = checkBox

        val bridgeHint = JBLabel(BlockClipBundle.message("settings.browserBridge.hint")).apply {
            foreground = UIUtil.getContextHelpForeground()
            font = UIUtil.getLabelFont(UIUtil.FontSize.SMALL)
        }

        val panel = FormBuilder.createFormBuilder()
            .addLabeledComponent(JBLabel(BlockClipBundle.message("settings.maxSizeMB.label")), spinner, 1, false)
            .addComponent(hintLabel, 4)
            .addComponent(checkBox, 12)
            .addComponent(bridgeHint, 4)
            .addComponentFillVertically(JPanel(), 0)
            .panel

        mainPanel = panel
        return panel
    }

    override fun isModified(): Boolean {
        val spinnerVal = (maxSizeSpinner?.value as? Number)?.toInt() ?: return false
        val bridgeVal = bridgeCheckBox?.isSelected ?: return false
        return spinnerVal != BlockClipSettings.getCurrentMaxSizeMB() ||
            bridgeVal != BlockClipSettings.isBrowserBridgeEnabled()
    }

    override fun apply() {
        val spinnerVal = (maxSizeSpinner?.value as? Number)?.toInt() ?: BlockClipSettings.DEFAULT_MAX_CONTENT_SIZE_MB
        val bridgeEnabled = bridgeCheckBox?.isSelected ?: true
        BlockClipSettings.getInstance()?.let { settings ->
            settings.maxContentSizeMB = spinnerVal.coerceAtLeast(0)
            settings.enableBrowserBridge = bridgeEnabled
        }
        for (project in ProjectManager.getInstance().openProjects) {
            if (!project.isDisposed) {
                val bridge = IdeBridgeService.getInstance(project)
                if (bridgeEnabled) bridge.startIfEnabled() else bridge.stop()
            }
        }
    }

    override fun reset() {
        val currentVal = BlockClipSettings.getCurrentMaxSizeMB().coerceAtLeast(0)
        val spinner = maxSizeSpinner ?: return
        val model = spinner.model as? SpinnerNumberModel
        if (model != null) {
            val currentMax = (model.maximum as? Number)?.toInt() ?: DEFAULT_SPINNER_MAX_MB
            if (currentVal > currentMax) {
                model.maximum = currentVal
            }
        }
        spinner.value = currentVal
        bridgeCheckBox?.isSelected = BlockClipSettings.isBrowserBridgeEnabled()
    }

    override fun disposeUIResources() {
        mainPanel = null
        maxSizeSpinner = null
        bridgeCheckBox = null
    }

    companion object {
        private const val DEFAULT_SPINNER_MAX_MB = 10000
    }
}
