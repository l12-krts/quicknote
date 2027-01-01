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

  /** Where a block's view ends and the next line of text begins, for every block. */
  private fun blocksKeepTheirRoom(editor: com.l12.quicknote.editor.Editor) = rule.onMain {
    editor.markdown.blocks.forEachIndexed { index, block ->
      val item = editor.item(index) ?: return@forEachIndexed
      val next = block.lines.to
      if (next >= editor.markdown.lines.size) return@forEachIndexed
      val top = editor.body.top + editor.lineRect(next).first
      assertTrue("Block $index ends at ${item.bottom}, the text under it begins at $top", item.bottom <= top + 1)
    }
  }

  @Test
  fun blocksKeepTheirRoomWhileWritten() {
    val editor = rule.open("Budget")
    blocksKeepTheirRoom(editor)
    val table = editor.hosts.firstNotNullOf { it.table }
    rule.onMain { table.begin(CellPosition(1, 0)) }
    rule.settle(300)
    // Long enough for more rows of text in the cell.
    val words = "Rent of the flat and everything that goes with it every month of the year"
    rule.onMain { table.changed(androidx.compose.ui.text.input.TextFieldValue(words, androidx.compose.ui.text.TextRange(words.length))) }
    rule.settle(800)
    assertTrue(text, words in text)
    blocksKeepTheirRoom(editor)
    rule.onMain { table.move(rows = 4) }
    rule.settle(800)
    blocksKeepTheirRoom(editor)
    rule.onMain { table.end() }
    rule.settle(500)
    blocksKeepTheirRoom(editor)
  }

  @Test
  fun aSpaceAtTheEndOfACellStays() {
    val editor = rule.open("Budget")
    val table = editor.hosts.firstNotNullOf { it.table }
    fun write(value: String) = rule.onMain { table.changed(androidx.compose.ui.text.input.TextFieldValue(value, androidx.compose.ui.text.TextRange(value.length))) }
    rule.onMain { table.begin(CellPosition(2, 0)) }
    write("Food ")
    rule.settle(800)
    assertEquals("Food ", table.text)
    // Another device changes another cell meanwhile.
    val note = editor.note!!
    rule.onMain { app.store!!.setContent(note.id, note.content.replace("180", "190")) }
    rule.settle(800)
    assertTrue("190" in text)
    assertEquals("Food ", table.text)
    write("Food and drink")
    rule.settle(800)
    assertTrue(text, "| Food and drink |" in text && "190" in text)
    // The table goes away under the open cell.
    rule.onMain { app.store!!.setContent(note.id, "| a |\n| --- |\n| b |\n\nend") }
    rule.settle(800)
    assertEquals("| a |\n| --- |\n| b |\n\nend", text)
    assertEquals(null, editor.state.table)
    assertEquals(text, app.note(note.id)!!.content)
  }

  @Test
  fun whatComesInWhileWritingStays() {
    fresh("Two devices")
    rule.type("one\ntwo")
    val editor = rule.editor
    rule.onMain {
      // Both in one go: the editor hasn't heard of the first when the second comes.
      app.store!!.setContent(editor.noteID, "zero\none\ntwo")
      editor.body.onCreateInputConnection(android.view.inputmethod.EditorInfo())!!.commitText("!", 1)
    }
    rule.settle(1000)
    assertEquals("zero\none\ntwo!", app.note(editor.noteID)!!.content)
    assertEquals("zero\none\ntwo!", text)
    rule.onMain {
      app.store!!.setContent(editor.noteID, "zero\none\ntwo!\nthree")
      app.flushEditors()
    }
    assertEquals("zero\none\ntwo!\nthree", app.note(editor.noteID)!!.content)
  }

  @Test
  fun anotherTitleFromElsewhereStays() {
    val editor = rule.open("Budget")
    rule.onMain { editor.focusTitle() }
    rule.settle(200)
    app.attempt { app.store!!.rename(editor.noteID, "Money") }
    rule.until { app.note(editor.noteID)?.title == "Money" }
    rule.onMain { editor.focusBody() }
    rule.settle(500)
    assertEquals("Money", app.note(editor.noteID)!!.title)
    assertEquals("Money", editor.title.text.toString())
  }

  @Test
  fun aBlockMovedWhileItsSheetIsOpen() {
    fresh()
    rule.type("text\n:pie")
    tap("chip-Pie chart")
    val editor = rule.editor
    rule.onMain { app.store!!.setContent(editor.noteID, "$$\nx\n$$\n\n" + text.replace("text", "more text")) }
    rule.settle(600)
    tap("block-done")
    assertTrue(text, text.startsWith("$$\nx\n$$\n\nmore text\n") && "```qn-pie\nFirst: 50" in text)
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
