package com.l12.quicknote

import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.performClick
import com.l12.quicknote.core.CellPosition
import com.l12.quicknote.core.Range
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner

/** Writing in a note the way a keyboard and a finger do. */
@RunWith(RobolectricTestRunner::class)
class EditorTest {
  @get:Rule val rule = AppRule()
  private val app get() = rule.app
  private val text get() = rule.editor.markdown.text

  private fun fresh(title: String = "Test"): Unit {
    rule.onMain { app.path = listOf(Route.Note(app.store!!.create("", title).id, null)) }
    rule.settle()
    rule.onMain { rule.editor.focusBody() }
    rule.settle(100)
  }

  private fun tap(tag: String) {
    rule.compose.onNodeWithTag(tag).performClick()
    rule.settle(300)
  }

  @Test
  fun listsGoOn() {
    fresh()
    rule.type("- one\ntwo\n\n1. first\nsecond")
    assertEquals("- one\n- two\n1. first\n2. second", text)
    // An empty item ends its list.
    rule.type("\n\nplain")
    assertEquals("- one\n- two\n1. first\n2. second\nplain", text)
  }

  @Test
  fun writingIsSaved() {
    fresh("Saved")
    rule.type("Hello **there**")
    rule.settle(3000)
    rule.onMain { app.flushEditors() }
    assertEquals("Hello **there**", app.notes.first { it.title == "Saved" }.content)
    assertEquals(text, rule.editor.body.text.toString())
  }

  @Test
  fun undoAndRedo() {
    fresh()
    rule.type("one two")
    rule.onMain { rule.editor.undo() }
    assertTrue(text.length < 7)
    rule.onMain { rule.editor.redo() }
    assertEquals("one two", text)
    rule.onMain { repeat(5) { rule.editor.undo() } }
    assertEquals("", text)
  }

  @Test
  fun formatBar() {
    fresh()
    rule.type("word")
    rule.onMain { rule.editor.body.setSelection(0, 4) }
    rule.settle(200)
    tap("format-BOLD")
    assertEquals("**word**", text)
    tap("format-BOLD")
    assertEquals("word", text)
    tap("format-CHECKLIST")
    assertEquals("- [ ] word", text)
    tap("format-CHECKLIST")
    tap("format-BULLETS")
    assertEquals("- word", text)
    tap("done")
    assertTrue(!rule.editor.state.isBusy)
  }

  @Test
  fun taskIsTapped() {
    val editor = rule.open("Weekend in the hills")
    val line = editor.markdown.lines.indexOfFirst { it.range.let { range -> "Map, on paper" in text.substring(range.from, range.to) } }
    rule.onMain { editor.toggleTask(line) }
    assertTrue("- [x] Map, on paper" in text)
  }

  @Test
  fun tableCell() {
    val editor = rule.open("Budget")
    rule.onMain { editor.hosts.firstNotNullOf { it.table }.begin(CellPosition(1, 1)) }
    rule.settle(300)
    val table = editor.state.table!!
    rule.onMain {
      table.changed(androidx.compose.ui.text.input.TextFieldValue("1000", androidx.compose.ui.text.TextRange(4)))
      table.end()
    }
    rule.settle(300)
    assertTrue(text, Regex("""\| Rent +\| +1000 \| +900 \| +=B2-C2 \|""") in text)
  }

  @Test
  fun noteLinks() {
    fresh()
    rule.type("See [[budg")
    rule.compose.onNodeWithTag("chip-Budget").assertIsDisplayed()
    tap("chip-Budget")
    assertEquals("See [[Budget]]", text)
  }

  @Test
  fun blockMenu() {
    fresh()
    rule.type(":pie")
    tap("chip-Pie chart")
    tap("block-done")
    assertTrue(text, text.startsWith("```qn-pie\nFirst: 50"))
  }

  @Test
  fun findInNote() {
    val editor = rule.open("Weekend in the hills")
    rule.onMain { editor.find("on") }
    assertTrue(editor.state.find!!.matches.isNotEmpty())
    rule.onMain { editor.endFind() }
  }
}
