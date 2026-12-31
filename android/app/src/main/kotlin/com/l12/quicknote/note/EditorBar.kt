package com.l12.quicknote.note

import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.animateColorAsState
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.togetherWith
import androidx.compose.foundation.background
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.RowScope
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.dp
import com.l12.quicknote.LocalApp
import com.l12.quicknote.R
import com.l12.quicknote.core.FormulaFunction
import com.l12.quicknote.core.MarkdownEditing.Trigger
import com.l12.quicknote.core.MarkdownEditing.Wrap
import com.l12.quicknote.core.MarkdownText.Kind
import com.l12.quicknote.core.NoteLinks
import com.l12.quicknote.core.Preferences.FormatAction
import com.l12.quicknote.editor.BlockChoice
import com.l12.quicknote.editor.Editor
import com.l12.quicknote.editor.EditorState
import com.l12.quicknote.editor.TableSession
import com.l12.quicknote.editor.choose
import com.l12.quicknote.editor.linkTo
import com.l12.quicknote.editor.perform
import com.l12.quicknote.look.LocalLook
import com.l12.quicknote.look.TextSize
import com.l12.quicknote.look.glass
import com.l12.quicknote.shared.BarIcon
import com.l12.quicknote.shared.GlassButton
import com.l12.quicknote.shared.LocalMenus
import com.l12.quicknote.shared.MenuItem
import com.l12.quicknote.shared.Symbol
import com.l12.quicknote.shared.Text
import com.l12.quicknote.shared.barButton
import com.l12.quicknote.shared.icon
import com.l12.quicknote.shared.label
import com.l12.quicknote.shared.pressable
import com.l12.quicknote.shared.rememberAnchor

private enum class Strip { FORMAT, LINKS, BLOCKS, TABLE }

/** The glass bar over the keyboard: formatting, what is being typed after `[[` or `:`, or the open cell's. */
@Composable
fun EditorBar(editor: Editor) {
  val look = LocalLook.current
  val state = editor.state
  Row(Modifier.fillMaxWidth().padding(horizontal = 12.dp).padding(bottom = 8.dp), Arrangement.spacedBy(10.dp), Alignment.CenterVertically) {
    val trigger = state.trigger
    val kind = when {
      state.table != null -> Strip.TABLE
      trigger is Trigger.NoteLink -> Strip.LINKS
      trigger is Trigger.Block && BlockChoice.matching(trigger.query).isNotEmpty() -> Strip.BLOCKS
      else -> Strip.FORMAT
    }
    Box(Modifier.weight(1f).glass().clip(CircleShape).height(barButton)) {
      AnimatedContent(kind, transitionSpec = { fadeIn(tween(160)) togetherWith fadeOut(tween(110)) }, label = "bar") {
        Row(Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()).height(barButton).padding(horizontal = 6.dp), verticalAlignment = Alignment.CenterVertically) {
          when (it) {
            Strip.FORMAT -> FormatStrip(editor)
            Strip.LINKS -> (state.trigger as? Trigger.NoteLink)?.let { trigger -> LinkStrip(editor, trigger.query) }
            Strip.BLOCKS -> (state.trigger as? Trigger.Block)?.let { trigger -> BlockStrip(editor, trigger.query) }
            Strip.TABLE -> state.table?.let { table -> TableStrip(table) }
          }
        }
      }
    }
    GlassButton(R.drawable.ic_check, "Done", Modifier.testTag("done"), tint = look.text) { editor.endEditing() }
  }
}

@Composable
private fun FormatStrip(editor: Editor) {
  val menus = LocalMenus.current
  val state = editor.state
  for (action in LocalApp.current.preferences.formatBar) {
    if (action == FormatAction.HEADING) {
      val anchor = rememberAnchor()
      Box(anchor.modifier) { FormatIcon(action, state) { menus.show(anchor.bounds) { headings(editor) } } }
    } else if (action == FormatAction.ATTACH) {
      val anchor = rememberAnchor()
      Box(anchor.modifier) { FormatIcon(action, state) { menus.show(anchor.bounds) { attachMenu(editor) } } }
    } else FormatIcon(action, state) { editor.perform(action) }
  }
}

private fun headings(editor: Editor): List<MenuItem> =
  listOf(1, 2, 3, 0).map { level ->
    MenuItem.Action(if (level == 0) "Text" else "Heading $level", if (level == 0) R.drawable.ic_format_align_left else R.drawable.ic_format_size, isChecked = editor.state.headingLevel == level) {
      editor.apply(editor.editing.setHeading(level))
    }
  }

@Composable
private fun FormatIcon(action: FormatAction, state: EditorState, onTap: () -> Unit) {
  val look = LocalLook.current
  val isOn = state.isOn(action)
  val isEnabled = when (action) {
    FormatAction.UNDO -> state.canUndo
    FormatAction.REDO -> state.canRedo
    else -> true
  }
  val fill by animateColorAsState(if (isOn) look.accent.copy(alpha = 0.18f) else Color.Transparent, tween(150), label = "on")
  Box(Modifier.semantics { selected = isOn }.padding(horizontal = 1.dp).background(fill, CircleShape).size(42.dp, 38.dp), Alignment.Center) {
    BarIcon(action.icon, action.label, Modifier.testTag("format-${action.name}"), if (isOn) look.accent else look.text, isEnabled, 22.dp, onTap)
  }
}

private fun EditorState.isOn(action: FormatAction): Boolean = when (action) {
  FormatAction.HEADING -> headingLevel > 0
  FormatAction.BOLD -> Wrap.BOLD in wraps
  FormatAction.ITALIC -> Wrap.ITALIC in wraps
  FormatAction.STRIKETHROUGH -> Wrap.STRIKETHROUGH in wraps
  FormatAction.HIGHLIGHT -> Wrap.HIGHLIGHT in wraps
  FormatAction.CODE -> Wrap.CODE in wraps
  FormatAction.CHECKLIST -> line is Kind.Task
  FormatAction.BULLETS -> line == Kind.Bullet
  FormatAction.NUMBERS -> line is Kind.Ordered
  FormatAction.QUOTE -> isQuote
  else -> false
}

@Composable
private fun Chip(icon: Int, title: String, isFirst: Boolean = false, onTap: () -> Unit) {
  val look = LocalLook.current
  Row(
    Modifier.testTag("chip-$title").pressable(onTap = onTap).background(if (isFirst) look.accent.copy(alpha = 0.16f) else Color.Transparent, CircleShape).height(36.dp).padding(horizontal = 12.dp),
    Arrangement.spacedBy(7.dp), Alignment.CenterVertically,
  ) {
    Symbol(icon, tint = look.accent, size = 19.dp)
    Text(title, look.font(TextSize.SUBHEADLINE, FontWeight.Medium), lines = 1)
  }
}

@Composable
private fun LinkStrip(editor: Editor, query: String) {
  val app = LocalApp.current
  val found = remember(query, app.version) { NoteLinks.suggestions(editor.store.list, query, editor.noteID, 12) }
  val name = query.trim()
  found.forEachIndexed { index, suggestion -> Chip(R.drawable.ic_description, suggestion.title, index == 0) { editor.choose(suggestion) } }
  if (name.isNotEmpty() && found.none { it.title.equals(name, ignoreCase = true) }) Chip(R.drawable.ic_add, "New “$name”", found.isEmpty()) { editor.linkTo(name) }
}

@Composable
private fun BlockStrip(editor: Editor, query: String) =
  BlockChoice.matching(query).forEachIndexed { index, block -> Chip(block.icon, block.label, index == 0) { editor.choose(block) } }

/** For the open cell: formulas, moving on, rows and columns. */
@Composable
private fun RowScope.TableStrip(table: TableSession) {
  val look = LocalLook.current
  val menus = LocalMenus.current
  val cell = table.cell ?: return
  val completion = table.completion
  val signature = table.signature
  when {
    completion != null && completion.functions.isNotEmpty() -> completion.functions.take(12).forEach { Chip(R.drawable.ic_function, it.name) { table.choose(it) } }
    signature != null -> Help(signature.function, signature.argument)
    table.isFormula -> for (name in listOf("SUM", "AVERAGE", "MIN", "MAX", "COUNT", "IF", "ROUND")) Chip(R.drawable.ic_function, name) { table.insert("$name()", caretBack = 1) }
    else -> {
      Text(cell.name, look.font(TextSize.SUBHEADLINE, FontWeight.SemiBold, look.muted).copy(fontFamily = FontFamily.Monospace), Modifier.padding(horizontal = 10.dp))
      BarIcon(R.drawable.ic_function, "Formula") { table.startFormula() }
      BarIcon(R.drawable.ic_arrow_back, "Previous cell") { table.move(columns = -1) }
      BarIcon(R.drawable.ic_arrow_forward, "Next cell") { table.move(columns = 1) }
      for (isRow in listOf(true, false)) {
        val anchor = rememberAnchor()
        Row(
          anchor.modifier.pressable { menus.show(anchor.bounds) { table.cell?.let { if (isRow) table.rowActions(it) else table.columnActions(it) }.orEmpty() } }.height(36.dp).padding(horizontal = 10.dp),
          Arrangement.spacedBy(6.dp), Alignment.CenterVertically,
        ) {
          Symbol(if (isRow) R.drawable.ic_table_rows else R.drawable.ic_view_column, size = 20.dp)
          Text(if (isRow) "Row" else "Column", look.font(TextSize.SUBHEADLINE, FontWeight.Medium))
        }
      }
    }
  }
}

/** `IF(condition, `**`value if true`**`, …)` */
@Composable
private fun Help(function: FormulaFunction, argument: Int) {
  val look = LocalLook.current
  val active = function.activeArgument(argument)
  val text = buildAnnotatedString {
    append("${function.name}(")
    function.arguments.forEachIndexed { index, name ->
      if (index > 0) append(", ")
      withStyle(if (index == active) SpanStyle(look.accent, fontWeight = FontWeight.Bold) else SpanStyle(look.muted)) { append(name) }
    }
    append(")")
  }
  Row(Modifier.padding(horizontal = 10.dp), Arrangement.spacedBy(10.dp), Alignment.CenterVertically) {
    Text(text, look.font(TextSize.SUBHEADLINE).copy(fontFamily = FontFamily.Monospace), lines = 1)
    Text(function.summary, look.font(TextSize.FOOTNOTE, color = look.muted), lines = 1)
  }
}
