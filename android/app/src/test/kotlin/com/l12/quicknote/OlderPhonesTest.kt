package com.l12.quicknote

import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.performClick
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/** The oldest Android there's an app for, and the first with blur but without shaders. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [26, 31])
class OlderPhonesTest {
  @get:Rule val rule = AppRule()

  @Test
  fun readAndWrite() {
    val version = android.os.Build.VERSION.SDK_INT
    rule.settle()
    rule.picture("api$version-home")
    // Not opened by the focus a window hands out.
    rule.compose.onNodeWithTag("NEW_NOTE").assertIsDisplayed()
    rule.compose.onNodeWithTag("note-Everything at once").performClick()
    rule.settle()
    rule.onMain {
      rule.editor.focusBody()
      rule.editor.body.setSelection(0)
    }
    rule.type("Older ")
    rule.settle()
    rule.picture("api$version-note")
    assertEquals("Older ", rule.editor.markdown.text.take(6))
    rule.compose.onNodeWithTag("done").performClick()
    rule.compose.onNodeWithTag("note-menu").performClick()
    rule.settle()
    rule.picture("api$version-menu")
  }
}
