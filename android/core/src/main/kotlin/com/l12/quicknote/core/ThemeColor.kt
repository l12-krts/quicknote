package com.l12.quicknote.core

import kotlin.math.max
import kotlin.math.min
import kotlin.math.pow
import kotlin.math.roundToInt
import kotlinx.serialization.KSerializer
import kotlinx.serialization.Serializable
import kotlinx.serialization.SerializationException
import kotlinx.serialization.descriptors.PrimitiveKind
import kotlinx.serialization.descriptors.PrimitiveSerialDescriptor
import kotlinx.serialization.encoding.Decoder
import kotlinx.serialization.encoding.Encoder

/** A color of a theme: components from 0 to 1. */
@Serializable(with = ThemeColor.AsText::class)
data class ThemeColor(val red: Double, val green: Double, val blue: Double, val alpha: Double = 1.0) {
  val hex: String
    get() {
      fun byte(value: Double) = (value.coerceIn(0.0, 1.0) * 255).roundToInt().toString(16).padStart(2, '0')
      return "#" + byte(red) + byte(green) + byte(blue) + if (alpha < 0.999) byte(alpha) else ""
    }

  val argb: Int
    get() {
      fun byte(value: Double) = (value.coerceIn(0.0, 1.0) * 255).roundToInt()
      return byte(alpha) shl 24 or (byte(red) shl 16) or (byte(green) shl 8) or byte(blue)
    }

  /** Relative luminance, from 0 (black) to 1 (white). */
  val luminance: Double
    get() {
      fun linear(c: Double) = if (c <= 0.03928) c / 12.92 else ((c + 0.055) / 1.055).pow(2.4)
      return 0.2126 * linear(red) + 0.7152 * linear(green) + 0.0722 * linear(blue)
    }

  fun contrast(other: ThemeColor): Double = (max(luminance, other.luminance) + 0.05) / (min(luminance, other.luminance) + 0.05)

  fun mixed(other: ThemeColor, amount: Double): ThemeColor {
    fun mix(a: Double, b: Double) = a + (b - a) * amount
    return ThemeColor(mix(red, other.red), mix(green, other.green), mix(blue, other.blue), mix(alpha, other.alpha))
  }

  /** This color, or a darker shade of it on which white is easy to see. */
  fun underWhite(contrast: Double = 4.5): ThemeColor {
    val white = ThemeColor(1.0, 1.0, 1.0)
    val black = ThemeColor(0.0, 0.0, 0.0, alpha)
    var shade = this
    var amount = 0.0
    while (shade.contrast(white) < contrast && amount < 1) {
      amount += 0.02
      shade = mixed(black, amount)
    }
    return shade
  }

  object AsText : KSerializer<ThemeColor> {
    override val descriptor = PrimitiveSerialDescriptor("ThemeColor", PrimitiveKind.STRING)
    override fun serialize(encoder: Encoder, value: ThemeColor) = encoder.encodeString(value.hex)
    override fun deserialize(decoder: Decoder): ThemeColor =
      decoder.decodeString().let { parse(it) ?: throw SerializationException("“$it” isn’t a color") }
  }

  companion object {
    /**
     * `#rgb`, `#rrggbb`, `#rrggbbaa`, `rgb(…)`, `hsl(…)` or a common name, as
     * in theme files.
     */
    fun parse(given: String): ThemeColor? {
      val text = given.trimmed().lower()
      if (text.startsWith("#")) return hex(text.drop(1))
      val open = text.indexOf('(')
      if (open >= 0 && text.endsWith(")")) {
        return function(text.substring(0, open), text.substring(open + 1, text.length - 1).split(' ', ',', '/').filter { it.isNotEmpty() })
      }
      return names[text]?.let(::hex)
    }

    private fun hex(given: String): ThemeColor? {
      val digits = if (given.length == 3 || given.length == 4) given.map { "$it$it" }.joinToString("") else given
      if ((digits.length != 6 && digits.length != 8) || digits.any { it !in "0123456789abcdef" }) return null
      val channels = digits.chunked(2).map { it.toInt(16) / 255.0 }
      return ThemeColor(channels[0], channels[1], channels[2], channels.getOrElse(3) { 1.0 })
    }

    private fun function(name: String, parts: List<String>): ThemeColor? {
      fun number(text: String, whole: Double) = if (text.endsWith("%")) text.dropLast(1).toDoubleOrNull()?.div(100) else text.toDoubleOrNull()?.div(whole)
      if (parts.size != 3 && parts.size != 4) return null
      val alpha = (parts.getOrNull(3)?.let { number(it, 1.0) } ?: 1.0).coerceIn(0.0, 1.0)
      when (name) {
        "rgb", "rgba" -> {
          val (red, green, blue) = parts.take(3).map { (number(it, 255.0) ?: return null).coerceIn(0.0, 1.0) }
          return ThemeColor(red, green, blue, alpha)
        }
        "hsl", "hsla" -> {
          val hue = parts[0].removeSuffix("deg").toDoubleOrNull() ?: return null
          val (saturation, light) = parts.subList(1, 3).map { (number(it, 100.0) ?: return null).coerceIn(0.0, 1.0) }
          val reach = saturation * min(light, 1 - light)
          fun channel(n: Double): Double {
            val at = (n + hue / 30).mod(12.0)
            return light - reach * max(-1.0, min(min(at - 3, 9 - at), 1.0))
          }
          return ThemeColor(channel(0.0), channel(8.0), channel(4.0), alpha)
        }
        else -> return null
      }
    }

    private val names = mapOf(
      "black" to "000000", "white" to "ffffff", "red" to "ff0000", "green" to "008000", "blue" to "0000ff", "yellow" to "ffff00",
      "orange" to "ffa500", "purple" to "800080", "pink" to "ffc0cb", "gray" to "808080", "grey" to "808080", "teal" to "008080",
      "navy" to "000080", "cyan" to "00ffff", "magenta" to "ff00ff", "lime" to "00ff00", "maroon" to "800000", "olive" to "808000",
      "silver" to "c0c0c0", "gold" to "ffd700", "indigo" to "4b0082", "violet" to "ee82ee", "brown" to "a52a2a", "crimson" to "dc143c",
      "coral" to "ff7f50", "salmon" to "fa8072", "turquoise" to "40e0d0", "tomato" to "ff6347",
    )
  }
}
