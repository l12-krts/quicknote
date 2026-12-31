package com.l12.quicknote

import android.view.inputmethod.EditorInfo
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import java.io.File
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner

/** The app as it is right after installing it. */
@RunWith(RobolectricTestRunner::class)
class FirstStartTest {
  @get:Rule val rule = AppRule(isDemo = false)

  @Test
  fun theFirstNote() {
    rule.settle()
    rule.picture("welcome")
    rule.compose.onNodeWithText("Start Writing").performClick()
    rule.until { rule.app.isLoaded }
    rule.settle()
    rule.compose.onNodeWithTag("NEW_NOTE").performClick()
    rule.settle()
    rule.onMain { rule.editor.title.onCreateInputConnection(EditorInfo())!!.commitText("First", 1) }
    rule.onMain { rule.editor.focusBody() }
    rule.type("Hello")
    rule.compose.onNodeWithTag("back").performClick()
    rule.settle()
    rule.picture("first-note")
    // A plain file, in a folder named like the vault.
    fun file() = File(rule.app.context.filesDir, "vaults").walk().firstOrNull { it.name == "First.md" }
    rule.until { file()?.readText()?.contains("Hello") == true }
    assertTrue(rule.app.notes.single().title == "First")
  }
}
