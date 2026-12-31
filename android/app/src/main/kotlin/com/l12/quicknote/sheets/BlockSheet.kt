package com.l12.quicknote.sheets

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.drawscope.drawIntoCanvas
import androidx.compose.ui.graphics.nativeCanvas
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.l12.quicknote.LocalApp
import com.l12.quicknote.R
import com.l12.quicknote.blocks.FileBlock
import com.l12.quicknote.blocks.GraphBlock
import com.l12.quicknote.blocks.MarkdownView
import com.l12.quicknote.blocks.MathBlock
import com.l12.quicknote.blocks.PieBlock
import com.l12.quicknote.blocks.page
import com.l12.quicknote.core.GraphExpression
import com.l12.quicknote.core.PieChart
import com.l12.quicknote.editor.BlockEdit
import com.l12.quicknote.editor.Editor
import com.l12.quicknote.editor.Formula
import com.l12.quicknote.editor.save
import com.l12.quicknote.look.LocalLook
import com.l12.quicknote.look.TextSize
import com.l12.quicknote.shared.Field
import com.l12.quicknote.shared.FileKind
import com.l12.quicknote.shared.Symbol
import com.l12.quicknote.shared.Text
import com.l12.quicknote.shared.pressable
import com.l12.quicknote.shared.tap

/** Changes a chart, a formula, a spoiler, … with how it will look above. */
@Composable
fun BlockSheet(editor: Editor, given: BlockEdit, close: () -> Unit) {
  var edit by remember(given) { mutableStateOf(given) }
  val note = LocalApp.current.note(editor.noteID)
  val title = when (edit.kind) {
    BlockEdit.Kind.PIE -> "Pie Chart"
    BlockEdit.Kind.GRAPH -> "Function Graph"
    BlockEdit.Kind.MATH -> "Math"
    BlockEdit.Kind.EMBED -> "Web Page"
    BlockEdit.Kind.SPOILER -> "Spoiler"
    BlockEdit.Kind.IMAGE -> "File"
    BlockEdit.Kind.CODE -> "Code"
  }
  SheetBar(title, label = "Cancel", close = close) {
    RoundButton(R.drawable.ic_check, "Done", Modifier.testTag("block-done"), isProminent = true) {
      editor.save(edit)
      close()
    }
  }
  Form {
    fun body(text: String) {
      edit = edit.copy(body = text)
    }
    when (edit.kind) {
      BlockEdit.Kind.PIE -> PieFields(edit.body, ::body)
      BlockEdit.Kind.GRAPH -> GraphFields(edit.body, ::body)
      BlockEdit.Kind.MATH -> MathFields(edit.body, ::body)
      BlockEdit.Kind.EMBED -> Section("Address", if (page(edit.body) == null) "Write the address of a web page or a YouTube video." else "The page loads in the note when you tap it.") {
        row { FieldRow(edit.body, "https://", ::body, keyboard = plain(KeyboardType.Uri)) }
      }
      BlockEdit.Kind.SPOILER -> {
        Section("Title") { row { FieldRow(edit.title, "Spoiler", { edit = edit.copy(title = it) }) } }
        Section("Hidden text", "Markdown works in here too.") { row { FieldRow(edit.body, "What to hide", ::body, lines = 6..20) } }
        if (edit.body.isNotBlank()) Section("Preview") { row { Box(Modifier.padding(16.dp)) { MarkdownView(edit.body, note) } } }
      }
      BlockEdit.Kind.IMAGE -> {
        Box(Modifier.padding(top = 12.dp)) { FileBlock(edit.body, edit.title, edit.width, note, isInteractive = false) }
        Section("Name") { row { FieldRow(edit.title, "Name", { edit = edit.copy(title = it) }) } }
        if (FileKind.of(edit.body) == FileKind.IMAGE) Section("Size") {
          row { ToggleRow("Full width", edit.width == null) { edit = edit.copy(width = if (it) null else 240) } }
          edit.width?.let { width -> row { SliderRow("Width", width.toDouble(), 60.0..600.0, 10.0, "$width") { edit = edit.copy(width = it.toInt()) } } }
        }
      }
      BlockEdit.Kind.CODE -> {}
    }
  }
}

private fun plain(type: KeyboardType = KeyboardType.Ascii) = KeyboardOptions(KeyboardCapitalization.None, autoCorrectEnabled = false, keyboardType = type)

@Composable
private fun Remove(name: String, onTap: () -> Unit) =
  Box(Modifier.tap(label = "Remove $name", onTap = onTap).size(36.dp), Alignment.Center) { Symbol(R.drawable.ic_remove, tint = LocalLook.current.danger, size = 22.dp) }

@Composable
private fun PieFields(text: String, change: (String) -> Unit) {
  val look = LocalLook.current
  // What's typed stays as typed; the note gets it cleaned.
  var items by remember { mutableStateOf(PieChart.parse(text).items) }
  fun set(new: List<PieChart.Item>) {
    items = new
    change(PieChart(new).text)
  }
  Box(Modifier.padding(top = 12.dp)) { PieBlock(PieChart(items).text) }
  Section {
    items.forEachIndexed { index, item ->
      row {
        FormRow {
          Box(Modifier.size(10.dp).background(look.chartColor(index), CircleShape))
          Field(item.label, { new -> set(items.mapIndexed { at, old -> if (at == index) old.copy(label = new) else old }) }, "Label", Modifier.weight(1f))
          Field(
            item.amount, { new -> set(items.mapIndexed { at, old -> if (at == index) old.copy(amount = new) else old }) }, "0", Modifier.width(80.dp),
            look.font(TextSize.BODY).copy(textAlign = TextAlign.End), keyboard = KeyboardOptions(keyboardType = KeyboardType.Decimal),
          )
          Remove(item.label) { set(items.filterIndexed { at, _ -> at != index }) }
        }
      }
    }
    row { ButtonRow("Add Slice", R.drawable.ic_add) { set(items + PieChart.Item("Slice ${items.size + 1}", "10")) } }
  }
}

@Composable
private fun GraphFields(text: String, change: (String) -> Unit) {
  val look = LocalLook.current
  var lines by remember { mutableStateOf(text.lines().map { it.trim() }.filter { it.isNotEmpty() }.take(GraphExpression.LIMIT)) }
  fun set(new: List<String>) {
    lines = new
    change(new.filter { it.isNotBlank() }.joinToString("\n"))
  }
  Box(Modifier.padding(top = 12.dp)) { GraphBlock(text) }
  Section(footer = "Functions of x, like x^2 - 3, sin(x) or sqrt(abs(x)).") {
    lines.forEachIndexed { index, line ->
      row {
        FormRow {
          Box(Modifier.size(10.dp).background(look.chartColor(index), CircleShape))
          Field(
            line, { new -> set(lines.mapIndexed { at, old -> if (at == index) new else old }) }, "sin(x)", Modifier.weight(1f),
            look.font(TextSize.BODY).copy(fontFamily = FontFamily.Monospace), keyboard = plain(),
          )
          if (line.isNotBlank() && GraphExpression.parse(line) == null) Symbol(R.drawable.ic_warning, tint = look.warning, size = 20.dp, label = "This isn’t a function of x")
          Remove(line) { set(lines.filterIndexed { at, _ -> at != index }) }
        }
      }
    }
    if (lines.size < GraphExpression.LIMIT) row { ButtonRow("Add Function", R.drawable.ic_add) { set(lines + "") } }
  }
}

private val pieces = listOf(
  "\\frac{a}{b}", "x^{2}", "x_{i}", "\\sqrt{x}", "\\sum_{i=1}^{n}", "\\int_{a}^{b}", "\\pi", "\\alpha", "\\times", "\\leq", "\\infty",
  "\\begin{pmatrix} a & b \\\\ c & d \\end{pmatrix}",
)

@Composable
private fun MathFields(text: String, change: (String) -> Unit) {
  val look = LocalLook.current
  Section { row { Box(Modifier.fillMaxWidth().padding(12.dp)) { MathBlock(text) } } }
  Section("LaTeX") {
    row { FieldRow(text, "x^2", change, lines = 4..12, style = look.font(TextSize.BODY).copy(fontFamily = FontFamily.Monospace), keyboard = plain()) }
    row {
      Row(Modifier.horizontalScroll(rememberScrollState()).padding(horizontal = 12.dp, vertical = 10.dp), Arrangement.spacedBy(8.dp), Alignment.CenterVertically) {
        for (piece in pieces) Piece(piece) { change(text + (if (text.isEmpty() || text.last().isWhitespace()) "" else " ") + piece) }
      }
    }
  }
}

@Composable
private fun Piece(tex: String, onTap: () -> Unit) {
  val look = LocalLook.current
  val density = LocalDensity.current
  val formula = remember(tex, look.theme) { Formula.inline(tex, look, with(density) { 15.sp.toPx() }) }
  Box(
    Modifier.semantics { contentDescription = tex }.pressable(onTap = onTap).background(look.raised, CircleShape).padding(horizontal = 14.dp, vertical = 8.dp),
    Alignment.Center,
  ) {
    if (formula == null) Text(tex, look.font(TextSize.FOOTNOTE))
    else Canvas(with(density) { Modifier.size((formula.width + 2).toDp(), (formula.height + 2).toDp()) }) {
      drawIntoCanvas { formula.draw(it.nativeCanvas, 1f, 1 + formula.height - formula.descent) }
    }
  }
}
