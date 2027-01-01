package com.l12.quicknote.core

import java.math.BigDecimal
import java.math.MathContext
import java.math.RoundingMode
import java.nio.ByteBuffer
import java.nio.charset.CharacterCodingException
import java.nio.charset.CodingErrorAction
import java.security.MessageDigest
import java.util.Locale
import kotlin.math.abs

// Text as the desktop app and the sync server see it. Offsets are UTF-16
// everywhere, as in the desktop app.

/** `from` up to, but not including, `to`. */
data class Range(val from: Int, val to: Int) {
  val isEmpty get() = to <= from
  val length get() = maxOf(0, to - from)

  operator fun contains(at: Int) = at in from until to
  fun overlaps(other: Range) = from < other.to && other.from < to
  fun toIntRange() = from until to
  fun moved(by: Int) = Range(from + by, to + by)

  companion object {
    fun at(offset: Int) = Range(offset, offset)
  }
}

infix fun Int.upTo(to: Int) = Range(this, to)

fun String.substring(range: Range) = substring(range.from, range.to)

/** White space as JavaScript has it. */
fun Char.isSpace(): Boolean =
  when (this) {
    ' ', '\t', '\n', '\u000B', '\u000C', '\r', '\u00A0', '\u1680', '\u2028', '\u2029', '\u202F', '\u205F', '\u3000', '\uFEFF' -> true
    else -> this in '\u2000'..'\u200A'
  }

fun String.trimmed(): String = trim { it.isSpace() }

internal fun Char.isBlank() = this == ' ' || this == '\t'

internal fun Char.isAsciiDigit() = this in '0'..'9'

/** A letter, a digit or `_`. Half of a surrogate pair isn't one. */
fun Char.isWordPart(): Boolean {
  if (this < '\u0080') return isAsciiDigit() || this in 'a'..'z' || this in 'A'..'Z' || this == '_'
  return Character.isAlphabetic(code) || category in numbers
}

private val numbers = setOf(CharCategory.DECIMAL_DIGIT_NUMBER, CharCategory.LETTER_NUMBER, CharCategory.OTHER_NUMBER)

private val punctuation = setOf(
  CharCategory.CONNECTOR_PUNCTUATION, CharCategory.DASH_PUNCTUATION, CharCategory.START_PUNCTUATION, CharCategory.END_PUNCTUATION,
  CharCategory.INITIAL_QUOTE_PUNCTUATION, CharCategory.FINAL_QUOTE_PUNCTUATION, CharCategory.OTHER_PUNCTUATION, CharCategory.MATH_SYMBOL,
  CharCategory.CURRENCY_SYMBOL, CharCategory.MODIFIER_SYMBOL, CharCategory.OTHER_SYMBOL,
)

internal fun Char.isMarkPunctuation(): Boolean =
  if (this < '\u0080') this > ' ' && this < '\u007F' && (!isWordPart() || this == '_') else category in punctuation

/** The pieces between white space. */
fun String.words(): List<String> {
  val out = mutableListOf<String>()
  var start = -1
  for (at in indices) {
    if (this[at].isSpace()) {
      if (start >= 0) out += substring(start, at)
      start = -1
    } else if (start < 0) start = at
  }
  if (start >= 0) out += substring(start)
  return out
}

fun String.lower(): String = lowercase(Locale.ROOT)

/** The text with `\r\n` and lone `\r` as `\n`. */
val String.withUnixLineBreaks: String
  get() = if ('\r' in this) replace("\r\n", "\n").replace('\r', '\n') else this

/** The first `count` code points. */
internal fun String.prefixCodePoints(count: Int): String =
  if (codePointCount(0, length) <= count) this else substring(0, offsetByCodePoints(0, count))

/** Of at most [count] code points that take at most [maxBytes] as UTF-8. */
internal fun String.prefixCodePoints(count: Int, maxBytes: Int): String {
  var end = 0
  var bytes = 0
  for (n in 0 until count) {
    if (end == length) break
    val code = codePointAt(end)
    bytes += if (code < 0x80) 1 else if (code < 0x800) 2 else if (code < 0x10000) 3 else 4
    if (bytes > maxBytes) break
    end += Character.charCount(code)
  }
  return substring(0, end)
}

/** Bytes as text when they are valid UTF-8. */
fun decodeUTF8(data: ByteArray): String? =
  try {
    Charsets.UTF_8.newDecoder().onMalformedInput(CodingErrorAction.REPORT).onUnmappableCharacter(CodingErrorAction.REPORT).decode(ByteBuffer.wrap(data)).toString()
  } catch (_: CharacterCodingException) {
    null
  }

/** The SHA-256 of some content, as 64 hex digits. */
fun sha256Hex(data: ByteArray): String {
  val digits = "0123456789abcdef"
  val hash = MessageDigest.getInstance("SHA-256").digest(data)
  return buildString(64) {
    for (byte in hash) {
      append(digits[(byte.toInt() shr 4) and 15])
      append(digits[byte.toInt() and 15])
    }
  }
}

/**
 * A number written the way the desktop app writes it (JavaScript's
 * `String(number)`), so both apps show the same text for the same value.
 */
fun numberText(value: Double): String {
  if (value.isNaN()) return "NaN"
  if (value.isInfinite()) return if (value < 0) "-Infinity" else "Infinity"
  if (value == 0.0) return "0"
  if (value == kotlin.math.truncate(value) && abs(value) < 9_007_199_254_740_992.0) return value.toLong().toString()

  // The shortest digits that read back as this number, and where the point goes.
  val exact = BigDecimal(abs(value))
  val short = (15..17).firstNotNullOf { digits ->
    exact.round(MathContext(digits, RoundingMode.HALF_EVEN)).takeIf { digits == 17 || it.toDouble() == abs(value) }
  }.stripTrailingZeros()
  val digits = short.unscaledValue().toString()
  val point = digits.length - short.scale()

  val sign = if (value < 0) "-" else ""
  if (point > 21 || point < -5) {
    val exponent = point - 1
    val mantissa = if (digits.length > 1) "${digits[0]}.${digits.drop(1)}" else digits
    return "$sign${mantissa}e${if (exponent < 0) "-" else "+"}${abs(exponent)}"
  }
  if (point <= 0) return "${sign}0.${"0".repeat(-point)}$digits"
  if (digits.length <= point) return sign + digits + "0".repeat(point - digits.length)
  return "$sign${digits.take(point)}.${digits.drop(point)}"
}

private val plainNumber = Regex("""[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?""")

/** Text written as a plain number (`1.5`, `-2e3`, `40%`), or null. */
internal fun plainNumber(text: String): Double? {
  val trimmed = text.trimmed()
  val isPercent = trimmed.endsWith("%")
  val body = if (isPercent) trimmed.dropLast(1) else trimmed
  if (!plainNumber.matches(body)) return null
  val value = body.toDoubleOrNull() ?: return null
  return if (isPercent) value / 100 else value
}
