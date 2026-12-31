package com.l12.quicknote.editor

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.text.TextRange
import androidx.compose.ui.text.input.TextFieldValue
import com.l12.quicknote.R
import com.l12.quicknote.blocks.TableLayout
import com.l12.quicknote.core.CellPosition
import com.l12.quicknote.core.FormulaEditing
import com.l12.quicknote.core.FormulaFunction
import com.l12.quicknote.core.MarkdownTable
import com.l12.quicknote.core.Range
import com.l12.quicknote.core.TableEvaluator
import com.l12.quicknote.shared.MenuItem
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

/** A table in the note, and the cell of it that's open for writing. */
class TableSession(private val editor: Editor, private val host: BlockHost, source: String) {
  var table by mutableStateOf(MarkdownTable.parse(source))
    private set
  var cell by mutableStateOf<CellPosition?>(null)
    private set
  var written by mutableStateOf(TextFieldValue())
    private set
  /** Goes up when the open cell should take the keyboard. */
  var focuses by mutableStateOf(0)
    private set
  /** Where the cells are; the view says. */
  var layout: TableLayout? = null
  var scrolled = 0
  private var committing: Job? = null
  private var isCommitting = false

  val text get() = written.text
  val isFormula get() = TableEvaluator.isFormula(text)
  val completion get() = if (isFormula) FormulaEditing.completion(text, written.selection.end) else null
  val signature get() = if (isFormula) FormulaEditing.signature(text, written.selection.end) else null

  fun show(source: String) {
    if (isCommitting) return
    val new = MarkdownTable.parse(source)
    if (new == table) return
    // Changed by a sync or taken back while a cell is open.
    val open = cell
    if (open != null && open !in new) {
      // Its row or column is gone: there's nothing to write back.
      committing?.cancel()
      committing = null
      cell = null
      if (editor.state.table === this) editor.state.table = null
    }
    // What's typed and not in the note yet stays, and so does the space
    // before the next word.
    val isMine = open != null && open in new && (committing != null || written.text.trim() == new[open])
    table = if (isMine) new.setting(open!!, written.text) else new
    if (open != null && open in new && written.text != table[open]) written = TextFieldValue(table[open], TextRange(table[open].length))
  }

  fun cellAt(x: Float, y: Float): CellPosition? = layout?.cell(Offset(x + scrolled, y))
  fun isOpen(x: Float, y: Float) = cell != null && cellAt(x, y) == cell

  // Editing

  fun begin(at: CellPosition, selectsAll: Boolean = false) {
    if (at !in table) return
    if (cell == null) editor.state.table?.takeIf { it !== this }?.end()
    cell = at
    val text = table[at]
    written = TextFieldValue(text, if (selectsAll) TextRange(0, text.length) else TextRange(text.length))
    editor.state.table = this
    focuses++
  }

  /** A tap on a cell: while writing a formula, it puts the cell's name in. */
  fun tapped(at: CellPosition) {
    if (cell != null && cell != at && isFormula && takesReference) insert(at.name) else begin(at)
  }

  private val takesReference: Boolean
    get() = text.take(written.selection.start).lastOrNull { !it.isWhitespace() }?.let { it in "=(,;:+-*/^&<>" } == true

  fun end() {
    if (cell == null) return
    commit()
    cell = null
    if (editor.state.table === this) editor.state.table = null
  }

  /** Writes the table into the note. */
  fun commit() {
    committing?.cancel()
    committing = null
    val index = editor.index(host) ?: return
    if (isCommitting) return
    isCommitting = true
    editor.replaceBlock(index, table.markdown)
    isCommitting = false
  }

  private fun commitSoon() {
    committing?.cancel()
    committing = editor.app.scope.launch {
      delay(500)
      commit()
    }
  }

  fun changed(new: TextFieldValue) {
    val at = cell ?: return
    val old = written
    if (new.text == old.text) {
      written = new
      return
    }
    val head = old.text.commonPrefixWith(new.text).length
    val tail = minOf(old.text.commonSuffixWith(new.text).length, minOf(old.text.length, new.text.length) - head)
    val typed = new.text.substring(head, new.text.length - tail)
    if (typed == "\n") return move(rows = 1)
    if (typed == "\t") return move(columns = 1)
    val grid = if ('\t' in typed || '\n' in typed) FormulaEditing.pastedGrid(typed) else null
    if (grid != null) return change { it.pasting(grid, at) }
    written = if ('\n' in new.text) new.copy(new.text.replace('\n', ' ')) else new
    table = table.setting(at, written.text)
    commitSoon()
  }

  // The bar's buttons

  fun insert(text: String, replacing: Range? = null, caretBack: Int = 0) {
    val at = cell ?: return
    val from = replacing?.from ?: written.selection.min
    val to = replacing?.to ?: written.selection.max
    written = TextFieldValue(written.text.replaceRange(from, to, text), TextRange(from + text.length - caretBack))
    table = table.setting(at, written.text)
    commitSoon()
  }

  fun startFormula() {
    if (!isFormula) insert("=", Range(0, written.text.length))
  }

  fun choose(function: FormulaFunction) = completion?.let { insert("${function.name}()", it.range, caretBack = 1) }

  fun move(rows: Int = 0, columns: Int = 0) {
    val from = cell ?: return
    var row = from.row + rows
    var column = from.column + columns
    if (column >= table.columnCount) {
      row++
      column = 0
    }
    if (column < 0) {
      row--
      column = table.columnCount - 1
    }
    if (row < 0) return
    if (row >= table.rowCount) change { it.insertingRow(it.rowCount) }
    begin(CellPosition(row, column))
  }

  /** A change to the table's rows or columns. */
  private fun change(moving: CellPosition? = null, change: (MarkdownTable) -> MarkdownTable) {
    table = change(table)
    if (cell != null) {
      val open = moving ?: cell!!
      val next = CellPosition(minOf(open.row, table.rowCount - 1), minOf(open.column, table.columnCount - 1))
      cell = next
      written = TextFieldValue(table[next], TextRange(table[next].length))
    }
    commit()
  }

  fun rowActions(at: CellPosition): List<MenuItem> = listOf(
    MenuItem.Action("Insert row above", R.drawable.ic_arrow_upward, isEnabled = at.row > 0) { change(CellPosition(at.row + 1, at.column)) { it.insertingRow(at.row) } },
    MenuItem.Action("Insert row below", R.drawable.ic_arrow_downward) { change { it.insertingRow(at.row + 1) } },
    MenuItem.Divider,
    MenuItem.Action("Delete row", R.drawable.ic_delete, isDestructive = true, isEnabled = table.rowCount > 1 && at.row > 0) { change { it.deletingRow(at.row) } },
  )

  fun columnActions(at: CellPosition): List<MenuItem> = listOf(
    MenuItem.Action("Insert column left", R.drawable.ic_arrow_back) { change(CellPosition(at.row, at.column + 1)) { it.insertingColumn(at.column) } },
    MenuItem.Action("Insert column right", R.drawable.ic_arrow_forward) { change { it.insertingColumn(at.column + 1) } },
    MenuItem.Divider,
    MenuItem.Action("Align left", R.drawable.ic_format_align_left) { change { it.aligning(at.column, MarkdownTable.Alignment.START) } },
    MenuItem.Action("Align center", R.drawable.ic_format_align_center) { change { it.aligning(at.column, MarkdownTable.Alignment.CENTER) } },
    MenuItem.Action("Align right", R.drawable.ic_format_align_right) { change { it.aligning(at.column, MarkdownTable.Alignment.END) } },
    MenuItem.Divider,
    MenuItem.Action("Sort ascending", R.drawable.ic_arrow_upward) { change { it.sorted(at.column) } },
    MenuItem.Action("Sort descending", R.drawable.ic_arrow_downward) { change { it.sorted(at.column, descending = true) } },
    MenuItem.Divider,
    MenuItem.Action("Delete column", R.drawable.ic_delete, isDestructive = true, isEnabled = table.columnCount > 1) { change { it.deletingColumn(at.column) } },
  )
}
