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
import java.awt.event.InputEvent
import java.io.InputStream
import java.io.OutputStream
import java.lang.reflect.Proxy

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
    fun testManageStackReopenDecisionAfterItemRemoval() {
        assertTrue(ManageStackAction.shouldReopenAfterRemoval(remainingCount = 1, isProjectDisposed = false))
        assertTrue(ManageStackAction.shouldReopenAfterRemoval(remainingCount = 3, isProjectDisposed = false))
        assertFalse(ManageStackAction.shouldReopenAfterRemoval(remainingCount = 0, isProjectDisposed = false))
        assertFalse(ManageStackAction.shouldReopenAfterRemoval(remainingCount = 2, isProjectDisposed = true))
        assertFalse(ManageStackAction.shouldReopenAfterRemoval(remainingCount = 0, isProjectDisposed = true))

        // Deleting 1 of 2 items notifies and schedules reopen
        val project = createStubProject(initialItemCount = 2)
        val stackService = ClipStackService.getInstance(project)
        val firstItemId = stackService.getItems().first().id
        var notifyCount = 0
        var reopenCount = 0
        val scheduled = mutableListOf<Runnable>()

        ManageStackAction.removeItemAndMaybeReopen(
            stackService = stackService,
            itemId = firstItemId,
            isProjectDisposed = { false },
            notifyRemoved = { notifyCount++ },
            scheduleReopen = { scheduled.add(it) },
            reopenPopup = { reopenCount++ }
        )

        assertEquals(1, stackService.count())
        assertEquals(1, notifyCount)
        assertEquals(1, scheduled.size)
        assertEquals(0, reopenCount)
        scheduled.removeAt(0).run()
        assertEquals(1, reopenCount)

        // Deleting the last remaining item notifies and does not schedule reopen
        val lastItemId = stackService.getItems().single().id
        ManageStackAction.removeItemAndMaybeReopen(
            stackService = stackService,
            itemId = lastItemId,
            isProjectDisposed = { false },
            notifyRemoved = { notifyCount++ },
            scheduleReopen = { scheduled.add(it) },
            reopenPopup = { reopenCount++ }
        )

        assertEquals(0, stackService.count())
        assertEquals(2, notifyCount)
        assertTrue(scheduled.isEmpty())
        assertEquals(1, reopenCount)

        // If project is disposed before invokeLater executes, reopenPopup is skipped
        val project2 = createStubProject(initialItemCount = 2)
        val stackService2 = ClipStackService.getInstance(project2)
        var disposed = false
        var reopenCount2 = 0
        val scheduled2 = mutableListOf<Runnable>()

        ManageStackAction.removeItemAndMaybeReopen(
            stackService = stackService2,
            itemId = stackService2.getItems().first().id,
            isProjectDisposed = { disposed },
            notifyRemoved = {},
            scheduleReopen = { scheduled2.add(it) },
            reopenPopup = { reopenCount2++ }
        )

        assertEquals(1, scheduled2.size)
        disposed = true
        scheduled2.removeAt(0).run()
        assertEquals(0, reopenCount2)
    }
}
