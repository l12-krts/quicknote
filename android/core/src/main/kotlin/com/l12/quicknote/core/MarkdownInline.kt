package com.l12.quicknote.core

/** Formatting inside a line of text. */
sealed interface InlineKind {
  data object Strong : InlineKind
  data object Emphasis : InlineKind
  data object Strikethrough : InlineKind
  data object Highlight : InlineKind
  data object Code : InlineKind
  data object Math : InlineKind
  data object Tag : InlineKind
  /** A `\` in front of a character that would mean something. */
  data object Escape : InlineKind
  data class Link(val destination: String) : InlineKind
  data class Image(val destination: String) : InlineKind
  /** An address written out, or in `<…>`. */
  data class Address(val url: String) : InlineKind
  data class WikiLink(val target: String) : InlineKind
  data class WikiEmbed(val target: String) : InlineKind
}

/** `content`: what's shown when the marks aren't. */
data class InlineSpan(val kind: InlineKind, val range: Range, val content: Range) {
  /** The marks around the content. */
  val markers: List<Range> get() = listOf(range.from upTo content.from, content.to upTo range.to).filter { !it.isEmpty }
}

object MarkdownInline {
  /** In the order they start. */
  fun spans(text: String, range: Range): List<InlineSpan> =
    Scanner(text, range).run().sortedWith(compareBy<InlineSpan> { it.range.from }.thenByDescending { it.range.to })

  /** `![name](destination)` or `![[target]]` at an offset. */
  internal fun image(text: String, start: Int, range: Range): InlineSpan? = Scanner(text, range).let { it.wikiLink(start) ?: it.link(start) }

  private class Delimiter(val mark: Char, var range: Range, val canOpen: Boolean, val canClose: Boolean) {
    val length = range.length
  }

  private class Scanner(val text: String, val range: Range) {
    private val spans = mutableListOf<InlineSpan>()
    private val delimiters = mutableListOf<Delimiter>()

    /** Outside the range there is nothing: `\u0000`. */
    private fun char(at: Int): Char = if (at in range) text[at] else NONE

    private fun find(char: Char, start: Int): Int? = text.indexOf(char, start).takeIf { it in start until range.to }

    private inline fun skip(start: Int, matches: (Char) -> Boolean): Int {
      var at = start
      while (at < range.to && matches(text[at])) at++
      return at
    }

    fun run(): List<InlineSpan> {
      // Past the end of a link's text: where the link itself ends.
      val jumps = HashMap<Int, Int>()
      var at = range.from
      while (at < range.to) {
        val jump = jumps[at]
        if (jump != null) {
          at = jump
          continue
        }
        val char = text[at]
        // Letters and spaces, most of any text, start nothing (but an address).
        if (char > '\u007F' || char.isSpace() || char.isAsciiDigit()) {
          at++
          continue
        }
        if (char.isWordPart() && char != '_') {
          val span = address(at)
          if (span != null) {
            spans += span
            at = span.range.to
          } else at = skip(at) { it.isWordPart() && it != '_' }
          continue
        }
        when (char) {
          '\\' -> {
            val next = char(at + 1)
            if (next != NONE && next < '\u0080' && next.isMarkPunctuation()) {
              spans += InlineSpan(InlineKind.Escape, at upTo at + 2, at + 1 upTo at + 2)
              at += 2
            } else at++
          }
          '`' -> at = code(at)
          '!', '[' -> {
            val span = wikiLink(at) ?: link(at)
            if (span != null) spans += span
            at =
              when (span?.kind) {
                null -> at + 1
                // The text goes on to be read for formatting; an image's doesn't.
                is InlineKind.Link -> {
                  jumps[span.content.to] = span.range.to
                  span.content.from
                }
                else -> span.range.to
              }
          }
          '<', '$', '=', '#' -> {
            val found =
              when (char) {
                '<' -> bracketedAddress(at)
                '$' -> math(at)
                '=' -> highlight(at)
                else -> tag(at)
              }
            if (found != null) {
              spans += found
              at = if (char == '=') at + 2 else found.range.to
            } else {
              at++
              if (char == '=') at = skip(at) { it == '=' }
            }
          }
          '*', '_', '~' -> at = delimiter(at)
          else -> at++
        }
      }
      pairDelimiters()
      return spans
    }

    // Things with an end of their own

    /**
     * A run of backticks up to the next as long. When there is none, the run
     * is just text. Returns where to go on.
     */
    private fun code(start: Int): Int {
      val open = skip(start) { it == '`' }
      val count = open - start
      val close = skip(open) { it != '`' }
      var end = close
      while (char(end) == '`' && end - close < count) end++
      if (end - close != count) return open
      spans += InlineSpan(InlineKind.Code, start upTo end, open upTo close)
      return end
    }

    fun wikiLink(start: Int): InlineSpan? {
      val isEmbed = char(start) == '!'
      val open = if (isEmbed) start + 1 else start
      if (char(open) != '[' || char(open + 1) != '[') return null
      var end = open + 2
      var bar = -1
      while (end < range.to && text[end] != ']') {
        if (text[end] == '[') return null
        if (text[end] == '|' && bar < 0) bar = end
        end++
      }
      if (end <= open + 2 || char(end) != ']' || char(end + 1) != ']') return null
      val target = text.substring(open + 2, if (bar < 0) end else bar).trimmed()
      val shown = if (bar < 0) open + 2 else bar + 1
      return InlineSpan(if (isEmbed) InlineKind.WikiEmbed(target) else InlineKind.WikiLink(target), start upTo end + 2, shown upTo end)
    }

    /** `[text](destination "title")`, the image form too. */
    fun link(start: Int): InlineSpan? {
      val isImage = char(start) == '!'
      val open = if (isImage) start + 1 else start
      if (char(open) != '[') return null
      var depth = 0
      var close = open
      while (close < range.to) {
        val c = text[close]
        if (c == '\\') {
          close += 2
          continue
        }
        if (c == '[') depth++
        if (c == ']' && --depth == 0) break
        close++
      }
      if (char(close) != ']' || char(close + 1) != '(') return null

      var at = skip(close + 2) { it.isSpace() }
      val from = at
      if (char(at) == '<') {
        at = (find('>', at) ?: return null) + 1
      } else {
        var parens = 0
        while (at < range.to && !text[at].isSpace()) {
          val c = text[at]
          if (c == '\\') {
            at += 2
            continue
          }
          if (c == '(') parens++
          if (c == ')' && parens-- == 0) break
          at++
        }
      }
      at = minOf(at, range.to)
      val destination = VaultPath.destinationValue(text.substring(from, at))
      at = skip(at) { it.isSpace() }
      val quote = char(at)
      if (quote == '"' || quote == '\'') at = skip((find(quote, at + 1) ?: return null) + 1) { it.isSpace() }
      if (char(at) != ')') return null
      return InlineSpan(if (isImage) InlineKind.Image(destination) else InlineKind.Link(destination), start upTo at + 1, open + 1 upTo close)
    }

    private fun bracketedAddress(start: Int): InlineSpan? {
      val end = find('>', start + 1) ?: return null
      val inside = text.substring(start + 1, end)
      if (inside.any { it.isSpace() }) return null
      val isWeb = inside.startsWith("http://", ignoreCase = true) || inside.startsWith("https://", ignoreCase = true)
      val isMail = '@' in inside && ':' !in inside
      if (!isWeb && !isMail) return null
      return InlineSpan(InlineKind.Address(if (isMail) "mailto:$inside" else inside), start upTo end + 1, start + 1 upTo end)
    }

    /** `https://…` or `www.…` at the start of a word. */
    private fun address(start: Int): InlineSpan? {
      if (text[start] !in "hHwW") return null
      val scheme = SCHEMES.firstOrNull { start + it.length <= range.to && text.startsWith(it, start, ignoreCase = true) } ?: return null
      var end = skip(start) { !it.isSpace() && it != '<' && it != '|' }
      // Punctuation at the end belongs to the sentence, and so does a `)` with no `(`.
      while (end > start) {
        val last = text[end - 1]
        if (last == ')') {
          if ((start until end).count { text[it] == '(' } >= (start until end).count { text[it] == ')' }) break
        } else if (last !in "?!.,:;*_~'\"]") break
        end--
      }
      if (end - start <= scheme.length) return null
      val shown = text.substring(start, end)
      return InlineSpan(InlineKind.Address(if (scheme == "www.") "https://$shown" else shown), start upTo end, start upTo end)
    }

    private fun math(start: Int): InlineSpan? {
      if (start > range.from && text[start - 1].let { it == '$' || it.isWordPart() }) return null
      if (char(start + 1).let { it == NONE || it == '$' || it.isSpace() }) return null
      var at = start + 1
      while (at < range.to) {
        when (text[at]) {
          '\\' -> at += 2
          '$' -> {
            val after = char(at + 1)
            if (text[at - 1].isSpace() || after == '$' || after.isWordPart()) return null
            return InlineSpan(InlineKind.Math, start upTo at + 1, start + 1 upTo at)
          }
          else -> at++
        }
      }
      return null
    }

    private fun highlight(start: Int): InlineSpan? {
      if (char(start + 1) != '=' || (start > range.from && text[start - 1] == '=')) return null
      if (char(start + 2).let { it == NONE || it == '=' || it.isSpace() }) return null
      val end = find('=', start + 2) ?: return null
      if (char(end + 1) != '=' || char(end + 2) == '=' || text[end - 1].isSpace()) return null
      return InlineSpan(InlineKind.Highlight, start upTo end + 2, start + 2 upTo end)
    }

    private fun tag(start: Int): InlineSpan? {
      if (start > range.from && !text[start - 1].let { it.isSpace() || it == '(' }) return null
      val end = skip(start + 1) { it.isWordPart() || it == '-' || it == '/' }
      if ((start + 1 until end).all { text[it].isAsciiDigit() }) return null
      return InlineSpan(InlineKind.Tag, start upTo end, start upTo end)
    }

    // Emphasis, as CommonMark pairs it

    private fun delimiter(start: Int): Int {
      val mark = text[start]
      val end = skip(start) { it == mark }
      if (mark == '~' && end - start != 2) return end
      val before = if (start > range.from) text[start - 1] else ' '
      val after = if (end < range.to) text[end] else ' '
      val leftFlanking = !after.isSpace() && (!after.isMarkPunctuation() || before.isSpace() || before.isMarkPunctuation())
      val rightFlanking = !before.isSpace() && (!before.isMarkPunctuation() || after.isSpace() || after.isMarkPunctuation())
      val isUnderscore = mark == '_'
      delimiters += Delimiter(
        mark, start upTo end,
        canOpen = leftFlanking && (!isUnderscore || !rightFlanking || before.isMarkPunctuation()),
        canClose = rightFlanking && (!isUnderscore || !leftFlanking || after.isMarkPunctuation()),
      )
      return end
    }

    private fun pairDelimiters() {
      var closer = 0
      while (closer < delimiters.size) {
        val close = delimiters[closer]
        val opener =
          if (!close.canClose || close.range.isEmpty) -1
          else (closer - 1 downTo 0).firstOrNull { index ->
            val open = delimiters[index]
            open.canOpen && open.mark == close.mark && !open.range.isEmpty &&
              (!(open.canClose || close.canOpen) || (open.length + close.length) % 3 != 0 || (open.length % 3 == 0 && close.length % 3 == 0))
          } ?: -1
        if (opener < 0) {
          closer++
          continue
        }
        val open = delimiters[opener].range
        val width = if (open.length >= 2 && close.range.length >= 2) 2 else 1
        val content = open.to upTo close.range.from
        val kind = if (close.mark == '~') InlineKind.Strikethrough else if (width == 2) InlineKind.Strong else InlineKind.Emphasis
        spans += InlineSpan(kind, content.from - width upTo content.to + width, content)
        delimiters[opener].range = open.from upTo open.to - width
        close.range = close.range.from + width upTo close.range.to
        // What's between can't pair with anything outside.
        for (index in opener + 1 until closer) delimiters[index].range = 0 upTo 0
      }
    }
  }

  private const val NONE = '\u0000'
  private val SCHEMES = listOf("https://", "http://", "www.")
}
