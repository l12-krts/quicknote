package com.l12.quicknote.core

import kotlin.math.roundToInt
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.doubleOrNull

/**
 * Ten colors; everything else is mixed from them. The same themes, and the
 * same theme files, as the desktop app.
 */
@Serializable
data class Theme(
  val name: String,
  val isDark: Boolean,
  private val colors: Map<String, ThemeColor>,
  /** The shape it was made with, if its file carries one. */
  val shape: Shape? = null,
) {
  enum class Key(val id: String, val label: String) {
    BACKGROUND("bg", "Background"),
    SURFACE("surface", "Cards and lists"),
    SURFACE2("surface2", "Raised surfaces"),
    TEXT("text", "Text"),
    TEXT_SOFT("textSoft", "Secondary text"),
    MUTED("muted", "Hints and marks"),
    BORDER("border", "Lines"),
    ACCENT("accent", "Accent"),
    ACCENT_SOFT("accentSoft", "Soft accent"),
    DANGER("danger", "Delete and errors"),
  }

  operator fun get(key: Key): ThemeColor = colors[key.id] ?: ThemeColor(0.5, 0.5, 0.5)

  fun setting(key: Key, color: ThemeColor): Theme =
    copy(colors = colors + (key.id to color), isDark = if (key == Key.BACKGROUND) color.luminance <= 0.4 else isDark)

  /** The theme as a file the desktop app reads too. */
  fun file(shape: Shape = Shape()): String {
    val lines = mutableListOf("  \"name\": ${NoteFile.quoted(name)}")
    Key.entries.mapTo(lines) { "  \"${it.id}\": \"${this[it].hex}\"" }
    if (shape != Shape()) {
      lines +=
        "  \"shape\": {\n    \"radius\": ${shape.radius},\n    \"density\": ${shape.density},\n    \"lines\": ${shape.lines},\n    \"shadows\": ${shape.shadows}\n  }"
    }
    return lines.joinToString(",\n", "{\n", "\n}\n")
  }

  class BuiltIn(val id: String, val theme: Theme)

  class Accent(val name: String, val color: ThemeColor)

  companion object {
    private fun made(name: String, isDark: Boolean, colors: String) =
      Theme(name, isDark, Key.entries.map { it.id }.zip(colors.split(' ').map { ThemeColor.parse(it)!! }).toMap())

    /** The system's black and white with Quicknote's accent. */
    val systemDark = made("System", true, "#000000 #1c1c1e #2c2c2e #ffffff #d1d1d6 #8e8e93 #38383a #7c9cff #a3b8ff #ff6961")
    val systemLight = made("System", false, "#f2f2f7 #ffffff #e5e5ea #000000 #3a3a3c #7c7c80 #d1d1d6 #3364e0 #4f7cf0 #d70015")

    val builtIn = listOf(
      BuiltIn("dark", made("Dark", true, "#151517 #1c1c1f #27272b #ececef #c9c9cf #8c8c95 #2d2d32 #7c9cff #a3b8ff #f87171")),
      BuiltIn("light", made("Light", false, "#ffffff #f7f7f8 #ececef #1c1c1f #3b3b41 #6f6f78 #e3e3e7 #3364e0 #4f7cf0 #d92d2d")),
      BuiltIn("nightsky", made("Night sky", true, "#111827 #162033 #1f2b42 #dfe8fb #b8c7e6 #8699bd #26334d #5ea8f5 #8cc1f7 #f7768e")),
      BuiltIn("soulless", made("Soulless", true, "#1b2027 #20262e #2b333e #dce2ea #c5cdd8 #8d99ab #333c48 #7f9cc2 #9fb5d3 #d08770")),
      BuiltIn("hacker", made("Hacker", true, "#030803 #061006 #0c1c0c #b4ffb4 #8af08a #4fae4f #123412 #39ff14 #7dff63 #ff5f56")),
    )

    val accents = listOf(
      "Blue" to "#7c9cff", "Violet" to "#a78bfa", "Pink" to "#f472b6", "Orange" to "#fb923c", "Yellow" to "#facc15", "Green" to "#4ade80",
      "Teal" to "#2dd4bf",
    ).map { (name, hex) -> Accent(name, ThemeColor.parse(hex)!!) }

    /** A custom theme file: `.json`, or `.md` with a JSON object in it. */
    fun fromFile(text: String, fileName: String): Theme? {
      val candidates = mutableListOf(text)
      val fence = text.indexOf("```")
      val line = if (fence < 0) -1 else text.indexOf('\n', fence)
      val end = if (line < 0) -1 else text.indexOf("```", line)
      if (end >= 0) candidates.add(0, text.substring(line, end))
      val open = text.indexOf('{')
      val close = text.lastIndexOf('}')
      if (open in 0 until close) candidates += text.substring(open, close + 1)
      return candidates.firstNotNullOfOrNull { candidate ->
        (runCatching { Json.parseToJsonElement(candidate) }.getOrNull() as? JsonObject)?.let { read(it, VaultPath.splitExtension(fileName).first) }
      }
    }

    private fun read(file: JsonObject, fallbackName: String): Theme? {
      val source = file + ((file["colors"] as? JsonObject) ?: emptyMap())
      fun text(value: JsonElement?) = (value as? JsonPrimitive)?.takeIf { it.isString }?.content
      fun color(key: Key) = text(source[key.id])?.let(ThemeColor::parse)
      val background = color(Key.BACKGROUND) ?: return null
      val surface = color(Key.SURFACE) ?: return null
      val main = color(Key.TEXT) ?: return null
      val accent = color(Key.ACCENT) ?: return null
      val isLight = background.luminance > 0.4
      val base = builtIn[if (isLight) 1 else 0].theme
      val colors = Key.entries.associate { key ->
        key.id to (color(key) ?: when (key) {
          Key.SURFACE2 -> surface
          Key.TEXT_SOFT -> main
          Key.ACCENT_SOFT -> accent
          else -> base[key]
        })
      }
      val shape = (file["shape"] as? JsonObject)?.let { shape ->
        fun percent(key: String) = (shape[key] as? JsonPrimitive)?.takeIf { !it.isString }?.doubleOrNull
        Shape.of(percent("radius"), percent("density"), percent("lines"), percent("shadows"))
      }
      return Theme((text(source["name"]) ?: "").ifEmpty { fallbackName }.prefixCodePoints(40), !isLight, colors, shape)
    }
  }
}

/** Corners, spacing, line strength and shadows, in percent of the standard look. */
@Serializable
data class Shape(val radius: Int = 100, val density: Int = 100, val lines: Int = 100, val shadows: Int = 100) {
  companion object {
    val radii = 0..250
    val densities = 80..130
    val shadowRange = 0..200

    fun of(radius: Double?, density: Double?, lines: Double?, shadows: Double?): Shape {
      fun percent(value: Double?, range: IntRange) = if (value == null || !value.isFinite()) 100 else value.coerceIn(range.first.toDouble(), range.last.toDouble()).roundToInt()
      return Shape(percent(radius, radii), percent(density, densities), percent(lines, radii), percent(shadows, shadowRange))
    }
  }

  /** The same with every value in its range, as a file may say anything. */
  val limited get() = Shape(radius.coerceIn(radii), density.coerceIn(densities), lines.coerceIn(radii), shadows.coerceIn(shadowRange))
}
