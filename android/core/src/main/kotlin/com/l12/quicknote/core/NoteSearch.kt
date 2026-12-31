package com.l12.quicknote.core

import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import kotlinx.coroutines.yield

/** Searching notes by title (fuzzy) and text (every word present). */
object NoteSearch {
  /** `offsets`: the matched characters. */
  class Match(val score: Double, val offsets: List<Int>)

  /** `ranges`: the words that matched, in `text`. */
  data class Excerpt(val text: String, val ranges: List<Range>)

  data class Result(val id: String, val score: Double, val titleOffsets: List<Int>, val excerpt: Excerpt?)

  /** Lowercase, each character where it was. */
  internal fun lowered(text: String): String {
    val chars = CharArray(text.length)
    for (at in text.indices) {
      val char = text[at]
      chars[at] = if (char < '\u0080') (if (char in 'A'..'Z') char + 32 else char) else char.lowercaseChar()
    }
    return String(chars)
  }

  private fun isSeparator(char: Char) = char.isSpace() || char in "-_/."

  /**
   * All of `query`'s characters in `text`, in order. Word starts, runs and
   * early matches score higher; an exact prefix wins outright.
   */
  fun fuzzy(query: String, text: String): Match? {
    val lower = lowered(text)
    val wanted = lowered(query.words().joinToString(" "))
    if (wanted.isEmpty()) return Match(0.0, emptyList())
    val length = text.length * 0.1

    val whole = lower.indexOf(wanted)
    if (whole >= 0) {
      val isWord = whole == 0 || isSeparator(text[whole - 1])
      val score = 1000.0 - whole * 2 + (if (isWord) 300 else 0) + (if (whole == 0) 400 else 0) - length
      return Match(score, (whole until whole + wanted.length).toList())
    }

    val offsets = mutableListOf<Int>()
    var score = 0.0
    var from = 0
    for (char in wanted) {
      if (char == ' ') continue
      val at = lower.indexOf(char, from)
      if (at < 0) return null
      val isCapital = at > 0 && text[at] != lower[at] && text[at - 1] == lower[at - 1]
      val isWordStart = at == 0 || isSeparator(text[at - 1]) || isCapital
      score += 10 + (if (offsets.lastOrNull() == at - 1) 15 else 0) + (if (isWordStart) 20 else 0) - minOf(at - from, 10)
      offsets += at
      from = at + 1
    }
    return Match(score - length, offsets)
  }

  /** A short piece of `text` around the first of `terms`. */
  internal fun excerpt(text: String, lower: String, terms: List<String>, radius: Int = 40): Excerpt? {
    val first = terms.map { lower.indexOf(it) }.filter { it >= 0 }.minOrNull() ?: return null
    var start = maxOf(0, first - radius)
    if (start > 0) (start until first).firstOrNull { text[it].isSpace() }?.let { start = it + 1 }
    var end = minOf(text.length, first + radius * 3)
    // Never half a character.
    if (text[start].isLowSurrogate()) start++
    if (end < text.length && text[end].isLowSurrogate()) end--
    val shown = (if (start > 0) "…" else "") + text.substring(start, end).words().joinToString(" ") + (if (end < text.length) "…" else "")
    val shownLower = lowered(shown)
    val ranges = terms.flatMap { term ->
      generateSequence(shownLower.indexOf(term)) { shownLower.indexOf(term, it + term.length) }.takeWhile { it >= 0 }.map { it upTo it + term.length }
    }
    return Excerpt(shown, ranges.sortedBy { it.from })
  }
}

/**
 * Keeps notes' plain text between searches, so typing in the search field
 * reads only the notes that changed.
 */
class NoteSearcher {
  private class Entry(val content: String, val text: String, val lower: String)

  private val entries = HashMap<String, Entry>()
  private val lock = Mutex()

  /** Best first. */
  suspend fun search(notes: List<Note>, query: String, limit: Int = 100): List<NoteSearch.Result> = withContext(Dispatchers.Default) {
    lock.withLock {
      val wanted = query.trimmed()
      if (wanted.isEmpty()) return@withLock emptyList()
      val terms = wanted.words().map(NoteSearch::lowered)
      val results = mutableListOf<Pair<NoteSearch.Result, Long>>()
      for ((index, note) in notes.withIndex()) {
        if (index % 50 == 0) yield()
        val title = NoteSearch.fuzzy(wanted, note.title)
        val path = if (title == null && note.folder.isNotEmpty()) NoteSearch.fuzzy(wanted, note.folder + "/" + note.title) else null
        val entry = entry(note)
        val isInText = terms.all { it in entry.lower }
        if (title == null && path == null && !isInText) continue
        val score = (title?.let { it.score + 500 } ?: path?.score ?: 0.0) + (if (isInText) 100 else 0)
        val excerpt = if (isInText) NoteSearch.excerpt(entry.text, entry.lower, terms) else null
        results += NoteSearch.Result(note.id, score, title?.offsets ?: emptyList(), excerpt) to note.modified
      }
      results.sortedWith(compareByDescending<Pair<NoteSearch.Result, Long>> { it.first.score }.thenByDescending { it.second }).take(limit).map { it.first }
    }
  }

  private fun entry(note: Note): Entry {
    entries[note.id]?.let { if (it.content == note.content) return it }
    val text = PlainText.all(note.content)
    return Entry(note.content, text, NoteSearch.lowered(text)).also { entries[note.id] = it }
  }
}
