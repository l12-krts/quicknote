package com.l12.quicknote.core

/** Markdown as plain text: for previews, snippets, titles and counting words. */
object PlainText {
  /** A line's text without its marks; links by their name. */
  internal fun inline(text: String, range: Range): String {
    val spans = MarkdownInline.spans(text, range)
    if (spans.isEmpty()) return text.substring(range).trimmed()
    val hidden = spans.filter { it.kind !is InlineKind.Address && it.kind != InlineKind.Tag }.flatMap { it.markers }.sortedBy { it.from }
    val out = StringBuilder()
    var at = range.from
    for (mark in hidden) {
      if (mark.to <= at) continue
      if (mark.from > at) out.append(text, at, mark.from)
      at = mark.to
    }
    if (at < range.to) out.append(text, at, range.to)
    return out.toString().trimmed()
  }

  fun inline(text: String): String = inline(text, 0 upTo text.length)

  /** A block as text, null when there is nothing to read in it. */
  private fun text(block: MarkdownText.Block, note: MarkdownText): String? =
    when (val kind = block.kind) {
      is MarkdownText.BlockKind.Code, MarkdownText.BlockKind.Pie -> note[block.body]
      MarkdownText.BlockKind.Table ->
        MarkdownTable.parse(note[block.range]).rows.joinToString("\n") { row -> row.filter { it.isNotEmpty() }.joinToString(" ") { inline(it) } }
      is MarkdownText.BlockKind.Spoiler -> kind.title + "\n" + note[block.body]
      is MarkdownText.BlockKind.File -> kind.name.ifEmpty { null }
      is MarkdownText.BlockKind.Note -> kind.target
      else -> null
    }

  /** All of a note, for searching and counting. */
  fun all(content: String): String {
    val note = MarkdownText(content)
    val parts = mutableListOf<String>()
    var at = 0
    while (at < note.lines.size) {
      val line = note.lines[at]
      val block = note.blockOf(line)
      if (block != null) {
        text(block, note)?.let { parts += it }
        at = block.lines.to
        continue
      }
      if (line.kind != MarkdownText.Kind.Blank && line.kind != MarkdownText.Kind.Divider) parts += inline(note.text, line.content)
      at++
    }
    return parts.joinToString("\n")
  }

  /** No more than `limit` characters, never half of one. */
  internal fun cut(text: String, limit: Int): String {
    if (text.length <= limit) return text
    return text.substring(0, if (text[limit - 1].isHighSurrogate()) limit - 1 else limit)
  }

  /** The first lines of a note on one line, for a row in a list. */
  fun preview(content: String, limit: Int = 160): String {
    // Enough of it, however long the note is.
    val note = MarkdownText(cut(content, 3000))
    val out = StringBuilder()
    var at = 0
    while (at < note.lines.size && out.length < limit) {
      val line = note.lines[at]
      val block = note.blockOf(line)
      val text =
        if (block != null) {
          at = block.lines.to
          (block.kind as? MarkdownText.BlockKind.Spoiler)?.title ?: text(block, note) ?: ""
        } else {
          at++
          if (line.kind == MarkdownText.Kind.Blank || line.kind == MarkdownText.Kind.Divider) "" else inline(note.text, line.content)
        }
      val words = text.words().joinToString(" ")
      if (words.isNotEmpty()) out.append(if (out.isEmpty()) "" else " ").append(words)
    }
    return if (out.length > limit) cut(out.toString(), limit - 1).trimmed() + "…" else out.toString()
  }

  /** A title for a note that wasn't given one: its first line of text. */
  fun title(content: String): String? {
    val note = MarkdownText(cut(content, 2000))
    for (line in note.lines) {
      if (line.kind is MarkdownText.Kind.Block) continue
      val text = inline(note.text, line.content)
      if (text.isNotEmpty()) return cut(text, 60).trimmed()
    }
    return null
  }

  data class Count(val words: Int, val characters: Int)

  fun count(content: String): Count {
    val text = all(content)
    var words = 0
    var characters = 0
    var isInWord = false
    var at = 0
    while (at < text.length) {
      val point = text.codePointAt(at)
      at += Character.charCount(point)
      // Marks that go on the letter before them aren't characters of their own.
      val type = Character.getType(point).toByte()
      if (type == Character.NON_SPACING_MARK || type == Character.ENCLOSING_MARK || point == 0x200D) continue
      if (!(point < 0x10000 && point.toChar().isSpace())) characters++
      val isPart = Character.isLetterOrDigit(point)
      if (isPart && !isInWord) words++
      isInWord = isPart || (isInWord && point < 0x10000 && point.toChar() in "'’_-")
    }
    return Count(words, characters)
  }
}

/**
 * `:name` tags: typing one and then a space turns it into the symbol. The same
 * ones as on the desktop.
 */
object SymbolTags {
  val all = mapOf(
    "uparrow" to "↑", "downarrow" to "↓", "leftarrow" to "←", "rightarrow" to "→", "leftrightarrow" to "↔", "implies" to "⇒", "check" to "✓",
    "cross" to "✗", "deg" to "°", "pm" to "±", "times" to "×", "div" to "÷", "neq" to "≠", "leq" to "≤", "geq" to "≥", "approx" to "≈",
    "inf" to "∞", "copy" to "©", "reg" to "®", "tm" to "™", "ellipsis" to "…", "mdash" to "—", "ndash" to "–", "bullet" to "•", "section" to "§",
  )

  data class Tag(val range: Range, val symbol: String)

  /** The tag that ends right at `end` in a line, and its symbol. */
  fun tag(text: String, line: Range, end: Int): Tag? {
    var start = end
    while (start > line.from && text[start - 1] in 'a'..'z') start--
    if (start >= end || start <= line.from || text[start - 1] != ':') return null
    start--
    // Not in the middle of a word or an address.
    if (start > line.from && (text[start - 1].isWordPart() || text[start - 1] == ':')) return null
    return all[text.substring(start + 1, end)]?.let { Tag(start upTo end, it) }
  }
}
