package com.symudo.blockclip

import com.intellij.openapi.actionSystem.ActionGroup
import com.intellij.openapi.actionSystem.ActionManager
import com.intellij.openapi.actionSystem.ActionPlaces
import com.intellij.openapi.actionSystem.ActionPopupMenu
import com.intellij.openapi.actionSystem.ActionToolbar
import com.intellij.openapi.actionSystem.ActionUpdateThread
import com.intellij.openapi.actionSystem.AnAction
import com.intellij.openapi.actionSystem.AnActionEvent
import com.intellij.openapi.actionSystem.CommonDataKeys
import com.intellij.openapi.actionSystem.DataContext
import com.intellij.openapi.actionSystem.KeyboardShortcut
import com.intellij.openapi.actionSystem.Presentation
import com.intellij.openapi.actionSystem.TimerListener
import com.intellij.openapi.actionSystem.ex.AnActionListener
import com.intellij.openapi.extensions.PluginId
import com.intellij.openapi.project.Project
import com.intellij.openapi.util.ActionCallback
import com.intellij.openapi.vfs.VirtualFile
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import java.awt.Component
import java.awt.Rectangle
import java.awt.event.InputEvent
import java.io.InputStream
import java.io.OutputStream
import java.lang.reflect.Proxy
import javax.swing.DefaultListModel

class ClipStackActionsTest {

    private class StubActionManager : ActionManager() {
        override fun createActionPopupMenu(place: String, group: ActionGroup): ActionPopupMenu =
            throw UnsupportedOperationException()
        override fun createActionToolbar(place: String, group: ActionGroup, horizontal: Boolean): ActionToolbar =
            throw UnsupportedOperationException()
        override fun getAction(actionId: String): AnAction? = null
        override fun getId(action: AnAction): String? = null
        override fun registerAction(actionId: String, action: AnAction) {}
        override fun registerAction(actionId: String, action: AnAction, pluginId: PluginId?) {}
        override fun unregisterAction(actionId: String) {}
        override fun replaceAction(actionId: String, newAction: AnAction) {}
        override fun getActionIds(idPrefix: String): Array<String> = emptyArray()
        override fun getActionIdList(idPrefix: String): MutableList<String> = mutableListOf()
        override fun isGroup(actionId: String): Boolean = false
        override fun getActionOrStub(id: String): AnAction? = null
        override fun addTimerListener(listener: TimerListener) {}
        override fun removeTimerListener(listener: TimerListener) {}
        override fun tryToExecute(
            action: AnAction,
            inputEvent: InputEvent?,
            contextComponent: Component?,
            place: String?,
            now: Boolean
        ): ActionCallback = ActionCallback.DONE
        override fun addAnActionListener(listener: AnActionListener) {}
        override fun getKeyboardShortcut(actionId: String): KeyboardShortcut? = null
    }

    private val stubActionManager = StubActionManager()

    private class StubVirtualFile(private val fileName: String) : VirtualFile() {
        override fun getName(): String = fileName
        override fun getFileSystem() = throw UnsupportedOperationException()
        override fun getPath(): String = "/project/$fileName"
        override fun isWritable(): Boolean = false
        override fun isDirectory(): Boolean = false
        override fun isValid(): Boolean = true
        override fun getParent(): VirtualFile? = null
        override fun getChildren(): Array<VirtualFile> = emptyArray()
        override fun getOutputStream(requestor: Any?, newModificationStamp: Long, newTimeStamp: Long): OutputStream =
            throw UnsupportedOperationException()
        override fun contentsToByteArray(): ByteArray = ByteArray(0)
        override fun getTimeStamp(): Long = 0
        override fun getLength(): Long = 0
        override fun refresh(asynchronous: Boolean, recursive: Boolean, postRunnable: Runnable?) {}
        override fun getInputStream(): InputStream = throw UnsupportedOperationException()
    }

    private fun createStubProject(disposed: Boolean = false, initialItemCount: Int = 0): Project {
        lateinit var proxy: Project
        var stackService: ClipStackService? = null

        proxy = Proxy.newProxyInstance(
            Project::class.java.classLoader,
            arrayOf(Project::class.java)
        ) { _, method, args ->
            when (method.name) {
                "isDisposed" -> disposed
                "getService" -> {
                    if (disposed) {
                        throw AssertionError("getService should not be called on a disposed project")
                    }
                    val serviceClass = args?.firstOrNull() as? Class<*>
                    if (serviceClass == ClipStackService::class.java) {
                        stackService ?: ClipStackService(proxy).also { service ->
                            repeat(initialItemCount) { idx ->
                                val file = StubVirtualFile("File$idx.kt")
                                service.addItem(
                                    ClipItem(
                                        file = file,
                                        relativePath = "src/File$idx.kt",
                                        language = "kotlin",
                                        isSnippet = false
                                    )
                                )
                            }
                            stackService = service
                        }
                    } else {
                        null
                    }
                }
                "hashCode" -> System.identityHashCode(proxy)
                "equals" -> args?.firstOrNull() === proxy
                "toString" -> "StubProject(disposed=$disposed, count=$initialItemCount)"
                else -> null
            }
        } as Project

        return proxy
    }

    private fun createEvent(
        place: String,
        project: Project?,
        files: Array<VirtualFile>? = null
    ): AnActionEvent {
        val dataContext = DataContext { dataId ->
            when (dataId) {
                CommonDataKeys.PROJECT.name -> project
                CommonDataKeys.VIRTUAL_FILE_ARRAY.name -> files
                CommonDataKeys.VIRTUAL_FILE.name -> files?.firstOrNull()
                else -> null
            }
        }
        return AnActionEvent(null, dataContext, place, Presentation(), stubActionManager, 0)
    }

    @Test
    fun testAllFiveStackActionsUseBackgroundUpdateThread() {
        assertEquals(ActionUpdateThread.BGT, CopyStackAction().actionUpdateThread)
        assertEquals(ActionUpdateThread.BGT, RemoveFromStackAction().actionUpdateThread)
        assertEquals(ActionUpdateThread.BGT, ManageStackAction().actionUpdateThread)
        assertEquals(ActionUpdateThread.BGT, PopStackAction().actionUpdateThread)
        assertEquals(ActionUpdateThread.BGT, ClearStackAction().actionUpdateThread)
    }

    @Test
    fun testGetStackCountGuardsNullAndDisposedProjects() {
        assertEquals(0, ActionHelpers.getStackCount(null))
        assertEquals(0, ActionHelpers.getStackCount(createStubProject(disposed = true, initialItemCount = 2)))
        assertEquals(0, ActionHelpers.getStackCount(createStubProject(disposed = false, initialItemCount = 0)))
        assertEquals(2, ActionHelpers.getStackCount(createStubProject(disposed = false, initialItemCount = 2)))
    }

    @Test
    fun testCopyStackVisibilityForPopupVsShortcut() {
        val popupPlaces = listOf(
            ActionPlaces.PROJECT_VIEW_POPUP,
            ActionPlaces.EDITOR_TAB_POPUP,
            ActionPlaces.EDITOR_POPUP
        )
        val nonPopupPlaces = listOf(
            ActionPlaces.KEYBOARD_SHORTCUT,
            ActionPlaces.ACTION_SEARCH,
            ActionPlaces.MAIN_MENU
        )

        for (place in popupPlaces) {
            assertFalse(CopyStackAction.shouldEnableAndShow(0, place))
            assertTrue(CopyStackAction.shouldEnableAndShow(1, place))
        }

        for (place in nonPopupPlaces) {
            assertTrue(CopyStackAction.shouldEnableAndShow(0, place))
            assertTrue(CopyStackAction.shouldEnableAndShow(1, place))
        }

        val action = CopyStackAction()
        val emptyProject = createStubProject(initialItemCount = 0)
        val nonEmptyProject = createStubProject(initialItemCount = 2)

        for (place in popupPlaces) {
            val emptyPopupEvent = createEvent(place, emptyProject)
            action.update(emptyPopupEvent)
            assertFalse(emptyPopupEvent.presentation.isVisible)
            assertFalse(emptyPopupEvent.presentation.isEnabled)

            val nonEmptyPopupEvent = createEvent(place, nonEmptyProject)
            action.update(nonEmptyPopupEvent)
            assertTrue(nonEmptyPopupEvent.presentation.isVisible)
            assertTrue(nonEmptyPopupEvent.presentation.isEnabled)
        }

        val emptyShortcutEvent = createEvent(ActionPlaces.KEYBOARD_SHORTCUT, emptyProject)
        action.update(emptyShortcutEvent)
        assertTrue(emptyShortcutEvent.presentation.isVisible)
        assertTrue(emptyShortcutEvent.presentation.isEnabled)
    }

    @Test
    fun testRemoveFromStackRequiresBothTargetsAndNonEmptyStack() {
        assertFalse(RemoveFromStackAction.shouldEnableAndShow(hasTargets = false, stackCount = 0))
        assertFalse(RemoveFromStackAction.shouldEnableAndShow(hasTargets = true, stackCount = 0))
        assertFalse(RemoveFromStackAction.shouldEnableAndShow(hasTargets = false, stackCount = 2))
        assertTrue(RemoveFromStackAction.shouldEnableAndShow(hasTargets = true, stackCount = 2))

        val action = RemoveFromStackAction()
        val sampleFile = arrayOf<VirtualFile>(StubVirtualFile("App.kt"))
        val emptyProject = createStubProject(initialItemCount = 0)
        val nonEmptyProject = createStubProject(initialItemCount = 1)

        val emptyStackWithTarget = createEvent(ActionPlaces.PROJECT_VIEW_POPUP, emptyProject, sampleFile)
        action.update(emptyStackWithTarget)
        assertFalse(emptyStackWithTarget.presentation.isVisible)
        assertFalse(emptyStackWithTarget.presentation.isEnabled)

        val nonEmptyStackWithoutTarget = createEvent(ActionPlaces.PROJECT_VIEW_POPUP, nonEmptyProject, null)
        action.update(nonEmptyStackWithoutTarget)
        assertFalse(nonEmptyStackWithoutTarget.presentation.isVisible)
        assertFalse(nonEmptyStackWithoutTarget.presentation.isEnabled)

        val nonEmptyStackWithTarget = createEvent(ActionPlaces.PROJECT_VIEW_POPUP, nonEmptyProject, sampleFile)
        action.update(nonEmptyStackWithTarget)
        assertTrue(nonEmptyStackWithTarget.presentation.isVisible)
        assertTrue(nonEmptyStackWithTarget.presentation.isEnabled)
    }

    @Test
    fun testManagePopAndClearActionsHideWhenStackIsEmpty() {
        val actions = listOf(
            ManageStackAction(),
            PopStackAction(),
            ClearStackAction()
        )
        val emptyProject = createStubProject(initialItemCount = 0)
        val disposedProject = createStubProject(disposed = true, initialItemCount = 2)
        val nonEmptyProject = createStubProject(initialItemCount = 2)

        for (action in actions) {
            val emptyEvent = createEvent(ActionPlaces.PROJECT_VIEW_POPUP, emptyProject)
            action.update(emptyEvent)
            assertFalse(emptyEvent.presentation.isVisible)
            assertFalse(emptyEvent.presentation.isEnabled)

            val disposedEvent = createEvent(ActionPlaces.PROJECT_VIEW_POPUP, disposedProject)
            action.update(disposedEvent)
            assertFalse(disposedEvent.presentation.isVisible)
            assertFalse(disposedEvent.presentation.isEnabled)

            val nonEmptyEvent = createEvent(ActionPlaces.PROJECT_VIEW_POPUP, nonEmptyProject)
            action.update(nonEmptyEvent)
            assertTrue(nonEmptyEvent.presentation.isVisible)
            assertTrue(nonEmptyEvent.presentation.isEnabled)
        }
    }

    @Test
    fun testBuildPopupEntriesIncludesCopyAllCountAndTokenBudget() {
        val items = listOf(
            ClipItem(
                file = StubVirtualFile("App.kt"),
                relativePath = "src/App.kt",
                language = "kotlin",
                isSnippet = false,
                previewText = "class App",
                estimatedTokens = 400
            ),
            ClipItem(
                file = StubVirtualFile("Util.kt"),
                relativePath = "src/Util.kt",
                language = "kotlin",
                isSnippet = true,
                lineRange = "lines 10-20",
                previewText = "fun helper()",
                estimatedTokens = 800
            )
        )

        val entries = ManageStackAction.buildPopupEntries(items, totalEstimatedTokens = 1200)
        assertEquals(4, entries.size)
        assertEquals("copy", entries[0].actionId)
        assertEquals(
            BlockClipBundle.message("action.CopyStack.summary", 2, MarkdownFormatter.formatTokenCount(1200)),
            entries[0].secondaryText
        )
        assertTrue(entries[0].title.contains("2"))
        assertTrue(entries[0].title.contains("~1.2k tokens"))
        assertEquals("1. src/App.kt (${BlockClipBundle.message("label.whole.file")})", entries[1].primaryText)
        assertEquals("2. src/Util.kt (lines 10-20)", entries[2].primaryText)
        assertEquals("clear", entries[3].actionId)
    }

    @Test
    fun testInPlaceRemovalRebuildsModelRestoresFocusAndClosesWhenEmpty() {
        val project = createStubProject(initialItemCount = 0)
        val stackService = ClipStackService.getInstance(project)
        val item1 = ClipItem(
            file = StubVirtualFile("One.kt"),
            relativePath = "src/One.kt",
            language = "kotlin",
            isSnippet = false,
            estimatedTokens = 300
        )
        val item2 = ClipItem(
            file = StubVirtualFile("Two.kt"),
            relativePath = "src/Two.kt",
            language = "kotlin",
            isSnippet = false,
            estimatedTokens = 500
        )
        val item3 = ClipItem(
            file = StubVirtualFile("Three.kt"),
            relativePath = "src/Three.kt",
            language = "kotlin",
            isSnippet = false,
            estimatedTokens = 700
        )
        stackService.addItems(listOf(item1, item2, item3))

        val model = DefaultListModel<ManageStackAction.Companion.PopupEntry>()
        ManageStackAction.buildPopupEntries(stackService.getItems(), stackService.totalEstimatedTokens())
            .forEach { model.addElement(it) }

        // Remove middle item (index 2 -> Two.kt); Three.kt shifts into index 2 and stays focused
        val firstResult = ManageStackAction.applyInPlaceRemoval(model, stackService, item2.id)
        assertTrue(firstResult.removed)
        assertEquals(2, firstResult.remainingCount)
        assertEquals(2, firstResult.nextSelectedIndex)
        assertEquals(ManageStackAction.formatPopupTitle(2, 1000), firstResult.updatedTitle)
        assertEquals(4, model.size())
        assertEquals(
            BlockClipBundle.message("action.CopyStack.summary", 2, MarkdownFormatter.formatTokenCount(1000)),
            model.getElementAt(0).secondaryText
        )
        assertEquals("1. src/One.kt (${BlockClipBundle.message("label.whole.file")})", model.getElementAt(1).primaryText)
        assertEquals("2. src/Three.kt (${BlockClipBundle.message("label.whole.file")})", model.getElementAt(2).primaryText)
        assertEquals("clear", model.getElementAt(3).actionId)

        // Remove last clip item (index 2 -> Three.kt); focus moves to previous item (index 1 -> One.kt)
        val secondResult = ManageStackAction.applyInPlaceRemoval(model, stackService, item3.id)
        assertTrue(secondResult.removed)
        assertEquals(1, secondResult.remainingCount)
        assertEquals(1, secondResult.nextSelectedIndex)
        assertEquals(ManageStackAction.formatPopupTitle(1, 300), secondResult.updatedTitle)
        assertEquals(3, model.size())
        assertEquals(
            BlockClipBundle.message("action.CopyStack.summary", 1, MarkdownFormatter.formatTokenCount(300)),
            model.getElementAt(0).secondaryText
        )

        // Remove final remaining item -> model clears and signals popup closure
        val finalResult = ManageStackAction.applyInPlaceRemoval(model, stackService, item1.id)
        assertTrue(finalResult.removed)
        assertEquals(0, finalResult.remainingCount)
        assertEquals(-1, finalResult.nextSelectedIndex)
        assertEquals(0, model.size())
        assertEquals(0, stackService.count())
    }

    @Test
    fun testInlineRemoveHitTestAndSpeedSearchEnabledOnManageList() {
        val bounds = Rectangle(0, 20, 400, 24)
        assertFalse(ManageStackAction.isPointInRemoveButton(bounds, 100, 28))
        assertFalse(ManageStackAction.isPointInRemoveButton(bounds, 371, 28))
        assertTrue(ManageStackAction.isPointInRemoveButton(bounds, 372, 28))
        assertTrue(ManageStackAction.isPointInRemoveButton(bounds, 399, 28))

        val model = DefaultListModel<ManageStackAction.Companion.PopupEntry>()
        val items = listOf(
            ClipItem(
                file = StubVirtualFile("Alpha.kt"),
                relativePath = "src/Alpha.kt",
                language = "kotlin",
                isSnippet = false,
                estimatedTokens = 200
            )
        )
        ManageStackAction.buildPopupEntries(items, 200).forEach { model.addElement(it) }

        var installedOnList = false
        var converter: ((ManageStackAction.Companion.PopupEntry) -> String)? = null
        val list = ManageStackAction.createManageList(model) { target, fn ->
            installedOnList = target.model === model
            converter = fn
        }
        assertTrue(installedOnList, "Speed search must be installed on the Clip Stack list")
        assertTrue(converter != null, "Speed search converter must be provided")
        val searchText = converter!!.invoke(model.getElementAt(1))
        assertTrue(searchText.contains("src/Alpha.kt"))
        assertTrue(searchText.contains("~200 tokens"))
        assertEquals(3, list.model.size)
    }

    @Test
    fun testInPlaceRemovalReconcilesExternalStackAdditionsAndRemovals() {
        val project = createStubProject(initialItemCount = 0)
        val stackService = ClipStackService.getInstance(project)
        val item1 = ClipItem(file = StubVirtualFile("One.kt"), relativePath = "src/One.kt", language = "kotlin", isSnippet = false, estimatedTokens = 100)
        val item2 = ClipItem(file = StubVirtualFile("Two.kt"), relativePath = "src/Two.kt", language = "kotlin", isSnippet = false, estimatedTokens = 200)
        val item3 = ClipItem(file = StubVirtualFile("Three.kt"), relativePath = "src/Three.kt", language = "kotlin", isSnippet = false, estimatedTokens = 300)
        stackService.addItems(listOf(item1, item2, item3))

        val model = DefaultListModel<ManageStackAction.Companion.PopupEntry>()
        ManageStackAction.buildPopupEntries(stackService.getItems(), stackService.totalEstimatedTokens())
            .forEach(model::addElement)

        // External shortcut adds two items while popup is open; removing item2 reconciles all rows
        val item4 = ClipItem(file = StubVirtualFile("Four.kt"), relativePath = "src/Four.kt", language = "kotlin", isSnippet = false, estimatedTokens = 400)
        val item5 = ClipItem(file = StubVirtualFile("Five.kt"), relativePath = "src/Five.kt", language = "kotlin", isSnippet = false, estimatedTokens = 500)
        stackService.addItems(listOf(item4, item5))

        val afterExternalAdd = ManageStackAction.applyInPlaceRemoval(model, stackService, item2.id)
        assertTrue(afterExternalAdd.removed)
        assertTrue(afterExternalAdd.modelChanged)
        assertEquals(4, afterExternalAdd.remainingCount)
        assertEquals(6, model.size())
        assertEquals("copy", model.getElementAt(0).actionId)
        assertEquals(listOf(item1.id, item3.id, item4.id, item5.id), (1..4).map { model.getElementAt(it).item?.id })
        assertEquals("clear", model.getElementAt(5).actionId)

        // External shortcut removes item3 and item4 while popup is open; deleting item5 leaves no ghost rows
        stackService.removeById(item3.id)
        stackService.removeById(item4.id)
        val afterExternalDelete = ManageStackAction.applyInPlaceRemoval(model, stackService, item5.id)
        assertTrue(afterExternalDelete.removed)
        assertTrue(afterExternalDelete.modelChanged)
        assertEquals(1, afterExternalDelete.remainingCount)
        assertEquals(3, model.size())
        assertEquals(item1.id, model.getElementAt(1).item?.id)
        assertEquals("clear", model.getElementAt(2).actionId)

        // External shortcut already cleared stack before user triggers delete on stale row
        stackService.clear()
        val afterExternalClear = ManageStackAction.applyInPlaceRemoval(model, stackService, item1.id)
        assertFalse(afterExternalClear.removed)
        assertTrue(afterExternalClear.modelChanged)
        assertEquals(0, afterExternalClear.remainingCount)
        assertEquals(0, model.size())
    }

    @Test
    fun testDeleteAndBackspaceKeysGuardSpeedSearchPopup() {
        assertTrue(ManageStackAction.shouldHandleDeleteKey(java.awt.event.KeyEvent.VK_DELETE, isConsumed = false, isSpeedSearchPopupActive = false))
        assertTrue(ManageStackAction.shouldHandleDeleteKey(java.awt.event.KeyEvent.VK_BACK_SPACE, isConsumed = false, isSpeedSearchPopupActive = false))
        assertFalse(ManageStackAction.shouldHandleDeleteKey(java.awt.event.KeyEvent.VK_DELETE, isConsumed = false, isSpeedSearchPopupActive = true))
        assertFalse(ManageStackAction.shouldHandleDeleteKey(java.awt.event.KeyEvent.VK_BACK_SPACE, isConsumed = false, isSpeedSearchPopupActive = true))
        assertFalse(ManageStackAction.shouldHandleDeleteKey(java.awt.event.KeyEvent.VK_DELETE, isConsumed = true, isSpeedSearchPopupActive = false))
        assertFalse(ManageStackAction.shouldHandleDeleteKey(java.awt.event.KeyEvent.VK_ENTER, isConsumed = false, isSpeedSearchPopupActive = false))
    }
}
