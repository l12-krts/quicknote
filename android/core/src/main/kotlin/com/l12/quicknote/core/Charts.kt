package com.l12.quicknote.core

import kotlin.math.abs
import kotlin.math.pow

/** The data of a ```` ```qn-pie ```` block: a `Label: amount` per line. */
data class PieChart(val items: List<Item>) {
  /** `amount`: as typed: `1,5` and `40%` count too. */
  data class Item(val label: String, val amount: String) {
    val value: Double? get() = plainNumber(amount.trimmed().removeSuffix("%").replaceFirst(',', '.'))?.takeIf { it.isFinite() }
  }

  /** `id`: the item's place, which keeps its color. */
  data class Slice(val id: Int, val label: String, val value: Double, val share: Double) {
    val percent: String
      get() {
        val percent = share * 100
        return if (percent >= 10 || percent == 0.0) "${roundHalfUp(percent).toInt()}%" else "${numberText(roundHalfUp(percent * 10) / 10)}%"
      }
  }

  /** The block's text, a slice per line. */
  val text: String
    get() = items.mapIndexedNotNull { index, item ->
      val label = item.label.split { it in ",;:\n" || it.isSpace() }.joinToString(" ")
      if (label.isEmpty() && item.value == null) null else "${label.ifEmpty { "Slice ${index + 1}" }}: ${numberText(item.value ?: 0.0)}"
    }.joinToString("\n")

  val slices: List<Slice>
    get() {
      val total = items.sumOf { maxOf(0.0, it.value ?: 0.0) }
      return items.mapIndexedNotNull { index, item ->
        val value = item.value?.takeIf { it > 0 } ?: return@mapIndexedNotNull null
        Slice(index, item.label.trimmed().ifEmpty { "Slice ${index + 1}" }, value, value / total)
      }
    }

  companion object {
    /** How many colors the slices take turns with. */
    const val COLORS = 8

    /**
     * Slices are on lines of their own, or separated by `,` or `;` (but a comma
     * between two digits of an amount is a decimal comma: `Tea:1,5`).
     */
    fun parse(text: String): PieChart {
      val source = text.withUnixLineBreaks.trimmed()
      val parts = mutableListOf(StringBuilder())
      for ((at, char) in source.withIndex()) {
        val part = parts.last()
        val isDecimal = char == ',' && part.lastOrNull()?.isDigit() == true && source.getOrNull(at + 1)?.isDigit() == true && ':' in part
        if (char == ';' || char == '\n' || (char == ',' && !isDecimal)) parts += StringBuilder() else part.append(char)
      }
      return PieChart(parts.map { it.toString() }.mapNotNull { part ->
        val label = part.substringBeforeLast(':', "").trimmed()
        val amount = part.substringAfterLast(':').trimmed()
        if (label.isEmpty() && amount.isEmpty()) null else Item(label, amount)
      })
    }
  }
}

/**
 * A line of a ```` ```qn-graph ```` block: an expression in `x`, like
 * `sin(x) / 2`. `text` is as written, without a `y =`.
 */
class GraphExpression private constructor(val text: String, private val function: (Double) -> Double) {
  /** Null where the function has no value. */
  fun value(x: Double): Double? = function(x).takeIf { it.isFinite() }

  data class Point(val x: Double, val y: Double)

  /** Points to draw, in runs: a new one after each gap or jump off the scale. */
  fun curves(from: Double = -10.0, to: Double = 10.0, steps: Int = 240): List<List<Point>> {
    val runs = mutableListOf(mutableListOf<Point>())
    for (step in 0..steps) {
      val x = from + (to - from) * step / steps
      val y = value(x)
      if (y != null && abs(y) < 1000) {
        // 1/x and tan(x) leave at the top and come back at the bottom.
        val last = runs.last().lastOrNull()
        if (last != null && abs(y - last.y) > 20 && (y > 0) != (last.y > 0)) runs += mutableListOf<Point>()
        runs.last() += Point(x, y)
      } else if (runs.last().isNotEmpty()) runs += mutableListOf<Point>()
    }
    return runs.filter { it.size > 1 }
  }

  private class Parser(val text: String) {
    var at = 0
    var depth = 0

    val isAtEnd get() = (at until text.length).all { text[it].isBlank() }

    fun take(options: String): Char? {
      while (at < text.length && text[at].isBlank()) at++
      return text.getOrNull(at)?.takeIf { it in options }?.also { at++ }
    }

    private inline fun <T> nested(read: () -> T?): T? {
      if (++depth >= 60) return null
      return read().also { depth-- }
    }

    fun sum(): ((Double) -> Double)? = nested {
      var left = product() ?: return null
      while (true) {
        val operator = take("+-") ?: break
        val a = left
        val b = product() ?: return null
        left = if (operator == '+') { x -> a(x) + b(x) } else { x -> a(x) - b(x) }
      }
      left
    }

    private fun product(): ((Double) -> Double)? {
      var left = signed() ?: return null
      while (true) {
        val operator = take("*/") ?: return left
        val a = left
        val b = signed() ?: return null
        left = if (operator == '*') { x -> a(x) * b(x) } else { x -> a(x) / b(x) }
      }
    }

    private fun signed(): ((Double) -> Double)? = nested {
      val sign = take("+-") ?: return@nested power()
      val value = signed() ?: return null
      if (sign == '-') { x -> -value(x) } else value
    }

    private fun power(): ((Double) -> Double)? {
      val base = value() ?: return null
      take("^") ?: return base
      val exponent = signed() ?: return null
      return { x -> base(x).pow(exponent(x)) }
    }

    private fun value(): ((Double) -> Double)? {
      if (take("(") != null) return sum()?.takeIf { take(")") != null }
      val start = at
      while (at < text.length && (text[at].isAsciiDigit() || text[at] == '.')) at++
      if (at > start) return text.substring(start, at).toDoubleOrNull()?.let { value -> { _ -> value } }
      while (at < text.length && (text[at] in 'a'..'z' || text[at] in 'A'..'Z')) at++
      val name = text.substring(start, at)
      when (name) {
        "x" -> return { it }
        "PI" -> return { Math.PI }
        "E" -> return { Math.E }
      }
      val function = functions[name] ?: return null
      take("(") ?: return null
      val values = mutableListOf<(Double) -> Double>()
      do values += sum() ?: return null while (take(",") != null)
      if (take(")") == null || values.size !in function.first) return null
      return { x -> function.second(DoubleArray(values.size) { values[it](x) }) }
    }
  }

  companion object {
    /** How many graphs a block draws. */
    const val LIMIT = 4

    private fun one(function: (Double) -> Double) = 1..1 to { values: DoubleArray -> function(values[0]) }

    private val functions: Map<String, Pair<IntRange, (DoubleArray) -> Double>> = mapOf(
      "sin" to one(Math::sin), "cos" to one(Math::cos), "tan" to one(Math::tan), "sqrt" to one(Math::sqrt), "abs" to one { abs(it) },
      "log" to one(Math::log), "exp" to one(Math::exp), "floor" to one(Math::floor), "ceil" to one(Math::ceil), "round" to one(::roundHalfUp),
      "pow" to (2..2 to { values -> values[0].pow(values[1]) }),
      "min" to (1..20 to { values -> values.min() }),
      "max" to (1..20 to { values -> values.max() }),
    )

    /** The expressions in a block's text that can be drawn. */
    fun all(body: String): List<GraphExpression> = lines(body).take(LIMIT).mapNotNull(::parse)

    fun lines(body: String): List<String> = body.split('\n').map { it.trimmed() }.filter { it.isNotEmpty() }

    private val prefix = Regex("""^[yY]\s*=""")

    fun parse(line: String): GraphExpression? {
      val text = line.trimmed().replaceFirst(prefix, "").trimmed()
      val parser = Parser(text.replace("**", "^"))
      val function = parser.sum() ?: return null
      return if (parser.isAtEnd) GraphExpression(text, function) else null
    }
  }
}
