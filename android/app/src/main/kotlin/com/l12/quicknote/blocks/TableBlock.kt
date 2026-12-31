package com.l12.quicknote.blocks

import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.geometry.RoundRect
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.drawscope.clipPath
import androidx.compose.ui.input.key.Key
import androidx.compose.ui.input.key.KeyEventType
import androidx.compose.ui.input.key.isShiftPressed
import androidx.compose.ui.input.key.key
import androidx.compose.ui.input.key.onPreviewKeyEvent
import androidx.compose.ui.input.key.type
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.Layout
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.onClick
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.TextLayoutResult
import androidx.compose.ui.text.TextMeasurer
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.drawText
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.rememberTextMeasurer
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.Constraints
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.l12.quicknote.core.CellPosition
import com.l12.quicknote.core.FormulaEditing
import com.l12.quicknote.core.MarkdownTable
import com.l12.quicknote.core.TableEvaluator
import com.l12.quicknote.editor.TableSession
import com.l12.quicknote.look.LocalLook
import com.l12.quicknote.look.Look
import com.l12.quicknote.shared.InlineText
import kotlin.math.ceil

/** How wide and high the cells are, and their texts. In pixels. */
class TableLayout(table: MarkdownTable, look: Look, texts: TextMeasurer, density: Density, width: Float, open: CellPosition?, written: String) {
  val cells: List<List<TextLayoutResult>>
  val columns: List<Float>
  val rows: List<Float>
  val size: Size
  val padding = with(density) { Offset(11.dp.toPx(), 9.dp.toPx()) }

  init {
    val values = TableEvaluator(table.rows)
    val widest = with(density) { 240.dp.toPx() }
    val shown = table.rows.indices.map { row ->
      table.alignments.indices.map { column ->
        val cell = CellPosition(row, column)
        val style = style(look, table, cell)
        // The open cell shows what's written, not what it comes to.
        val text = if (cell == open) AnnotatedString(written) else InlineText.styled(values.shown(cell), look, style.fontSize)
        text to if (cell != open && values.error(cell) != null) style.copy(color = look.danger) else style
      }
    }
    val natural = table.alignments.indices.map { column -> shown.maxOf { row -> row[column].let { (text, style) -> if (text.isEmpty()) 0f else texts.measure(text, style).size.width + 1f } } }
    var columns = natural.map { maxOf(with(density) { 56.dp.toPx() }, minOf(widest, it) + 2 * padding.x) }
    val share = width / maxOf(1, columns.size)
    if (columns.all { it <= share }) columns = columns.map { share } else if (columns.sum() < width) {
      val extra = (width - columns.sum()) / columns.size
      columns = columns.map { it + extra }
    }
    this.columns = columns
    cells = shown.map { row ->
      row.mapIndexed { column, (text, style) -> (columns[column] - 2 * padding.x).toInt().let { texts.measure(text, style, constraints = Constraints(it, it)) } }
    }
    rows = cells.map { row -> row.maxOf { ceil(it.size.height.toFloat()) } + 2 * padding.y }
    size = Size(columns.sum(), rows.sum())
  }

  fun frame(cell: CellPosition): Rect? {
    if (cell.row !in rows.indices || cell.column !in columns.indices) return null
    return Rect(Offset(columns.take(cell.column).sum(), rows.take(cell.row).sum()), Size(columns[cell.column], rows[cell.row]))
  }

  fun cell(at: Offset): CellPosition? {
    if (at.x < 0 || at.y < 0 || at.x >= size.width || at.y >= size.height) return null
    var x = 0f
    var y = 0f
    val column = columns.indexOfFirst { x += it; at.x < x }
    val row = rows.indexOfFirst { y += it; at.y < y }
    return if (row < 0 || column < 0) null else CellPosition(row, column)
  }

  companion object {
    fun style(look: Look, table: MarkdownTable, cell: CellPosition): TextStyle =
      look.noteStyle((look.fontSize * 0.95).sp, if (cell.row == 0) FontWeight.SemiBold else FontWeight.Normal).copy(
        lineHeight = (look.fontSize * 1.2).sp,
        textAlign = when (table.alignments.getOrNull(cell.column)) {
          MarkdownTable.Alignment.CENTER -> TextAlign.Center
          MarkdownTable.Alignment.END -> TextAlign.End
          else -> TextAlign.Start
        },
      )
  }
}

/** A table: every cell in its place, formulas worked out, and one cell at a time open for writing. */
@Composable
fun TableBlock(session: TableSession) = TableGrid(session.table, session)

@Composable
fun TableGrid(table: MarkdownTable, session: TableSession? = null) {
  val look = LocalLook.current
  val density = LocalDensity.current
  val texts = rememberTextMeasurer(64)
  val scroll = rememberScrollState()
  BoxWithConstraints(Modifier.fillMaxWidth()) {
    val width = constraints.maxWidth.toFloat()
    val open = session?.cell
    val written = if (open == null) "" else session.written.text
    val layout = remember(table, look, density, width, open, written) { TableLayout(table, look, texts, density, width, open, written) }
    if (session != null) {
      session.scrolled = scroll.value
      SideEffect { session.layout = layout }
      LaunchedEffect(open, layout.size.width) {
        val frame = open?.let(layout::frame) ?: return@LaunchedEffect
        val space = with(density) { 24.dp.toPx() }
        if (frame.left - space < scroll.value) scroll.animateScrollTo((frame.left - space).toInt())
        else if (frame.right + space > scroll.value + width) scroll.animateScrollTo((frame.right + space - width).toInt())
      }
    }
    val size = with(density) { layout.size.width.toDp() to layout.size.height.toDp() }
    Box(
      Modifier.horizontalScroll(scroll).size(size.first, size.second)
        .then(if (session == null) Modifier else Modifier.pointerInput(session) { detectTapGestures { at -> session.layout?.cell(at)?.let(session::tapped) } })
        .drawBehind {
          val line = 1.dp.toPx()
          val whole = Rect(line / 2, line / 2, layout.size.width - line / 2, layout.size.height - line / 2)
          val shape = Path().apply { addRoundRect(RoundRect(whole, CornerRadius(minOf(16f, look.corner(10).value).dp.toPx()))) }
          clipPath(shape) {
            drawRect(look.card, size = Size(layout.size.width, layout.rows.first()))
            // The cells the formula being written names, in its colors.
            if (open != null && TableEvaluator.isFormula(written)) for (reference in FormulaEditing.references(written)) {
              val range = reference.cells
              val from = layout.frame(CellPosition(range.top, range.left)) ?: continue
              val to = layout.frame(CellPosition(minOf(range.bottom, layout.rows.size - 1), minOf(range.right, layout.columns.size - 1))) ?: continue
              drawRect(look.chartColor(reference.color).copy(alpha = 0.18f), from.topLeft, Size(to.right - from.left, to.bottom - from.top))
            }
            var y = 0f
            for (row in layout.rows.dropLast(1)) {
              y += row
              drawLine(look.line, Offset(0f, y), Offset(layout.size.width, y), line)
            }
            var x = 0f
            for (column in layout.columns.dropLast(1)) {
              x += column
              drawLine(look.line, Offset(x, 0f), Offset(x, layout.size.height), line)
            }
            layout.cells.forEachIndexed { row, cells ->
              cells.forEachIndexed { column, text ->
                val cell = CellPosition(row, column)
                if (cell != open) layout.frame(cell)?.let { drawText(text, topLeft = it.topLeft + layout.padding) }
              }
            }
          }
          drawPath(shape, look.line, style = Stroke(line))
          open?.let(layout::frame)?.let {
            drawRoundRect(look.accent, it.topLeft + Offset(line, line), Size(it.width - 2 * line, it.height - 2 * line), CornerRadius(4.dp.toPx()), Stroke(2 * line))
          }
        },
    ) {
      CellLabels(table, layout, open, session)
      if (session != null && open != null) layout.frame(open)?.let { CellField(session, table, open, it, layout.padding) }
    }
  }
}

/** The cells for screen readers. */
@Composable
private fun CellLabels(table: MarkdownTable, layout: TableLayout, open: CellPosition?, session: TableSession?) {
  val cells = table.rows.indices.flatMap { row -> table.alignments.indices.map { CellPosition(row, it) } }.filter { it != open }
  Layout(
    {
      for (cell in cells) Box(
        Modifier.testTag("cell-${cell.name}").semantics {
          contentDescription = layout.cells.getOrNull(cell.row)?.getOrNull(cell.column)?.layoutInput?.text?.text?.ifEmpty { "Empty cell" } ?: ""
          if (cell.row == 0) heading()
          if (session != null) onClick("Edit ${cell.name}") { session.tapped(cell); true }
        },
      )
    },
  ) { boxes, constraints ->
    val frames = cells.map { layout.frame(it) ?: Rect.Zero }
    val placed = boxes.mapIndexed { index, box -> box.measure(Constraints.fixed(frames[index].width.toInt(), frames[index].height.toInt())) }
    layout(constraints.maxWidth, constraints.maxHeight) { placed.forEachIndexed { index, box -> box.place(frames[index].left.toInt(), frames[index].top.toInt()) } }
  }
}

/** Where a cell is written. */
@Composable
private fun CellField(session: TableSession, table: MarkdownTable, cell: CellPosition, frame: Rect, padding: Offset) {
  val look = LocalLook.current
  val focus = remember { FocusRequester() }
  var hadFocus by remember { mutableStateOf(false) }
  LaunchedEffect(session.focuses) { focus.requestFocus() }
  BasicTextField(
    session.written, session::changed,
    Modifier.offset { IntOffset(frame.left.toInt(), frame.top.toInt()) }.testTag("cell-field").focusRequester(focus)
      .onFocusChanged { if (it.isFocused) hadFocus = true else if (hadFocus) session.end() }
      .onPreviewKeyEvent { event ->
        if (event.key != Key.Tab) return@onPreviewKeyEvent false
        if (event.type == KeyEventType.KeyDown) session.move(columns = if (event.isShiftPressed) -1 else 1)
        true
      },
    textStyle = TableLayout.style(look, table, cell), keyboardOptions = KeyboardOptions.Default, cursorBrush = SolidColor(look.accent),
    decorationBox = { field ->
      Layout({ Box(propagateMinConstraints = true) { field() } }) { content, _ ->
        val inner = content.first().measure(Constraints.fixedWidth((frame.width - 2 * padding.x).toInt().coerceAtLeast(1)))
        // The whole cell takes the tap.
        layout(frame.width.toInt(), frame.height.toInt()) { inner.place(padding.x.toInt(), padding.y.toInt()) }
      }
    },
  )
}
