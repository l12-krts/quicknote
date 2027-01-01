package com.l12.quicknote

import androidx.activity.ComponentActivity
import androidx.compose.ui.test.SemanticsNodeInteraction
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertIsNotDisplayed
import androidx.compose.ui.test.assertTextContains
import androidx.compose.ui.test.hasSetTextAction
import androidx.compose.ui.test.isDisplayed
import androidx.compose.ui.test.longClick
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performTextInput
import androidx.compose.ui.test.performTouchInput
import androidx.compose.ui.test.swipeLeft
import androidx.compose.ui.test.swipeRight
import androidx.compose.ui.unit.dp
import com.l12.quicknote.core.Preferences
import com.l12.quicknote.settings.SettingsPage
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner

/** Going around in the app by touch. */
@RunWith(RobolectricTestRunner::class)
class NavigationTest {
  @get:Rule val rule = AppRule()
  private val app get() = rule.app

  private fun tag(tag: String): SemanticsNodeInteraction = rule.compose.onNodeWithTag(tag)
  private fun text(text: String): SemanticsNodeInteraction = rule.compose.onNodeWithText(text)

  private fun SemanticsNodeInteraction.tap() {
    performClick()
    rule.settle()
  }

  private fun titles() = app.notes.map { it.title }

  @Test
  fun aNoteOpensAndCloses() {
    tag("note-Weekend in the hills").tap()
    assertEquals("Weekend in the hills", rule.editor.state.title)
    tag("settings").assertIsNotDisplayed()
    tag("back").tap()
    tag("settings").assertIsDisplayed()
    tag("note-Weekend in the hills").tap()
    rule.scenario.onActivity { (it as ComponentActivity).onBackPressedDispatcher.onBackPressed() }
    rule.settle()
    assertTrue(app.path.isEmpty())
    tag("settings").assertIsDisplayed()
  }

  /** Taps that come faster than the screens move open one note, and leave none half open. */
  @Test
  fun fastTaps() {
    rule.compose.mainClock.autoAdvance = false
    fun touch(x: Float, y: Float) = rule.scenario.onActivity { activity ->
      val view = activity.window.decorView
      val now = android.os.SystemClock.uptimeMillis()
      for (action in listOf(android.view.MotionEvent.ACTION_DOWN, android.view.MotionEvent.ACTION_UP)) {
        val event = android.view.MotionEvent.obtain(now, now, action, x, y, 0)
        view.dispatchTouchEvent(event)
        event.recycle()
      }
    }
    val button = tag("NEW_NOTE").fetchSemanticsNode().boundsInRoot.center
    for (gap in listOf(32L, 64L, 96L, 160L)) {
      repeat(2) {
        touch(button.x, button.y)
        rule.frames(gap)
      }
      assertTrue("After $gap ms: ${app.path}", app.path.count { it is Route.Note } <= 1)
      rule.frames(2000)
      rule.scenario.onActivity { app.path = emptyList() }
      rule.frames(gap)
      touch(button.x, button.y)
      rule.frames(2000)
      rule.scenario.onActivity { app.path = emptyList() }
      rule.frames(2000)
      tag("settings").assertIsDisplayed()
      tag("back").assertDoesNotExist()
    }
    rule.compose.mainClock.autoAdvance = true
  }

  @Test
  fun aNewNote() {
    tag("NEW_NOTE").tap()
    assertTrue("The title waits for its text", rule.editor.state.isEditingTitle)
    rule.onMain { rule.editor.title.onCreateInputConnection(android.view.inputmethod.EditorInfo())!!.commitText("Shopping", 1) }
    rule.onMain { rule.editor.focusBody() }
    rule.type("- [ ] Milk\nBread")
    rule.picture("new-note")
    tag("done").tap()
    tag("back").tap()
    rule.until { "Shopping" in titles() }
    assertEquals("- [ ] Milk\n- [ ] Bread", app.notes.first { it.title == "Shopping" }.content)
    tag("home-status").assertTextContains("11 Notes")
    // One left empty is no note.
    tag("NEW_NOTE").tap()
    tag("back").tap()
    assertEquals(11, app.notes.size)
  }

  @Test
  fun menusAndSwipes() {
    tag("note-Hut dinner").performTouchInput { longClick() }
    rule.settle()
    rule.picture("menu-row")
    text("Duplicate").tap()
    rule.until { titles().count { it.startsWith("Hut dinner") } == 2 }

    tag("note-Budget").performTouchInput { swipeRight(durationMillis = 100) }
    rule.settle()
    rule.until { app.notes.first { it.title == "Budget" }.isPinned }

    tag("note-Everything at once").performTouchInput { swipeLeft(startX = right - 10, endX = right - 260, durationMillis = 400) }
    rule.settle()
    rule.picture("swipe")
    tag("note-Weekend in the hills").tap()
    if (app.path.isEmpty()) tag("note-Weekend in the hills").tap()
    tag("note-menu").tap()
    rule.picture("menu-note")
    text("Delete").tap()
    rule.until { "Weekend in the hills" !in titles() }
    assertTrue(app.path.isEmpty())
    rule.picture("toast")
    text("Undo").tap()
    rule.until { "Weekend in the hills" in titles() }
  }

  @Test
  fun vaultsSearchAndFolders() {
    tag("vault-menu").tap()
    rule.picture("vaults")
    text("Work").tap()
    rule.until { app.vaultName == "Work" && app.isLoaded }
    rule.settle()
    rule.picture("vault-empty")
    tag("vault-menu").tap()
    text("Notes").tap()
    rule.until { app.vaultName == "Notes" && app.notes.size == 10 }

    tag("search").tap()
    rule.compose.onNode(hasSetTextAction()).performTextInput("hut")
    rule.settle()
    rule.picture("search")
    tag("note-Hut dinner").assertIsDisplayed()
    assertFalse(tag("note-Guitar").isDisplayed())
    rule.scenario.onActivity { (it as ComponentActivity).onBackPressedDispatcher.onBackPressed() }
    rule.settle()

    tag("folder-Study").tap()
    rule.picture("folder")
    tag("note-Waves").tap()
    assertEquals("Waves", rule.editor.state.title)
  }

  @Test
  fun settingsChangeTheApp() {
    tag("settings").tap()
    tag("settings-THEME").tap()
    tag("theme-hacker").tap()
    assertEquals("hacker", app.preferences.theme)
    rule.picture("settings-hacker")
    tag("settings-done").tap()
    assertEquals(null, app.sheet)
    rule.onMain { app.sheet = AppSheet.Settings(SettingsPage.HOME) }
    rule.settle()
    tag("Add Tasks").tap()
    tag("Remove Pinned").tap()
    assertEquals(listOf(Preferences.HomeSection.FOLDERS, Preferences.HomeSection.NOTES, Preferences.HomeSection.TASKS), app.preferences.home)
    tag("drag-Tasks").performTouchInput {
      down(center)
      repeat(12) { moveBy(androidx.compose.ui.geometry.Offset(0f, -12.dp.toPx())) }
      up()
    }
    rule.settle()
    assertEquals(Preferences.HomeSection.TASKS, app.preferences.home.first())
    rule.onMain { app.sheet = AppSheet.Settings(SettingsPage.TEXT) }
    rule.settle()
    rule.onMain { app.sheet = null }
    rule.settle()
    rule.onMain { app.sheet = AppSheet.Settings(SettingsPage.THEME) }
    rule.settle()
    tag("new-theme").tap()
    rule.picture("theme-editor")
    text("Accent").tap()
    rule.picture("color")
    text("Use It").tap()
    tag("theme-save").tap()
    assertEquals("custom:My theme", app.preferences.theme)
  }

  @Test
  fun aPictureOpens() {
    val note = app.notes.first { it.title == "Weekend in the hills" }
    rule.onMain { app.viewed = app.store!!.file(app.rows.row(note).image!!, note) }
    rule.settle()
    rule.picture("image")
    rule.scenario.onActivity { (it as ComponentActivity).onBackPressedDispatcher.onBackPressed() }
    rule.settle()
    assertEquals(null, app.viewed)
  }

  @Test
  fun aNewFolder() {
    rule.scenario.onActivity { app.prompt = Prompt.NewFolder() }
    rule.frames()
    rule.answerDialog("Travel")
    rule.until { app.store?.folders.orEmpty().any { it == "Travel" } }
    assertEquals(null, app.prompt)
    rule.settle()
    tag("folder-Travel").assertExists()
  }

  @Test
  fun sheetsArePulledAway() {
    tag("settings").tap()
    text("Settings").performTouchInput {
      down(center)
      repeat(15) { moveBy(androidx.compose.ui.geometry.Offset(0f, 45.dp.toPx())) }
      up()
    }
    rule.settle()
    assertEquals(null, app.sheet)
    tag("settings-SYNC").assertDoesNotExist()
  }
}
