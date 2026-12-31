package com.l12.quicknote.core

// Line diffs and three-way merges, for sync: two devices changed the same note
// since they last agreed on it (the base). Changes to different lines merge;
// changes to the same lines that differ are a conflict, shown between markers.
// The same rules as the desktop app's merge3.js: both sides of a sync must
// come to the same result.

data class MergeResult(val clean: Boolean, val text: String, val conflicts: Int)

object MergeMarkers {
  const val OURS = "<<<<<<< This device"
  const val SEPARATOR = "======="
  const val THEIRS = ">>>>>>> Other device"
}

/** `a[a]` became `b[b]`. */
internal data class Hunk(val a: Range, val b: Range)

// Diff

/**
 * Past this many differences a diff stops looking for the shortest edit and
 * calls the rest one change: still correct, just coarser.
 */
private const val MAX_EDIT_DISTANCE = 2000

/** Lines with their breaks. */
internal fun splitLines(text: String): List<String> {
  val lines = mutableListOf<String>()
  var start = 0
  while (start < text.length) {
    val end = text.indexOf('\n', start).let { if (it < 0) text.length else it + 1 }
    lines += text.substring(start, end)
    start = end
  }
  return lines
}

/** Myers' O(ND) diff over arrays of ids: the changed regions, in order. */
private fun diff(a: IntArray, b: IntArray): List<Hunk> {
  var start = 0
  while (start < a.size && start < b.size && a[start] == b[start]) start++
  var endA = a.size
  var endB = b.size
  while (endA > start && endB > start && a[endA - 1] == b[endB - 1]) {
    endA--
    endB--
  }
  val n = endA - start
  val m = endB - start
  if (n == 0 && m == 0) return emptyList()
  val whole = listOf(Hunk(start upTo endA, start upTo endB))
  if (n == 0 || m == 0) return whole

  val most = n + m
  val offset = most + 1
  val v = IntArray(2 * most + 3)
  val trace = mutableListOf<IntArray>()
  var found = -1
  search@ for (d in 0..minOf(most, MAX_EDIT_DISTANCE)) {
    trace += v.copyOfRange(offset - d - 1, minOf(v.size, offset + d + 2))
    for (k in -d..d step 2) {
      val down = k == -d || (k != d && v[offset + k - 1] < v[offset + k + 1])
      var x = if (down) v[offset + k + 1] else v[offset + k - 1] + 1
      var y = x - k
      while (x < n && y < m && a[start + x] == b[start + y]) {
        x++
        y++
      }
      v[offset + k] = x
      if (x >= n && y >= m) {
        found = d
        break@search
      }
    }
  }
  if (found < 0) return whole

  // Back through the trace, collecting the matched diagonals.
  val matches = mutableListOf<Pair<Int, Int>>()
  var x = n
  var y = m
  for (d in found downTo 0) {
    val saved = trace[d]
    fun at(k: Int) = saved[k + d + 1]
    val k = x - y
    val previousK = if (k == -d || (k != d && at(k - 1) < at(k + 1))) k + 1 else k - 1
    val previousX = if (d == 0) 0 else at(previousK)
    val previousY = if (d == 0) 0 else previousX - previousK
    while (x > previousX && y > previousY) {
      matches += x - 1 to y - 1
      x--
      y--
    }
    x = previousX
    y = previousY
  }

  val hunks = mutableListOf<Hunk>()
  var ai = 0
  var bi = 0
  for ((ma, mb) in matches.asReversed()) {
    if (ma > ai || mb > bi) hunks += Hunk(start + ai upTo start + ma, start + bi upTo start + mb)
    ai = ma + 1
    bi = mb + 1
  }
  if (ai < n || bi < m) hunks += Hunk(start + ai upTo start + n, start + bi upTo start + m)
  return hunks
}

private class Interner {
  private val ids = HashMap<String, Int>()

  operator fun invoke(pieces: List<String>) = IntArray(pieces.size) { ids.getOrPut(pieces[it]) { ids.size } }
}

internal fun diff(a: List<String>, b: List<String>): List<Hunk> {
  val intern = Interner()
  return diff(intern(a), intern(b))
}

/** The lines of `text` that `other` doesn't have, by number. */
fun changedLines(text: String, other: String): Set<Int> = diff(other.split('\n'), text.split('\n')).flatMapTo(HashSet()) { it.b.toIntRange() }

// Merge

private sealed interface Region {
  class Settled(val pieces: List<String>) : Region
  class Conflict(val base: List<String>, val ours: List<String>, val theirs: List<String>) : Region
}

private fun List<String>.piece(range: Range) = subList(range.from, range.to)
private fun List<String>.text() = joinToString("")
private fun List<String>.withBreak() = if (isEmpty() || last().endsWith('\n')) this else dropLast(1) + (last() + "\n")

private class SidedHunk(val hunk: Hunk, val isOurs: Boolean) {
  /**
   * Overlapping changes from different sides clash, and so do two insertions
   * at the same place. One right before or after a changed range doesn't.
   */
  fun clashes(other: SidedHunk): Boolean {
    val x = hunk.a
    val y = other.hunk.a
    return (x.from < y.to && y.from < x.to) || (x.isEmpty && y.isEmpty && x.from == y.from)
  }
}

private fun sideText(lines: List<String>, base: List<String>, hunks: List<SidedHunk>, range: Range): List<String> {
  val out = mutableListOf<String>()
  var at = range.from
  for (sided in hunks) {
    out += base.subList(at, sided.hunk.a.from)
    out += lines.piece(sided.hunk.b)
    at = sided.hunk.a.to
  }
  return out + base.subList(at, range.to)
}

private class Group(var range: Range, val hunks: MutableList<SidedHunk>)

private fun mergeRegions(base: List<String>, ours: List<String>, theirs: List<String>): List<Region> {
  val intern = Interner()
  val baseIDs = intern(base)
  val tagged = (diff(baseIDs, intern(ours)).map { SidedHunk(it, true) } + diff(baseIDs, intern(theirs)).map { SidedHunk(it, false) })
    .sortedWith(compareBy({ it.hunk.a.from }, { it.hunk.a.to }, { !it.isOurs }))

  // Changes that clash, directly or through one another, form one group.
  val groups = mutableListOf<Group>()
  for (sided in tagged) {
    val group = groups.lastOrNull()
    if (group != null && (group.hunks.any { it.isOurs != sided.isOurs && it.clashes(sided) } || sided.hunk.a.from < group.range.to)) {
      group.hunks += sided
      group.range = group.range.from upTo maxOf(group.range.to, sided.hunk.a.to)
    } else groups += Group(sided.hunk.a, mutableListOf(sided))
  }

  val regions = mutableListOf<Region>()
  fun keep(lines: List<String>) {
    if (lines.isNotEmpty()) regions += Region.Settled(lines)
  }
  var at = 0
  for (group in groups) {
    keep(base.subList(at, group.range.from))
    val (mine, others) = group.hunks.partition { it.isOurs }
    val o = sideText(ours, base, mine, group.range)
    val t = sideText(theirs, base, others, group.range)
    if (others.isEmpty() || o == t) {
      regions += Region.Settled(o)
    } else if (mine.isEmpty()) {
      regions += Region.Settled(t)
    } else {
      // Lines both sides agree on at the edges stay outside the markers.
      var head = 0
      while (head < o.size && head < t.size && o[head] == t[head]) head++
      var tail = 0
      while (tail < o.size - head && tail < t.size - head && o[o.size - 1 - tail] == t[t.size - 1 - tail]) tail++
      keep(o.subList(0, head))
      regions += Region.Conflict(base.piece(group.range), o.subList(head, o.size - tail), t.subList(head, t.size - tail))
      keep(o.subList(o.size - tail, o.size))
    }
    at = group.range.to
  }
  keep(base.subList(at, base.size))
  return regions
}

private fun usesCRLF(text: String): Boolean {
  val crlf = text.indices.count { text[it] == '\n' && it > 0 && text[it - 1] == '\r' }
  return crlf > 0 && crlf >= text.count { it == '\n' } - crlf
}

private fun crlfToLF(text: String) = text.replace("\r\n", "\n")

/** The plain three-way merge, by lines. */
fun merge3(base: String, ours: String, theirs: String): MergeResult {
  if (ours == theirs) return MergeResult(true, ours, 0)
  val out = StringBuilder()
  var conflicts = 0
  for (region in mergeRegions(splitLines(crlfToLF(base)), splitLines(crlfToLF(ours)), splitLines(crlfToLF(theirs)))) {
    when (region) {
      is Region.Settled -> out.append(region.pieces.text())
      is Region.Conflict -> {
        conflicts++
        out.append(MergeMarkers.OURS).append('\n').append(region.ours.withBreak().text())
        out.append(MergeMarkers.SEPARATOR).append('\n').append(region.theirs.withBreak().text())
        out.append(MergeMarkers.THEIRS).append('\n')
      }
    }
  }
  val text = if (usesCRLF(ours) || (ours.isEmpty() && usesCRLF(theirs))) out.toString().replace("\n", "\r\n") else out.toString()
  return MergeResult(conflicts == 0, text, conflicts)
}

// Settling what a line merge can't

private const val MAX_WORD_MERGE = 20000

private fun isMark(point: Int) =
  when (Character.getType(point).toByte()) {
    Character.NON_SPACING_MARK, Character.COMBINING_SPACING_MARK, Character.ENCLOSING_MARK -> true
    else -> false
  }

private fun isWordPoint(point: Int) =
  when (Character.getType(point).toByte()) {
    Character.UPPERCASE_LETTER, Character.LOWERCASE_LETTER, Character.TITLECASE_LETTER, Character.MODIFIER_LETTER, Character.OTHER_LETTER,
    Character.DECIMAL_DIGIT_NUMBER, Character.LETTER_NUMBER, Character.OTHER_NUMBER -> true
    else -> false
  }

/**
 * Words, single spaces and signs. Scripts written without spaces go by
 * character: a sentence there would otherwise be one word.
 */
internal fun mergeWords(text: String): List<String> {
  val out = mutableListOf<String>()
  var start = 0
  var at = 0
  var kind = 'o'
  while (at < text.length) {
    val point = text.codePointAt(at)
    val next = if (isUnspaced(point)) 'u' else if (isWordPoint(point) || isMark(point) || point == '_'.code) 'w' else 'o'
    if (!(next == 'w' && (kind == 'w' || (kind == 'u' && isMark(point))))) {
      if (at > start) out += text.substring(start, at)
      start = at
      kind = next
    }
    at += Character.charCount(point)
  }
  if (at > start) out += text.substring(start, at)
  return out
}

/** How much of the base's words a side's edit left alone, 0 to 1. */
private fun keptWords(base: List<String>, side: List<String>): Double {
  val isWord = base.map { piece -> piece.codePoints().anyMatch(::isWordPoint) }
  val total = isWord.count { it }
  if (total == 0) return 0.0
  val gone = diff(base, side).sumOf { hunk -> hunk.a.toIntRange().count { isWord[it] } }
  return 1 - gone.toDouble() / total
}

/**
 * Two edits of the same lines that touch different words of them: both
 * applied. Null when they touch the same words, or when a side rewrote most of
 * the text (matching what little is left would shuffle two sentences).
 */
private fun mergeWords(region: Region.Conflict): String? {
  val texts = listOf(region.base, region.ours, region.theirs).map { it.text() }
  if (texts.any { it.trimmed().isEmpty() || it.length > MAX_WORD_MERGE }) return null
  val (base, ours, theirs) = texts.map(::mergeWords)
  if (keptWords(base, ours) < 0.5 || keptWords(base, theirs) < 0.5) return null
  return mergeRegions(base, ours, theirs).map { (it as? Region.Settled ?: return null).pieces.text() }.text()
}

private val listMark = Regex("""^\s*(?:[-*+]|[0-9]+[.)])?\s*(?:\[[ xX]]\s*)?""")

/**
 * Both sides added lines at the same place: both stay, the other side's first
 * since it was there first. Null when one looks like an unfinished copy of the
 * other.
 */
private fun keepBothAdded(region: Region.Conflict): String? {
  fun first(lines: List<String>) = (lines.firstOrNull() ?: "").replaceFirst(listMark, "").trimmed()
  val o = first(region.ours)
  val t = first(region.theirs)
  if (o.isNotEmpty() && t.isNotEmpty() && (o.startsWith(t) || t.startsWith(o))) return null
  return region.theirs.withBreak().text() + region.ours.withBreak().text()
}

/**
 * `merge3`, going further before it calls something a conflict: edits to
 * different words of the same lines are both applied, and lines both sides
 * added at the same place are both kept.
 */
fun mergeText(base: String, ours: String, theirs: String): MergeResult {
  val plain = merge3(base, ours, theirs)
  if (plain.clean || base.isEmpty() || ours.isEmpty() || theirs.isEmpty()) return plain
  val (b, o, t) = listOf(base, ours, theirs).map { splitLines(crlfToLF(it) + if (it.endsWith('\n')) "" else "\n") }
  val out = StringBuilder()
  for (region in mergeRegions(b, o, t)) {
    out.append(
      when (region) {
        is Region.Settled -> region.pieces.text()
        is Region.Conflict -> (if (region.base.isEmpty()) keepBothAdded(region) else mergeWords(region)) ?: return plain
      })
  }
  // The final line break comes from the side that changed it.
  val ended = if (ours.endsWith('\n') != base.endsWith('\n')) ours.endsWith('\n') else theirs.endsWith('\n')
  val text = if (!ended) out.toString().removeSuffix("\n") else out.toString()
  return MergeResult(true, if (usesCRLF(ours)) text.replace("\n", "\r\n") else text, 0)
}

/** Does a text still hold conflict markers (an edited merge left half done)? */
fun hasConflictMarkers(text: String): Boolean {
  val lines = text.withUnixLineBreaks.split('\n')
  return lines.any { it.startsWith("<<<<<<< ") } && MergeMarkers.SEPARATOR in lines && lines.any { it.startsWith(">>>>>>> ") }
}

// Edits for an open editor

/** A replacement in a text, in offsets of the text before any of them. */
data class TextEdit(val range: Range, val insert: String)

/**
 * `a` → `b` as separate small edits, in order, so a caret between two of them
 * stays with its text.
 */
fun textEdits(a: String, b: String): List<TextEdit> {
  val old = splitLines(a)
  val new = splitLines(b)
  var line = 0
  var at = 0
  return diff(old, new).map { hunk ->
    while (line < hunk.a.from) at += old[line++].length
    val edit = smallestEdit(old.piece(hunk.a).text(), new.piece(hunk.b).text())
    TextEdit(edit.range.moved(at), edit.insert)
  }
}

/** The smallest single edit that turns `a` into `b`. */
internal fun smallestEdit(a: String, b: String): TextEdit {
  var from = 0
  while (from < a.length && from < b.length && a[from] == b[from]) from++
  var endA = a.length
  var endB = b.length
  while (endA > from && endB > from && a[endA - 1] == b[endB - 1]) {
    endA--
    endB--
  }
  // Never split a surrogate pair.
  if (from > 0 && a[from - 1].isHighSurrogate()) from--
  if (endA < a.length && a[endA].isLowSurrogate()) {
    endA++
    endB++
  }
  return TextEdit(from upTo endA, b.substring(from, endB))
}

// Scripts written without spaces between words

private fun isUnspaced(point: Int): Boolean {
  if (point < 0xE00) return false
  var low = 0
  var high = unspaced.size / 2
  while (low < high) {
    val middle = (low + high) / 2
    if (unspaced[2 * middle + 1] < point) low = middle + 1 else high = middle
  }
  return low < unspaced.size / 2 && point in unspaced[2 * low]..unspaced[2 * low + 1]
}

/** Han, Hiragana, Katakana, Thai, Lao, Khmer and Myanmar: the first and last of each range. */
private val unspaced = intArrayOf(
  0xE01, 0xE3A, 0xE40, 0xE5B, 0xE81, 0xE82, 0xE84, 0xE84, 0xE86, 0xE8A, 0xE8C, 0xEA3, 0xEA5, 0xEA5, 0xEA7, 0xEBD, 0xEC0, 0xEC4,
  0xEC6, 0xEC6, 0xEC8, 0xECE, 0xED0, 0xED9, 0xEDC, 0xEDF, 0x1000, 0x109F, 0x1780, 0x17DD, 0x17E0, 0x17E9, 0x17F0, 0x17F9, 0x19E0, 0x19FF,
  0x2E80, 0x2E99, 0x2E9B, 0x2EF3, 0x2F00, 0x2FD5, 0x3005, 0x3005, 0x3007, 0x3007, 0x3021, 0x3029, 0x3038, 0x303B, 0x3041, 0x3096,
  0x309D, 0x309F, 0x30A1, 0x30FA, 0x30FD, 0x30FF, 0x31F0, 0x31FF, 0x32D0, 0x32FE, 0x3300, 0x3357, 0x3400, 0x4DBF, 0x4E00, 0x9FFF,
  0xA9E0, 0xA9FE, 0xAA60, 0xAA7F, 0xF900, 0xFA6D, 0xFA70, 0xFAD9, 0xFF66, 0xFF6F, 0xFF71, 0xFF9D, 0x116D0, 0x116E3, 0x16FE2, 0x16FE3,
  0x16FF0, 0x16FF6, 0x1AFF0, 0x1AFF3, 0x1AFF5, 0x1AFFB, 0x1AFFD, 0x1AFFE, 0x1B000, 0x1B122, 0x1B132, 0x1B132, 0x1B150, 0x1B152,
  0x1B155, 0x1B155, 0x1B164, 0x1B167, 0x1F200, 0x1F200, 0x20000, 0x2A6DF, 0x2A700, 0x2B81D, 0x2B820, 0x2CEAD, 0x2CEB0, 0x2EBE0,
  0x2EBF0, 0x2EE5D, 0x2F800, 0x2FA1D, 0x30000, 0x3134A, 0x31350, 0x33479,
)
