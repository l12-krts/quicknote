package com.l12.quicknote.core

/** `[[Target#Heading|Shown text]]` in a note's text. */
class WikiLink private constructor(
  /** From the first `[` to past the last `]`. */
  val range: Range,
  inner: String,
) {
  /**
   * All of it before the bar: a title can have a `#` in it, which only the
   * notes tell (`LinkResolver.split`).
   */
  val reference: String
  val target: String
  /** `#Heading` or `^block`, with its mark. */
  val place: String
  val alias: String

  init {
    val whole = inner.substringBefore('|')
    val mark = whole.indexOfFirst { it == '#' || it == '^' }.let { if (it < 0) whole.length else it }
    reference = whole.trimmed()
    target = whole.substring(0, mark).trimmed()
    place = whole.substring(mark)
    alias = inner.substringAfter('|', "").trimmed()
  }

  companion object {
    /** Every link outside code. */
    fun all(text: String): List<WikiLink> {
      if ("[[" !in text) return emptyList()
      val code = codeRanges(text)
      val links = mutableListOf<WikiLink>()
      var skipped = 0
      var at = 0
      while (at + 1 < text.length) {
        if (text[at] != '[' || text[at + 1] != '[') {
          at++
          continue
        }
        var end = at + 2
        while (end < text.length && text[end] != '[' && text[end] != ']' && text[end] != '\n') end++
        if (!(end > at + 2 && end + 1 < text.length && text[end] == ']' && text[end + 1] == ']')) {
          at++
          continue
        }
        while (skipped < code.size && code[skipped].to <= at) skipped++
        if (skipped == code.size || at !in code[skipped]) links += WikiLink(at upTo end + 2, text.substring(at + 2, end))
        at = end + 2
      }
      return links
    }

    /**
     * `text` with links pointed elsewhere. `target` gives the new target for a
     * link, or null to leave it; its heading and shown text are kept. `resolver`
     * tells the target from the heading; without it the target ends at the first `#`.
     */
    fun retarget(text: String, resolver: LinkResolver? = null, target: (String) -> String?): String {
      val out = StringBuilder()
      var copied = 0
      for (link in all(text)) {
        val known = resolver?.split(link.reference)
        val name = known?.target ?: link.target
        if (name.isEmpty()) continue
        val next = target(name) ?: continue
        if (next == name) continue
        out.append(text, copied, link.range.from)
        out.append("[[").append(next).append(known?.place ?: link.place).append(if (link.alias.isEmpty()) "" else "|" + link.alias).append("]]")
        copied = link.range.to
      }
      return if (copied == 0) text else out.append(text, copied, text.length).toString()
    }

    private fun isTick(char: Char) = char == '`' || char == '~'

    /** Fenced blocks and code spans, where `[[` is just text. */
    internal fun codeRanges(text: String): List<Range> {
      if (text.none(::isTick)) return emptyList()
      val ranges = mutableListOf<Range>()
      var fenceMark = ' '
      var fenceCount = 0
      var fenceStart = -1
      var start = 0
      while (start <= text.length) {
        val end = text.indexOf('\n', start).let { if (it < 0) text.length else it }
        var at = start
        while (at < end && at - start < 3 && text[at] == ' ') at++
        var run = at
        while (run < end && text[run] == text[at] && isTick(text[at])) run++
        if (fenceStart >= 0) {
          if (run - at >= fenceCount && text[at] == fenceMark && (run until end).all { text[it].isSpace() }) {
            ranges += fenceStart upTo end
            fenceStart = -1
          }
        } else if (run - at >= 3) {
          fenceMark = text[at]
          fenceCount = run - at
          fenceStart = start
        } else codeSpans(text, start, end, ranges)
        start = end + 1
      }
      if (fenceStart >= 0) ranges += fenceStart upTo text.length
      return ranges
    }

    private fun codeSpans(text: String, from: Int, to: Int, ranges: MutableList<Range>) {
      var at = from
      while (at < to) {
        if (text[at] != '`') {
          at++
          continue
        }
        var open = at
        while (open < to && text[open] == '`') open++
        var close = open
        while (close < to && text[close] != '`') close++
        var end = close
        while (end < to && text[end] == '`' && end - close < open - at) end++
        if (end - close == open - at) {
          ranges += at upTo end
          at = end
        } else {
          // The run closes itself halfway.
          val half = (open - at) / 2
          if (half > 0) ranges += at upTo at + 2 * half
          at += maxOf(1, 2 * half)
        }
      }
    }
  }
}

/** Which note a link points to. Among notes sharing a title, the first in `notes`. */
class LinkResolver(notes: Iterable<Note>) {
  private val byPath = HashMap<String, String>()
  private val byTitle = HashMap<String, String>()

  init {
    for (note in notes) {
      fun add(key: String, map: HashMap<String, String>) {
        if (key.isNotEmpty()) map.putIfAbsent(key, note.id)
      }
      add(key(if (note.folder.isEmpty()) note.title else note.folder + "/" + note.title), byPath)
      add(key(note.path.removeSuffix(".md")), byPath)
      add(key(note.title), byTitle)
    }
  }

  /** The id of the note. A full path wins over a bare title. */
  fun resolve(target: String): String? = split(target).id

  internal class Split(val id: String?, val target: String, val place: String)

  /**
   * The note, and where in the reference its name ends. The longest name that
   * is a note's wins, so a title with a `#` in it matches, with or without a
   * heading after it.
   */
  internal fun split(reference: String): Split {
    var end = reference.length
    while (end > 0) {
      val key = key(reference.substring(0, end))
      if (key.isNotEmpty()) (byPath[key] ?: byTitle[key])?.let { return Split(it, reference.substring(0, end).trimmed(), reference.substring(end)) }
      end = reference.substring(0, end).indexOfLast { it == '#' || it == '^' }
    }
    val target = withoutPlace(reference)
    return Split(null, target.trimmed(), reference.substring(target.length))
  }

  companion object {
    /** `folder/title`, however it's spelled: `\` as `/`, parts trimmed, lowercase. */
    fun key(value: String): String = value.split('/', '\\').map { it.trimmed() }.filter { it.isNotEmpty() }.joinToString("/").lower()

    /** `Title#Heading` names a place in a note. */
    internal fun withoutPlace(target: String): String = target.takeWhile { it != '#' && it != '^' }
  }
}

object NoteLinks {
  private fun canLink(text: String) = text.isNotEmpty() && text.none { it in "[]|\n" }

  /**
   * What goes between the brackets for a note: its title, or `folder/title`
   * when another note shares it. Null when it can't be a link's target.
   */
  fun target(note: Note, notes: Iterable<Note>): String? {
    val key = LinkResolver.key(note.title)
    return target(note, notes.any { it.id != note.id && LinkResolver.key(it.title) == key })
  }

  private fun target(note: Note, isShared: Boolean): String? {
    val title = note.title.trimmed()
    if (!canLink(title)) return null
    val text = if (isShared && note.folder.isNotEmpty()) "${note.folder}/$title" else title
    return text.takeIf(::canLink)
  }

  /** `link`: what goes between the brackets. */
  data class Suggestion(val id: String, val title: String, val folder: String, val link: String)

  /**
   * The notes to offer after `[[`: titles that start with what's typed first,
   * then a word in the title, then anywhere in `folder/title`; in the order of
   * `notes` within each.
   */
  fun suggestions(notes: List<Note>, query: String, excluding: String? = null, limit: Int = 8): List<Suggestion> {
    val needle = LinkResolver.key(query)
    val titles = notes.groupingBy { LinkResolver.key(it.title) }.eachCount()
    val ranked = List(4) { mutableListOf<Suggestion>() }
    for (note in notes) {
      if (note.id == excluding) continue
      val title = LinkResolver.key(note.title)
      val path = LinkResolver.key(if (note.folder.isEmpty()) note.title else note.folder + "/" + note.title)
      val rank =
        when {
          needle.isEmpty() -> 3
          title == needle || path == needle -> 0
          title.startsWith(needle) || path.startsWith(needle) -> 1
          title.split { it.isSpace() || it in "-_.,:;/" }.any { it.startsWith(needle) } -> 2
          needle in path -> 3
          else -> continue
        }
      val link = target(note, (titles[title] ?: 0) > 1) ?: continue
      ranked[rank] += Suggestion(note.id, note.title, note.folder, link)
    }
    return ranked.flatten().take(limit)
  }

  data class Place(val folder: String, val title: String)

  /** Where the note a link to a missing note creates goes. */
  fun place(target: String): Place? {
    val parts = LinkResolver.withoutPlace(target).split('/', '\\').map { it.trimmed() }.filter { it.isNotEmpty() && it != "." && it != ".." }
    return if (parts.isEmpty()) null else Place(parts.dropLast(1).joinToString("/"), parts.last())
  }
}

/** The pieces between the characters `isBreak` says yes to. */
internal inline fun String.split(isBreak: (Char) -> Boolean): List<String> {
  val out = mutableListOf<String>()
  var start = 0
  for (at in 0..length) {
    if (at == length || isBreak(this[at])) {
      if (at > start) out += substring(start, at)
      start = at + 1
    }
  }
  return out
}
