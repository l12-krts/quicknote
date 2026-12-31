package com.l12.quicknote.core

import java.time.Instant
import java.time.LocalDate
import java.time.OffsetDateTime
import java.time.ZoneOffset
import java.time.format.DateTimeFormatter
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull

/** A note in an open vault. A value: an edit makes a new one. */
data class Note(
  val id: String,
  /** Where its file is in the vault; the file's name is the title. */
  val path: String,
  val content: String,
  val createdAt: String? = null,
  val updatedAt: String? = null,
  val isPinned: Boolean = false,
  /** The file's time, in milliseconds since 1970. */
  val mtime: Double = 0.0,
  /** New and still empty: it has no file until something is written. */
  val isDraft: Boolean = false,
) {
  constructor(id: String, path: String, file: NoteFile, mtime: Double) :
    this(id, path, file.content, file.meta.createdAt, file.meta.updatedAt, file.meta.pinned, mtime)

  val title: String = VaultPath.title(path)
  val folder: String = VaultPath.parent(path)

  /** When it was last edited, in milliseconds: what the notes are sorted by. */
  val modified: Long = Stamp.millis(updatedAt) ?: Stamp.millis(createdAt) ?: mtime.toLong()
  val created: Long = Stamp.millis(createdAt) ?: modified

  fun edited(content: String, at: Long) = copy(content = content, updatedAt = Stamp.text(at))

  /** Its file's text. */
  val encoded: String get() = NoteFile(NoteMeta(id, createdAt, updatedAt, isPinned), content).encoded()
}

/** What a note's first line carries, because a path can't. */
data class NoteMeta(val id: String? = null, val createdAt: String? = null, val updatedAt: String? = null, val pinned: Boolean = false)

/**
 * A note on disk: `<folder>/<title>.md`, starting with a one-line comment
 *
 *     <!-- quicknote: {"id":"n-…","createdAt":"…","updatedAt":"…"} -->
 *
 * then plain Markdown. The text must be the same, byte for byte, as what the
 * desktop app writes: sync compares hashes.
 */
data class NoteFile(val meta: NoteMeta, val content: String, val hasHeader: Boolean = true) {
  /** Deterministic: the same note always gives the same text. */
  fun encoded(): String {
    val fields = buildList {
      meta.id?.let { add("\"id\":" + quoted(it)) }
      meta.createdAt?.let { add("\"createdAt\":" + quoted(it)) }
      meta.updatedAt?.let { add("\"updatedAt\":" + quoted(it)) }
      if (meta.pinned) add("\"pinned\":true")
    }
    // '-->' can only occur inside a string, where '>' may be escaped.
    val json = fields.joinToString(",", "{", "}")
    return "<!-- quicknote: " + json.replace("-->", "--\\u003e") + " -->\n" + content
  }

  companion object {
    fun parse(raw: String): NoteFile {
      val body = raw.withUnixLineBreaks.removePrefix("\uFEFF")
      val (json, rest) = header(body) ?: return NoteFile(NoteMeta(), body, hasHeader = false)
      // A broken comment is still a header: dropped rather than shown.
      val fields = runCatching { Json.parseToJsonElement(json) }.getOrNull() as? JsonObject
      fun text(key: String) = (fields?.get(key) as? JsonPrimitive)?.takeIf { it.isString && it.content.isNotEmpty() }?.content
      val pinned = (fields?.get("pinned") as? JsonPrimitive)?.takeIf { !it.isString }?.booleanOrNull ?: false
      return NoteFile(NoteMeta(text("id"), text("createdAt"), text("updatedAt"), pinned), rest)
    }

    private fun header(text: String): Pair<String, String>? {
      if (!text.startsWith("<!--")) return null
      var at = 4
      while (at < text.length && (text[at] == ' ' || text[at] in '\t'..'\r')) at++
      if (!text.startsWith("quicknote:", at)) return null
      at += "quicknote:".length
      val end = text.indexOf("-->", at)
      if (end < 0) return null
      var rest = end + 3
      while (rest < text.length && (text[rest] == ' ' || text[rest] == '\t')) rest++
      if (rest < text.length && text[rest] == '\n') rest++
      return text.substring(at, end) to text.substring(rest)
    }

    /** A JSON string exactly as `JSON.stringify` writes it. */
    internal fun quoted(value: String) = buildString(value.length + 2) {
      append('"')
      for (char in value) {
        when (char) {
          '"' -> append("\\\"")
          '\\' -> append("\\\\")
          '\b' -> append("\\b")
          '\u000C' -> append("\\f")
          '\n' -> append("\\n")
          '\r' -> append("\\r")
          '\t' -> append("\\t")
          else -> if (char < ' ') append("\\u").append(char.code.toString(16).padStart(4, '0')) else append(char)
        }
      }
      append('"')
    }

    /** The id in a note file's first line, if it has one. */
    fun id(raw: String): String? = parse(raw).meta.id

    fun newID(now: Long = System.currentTimeMillis()): String {
      val letters = "0123456789abcdefghijklmnopqrstuvwxyz"
      return "n-" + now.toString(36) + String(CharArray(6) { letters.random() })
    }
  }
}

/** Times as the notes carry them: ISO 8601 with milliseconds, in UTC. */
object Stamp {
  private val format = DateTimeFormatter.ofPattern("yyyy-MM-dd'T'HH:mm:ss.SSS'Z'").withZone(ZoneOffset.UTC)

  fun text(millis: Long = System.currentTimeMillis()): String = format.format(Instant.ofEpochMilli(millis))

  fun millis(text: String?): Long? {
    if (text.isNullOrEmpty()) return null
    return runCatching { OffsetDateTime.parse(text).toInstant().toEpochMilli() }
      // "2026-12-01": midnight, UTC.
      .recoverCatching { LocalDate.parse(text).atStartOfDay().toInstant(ZoneOffset.UTC).toEpochMilli() }
      .getOrNull()
  }
}
