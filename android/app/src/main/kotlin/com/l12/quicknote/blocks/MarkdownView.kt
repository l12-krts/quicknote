package com.l12.quicknote.blocks

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.l12.quicknote.LocalApp
import com.l12.quicknote.R
import com.l12.quicknote.core.MarkdownTable
import com.l12.quicknote.core.MarkdownText
import com.l12.quicknote.core.MarkdownText.BlockKind
import com.l12.quicknote.core.MarkdownText.Kind
import com.l12.quicknote.core.Note
import com.l12.quicknote.editor.Styler
import com.l12.quicknote.editor.open
import com.l12.quicknote.look.LocalLook
import com.l12.quicknote.look.TextSize
import com.l12.quicknote.shared.InlineText
import com.l12.quicknote.shared.Symbol
import com.l12.quicknote.shared.Text

/** Markdown to read, not to edit: in spoilers and previews. */
@Composable
fun MarkdownView(text: String, note: Note?) {
  val look = LocalLook.current
  val markdown = remember(text) { MarkdownText(text) }
  Column(Modifier.fillMaxWidth(), Arrangement.spacedBy((look.fontSize * 0.35).dp)) {
    markdown.lines.forEachIndexed { index, line ->
      val kind = line.kind
      if (kind is Kind.Block) {
        val block = markdown.blocks[kind.index]
        if (block.lines.from == index) StaticBlock(block, markdown, note)
      } else if (kind != Kind.Blank) StaticLine(line, markdown, note)
    }
  }
}

@Composable
private fun StaticLine(line: MarkdownText.Line, markdown: MarkdownText, note: Note?) {
  val look = LocalLook.current
  val app = LocalApp.current
  val size = look.fontSize
  val isQuote = line.quote > 0
  val kind = line.kind
  if (kind == Kind.Divider) return Box(Modifier.fillMaxWidth().padding(vertical = 6.dp).height(1.dp).background(look.line))
  Row(
    Modifier.fillMaxWidth().drawBehind { if (isQuote) drawRoundRect(look.accent.copy(alpha = 0.6f), size = Size(3.dp.toPx(), this.size.height), cornerRadius = CornerRadius(1.5.dp.toPx())) }
      .padding(start = (line.depth * size * 1.4 + if (isQuote) 12 else 0).dp),
    Arrangement.spacedBy(8.dp),
  ) {
    val soft = look.noteStyle(size.sp, color = look.textSoft)
    when (kind) {
      Kind.Bullet -> Text("•", soft, Modifier.alignByBaseline())
      is Kind.Ordered -> Text(kind.number, soft, Modifier.alignByBaseline())
      is Kind.Task ->
        Symbol(if (kind.isDone) R.drawable.ic_check_circle_fill else R.drawable.ic_radio_button_unchecked, Modifier.align(Alignment.CenterVertically), if (kind.isDone) look.accent else look.muted, (size * 1.25).dp)
      else -> {}
    }
    val scale = if (kind is Kind.Heading) Styler.headingScale(kind.level) else 1f
    val isDone = (kind as? Kind.Task)?.isDone == true
    val style = look.noteStyle((size * scale).sp, if (kind is Kind.Heading) FontWeight.Bold else FontWeight.Normal, if (isDone) look.muted else look.text)
      .copy(textDecoration = if (isDone) TextDecoration.LineThrough else null)
    Text(remember(line, look, app) { InlineText.styled(markdown.text, look, style.fontSize, line.content) { app.open(it, note) } }, style, Modifier.weight(1f).alignByBaseline())
  }
}

@Composable
private fun StaticBlock(block: MarkdownText.Block, markdown: MarkdownText, note: Note?) {
  val look = LocalLook.current
  val body = markdown[block.body]
  when (val kind = block.kind) {
    is BlockKind.Code, BlockKind.FrontMatter ->
      Text(
        body, look.noteStyle((look.fontSize * 0.85).sp).copy(fontFamily = FontFamily.Monospace),
        Modifier.fillMaxWidth().background(look.card, RoundedCornerShape(look.corner(12))).padding(12.dp),
      )
    BlockKind.Table -> TableGrid(remember(markdown, block) { MarkdownTable.parse(markdown[block.range]) })
    BlockKind.Math -> MathBlock(body)
    BlockKind.Pie -> PieBlock(body)
    BlockKind.Graph -> GraphBlock(body)
    is BlockKind.Spoiler -> Named(R.drawable.ic_chevron_right, kind.title.ifEmpty { "Spoiler" })
    BlockKind.Embed -> Named(R.drawable.ic_public, body.lines().firstOrNull { it.isNotBlank() } ?: "Web page")
    is BlockKind.File -> FileBlock(kind.destination, kind.name, kind.width, note, isInteractive = false)
    is BlockKind.Note -> Named(R.drawable.ic_description, kind.target)
  }
}

@Composable
private fun Named(icon: Int, text: String) {
  val look = LocalLook.current
  Row(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
    Symbol(icon, tint = look.textSoft, size = 20.dp)
    Text(text, look.font(TextSize.BODY, color = look.textSoft), lines = 1)
  }
}
