package com.l12.quicknote.core

import com.l12.quicknote.core.MarkdownText.Kind

/**
 * A change to a note's text: `text` in place of `range`, then the selection,
 * whose offsets are in the new text.
 */
data class EditorChange(val range: Range, val text: String, val selection: Range) {
  constructor(range: Range, text: String, caret: Int) : this(range, text, Range.at(caret))

  fun appliedTo(content: String): String = content.replaceRange(range.from, range.to, text)
}

/**
 * What the editor's buttons and keys do to the text. The same results as the
 * desktop's commands.
 */
class MarkdownEditing(val note: MarkdownText, selection: Range) {
  private val text = note.text
  val selection = minOf(text.length, selection.from) upTo minOf(text.length, maxOf(selection.from, selection.to))

  private val firstLine = note.lineIndex(this.selection.from)
  private val selectedLines: IntRange
    get() {
      val last = note.lineIndex(selection.to)
      // A selection up to the start of a line doesn't mean that line.
      return firstLine..(if (last > firstLine && note.lines[last].range.from == selection.to) last - 1 else last)
    }

  // Around the selection

  enum class Wrap(val mark: String, val kind: InlineKind) {
    BOLD("**", InlineKind.Strong),
    ITALIC("*", InlineKind.Emphasis),
    STRIKETHROUGH("~~", InlineKind.Strikethrough),
    HIGHLIGHT("==", InlineKind.Highlight),
    CODE("`", InlineKind.Code),
  }

  /** The formatting the selection is in. */
  fun isWrapped(wrap: Wrap): Boolean = span(wrap) != null

  private fun span(wrap: Wrap): InlineSpan? {
    val line = note.lines[firstLine]
    if (selection.to > line.range.to) return null
    return note.spans(line).firstOrNull {
      it.kind == wrap.kind && it.range.from <= selection.from && it.range.to >= selection.to &&
        // Right outside the marks is outside.
        !(selection.isEmpty && (selection.from == it.range.from || selection.from == it.range.to))
    }
  }

  /** Format the selection, or the word the caret is in; undone when it already is. */
  fun toggle(wrap: Wrap): EditorChange {
    val mark = wrap.mark
    span(wrap)?.let { span ->
      fun moved(offset: Int) = offset.coerceIn(span.content.from, span.content.to) - (span.content.from - span.range.from)
      return EditorChange(span.range, note[span.content], moved(selection.from) upTo moved(selection.to))
    }
    // The empty pair a press before this one made.
    val (from, to) = selection
    if (from == to && from >= mark.length && text.startsWith(mark, from - mark.length) && text.startsWith(mark, to)) {
      return EditorChange(from - mark.length upTo to + mark.length, "", from - mark.length)
    }
    var range = selection
    if (range.isEmpty) {
      range = word(from) ?: range
    } else {
      // Marks don't hold on to spaces.
      while (!range.isEmpty && text[range.from].isSpace()) range = range.from + 1 upTo range.to
      while (!range.isEmpty && text[range.to - 1].isSpace()) range = range.from upTo range.to - 1
    }
    // A pair per line: formatting doesn't cross line breaks.
    val lines = note[range].split('\n')
    if (lines.size > 1) {
      val formatted = lines.joinToString("\n") { line ->
        val start = MarkdownText.listItem(line, 0 upTo line.length)?.second ?: 0
        val content = line.substring(start)
        if (content.trimmed().isEmpty()) line else line.substring(0, start) + mark + content + mark
      }
      return EditorChange(range, formatted, range.from upTo range.from + formatted.length)
    }
    val start = if (selection.isEmpty) from + mark.length else range.from + mark.length
    return EditorChange(range, mark + lines[0] + mark, start upTo (if (selection.isEmpty) start else start + range.length))
  }

  /** The word around a caret inside it; at a word's edge there is none. */
  private fun word(offset: Int): Range? {
    fun isPart(at: Int) = at in text.indices && text[at].isWordPart()
    if (!isPart(offset - 1) || !isPart(offset)) return null
    var start = offset
    var end = offset
    while (isPart(start - 1)) start--
    while (isPart(end)) end++
    return start upTo end
  }

  /** `[selection](address)`; a selected address becomes the link's target. */
  fun link(address: String? = null): EditorChange {
    val shown = note[selection]
    val start = selection.from
    if (address == null && (shown.startsWith("https://") || shown.startsWith("http://")) && shown.none { it.isSpace() }) {
      return EditorChange(selection, "[]($shown)", start + 1)
    }
    val insert = "[$shown](${address?.let(VaultPath::markdownDestination) ?: ""})"
    return EditorChange(selection, insert, if (shown.isEmpty()) start + 1 else if (address == null) start + insert.length - 1 else start + insert.length)
  }

  fun noteLink(): EditorChange {
    val start = selection.from + 2
    return EditorChange(selection, "[[${note[selection]}]]", start upTo start + selection.length)
  }

  // Lines

  enum class Prefix { BULLET, ORDERED, TASK, QUOTE }

  /** Rewrites what the selected lines start with. The caret stays with its text. */
  private fun relined(change: (MarkdownText.Line) -> Pair<Range, String>?): EditorChange {
    val lines = selectedLines
    val range = note.lines[lines.first].range.from upTo note.lines[lines.last].range.to
    val out = StringBuilder()
    var from = selection.from
    var to = selection.to
    var copied = range.from
    for (line in lines) {
      val (remove, insert) = change(note.lines[line]) ?: continue
      out.append(text, copied, remove.from).append(insert)
      copied = remove.to
      val grown = insert.length - remove.length
      fun moved(offset: Int, original: Int) =
        when {
          original < remove.from -> offset
          // In what's replaced: past it.
          original <= remove.to -> offset + (remove.to - original) + grown
          else -> offset + grown
        }
      from = moved(from, selection.from)
      to = moved(to, selection.to)
    }
    out.append(text, copied, range.to)
    return EditorChange(range, out.toString(), from upTo maxOf(from, to))
  }

  /** Where a line's indentation ends, past any `>`. */
  private fun textStart(line: MarkdownText.Line): Int {
    var at = line.quoteMarker.to
    while (at < line.range.to && text[at].isBlank()) at++
    return at
  }

  /**
   * Turn the selected lines into list items or quotes, or back when they all
   * are. Another list's mark is replaced, not stacked on.
   */
  fun toggle(prefix: Prefix): EditorChange {
    fun has(line: MarkdownText.Line) =
      when (prefix) {
        Prefix.BULLET -> line.kind == Kind.Bullet
        Prefix.ORDERED -> line.kind is Kind.Ordered
        Prefix.TASK -> line.kind is Kind.Task
        Prefix.QUOTE -> line.quote > 0
      }
    val lines = selectedLines.map { note.lines[it] }.filter { it.kind !is Kind.Block }
    val filled = if (lines.size > 1) lines.filter { it.kind != Kind.Blank } else lines
    val isOn = filled.isNotEmpty() && filled.all(::has)
    var number = 0
    return relined { line ->
      if (line.kind is Kind.Block || (line.kind == Kind.Blank && lines.size > 1)) return@relined null
      if (prefix == Prefix.QUOTE) {
        return@relined if (isOn) line.quoteMarker to "" else if (line.quote > 0) null else Range.at(line.range.from) to "> "
      }
      val start = textStart(line)
      val end = if (line.isListItem) line.marker.to else start
      if (isOn) return@relined start upTo end to ""
      if (line.kind == Kind.Divider) return@relined null
      number++
      (start upTo end) to (if (prefix == Prefix.BULLET) "- " else if (prefix == Prefix.ORDERED) "$number. " else "- [ ] ")
    }
  }

  /** The heading level of the caret's line, 0 for text. */
  val headingLevel: Int get() = (note.lines[firstLine].kind as? Kind.Heading)?.level ?: 0

  /** 0: plain text. The same level again is plain text too. */
  fun setHeading(level: Int): EditorChange = relined { line ->
    if (line.kind is Kind.Block) return@relined null
    val current = (line.kind as? Kind.Heading)?.level ?: 0
    val start = line.quoteMarker.to
    val end = if (current > 0 || line.isListItem) line.marker.to else start
    (start upTo end) to (if (current == level || level == 0) "" else "#".repeat(level) + " ")
  }

  /** Tick or untick the task on a line. */
  fun toggleTask(line: Int): EditorChange? {
    val kind = note.lines[line].kind as? Kind.Task ?: return null
    val box = NoteTask.box(note, line) ?: return null
    return EditorChange(box upTo box + 1, if (kind.isDone) " " else "x", selection)
  }

  /** Nest list items deeper: under the item above, as far as its text starts. */
  fun indent(): EditorChange {
    val above = note.lines.getOrNull(selectedLines.first - 1)?.kind
    val step = if (above is Kind.Ordered) " ".repeat(above.number.length + 1) else "  "
    return relined { line -> if (line.kind is Kind.Block || line.kind == Kind.Blank) null else Range.at(line.quoteMarker.to) to step }
  }

  fun outdent(): EditorChange = relined { line ->
    if (line.kind is Kind.Block) return@relined null
    val start = line.quoteMarker.to
    var end = start
    if (end < line.range.to && text[end] == '\t') {
      end++
    } else {
      while (end < line.range.to && text[end] == ' ' && end - start < 4) end++
      // Back to where the item it's under starts.
      parentIndent(line, end - start)?.let { end -= it }
    }
    if (end > start) (start upTo end) to "" else null
  }

  private fun parentIndent(line: MarkdownText.Line, columns: Int): Int? {
    if (!line.isListItem || line.depth == 0) return null
    for (index in note.lineIndex(line.range.from) - 1 downTo 0) {
      val above = note.lines[index]
      if (!above.isListItem) continue
      val indent = textStart(above) - above.quoteMarker.to
      if (above.depth < line.depth && indent < columns) return indent
    }
    return null
  }

  // Blocks

  /**
   * `block` on lines of its own at the caret: on its line when that's empty,
   * else after it. `caret`: an offset in `block`.
   */
  fun insertBlock(block: String, caret: Int = block.length): EditorChange {
    var line = note.lines[firstLine]
    note.blockOf(line)?.let { line = note.lines[it.lines.to - 1] }
    val isEmpty = line.range.toIntRange().all { text[it].isSpace() }
    val range = if (isEmpty) line.range else Range.at(line.range.to)
    // At the end of the note, a line after it to go on writing.
    val insert = (if (isEmpty) "" else "\n") + block + (if (range.to >= text.length) "\n" else "")
    return EditorChange(range, insert, range.from + (if (isEmpty) 0 else 1) + caret)
  }

  /** Text put in place of the selection. */
  fun insert(text: String): EditorChange = EditorChange(selection, text, selection.from + text.length)

  // Keys

  /**
   * Return: a list goes on, a quote or callout too; on an empty item it ends.
   * Null for a plain line break.
   */
  fun newline(): EditorChange? {
    val line = note.lines[firstLine]
    val at = selection.from
    if (line.kind is Kind.Block || at < line.marker.to || (!line.isListItem && line.quote == 0)) return null
    val isEmpty = (line.marker.to until line.range.to).all { text[it].isSpace() }
    if (isEmpty && selection.isEmpty) {
      if (line.isListItem && line.depth > 0) return MarkdownEditing(note, Range.at(at)).outdent()
      // A mark for nothing: gone. In a quote's list, the quote stays.
      val start = if (line.isListItem) line.quoteMarker.to else line.range.from
      return EditorChange(start upTo line.range.to, "", start)
    }
    val isAtEnd = (at until line.range.to).all { text[it].isSpace() }
    // A quote is one line unless it's a callout or broken in the middle.
    if (!line.isListItem && line.callout == null && isAtEnd) return null
    val quote = note[line.quoteMarker]
    var prefix = if (line.quote > 0 && !quote.endsWith(" ")) "$quote " else quote
    if (line.isListItem) {
      prefix += text.substring(line.quoteMarker.to, textStart(line))
      prefix +=
        when (line.kind) {
          is Kind.Task -> (numberAfter(line) ?: mark(line)) + " [ ] "
          is Kind.Ordered -> (numberAfter(line) ?: "1.") + " "
          else -> mark(line) + " "
        }
    }
    return EditorChange(selection, "\n" + prefix, at + 1 + prefix.length)
  }

  private fun mark(line: MarkdownText.Line) = text.substring(textStart(line), textStart(line) + 1)

  private fun numberAfter(line: MarkdownText.Line): String? {
    val start = textStart(line)
    var digits = start
    while (digits < line.range.to && text[digits].isAsciiDigit()) digits++
    val number = text.substring(start, digits).toIntOrNull() ?: return null
    return "${number + 1}${text[digits]}"
  }

  /**
   * Backspace right after a line's mark takes the whole mark, not a piece of
   * it. Null for a plain delete.
   */
  fun backspace(): EditorChange? {
    val line = note.lines[firstLine]
    val at = selection.from
    if (!selection.isEmpty || line.kind is Kind.Block) return null
    val callout = line.callout
    var start =
      when {
        callout != null && callout.isTitle && at == callout.marker.to -> callout.marker.from
        line.marker.isEmpty || at != line.marker.to -> return null
        line.isListItem -> {
          // Nested: one step out first.
          if (line.depth > 0 && textStart(line) > line.quoteMarker.to) return outdent()
          textStart(line)
        }
        line.kind is Kind.Heading -> line.quoteMarker.to
        else -> line.range.from
      }
    start = minOf(start, at)
    return if (start < at) EditorChange(start upTo at, "", start) else null
  }

  // Suggestions

  sealed interface Trigger {
    val query: String
    val range: Range

    /** `[[` and what's typed after it. */
    data class NoteLink(override val query: String, override val range: Range) : Trigger
    /** The block menu's character and what's typed after it. */
    data class Block(override val query: String, override val range: Range) : Trigger
  }

  /** What the caret is in the middle of typing. */
  fun trigger(blockTrigger: String): Trigger? {
    val line = note.lines[firstLine]
    if (!selection.isEmpty || line.kind is Kind.Block) return null
    val at = selection.from
    if (note.spans(line).any { it.kind == InlineKind.Code && it.range.from < at && it.range.to > at }) return null

    val before = text.substring(line.range.from, at)
    val brackets = before.lastIndexOf("[[")
    if (brackets >= 0) {
      val query = before.substring(brackets + 2)
      if (']' !in query && '|' !in query) {
        // The brackets that were closed with it.
        val end = if (text.startsWith("]]", at)) at + 2 else at
        return Trigger.NoteLink(query, line.range.from + brackets upTo end)
      }
    }
    if (blockTrigger.isEmpty()) return null
    val open = before.lastIndexOf(blockTrigger[0])
    if (open >= 0 && (open == 0 || before[open - 1].isSpace())) {
      val query = before.substring(open + 1)
      if (query.length < 20 && query.all { it.isWordPart() }) return Trigger.Block(query, line.range.from + open upTo at)
    }
    return null
  }
}
