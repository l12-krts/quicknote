package com.l12.quicknote.core

import java.text.Normalizer

/** Paths inside a vault: relative, `/` between the parts. */
object VaultPath {
  const val ATTACHMENTS = "attachments"
  const val TRASH = ".trash"

  fun join(vararg parts: String): String =
    parts.flatMap { it.split('/', '\\') }.filter { it.isNotEmpty() && it != "." }.joinToString("/")

  fun parent(path: String): String = path.substringBeforeLast('/', "")

  fun name(path: String): String = path.substringAfterLast('/')

  fun isNote(path: String): Boolean = path.endsWith(".md", ignoreCase = true)

  /** A file name as (stem, extension with its dot). */
  internal fun splitExtension(name: String): Pair<String, String> {
    val dot = name.lastIndexOf('.')
    return if (dot > 0) name.substring(0, dot) to name.substring(dot) else name to ""
  }

  /** A note's title: its file name without `.md`. */
  fun title(path: String): String = name(path).let { if (isNote(it)) it.dropLast(3) else it }

  fun note(folder: String, title: String): String = join(folder, safeSegment(title) + ".md")

  /**
   * The identity of a path: Windows and macOS ignore letter case and Unicode
   * normalization in file names, and so does the server.
   */
  fun key(path: String): String =
    if (path.all { it < '\u0080' }) path.lower() else Normalizer.normalize(path, Normalizer.Form.NFC).lower()

  /** `path` itself or anything inside it. */
  fun isInside(path: String, folder: String): Boolean = key(path).startsWith(key(folder) + "/")

  internal fun isReservedOnWindows(stem: String): Boolean {
    val name = stem.lower()
    return name in setOf("con", "prn", "aux", "nul") ||
      (name.length == 4 && (name.startsWith("com") || name.startsWith("lpt")) && name[3] in '1'..'9')
  }

  /** A name that is safe as one file or folder name on every system. */
  fun safeSegment(value: String, fallback: String = "Untitled"): String {
    fun stripEdges(text: String) = text.trimmed().trimEnd('.', ' ')
    val cleaned = buildString {
      for (char in value) {
        if (char == '/' || char == '\\') append('-') else if (char !in "<>:\"|?*" && char > '\u001F') append(char)
      }
    }
    val segment = stripEdges(stripEdges(cleaned).prefixCodePoints(120)).trimStart('.')
    if (segment.isEmpty()) return fallback
    val stem = segment.substringBefore('.')
    return if (isReservedOnWindows(stem.trimmed())) stem + "_" + segment.drop(stem.length) else segment
  }

  /** A folder someone typed, each part safe as a name. */
  fun safeFolder(value: String): String = value.split('/', '\\').map { safeSegment(it, "") }.filter { it.isNotEmpty() }.joinToString("/")

  /** `name` inside `folder`, numbered (` 1`, ` 2`, …) until its key isn't taken. */
  fun unique(folder: String, name: String, taken: Set<String>): String {
    val (stem, ext) = splitExtension(name)
    var candidate = join(folder, name)
    var n = 1
    while (key(candidate) in taken) candidate = join(folder, "$stem ${n++}$ext")
    return candidate
  }

  /** A Markdown link destination for a path: in `<angle brackets>` when it needs them. */
  fun markdownDestination(path: String): String {
    val needsBrackets = path.isEmpty() || path.any { it in "()<>" || it.isSpace() }
    return if (needsBrackets) "<" + path.replace("<", "%3C").replace(">", "%3E") + ">" else path
  }

  /** The inverse: a destination as written in a link, as a path or URL. */
  fun destinationValue(destination: String): String {
    val value = destination.trimmed()
    if (value.length >= 2 && value.startsWith("<") && value.endsWith(">")) return value.substring(1, value.length - 1)
    return value.words().firstOrNull() ?: ""
  }

  /** `%20` and the like as the characters they stand for; the text itself when it isn't valid. */
  fun percentDecoded(text: String): String {
    if ('%' !in text) return text
    val out = java.io.ByteArrayOutputStream()
    var at = 0
    while (at < text.length) {
      if (text[at] == '%') {
        if (at + 3 > text.length) return text
        val value = text.substring(at + 1, at + 3).toIntOrNull(16) ?: return text
        out.write(value)
        at += 3
      } else {
        val next = if (text[at].isHighSurrogate() && at + 1 < text.length) at + 2 else at + 1
        out.write(text.substring(at, next).toByteArray())
        at = next
      }
    }
    return decodeUTF8(out.toByteArray()) ?: text
  }
}
