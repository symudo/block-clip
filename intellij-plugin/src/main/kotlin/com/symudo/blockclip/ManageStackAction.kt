package com.symudo.blockclip

import com.intellij.icons.AllIcons
import com.intellij.notification.NotificationType
import com.intellij.openapi.actionSystem.ActionUpdateThread
import com.intellij.openapi.actionSystem.AnAction
import com.intellij.openapi.actionSystem.AnActionEvent
import com.intellij.openapi.application.ApplicationManager
import com.intellij.openapi.fileEditor.FileEditorManager
import com.intellij.openapi.fileEditor.OpenFileDescriptor
import com.intellij.openapi.project.DumbAware
import com.intellij.openapi.project.Project
import com.intellij.openapi.ui.popup.JBPopup
import com.intellij.openapi.ui.popup.JBPopupFactory
import com.intellij.ui.JBColor
import com.intellij.ui.ListSpeedSearch
import com.intellij.ui.SimpleColoredComponent
import com.intellij.ui.SimpleTextAttributes
import com.intellij.ui.components.JBList
import com.intellij.ui.components.JBScrollPane
import com.intellij.ui.speedSearch.SpeedSearchSupply
import com.intellij.ui.speedSearch.SpeedSearchUtil
import com.intellij.util.ui.JBUI
import java.awt.BorderLayout
import java.awt.Component
import java.awt.Cursor
import java.awt.Dimension
import java.awt.Point
import java.awt.Rectangle
import java.awt.event.KeyAdapter
import java.awt.event.KeyEvent
import java.awt.event.MouseAdapter
import java.awt.event.MouseEvent
import java.awt.event.MouseMotionAdapter
import javax.swing.BorderFactory
import javax.swing.DefaultListModel
import javax.swing.JLabel
import javax.swing.JList
import javax.swing.JPanel
import javax.swing.ListCellRenderer
import javax.swing.ListSelectionModel
import javax.swing.SwingConstants
import javax.swing.SwingUtilities

class ManageStackAction : AnAction(), DumbAware {

    override fun getActionUpdateThread(): ActionUpdateThread = ActionUpdateThread.BGT

    override fun update(e: AnActionEvent) {
        val count = ActionHelpers.getStackCount(e.project)
        e.presentation.isEnabledAndVisible = count > 0
        e.presentation.text = BlockClipBundle.message("action.ManageStack.text")
    }

    override fun actionPerformed(e: AnActionEvent) {
        val project = e.project ?: return
        if (project.isDisposed) return
        showManagePopup(project)
    }

    companion object {
        private const val MAX_VISIBLE_ROWS = 15
        internal const val REMOVE_BUTTON_WIDTH_PX = 28

        internal data class PopupEntry(
            val primaryText: String,
            val item: ClipItem?,
            val actionId: String? = null,
            val secondaryText: String? = null
        ) {
            val title: String
                get() = if (secondaryText.isNullOrBlank()) primaryText else "$primaryText · $secondaryText"

            val searchText: String
                get() = title
        }

        internal data class InPlaceRemovalResult(
            val removed: Boolean,
            val modelChanged: Boolean,
            val remainingCount: Int,
            val nextSelectedIndex: Int,
            val updatedTitle: String
        )

        private fun computeTotalEstimatedTokens(items: List<ClipItem>): Int =
            items.fold(0L) { acc, item ->
                (acc + item.estimatedTokens.coerceAtLeast(0)).coerceAtMost(Int.MAX_VALUE.toLong())
            }.toInt()

        internal fun formatPopupTitle(itemCount: Int, totalEstimatedTokens: Int): String =
            BlockClipBundle.message("title.manage.stack", itemCount, MarkdownFormatter.formatTokenCount(totalEstimatedTokens))

        internal fun formatCopyAllEntry(itemCount: Int, totalEstimatedTokens: Int): PopupEntry {
            val totalTokensLabel = MarkdownFormatter.formatTokenCount(totalEstimatedTokens)
            return PopupEntry(
                primaryText = BlockClipBundle.message("action.CopyStack.text"),
                item = null,
                actionId = "copy",
                secondaryText = BlockClipBundle.message("action.CopyStack.summary", itemCount, totalTokensLabel)
            )
        }

        internal fun formatClipEntry(index: Int, item: ClipItem): PopupEntry {
            val tag = if (item.isSnippet) "(${item.lineRange})" else "(${BlockClipBundle.message("label.whole.file")})"
            val itemTokenLabel = MarkdownFormatter.formatTokenCount(item.estimatedTokens)
            val desc = if (item.previewText.isNotBlank()) "$itemTokenLabel · ${item.previewText}" else itemTokenLabel
            return PopupEntry(
                primaryText = "${index + 1}. ${item.relativePath} $tag",
                item = item,
                secondaryText = desc
            )
        }

        internal fun buildPopupEntries(
            items: List<ClipItem>,
            totalEstimatedTokens: Int = computeTotalEstimatedTokens(items)
        ): List<PopupEntry> = buildList(items.size + 2) {
            add(formatCopyAllEntry(items.size, totalEstimatedTokens))
            items.forEachIndexed { index, item -> add(formatClipEntry(index, item)) }
            add(PopupEntry(BlockClipBundle.message("action.ClearStack.text"), null, "clear"))
        }

        internal fun needsSeparatorAbove(index: Int, entry: PopupEntry): Boolean =
            index == 1 || entry.actionId == "clear"

        internal fun resolveNextSelectedIndex(removedModelIndex: Int, remainingClipCount: Int): Int =
            if (remainingClipCount <= 0) -1 else removedModelIndex.coerceIn(1, remainingClipCount)

        internal fun shouldHandleDeleteKey(
            keyCode: Int,
            isConsumed: Boolean,
            isSpeedSearchPopupActive: Boolean
        ): Boolean = !isConsumed &&
            !isSpeedSearchPopupActive &&
            (keyCode == KeyEvent.VK_DELETE || keyCode == KeyEvent.VK_BACK_SPACE)

        internal fun isPointInRemoveButton(cellBounds: Rectangle, pointX: Int, removeHitWidth: Int): Boolean {
            if (removeHitWidth <= 0 || cellBounds.width <= 0) return false
            val rightEdge = cellBounds.x + cellBounds.width
            val leftEdge = (rightEdge - removeHitWidth).coerceAtLeast(cellBounds.x)
            return pointX in leftEdge..rightEdge
        }

        internal fun reconcileModel(
            model: DefaultListModel<PopupEntry>,
            expectedEntries: List<PopupEntry>
        ): Boolean {
            if (expectedEntries.isEmpty()) {
                if (model.isEmpty) return false
                model.clear()
                return true
            }
            var changed = false
            if (model.size() > expectedEntries.size) {
                model.removeRange(expectedEntries.size, model.size() - 1)
                changed = true
            }
            for (i in 0 until minOf(model.size(), expectedEntries.size)) {
                if (model.getElementAt(i) != expectedEntries[i]) {
                    model.setElementAt(expectedEntries[i], i)
                    changed = true
                }
            }
            for (i in model.size() until expectedEntries.size) {
                model.addElement(expectedEntries[i])
                changed = true
            }
            return changed
        }

        internal fun applyInPlaceRemoval(
            model: DefaultListModel<PopupEntry>,
            stackService: ClipStackService,
            itemId: String
        ): InPlaceRemovalResult {
            val removedModelIndex = (0 until model.size()).firstOrNull { model.getElementAt(it).item?.id == itemId } ?: -1
            val removed = stackService.removeById(itemId)
            val remainingItems = stackService.getItems()
            val remainingTokens = stackService.totalEstimatedTokens()
            val updatedTitle = formatPopupTitle(remainingItems.size, remainingTokens)
            val expectedEntries = if (remainingItems.isEmpty()) {
                emptyList()
            } else {
                buildPopupEntries(remainingItems, remainingTokens)
            }
            val modelChanged = reconcileModel(model, expectedEntries)
            val nextSelectedIndex = resolveNextSelectedIndex(
                removedModelIndex = if (removedModelIndex >= 1) removedModelIndex else 1,
                remainingClipCount = remainingItems.size
            )
            return InPlaceRemovalResult(
                removed = removed,
                modelChanged = modelChanged,
                remainingCount = remainingItems.size,
                nextSelectedIndex = nextSelectedIndex,
                updatedTitle = updatedTitle
            )
        }

        internal fun createManageList(
            model: DefaultListModel<PopupEntry>,
            installSpeedSearch: (JBList<PopupEntry>, (PopupEntry) -> String) -> Unit = { target, converter ->
                ListSpeedSearch.installOn(target, converter)
            }
        ): JBList<PopupEntry> = JBList(model).apply {
            selectionMode = ListSelectionModel.SINGLE_SELECTION
            visibleRowCount = minOf(model.size(), MAX_VISIBLE_ROWS)
            installSpeedSearch(this) { entry -> entry.searchText }
            cellRenderer = ManageStackCellRenderer()
        }

        private class ManageStackCellRenderer : ListCellRenderer<PopupEntry> {
            private val panel = JPanel(BorderLayout(JBUI.scale(8), 0)).apply { isOpaque = true }
            private val textComponent = SimpleColoredComponent().apply { isOpaque = false }
            private val removeIconLabel = JLabel(AllIcons.Actions.GC, SwingConstants.CENTER).apply {
                isOpaque = false
                preferredSize = Dimension(JBUI.scale(REMOVE_BUTTON_WIDTH_PX), JBUI.scale(20))
            }

            init {
                panel.add(textComponent, BorderLayout.CENTER)
                panel.add(removeIconLabel, BorderLayout.EAST)
            }

            override fun getListCellRendererComponent(
                list: JList<out PopupEntry>,
                value: PopupEntry?,
                index: Int,
                isSelected: Boolean,
                cellHasFocus: Boolean
            ): Component {
                textComponent.clear()
                if (value == null) {
                    removeIconLabel.isVisible = false
                    return panel
                }

                val fg = if (isSelected) list.selectionForeground else list.foreground
                panel.background = if (isSelected) list.selectionBackground else list.background
                textComponent.foreground = fg

                val primaryAttrs = if (isSelected) {
                    SimpleTextAttributes(SimpleTextAttributes.STYLE_PLAIN, fg)
                } else {
                    SimpleTextAttributes.REGULAR_ATTRIBUTES
                }
                textComponent.append(value.primaryText, primaryAttrs)

                if (!value.secondaryText.isNullOrBlank()) {
                    val secondaryAttrs = if (isSelected) {
                        SimpleTextAttributes(SimpleTextAttributes.STYLE_PLAIN, fg)
                    } else {
                        SimpleTextAttributes.GRAYED_ATTRIBUTES
                    }
                    textComponent.append(" · ${value.secondaryText}", secondaryAttrs)
                }

                SpeedSearchUtil.applySpeedSearchHighlighting(list, textComponent, true, isSelected)
                removeIconLabel.isVisible = value.item != null

                val padding = JBUI.Borders.empty(4, 8)
                panel.border = if (needsSeparatorAbove(index, value)) {
                    BorderFactory.createCompoundBorder(JBUI.Borders.customLineTop(JBColor.border()), padding)
                } else {
                    padding
                }
                return panel
            }
        }

        private fun openClipItem(project: Project, item: ClipItem) {
            if (project.isDisposed) return
            if (!item.file.isValid) {
                ActionHelpers.notify(
                    project,
                    BlockClipBundle.message("notification.file.not.found", item.relativePath),
                    NotificationType.WARNING
                )
                return
            }
            val editorManager = FileEditorManager.getInstance(project)
            val startLineZeroBased = MarkdownFormatter.parseStartLineZeroBased(item.lineRange)
            val descriptor = OpenFileDescriptor(project, item.file, startLineZeroBased, 0)
            if (editorManager.openTextEditor(descriptor, true) == null) {
                editorManager.openFile(item.file, true)
            }
        }

        private fun runOnEdt(action: () -> Unit) {
            val app = ApplicationManager.getApplication()
            if (app == null || app.isDispatchThread) action() else app.invokeLater(action)
        }

        fun showManagePopup(project: Project) {
            runOnEdt {
                if (project.isDisposed) return@runOnEdt
                val stackService = ClipStackService.getInstance(project)
                val items = stackService.getItems()

                if (items.isEmpty()) {
                    ActionHelpers.notify(project, BlockClipBundle.message("notification.stack.empty"), NotificationType.WARNING)
                    return@runOnEdt
                }

                val model = DefaultListModel<PopupEntry>()
                buildPopupEntries(items, stackService.totalEstimatedTokens()).forEach(model::addElement)

                val list = createManageList(model)
                if (model.size() > 0) {
                    list.selectedIndex = 0
                }

                val scrollPane = JBScrollPane(list).apply {
                    border = JBUI.Borders.empty()
                    val preferredWidth = maxOf(list.preferredSize.width + JBUI.scale(48), JBUI.scale(420))
                    val preferredHeight = list.preferredScrollableViewportSize.height + JBUI.scale(8)
                    preferredSize = Dimension(minOf(preferredWidth, JBUI.scale(720)), preferredHeight)
                }

                var popupRef: JBPopup? = null

                fun activateEntry(entry: PopupEntry) {
                    popupRef?.cancel()
                    if (project.isDisposed) return
                    when {
                        entry.actionId == "copy" -> CopyStackAction.executeCopyStack(project)
                        entry.actionId == "clear" -> ClearStackAction.executeClearStack(project)
                        entry.item != null -> openClipItem(project, entry.item)
                    }
                }

                fun removeEntryInPlace(entry: PopupEntry) {
                    val item = entry.item ?: return
                    runOnEdt remove@{
                        val popup = popupRef
                        if (project.isDisposed || popup == null || popup.isDisposed) {
                            popup?.cancel()
                            return@remove
                        }
                        val savedViewPos = Point(scrollPane.viewport.viewPosition)
                        val result = applyInPlaceRemoval(model, stackService, item.id)
                        if (!result.removed && !result.modelChanged) return@remove

                        if (result.remainingCount == 0) {
                            popup.cancel()
                            return@remove
                        }

                        popup.setCaption(result.updatedTitle)
                        list.revalidate()
                        scrollPane.viewport.validate()
                        val maxY = (list.preferredSize.height - scrollPane.viewport.extentSize.height).coerceAtLeast(0)
                        scrollPane.viewport.viewPosition = Point(savedViewPos.x, savedViewPos.y.coerceIn(0, maxY))
                        if (result.nextSelectedIndex in 0 until model.size()) {
                            list.selectedIndex = result.nextSelectedIndex
                            list.ensureIndexIsVisible(result.nextSelectedIndex)
                        }
                        list.repaint()
                    }
                }

                list.addKeyListener(object : KeyAdapter() {
                    override fun keyPressed(e: KeyEvent) {
                        val selected = list.selectedValue ?: return
                        when {
                            e.keyCode == KeyEvent.VK_ENTER -> {
                                e.consume()
                                activateEntry(selected)
                            }
                            shouldHandleDeleteKey(
                                keyCode = e.keyCode,
                                isConsumed = e.isConsumed,
                                isSpeedSearchPopupActive = SpeedSearchSupply.getSupply(list)?.isPopupActive == true
                            ) && selected.item != null -> {
                                e.consume()
                                removeEntryInPlace(selected)
                            }
                        }
                    }
                })

                val removeHitWidth = JBUI.scale(REMOVE_BUTTON_WIDTH_PX)
                var pressedIndex = -1
                list.addMouseListener(object : MouseAdapter() {
                    override fun mousePressed(e: MouseEvent) {
                        pressedIndex = if (SwingUtilities.isLeftMouseButton(e)) list.locationToIndex(e.point) else -1
                    }

                    override fun mouseReleased(e: MouseEvent) {
                        val startIdx = pressedIndex
                        pressedIndex = -1
                        if (e.isConsumed || !SwingUtilities.isLeftMouseButton(e)) return
                        val idx = list.locationToIndex(e.point)
                        if (idx !in 0 until model.size()) return
                        if (startIdx != -1 && startIdx != idx) return
                        val cellBounds = list.getCellBounds(idx, idx) ?: return
                        if (!cellBounds.contains(e.point)) return
                        val entry = model.getElementAt(idx)
                        e.consume()
                        if (entry.item != null && isPointInRemoveButton(cellBounds, e.x, removeHitWidth)) {
                            removeEntryInPlace(entry)
                        } else {
                            activateEntry(entry)
                        }
                    }
                })

                list.addMouseMotionListener(object : MouseMotionAdapter() {
                    override fun mouseMoved(e: MouseEvent) {
                        val idx = list.locationToIndex(e.point)
                        val cellBounds = if (idx in 0 until model.size()) list.getCellBounds(idx, idx) else null
                        val entry = if (cellBounds != null && cellBounds.contains(e.point)) model.getElementAt(idx) else null
                        val overRemove = entry?.item != null &&
                            cellBounds != null &&
                            isPointInRemoveButton(cellBounds, e.x, removeHitWidth)
                        list.toolTipText = if (overRemove) BlockClipBundle.message("action.remove.item") else null
                        list.cursor = if (entry != null) Cursor.getPredefinedCursor(Cursor.HAND_CURSOR) else Cursor.getDefaultCursor()
                    }
                })

                val popup = JBPopupFactory.getInstance()
                    .createComponentPopupBuilder(scrollPane, list)
                    .setTitle(formatPopupTitle(items.size, stackService.totalEstimatedTokens()))
                    .setAdText(BlockClipBundle.message("popup.manage.stack.hint"))
                    .setFocusable(true)
                    .setRequestFocus(true)
                    .setMovable(true)
                    .setResizable(true)
                    .setCancelOnClickOutside(true)
                    .setCancelOnWindowDeactivation(true)
                    .setCancelKeyEnabled(true)
                    .createPopup()

                popupRef = popup
                popup.showCenteredInCurrentWindow(project)
            }
        }
    }
}
