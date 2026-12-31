package com.l12.quicknote.core

import java.text.Normalizer

/**
 * Which files of a vault sync, and the rules a synced path must follow: the
 * same as the server's (server/src/paths.rs), so every system can hold it.
 */
object SyncPath {
  private const val MAX_PATH_BYTES = 1024
  private const val MAX_SEGMENT_BYTES = 255
  private const val MAX_DEPTH = 32
  private const val FORBIDDEN = "<>:\"|?*\\"
  /** Files systems and other apps leave behind, never the user's. */
  private val junk = setOf(".ds_store", "thumbs.db", "desktop.ini", "ehthumbs.db", "icon\r")

  /**
   * Is the file at `a` spelled differently at `b` (the same key)? Only the
   * file's own name counts, and Unicode normalization alone is no difference.
   */
  internal fun respelled(a: String, b: String): Boolean {
    fun name(path: String) = Normalizer.normalize(VaultPath.name(path), Normalizer.Form.NFC)
    return name(a) != name(b)
  }

  /** Why a path can't be synced, or null if it can. */
  fun problem(path: String): String? {
    if (path.isEmpty()) return "empty path"
    if (path.toByteArray().size > MAX_PATH_BYTES) return "path too long"
    val segments = path.split('/')
    if (segments.size > MAX_DEPTH) return "path too deep"
    for (segment in segments) {
      if (segment.isEmpty()) return "empty segment"
      if (segment.toByteArray().size > MAX_SEGMENT_BYTES) return "name too long"
      if (segment.startsWith('.')) return "hidden name"
      if (segment.last() == '.' || segment.last() == ' ') return "name ends with a dot or space"
      if (segment.any { it in FORBIDDEN || it.isISOControl() }) return "character other systems refuse"
      if (VaultPath.isReservedOnWindows(segment.substringBefore('.').trimEnd())) return "name reserved on Windows"
    }
    return null
  }

  /** The app's own or the system's files, never synced. */
  fun isExcluded(path: String): Boolean {
    val segments = path.split('/')
    val name = segments.last().lower()
    if (segments.any { it.startsWith('.') || it == "node_modules" }) return true
    return name.endsWith(".qn-tmp") || name in junk || name.startsWith("~$")
  }

  /** Can the file be merged line by line (else both versions are kept)? */
  internal fun isMergeable(path: String): Boolean = listOf(".md", ".markdown", ".txt").any { path.endsWith(it, ignoreCase = true) }

  /** "Plan.md" → "Plan (conflict Laptop 2026-12-06).md", numbered when taken. */
  internal fun conflictName(path: String, device: String, at: Long, taken: Set<String>): String {
    val (stem, ext) = VaultPath.splitExtension(VaultPath.name(path))
    val who = device.filter { it !in FORBIDDEN && it != '/' && it > '\u001F' }.trimmed().prefixCodePoints(40).ifEmpty { "device" }
    val label = "conflict $who ${Stamp.text(at).take(10)}"
    return firstFree(taken) { n -> VaultPath.join(VaultPath.parent(path), "$stem ($label${if (n > 1) " $n" else ""})$ext") }
  }

  /** "Untitled.md" → "Untitled 1.md", the first free one. */
  internal fun freeName(path: String, taken: Set<String>): String {
    val (stem, ext) = VaultPath.splitExtension(VaultPath.name(path))
    return firstFree(taken) { n -> VaultPath.join(VaultPath.parent(path), "$stem $n$ext") }
  }

  internal fun firstFree(taken: Set<String>, name: (Int) -> String): String =
    generateSequence(1) { it + 1 }.map(name).first { VaultPath.key(it) !in taken }
}
