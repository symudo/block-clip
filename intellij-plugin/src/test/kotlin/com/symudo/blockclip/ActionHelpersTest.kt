package com.symudo.blockclip

import com.intellij.openapi.actionSystem.ActionPlaces
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test

class ActionHelpersTest {

    @Test
    fun testNotificationGroupId() {
        assertEquals("BlockClip Notification", ActionHelpers.NOTIFICATION_GROUP_ID)
    }

    @Test
    fun testIsPopupPlaceReturnsTrueForPopupPlaces() {
        assertTrue(ActionHelpers.isPopupPlace(ActionPlaces.PROJECT_VIEW_POPUP))
        assertTrue(ActionHelpers.isPopupPlace(ActionPlaces.EDITOR_TAB_POPUP))
        assertTrue(ActionHelpers.isPopupPlace(ActionPlaces.EDITOR_POPUP))
    }

    @Test
    fun testIsPopupPlaceReturnsFalseForNonPopupPlaces() {
        assertFalse(ActionHelpers.isPopupPlace(ActionPlaces.KEYBOARD_SHORTCUT))
        assertFalse(ActionHelpers.isPopupPlace(ActionPlaces.MAIN_MENU))
        assertFalse(ActionHelpers.isPopupPlace(ActionPlaces.ACTION_SEARCH))
        assertFalse(ActionHelpers.isPopupPlace(ActionPlaces.MAIN_TOOLBAR))
        assertFalse(ActionHelpers.isPopupPlace(ActionPlaces.UNKNOWN))
        assertFalse(ActionHelpers.isPopupPlace(""))
    }
}
