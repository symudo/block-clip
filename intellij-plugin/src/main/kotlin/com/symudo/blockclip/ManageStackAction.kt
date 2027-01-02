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
            val title: String,
            val item: ClipItem?,
            val actionId: String? = null,
            val primaryText: String = title,
            val secondaryText: String? = null
        ) {
            val searchText: String
                get() = if (secondaryText.isNullOrBlank()) primaryText else "$primaryText $secondaryText"
        }

        internal data class InPlaceRemovalResult(
            val removed: Boolean,
            val remainingCount: Int,
            val nextSelectedIndex: Int,
            val updatedTitle: String
        )

        private fun computeTotalEstimatedTokens(items: List<ClipItem>): Int {
            var sum = 0L
            for (item in items) {
                sum += item.estimatedTokens.coerceAtLeast(0).toLong()
                if (sum >= Int.MAX_VALUE.toLong()) {
                    return Int.MAX_VALUE
                }
            }
            return sum.toInt()
        }

        internal fun formatPopupTitle(itemCount: Int, totalEstimatedTokens: Int): String {
            val totalTokensLabel = MarkdownFormatter.formatTokenCount(totalEstimatedTokens)
            return BlockClipBundle.message("title.manage.stack", itemCount, totalTokensLabel)
        }

        internal fun formatCopyAllEntry(itemCount: Int, totalEstimatedTokens: Int): PopupEntry {
            val totalTokensLabel = MarkdownFormatter.formatTokenCount(totalEstimatedTokens)
            val primary = BlockClipBundle.message("action.CopyStack.text")
            val summary = BlockClipBundle.message("action.CopyStack.summary", itemCount, totalTokensLabel)
            return PopupEntry(
                title = "$primary · $summary",
                item = null,
                actionId = "copy",
                primaryText = primary,
                secondaryText = summary
            )
        }

        internal fun formatClipEntry(index: Int, item: ClipItem): PopupEntry {
            val tag = if (item.isSnippet) "(${item.lineRange})" else "(${BlockClipBundle.message("label.whole.file")})"
            val itemTokenLabel = MarkdownFormatter.formatTokenCount(item.estimatedTokens)
            val desc = if (item.previewText.isNotBlank()) "$itemTokenLabel · ${item.previewText}" else itemTokenLabel
            val primary = "${index + 1}. ${item.relativePath} $tag"
            return PopupEntry(
                title = "$primary · $desc",
                item = item,
                actionId = null,
                primaryText = primary,
                secondaryText = desc
            )
        }

        internal fun buildPopupEntries(
            items: List<ClipItem>,
            totalEstimatedTokens: Int = computeTotalEstimatedTokens(items)
        ): List<PopupEntry> {
            val entries = mutableListOf<PopupEntry>()
            entries.add(formatCopyAllEntry(items.size, totalEstimatedTokens))

            items.forEachIndexed { index, item ->
                entries.add(formatClipEntry(index, item))
            }

            entries.add(PopupEntry(BlockClipBundle.message("action.ClearStack.text"), null, "clear"))
            return entries
        }

        internal fun needsSeparatorAbove(index: Int, entry: PopupEntry): Boolean {
            return index == 1 || entry.actionId == "clear"
        }

        internal fun resolveNextSelectedIndex(removedModelIndex: Int, remainingClipCount: Int): Int {
            if (remainingClipCount <= 0) return -1
            return removedModelIndex.coerceIn(1, remainingClipCount)
        }

        internal fun isPointInRemoveButton(cellBounds: Rectangle, pointX: Int, removeHitWidth: Int): Boolean {
            if (removeHitWidth <= 0 || cellBounds.width <= 0) return false
            val rightEdge = cellBounds.x + cellBounds.width
            val leftEdge = (rightEdge - removeHitWidth).coerceAtLeast(cellBounds.x)
            return pointX in leftEdge..rightEdge
        }

        internal fun applyInPlaceRemoval(
            model: DefaultListModel<PopupEntry>,
            stackService: ClipStackService,
            itemId: String
        ): InPlaceRemovalResult {
            var removedModelIndex = -1
            for (i in 0 until model.size()) {
                if (model.getElementAt(i).item?.id == itemId) {
                    removedModelIndex = i
                    break
                }
            }

            if (!stackService.removeById(itemId)) {
                val count = stackService.count()
                return InPlaceRemovalResult(
                    removed = false,
                    remainingCount = count,
                    nextSelectedIndex = -1,
                    updatedTitle = formatPopupTitle(count, stackService.totalEstimatedTokens())
                )
            }

            val remainingItems = stackService.getItems()
            val remainingTokens = stackService.totalEstimatedTokens()
            val updatedTitle = formatPopupTitle(remainingItems.size, remainingTokens)

            if (remainingItems.isEmpty()) {
                model.clear()
                return InPlaceRemovalResult(
                    removed = true,
                    remainingCount = 0,
                    nextSelectedIndex = -1,
                    updatedTitle = updatedTitle
                )
            }

            if (model.size() > 0) {
                model.setElementAt(formatCopyAllEntry(remainingItems.size, remainingTokens), 0)
            }
            if (removedModelIndex in 0 until model.size()) {
                model.removeElementAt(removedModelIndex)
            }

            remainingItems.forEachIndexed { idx, item ->
                val modelIdx = idx + 1
                val updatedEntry = formatClipEntry(idx, item)
                if (modelIdx < model.size() - 1 && model.getElementAt(modelIdx) != updatedEntry) {
                    model.setElementAt(updatedEntry, modelIdx)
                }
            }

            val nextSelectedIndex = resolveNextSelectedIndex(
                removedModelIndex = if (removedModelIndex >= 1) removedModelIndex else 1,
                remainingClipCount = remainingItems.size
            )
            return InPlaceRemovalResult(
                removed = true,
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
        ): JBList<PopupEntry> {
            val list = JBList(model)
            list.selectionMode = ListSelectionModel.SINGLE_SELECTION
            list.visibleRowCount = minOf(model.size(), MAX_VISIBLE_ROWS)
            installSpeedSearch(list) { entry -> entry.searchText }
            list.cellRenderer = ManageStackCellRenderer()
            return list
        }

        private class ManageStackCellRenderer : ListCellRenderer<PopupEntry> {
            private val panel = JPanel(BorderLayout(JBUI.scale(8), 0))
            private val textComponent = SimpleColoredComponent()
            private val removeIconLabel = JLabel(AllIcons.Actions.GC, SwingConstants.CENTER)

            init {
                panel.isOpaque = true
                textComponent.isOpaque = false
                removeIconLabel.isOpaque = false
                removeIconLabel.preferredSize = Dimension(JBUI.scale(REMOVE_BUTTON_WIDTH_PX), JBUI.scale(20))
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

                val bg = if (isSelected) list.selectionBackground else list.background
                val fg = if (isSelected) list.selectionForeground else list.foreground
                panel.background = bg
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
                    textComponent.append("  ${value.secondaryText}", secondaryAttrs)
                }

                SpeedSearchUtil.applySpeedSearchHighlighting(list, textComponent, true, isSelected)

                removeIconLabel.isVisible = value.item != null

                val needsTopSeparator = needsSeparatorAbove(index, value)
                val padding = JBUI.Borders.empty(4, 8)
                panel.border = if (needsTopSeparator) {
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
            if (app == null || app.isDispatchThread) {
                action()
            } else {
                app.invokeLater(action)
            }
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
                buildPopupEntries(items, stackService.totalEstimatedTokens()).forEach { model.addElement(it) }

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
                    val performRemoval: () -> Unit = {
                        val popup = popupRef
                        if (project.isDisposed || popup == null || popup.isDisposed) {
                            popup?.cancel()
                        } else {
                            val savedViewPos = Point(scrollPane.viewport.viewPosition)
                            val result = applyInPlaceRemoval(model, stackService, item.id)
                            if (result.removed) {
                                if (result.remainingCount == 0) {
                                    popup.cancel()
                                } else {
                                    popup.setCaption(result.updatedTitle)
                                    if (result.nextSelectedIndex in 0 until model.size()) {
                                        list.selectedIndex = result.nextSelectedIndex
                                    }

                                    val viewSize = list.preferredSize
                                    val extent = scrollPane.viewport.extentSize
                                    val maxY = (viewSize.height - extent.height).coerceAtLeast(0)
                                    scrollPane.viewport.viewPosition = Point(savedViewPos.x, savedViewPos.y.coerceIn(0, maxY))
                                    list.revalidate()
                                    list.repaint()
                                }
                            }
                        }
                    }
                    runOnEdt(performRemoval)
                }

                list.addKeyListener(object : KeyAdapter() {
                    override fun keyPressed(e: KeyEvent) {
                        when (e.keyCode) {
                            KeyEvent.VK_ENTER -> {
                                val selected = list.selectedValue ?: return
                                e.consume()
                                activateEntry(selected)
                            }
                            KeyEvent.VK_DELETE -> {
                                val selected = list.selectedValue ?: return
                                if (selected.item != null) {
                                    e.consume()
                                    removeEntryInPlace(selected)
                                }
                            }
                            KeyEvent.VK_BACK_SPACE -> {
                                val speedSearchActive = SpeedSearchSupply.getSupply(list)?.isPopupActive == true
                                if (!e.isConsumed && !speedSearchActive) {
                                    val selected = list.selectedValue ?: return
                                    if (selected.item != null) {
                                        e.consume()
                                        removeEntryInPlace(selected)
                                    }
                                }
                            }
                        }
                    }
                })

                val removeHitWidth = JBUI.scale(REMOVE_BUTTON_WIDTH_PX)
                list.addMouseListener(object : MouseAdapter() {
                    override fun mouseClicked(e: MouseEvent) {
                        if (!SwingUtilities.isLeftMouseButton(e)) return
                        val idx = list.locationToIndex(e.point)
                        if (idx !in 0 until model.size()) return
                        val cellBounds = list.getCellBounds(idx, idx) ?: return
                        if (!cellBounds.contains(e.point)) return
                        val entry = model.getElementAt(idx)
                        if (entry.item != null && isPointInRemoveButton(cellBounds, e.x, removeHitWidth)) {
                            e.consume()
                            removeEntryInPlace(entry)
                        } else {
                            e.consume()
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
