package com.l12.quicknote.core

/**
 * A note's Markdown, line by line, as people type it in a notes app: a quote is
 * only its `>` lines, a table ends at the first line without a pipe, `---` is
 * always a divider (never a heading's underline) and any number starts a list.
 * The same reading as the desktop editor.
 */
class MarkdownText(val text: String) {
  sealed interface Kind {
    data object Blank : Kind
    data object Paragraph : Kind
    data object Divider : Kind
    data class Heading(val level: Int) : Kind
    data object Bullet : Kind
    /** The number as written, with its `.` or `)`. */
    data class Ordered(val number: String) : Kind
    data class Task(val isDone: Boolean) : Kind
    /** A line of the block at this index. */
    data class Block(val index: Int) : Kind
  }

  /** `type`: `note`, `warning`, …; `marker`: `[!note] ` on the title line. */
  data class Callout(val type: String, val isTitle: Boolean, val marker: Range)

  data class Line(
    /** Without the line break. */
    val range: Range,
    val kind: Kind,
    /** What stands in front of the text: indentation, `> `, `- [ ] `, `## `. */
    val marker: Range,
    /** How deep the list item is nested. */
    val depth: Int = 0,
    /** How many `>` the line starts with, and where they are. */
    val quote: Int = 0,
    val quoteMarker: Range,
    val callout: Callout? = null,
  ) {
    val content: Range get() = (if (callout?.isTitle == true) callout.marker.to else marker.to) upTo range.to
    val isListItem: Boolean get() = kind is Kind.Bullet || kind is Kind.Ordered || kind is Kind.Task
  }

  sealed interface BlockKind {
    data class Code(val language: String) : BlockKind
    data object Table : BlockKind
    data object Math : BlockKind
    data object FrontMatter : BlockKind
    data object Pie : BlockKind
    data object Graph : BlockKind
    data object Embed : BlockKind
    data class Spoiler(val title: String) : BlockKind
    /** An image or a file alone on its line. */
    data class File(val destination: String, val name: String, val width: Int?) : BlockKind
    /** `![[Note]]` alone on its line. */
    data class Note(val target: String) : BlockKind
  }

  /** Lines that belong together and are drawn as one thing. */
  data class Block(
    val kind: BlockKind,
    val lines: Range,
    val range: Range,
    /** What's between the fences (or the whole block, when it has none). */
    val body: Range,
    /** Still being typed when false: its closing fence is missing. */
    val isClosed: Boolean = true,
  )

  data class Heading(val level: Int, val title: String, val offset: Int)

  val lines: List<Line>
  val blocks: List<Block>

  init {
    val lines = mutableListOf<Line>()
    val blocks = mutableListOf<Block>()
    scan(lines, blocks)
    this.lines = lines
    this.blocks = blocks
  }

  operator fun get(range: Range): String = text.substring(range.from, range.to)

  /** The line holding an offset; one at a line's end belongs to that line. */
  fun lineIndex(offset: Int): Int {
    var low = 0
    var high = lines.size - 1
    while (low < high) {
      val middle = (low + high + 1) / 2
      if (lines[middle].range.from <= offset) low = middle else high = middle - 1
    }
    return low
  }

  fun blockOf(line: Line): Block? = (line.kind as? Kind.Block)?.let { blocks[it.index] }

  // Scanning

  private fun scan(lines: MutableList<Line>, blocks: MutableList<Block>) {
    val ranges = buildList {
      var start = 0
      while (true) {
        val end = text.indexOf('\n', start)
        if (end < 0) break
        add(start upTo end)
        start = end + 1
      }
      add(start upTo text.length)
    }
    val list = ArrayDeque<Int>()  // the indentation of the list items this line is in
    var callout: String? = null
    var at = 0
    while (at < ranges.size) {
      val block = block(at, ranges)
      if (block != null) {
        for (index in block.lines.toIntRange()) {
          val none = Range.at(ranges[index].from)
          lines += Line(ranges[index], Kind.Block(blocks.size), none, quoteMarker = none)
        }
        blocks += block
        at = block.lines.to
        if (indentation(ranges[block.lines.from]).first == 0) list.clear()
        callout = null
        continue
      }

      val range = ranges[at++]
      val (quote, start) = quote(range)
      var title: Callout? = null
      if (quote == 0) {
        callout = null
      } else {
        list.clear()
        title = calloutTitle(range, start)
        if (title != null) callout = title.type
        else if (callout != null) title = Callout(callout, false, Range.at(start))
      }
      val line = Line(range, Kind.Paragraph, range.from upTo start, quote = quote, quoteMarker = range.from upTo start, callout = title)
      lines += inner(line, start, list)
    }
  }

  /** The columns of white space a range starts with, and where they end. */
  private fun indentation(range: Range, start: Int = range.from): Pair<Int, Int> {
    var columns = 0
    var at = start
    while (at < range.to) {
      if (text[at] == ' ') columns++ else if (text[at] == '\t') columns += 4 - columns % 4 else break
      at++
    }
    return columns to at
  }

  private fun isBlank(range: Range) = range.toIntRange().all { text[it].isSpace() }

  private fun trimmed(range: Range): Range {
    var (from, to) = range
    while (from < to && text[from].isSpace()) from++
    while (to > from && text[to - 1].isSpace()) to--
    return from upTo to
  }

  /** How many `>`s a line starts with, and where its text starts. */
  private fun quote(range: Range): Pair<Int, Int> {
    var count = 0
    var at = range.from
    while (true) {
      val (columns, end) = indentation(range, at)
      if (columns > 3 || end >= range.to || text[end] != '>') return count to at
      count++
      at = end + 1
      if (at < range.to && text[at] == ' ') at++
    }
  }

  private fun calloutTitle(range: Range, start: Int): Callout? {
    if (start + 3 >= range.to || text[start] != '[' || text[start + 1] != '!') return null
    var end = start + 2
    while (end < range.to && text[end].isWordPart()) end++
    if (end <= start + 2 || end >= range.to || text[end] != ']') return null
    val type = text.substring(start + 2, end).lower()
    end++
    if (end < range.to && (text[end] == '+' || text[end] == '-')) end++
    if (end < range.to && text[end] == ' ') end++
    return Callout(type, true, start upTo end)
  }

  /** What the line is, past its quote marks. */
  private fun inner(line: Line, start: Int, list: ArrayDeque<Int>): Line {
    val range = start upTo line.range.to
    if (isBlank(range)) return line.copy(kind = Kind.Blank)
    val (columns, at) = indentation(range)
    if (isDivider(at upTo range.to)) {
      list.clear()
      return line.copy(kind = Kind.Divider)
    }
    listItem(text, at upTo range.to)?.let { (kind, end) ->
      while (list.isNotEmpty() && columns < list.last() + 2) list.removeLast()
      val depth = list.size
      list.addLast(columns)
      return line.copy(kind = kind, marker = line.range.from upTo end, depth = depth)
    }
    if (columns == 0) list.clear()
    if (columns <= 3) {
      var hashes = at
      while (hashes < range.to && text[hashes] == '#') hashes++
      if (hashes - at in 1..6 && hashes < range.to && text[hashes].isBlank()) {
        list.clear()
        return line.copy(kind = Kind.Heading(hashes - at), marker = line.range.from upTo indentation(range, hashes).second)
      }
    }
    return line.copy(depth = if (columns == 0) 0 else list.size)
  }

  private fun isDivider(range: Range): Boolean {
    val mark = text[range.from]
    if (mark != '-' && mark != '*' && mark != '_') return false
    var count = 0
    for (at in range.toIntRange()) if (text[at] == mark) count++ else if (!text[at].isSpace()) return false
    return count >= 3
  }

  // Blocks

  private fun block(index: Int, ranges: List<Range>): Block? {
    val range = ranges[index]
    val first = range.toIntRange().firstOrNull { !text[it].isSpace() }?.let { text[it] } ?: return null
    if (index == 0 && first == '-') frontMatter(ranges)?.let { return it }
    return when (first) {
      '`', '~' -> fenced(index, ranges)
      '$' -> math(index, ranges)
      '!' -> file(index, range)
      else -> if (text.indexOf('|', range.from) in range) table(index, ranges) else null
    }
  }

  private fun block(kind: BlockKind, lines: Range, ranges: List<Range>, body: Range? = null, isClosed: Boolean = true): Block {
    val range = ranges[lines.from].from upTo ranges[lines.to - 1].to
    return Block(kind, lines, range, body ?: range, isClosed)
  }

  private fun frontMatter(ranges: List<Range>): Block? {
    fun isMark(range: Range) = range.length == 3 && text.startsWith("---", range.from)
    if (!isMark(ranges[0])) return null
    val end = (1 until ranges.size).firstOrNull { isMark(ranges[it]) } ?: return null
    return block(BlockKind.FrontMatter, 0 upTo end + 1, ranges)
  }

  private class Fence(val mark: Char, val count: Int, val info: Range)

  /** A fence's mark and length, and what follows it. */
  private fun fence(range: Range): Fence? {
    val (columns, at) = indentation(range)
    if (columns > 3 || at >= range.to || (text[at] != '`' && text[at] != '~')) return null
    var end = at
    while (end < range.to && text[end] == text[at]) end++
    if (end - at < 3) return null
    val info = trimmed(end upTo range.to)
    if (text[at] == '`' && info.toIntRange().any { text[it] == '`' }) return null
    return Fence(text[at], end - at, info)
  }

  private fun fenced(index: Int, ranges: List<Range>): Block? {
    val opening = fence(ranges[index]) ?: return null
    val end = (index + 1 until ranges.size).firstOrNull { line ->
      val closing = fence(ranges[line])
      closing != null && closing.mark == opening.mark && closing.count >= opening.count && closing.info.isEmpty
    }
    val info = this[opening.info]
    val name = info.takeWhile { !it.isSpace() }
    val kind =
      when (name.lower()) {
        "qn-pie" -> BlockKind.Pie
        "qn-graph" -> BlockKind.Graph
        "qn-embed" -> BlockKind.Embed
        "math" -> BlockKind.Math
        "qn-spoiler" -> BlockKind.Spoiler(info.drop(name.length).trimmed())
        else -> BlockKind.Code(name)
      }
    val from = minOf(ranges[index].to + 1, text.length)
    val to = if (end != null) maxOf(from, ranges[end].from - 1) else text.length
    return block(kind, index upTo (end ?: (ranges.size - 1)) + 1, ranges, from upTo to, end != null)
  }

  private fun math(index: Int, ranges: List<Range>): Block? {
    val line = trimmed(ranges[index])
    if (line.length < 2 || !text.startsWith("$$", line.from)) return null
    if (line.length > 4 && text.startsWith("$$", line.to - 2)) return block(BlockKind.Math, index upTo index + 1, ranges, line.from + 2 upTo line.to - 2)
    if (line.length != 2) return null
    for (last in index + 1 until ranges.size) {
      val closing = trimmed(ranges[last])
      if (closing.length < 2 || !text.startsWith("$$", closing.to - 2)) continue
      val from = ranges[index].to + 1
      val to = if (closing.length == 2) ranges[last].from - 1 else closing.to - 2
      return block(BlockKind.Math, index upTo last + 1, ranges, from upTo maxOf(from, to))
    }
    return null
  }

  private fun table(index: Int, ranges: List<Range>): Block? {
    val header = ranges[index]
    if (index + 1 >= ranges.size) return null
    val (columns, start) = indentation(header)
    if (columns > 3 || text[start] == '>' || !isTableDelimiter(ranges[index + 1]) || !hasPipe(header)) return null
    if (MarkdownTable.cells(this[ranges[index + 1]]).size != MarkdownTable.cells(this[header]).size) return null
    var end = index + 2
    while (end < ranges.size && hasPipe(ranges[end])) end++
    return block(BlockKind.Table, index upTo end, ranges)
  }

  /** A cheap look first: most lines aren't one. */
  private fun isTableDelimiter(range: Range): Boolean {
    var hasDash = false
    var hasPipe = false
    for (at in range.toIntRange()) {
      when (text[at]) {
        '-' -> hasDash = true
        '|' -> hasPipe = true
        ':' -> {}
        else -> if (!text[at].isSpace()) return false
      }
    }
    return hasDash && hasPipe && MarkdownTable.isDelimiter(this[range])
  }

  private fun hasPipe(range: Range) = range.toIntRange().any { text[it] == '|' && (it == range.from || text[it - 1] != '\\') }

  private fun file(index: Int, range: Range): Block? {
    val line = trimmed(range)
    val span = MarkdownInline.image(text, line.from, line)?.takeIf { it.range == line } ?: return null
    val lines = index upTo index + 1
    return when (val kind = span.kind) {
      is InlineKind.Image -> {
        if (kind.destination.isEmpty()) return null
        val name = this[span.content]
        val width = name.substringAfterLast('|', "").toIntOrNull()
        Block(BlockKind.File(kind.destination, if (width != null) name.substringBeforeLast('|') else name, width), lines, range, line)
      }
      is InlineKind.WikiEmbed -> {
        val target = kind.target
        val isFile = '.' in target && !VaultPath.isNote(target) && ' ' !in VaultPath.splitExtension(VaultPath.name(target)).second
        Block(if (isFile) BlockKind.File(target, "", null) else BlockKind.Note(target), lines, range, line)
      }
      else -> null
    }
  }

  // What's in it

  /** The formatting in a line's text. */
  fun spans(line: Line): List<InlineSpan> =
    when (line.kind) {
      is Kind.Block, Kind.Blank, Kind.Divider -> emptyList()
      else -> MarkdownInline.spans(text, line.content)
    }

  val headings: List<Heading>
    get() = lines.mapNotNull { line -> (line.kind as? Kind.Heading)?.let { Heading(it.level, PlainText.inline(text, line.content), line.range.from) } }

  companion object {
    /** The list item a line's text is, and where its mark ends. */
    internal fun listItem(text: String, range: Range): Pair<Kind, Int>? {
      var at = range.from
      if (at >= range.to) return null
      var number: String? = null
      if (text[at] == '-' || text[at] == '*' || text[at] == '+') {
        at++
      } else {
        while (at < range.to && text[at].isAsciiDigit()) at++
        if (at - range.from !in 1..9 || at >= range.to || (text[at] != '.' && text[at] != ')')) return null
        at++
        number = text.substring(range.from, at)
      }
      if (at >= range.to || !text[at].isBlank()) return null
      val afterMark = at + 1
      while (at < range.to && text[at].isBlank()) at++
      if (at + 2 < range.to && text[at] == '[' && text[at + 2] == ']') {
        val isDone = text[at + 1] == 'x' || text[at + 1] == 'X'
        val end = at + 3
        if ((isDone || text[at + 1] == ' ') && (end == range.to || text[end].isBlank())) return Kind.Task(isDone) to minOf(end + 1, range.to)
      }
      return (if (number != null) Kind.Ordered(number) else Kind.Bullet) to afterMark
    }
  }
}
