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
import com.intellij.openapi.util.ActionCallback
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertNotNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import org.w3c.dom.Document
import org.w3c.dom.Element
import java.awt.Component
import java.awt.event.InputEvent
import javax.xml.parsers.DocumentBuilderFactory

class PluginManifestAndActionContractTest {

    private class NoOpActionManager : ActionManager() {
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
        ): ActionCallback = throw UnsupportedOperationException()
        @Suppress("OVERRIDE_DEPRECATION")
        override fun addAnActionListener(listener: AnActionListener) {}
        override fun getKeyboardShortcut(actionId: String): KeyboardShortcut? = null
    }

    private fun parsePluginXml(): Document {
        val stream = javaClass.classLoader.getResourceAsStream("META-INF/plugin.xml")
        assertNotNull(stream, "META-INF/plugin.xml must be present on the test classpath")
        return stream!!.use { input ->
            DocumentBuilderFactory.newInstance().newDocumentBuilder().parse(input)
        }
    }

    private fun findDeclarationById(doc: Document, tagName: String, id: String): Element {
        val actionsNodes = doc.getElementsByTagName("actions")
        assertTrue(actionsNodes.length > 0, "plugin.xml must declare <actions>")
        val actionsElement = actionsNodes.item(0) as Element
        val nodes = actionsElement.getElementsByTagName(tagName)
        for (i in 0 until nodes.length) {
            val element = nodes.item(i) as Element
            if (element.getAttribute("id") == id) {
                return element
            }
        }
        throw AssertionError("Missing <$tagName id=\"$id\"> in META-INF/plugin.xml")
    }

    private fun findAddToGroup(parent: Element, groupId: String): Element {
        val children = parent.childNodes
        for (i in 0 until children.length) {
            val node = children.item(i)
            if (node is Element && node.tagName == "add-to-group" && node.getAttribute("group-id") == groupId) {
                return node
            }
        }
        throw AssertionError("Missing <add-to-group group-id=\"$groupId\"> under ${parent.getAttribute("id")}")
    }

    @Test
    fun testProjectViewPopupMenuAnchorChainInPluginXml() {
        val doc = parsePluginXml()

        val copyCodeAction = findDeclarationById(doc, "action", "com.symudo.blockclip.CopyCodeAction")
        val copyCodeAnchor = findAddToGroup(copyCodeAction, "ProjectViewPopupMenu")
        assertEquals("after", copyCodeAnchor.getAttribute("anchor"))
        assertEquals("CutCopyPasteGroup", copyCodeAnchor.getAttribute("relative-to-action"))

        val copyFolderAction = findDeclarationById(doc, "action", "com.symudo.blockclip.CopyFolderCodeAction")
        val copyFolderAnchor = findAddToGroup(copyFolderAction, "ProjectViewPopupMenu")
        assertEquals("after", copyFolderAnchor.getAttribute("anchor"))
        assertEquals("com.symudo.blockclip.CopyCodeAction", copyFolderAnchor.getAttribute("relative-to-action"))

        val clipStackGroup = findDeclarationById(doc, "group", "com.symudo.blockclip.ClipStackActionGroup")
        val clipStackAnchor = findAddToGroup(clipStackGroup, "ProjectViewPopupMenu")
        assertEquals("after", clipStackAnchor.getAttribute("anchor"))
        assertEquals("com.symudo.blockclip.CopyFolderCodeAction", clipStackAnchor.getAttribute("relative-to-action"))
    }

    @Test
    fun testGitDiffActionsAndSinglePlatformDependencyInPluginXml() {
        val doc = parsePluginXml()

        val dependsNodes = doc.getElementsByTagName("depends")
        assertEquals(1, dependsNodes.length, "plugin.xml must keep com.intellij.modules.platform as sole dependency")
        assertEquals("com.intellij.modules.platform", dependsNodes.item(0).textContent.trim())

        val gitGroup = findDeclarationById(doc, "group", "com.symudo.blockclip.GitDiffActionGroup")
        findAddToGroup(gitGroup, "ChangesViewPopupMenu")
        findAddToGroup(gitGroup, "ToolsMenu")

        findDeclarationById(doc, "action", "com.symudo.blockclip.CopyGitDiffAction")
        findDeclarationById(doc, "action", "com.symudo.blockclip.CopyStagedGitDiffAction")
        findDeclarationById(doc, "action", "com.symudo.blockclip.CopyUnstagedGitDiffAction")
        findDeclarationById(doc, "action", "com.symudo.blockclip.AddGitDiffToStackAction")
    }

    @Test
    fun testActionsUseBackgroundActionUpdateThread() {
        val actions: List<AnAction> = listOf(
            AddToStackAction(),
            CopyCodeAction(),
            CopyFolderCodeAction(),
            RemoveFromStackAction(),
            ClipStackActionGroup(),
            GitDiffActionGroup(),
            CopyGitDiffAction(),
            CopyStagedGitDiffAction(),
            CopyUnstagedGitDiffAction(),
            AddGitDiffToStackAction()
        )
        for (action in actions) {
            assertEquals(
                ActionUpdateThread.BGT,
                action.actionUpdateThread,
                "${action.javaClass.simpleName} must use ActionUpdateThread.BGT"
            )
        }
    }

    @Test
    fun testGetTargetEntriesReturnsEmptyForPopupPlacesWithoutVirtualFileSelection() {
        val actionManager = NoOpActionManager()
        val dataContext = DataContext { dataId ->
            when (dataId) {
                CommonDataKeys.VIRTUAL_FILE_ARRAY.name,
                CommonDataKeys.VIRTUAL_FILE.name -> null
                CommonDataKeys.EDITOR.name ->
                    throw AssertionError("Popup place must not fall back to active EDITOR when no virtual files are selected")
                else -> null
            }
        }

        val projectViewEvent = AnActionEvent(
            null,
            dataContext,
            ActionPlaces.PROJECT_VIEW_POPUP,
            Presentation(),
            actionManager,
            0
        )
        val editorTabEvent = AnActionEvent(
            null,
            dataContext,
            ActionPlaces.EDITOR_TAB_POPUP,
            Presentation(),
            actionManager,
            0
        )

        assertEquals(emptyList<Any>(), ActionHelpers.getTargetEntries(projectViewEvent))
        assertEquals(emptyList<Any>(), ActionHelpers.getTargetEntries(editorTabEvent))
    }
}
