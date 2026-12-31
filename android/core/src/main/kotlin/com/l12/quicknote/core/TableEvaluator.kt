package com.l12.quicknote.core

import java.math.BigDecimal
import java.math.MathContext
import kotlin.math.abs
import kotlin.math.ceil
import kotlin.math.floor
import kotlin.math.ln
import kotlin.math.pow
import kotlin.math.sqrt
import kotlin.math.truncate

/**
 * What the cells of a table show: formulas worked out, everything else as
 * written. The same rules as the desktop app (src/lib/tableFormula.js).
 */
class TableEvaluator(private val rows: List<List<String>>) {
  enum class Kind { EMPTY, NUMBER, TEXT, BOOLEAN, ERROR }

  private sealed interface Operand {
    class Value(val value: FormulaValue) : Operand
    class Cells(val range: CellRange) : Operand
  }

  /** One of the two is there. */
  private class CellResult(val value: FormulaValue?, val error: FormulaError?) {
    fun get(): FormulaValue = value ?: throw FormulaFailure(error!!)
  }

  private val results = HashMap<CellPosition, CellResult>()
  private val visiting = HashSet<CellPosition>()

  fun shown(cell: CellPosition): String {
    val raw = raw(cell)
    if (!isFormula(raw)) return raw
    return result(cell).let { it.value?.shown ?: it.error!!.shown }
  }

  fun error(cell: CellPosition): FormulaError? = if (isFormula(raw(cell))) result(cell).error else null

  fun kind(cell: CellPosition): Kind =
    when (val value = result(cell).value) {
      null -> Kind.ERROR
      is FormulaValue.Number -> Kind.NUMBER
      is FormulaValue.Logical -> Kind.BOOLEAN
      is FormulaValue.Text -> if (value.isEmpty) Kind.EMPTY else Kind.TEXT
    }

  private fun raw(cell: CellPosition): String = rows.getOrNull(cell.row)?.getOrNull(cell.column) ?: ""

  private fun result(cell: CellPosition): CellResult {
    results[cell]?.let { return it }
    val raw = raw(cell)
    val result =
      if (!isFormula(raw)) {
        CellResult(FormulaValue.literal(raw), null)
      } else if (!visiting.add(cell)) {
        // Not remembered: the cell this started from is the one that fails.
        return CellResult(null, FormulaError.CIRCULAR)
      } else if (visiting.size > 400) {
        visiting -= cell
        return CellResult(null, FormulaError.CIRCULAR)
      } else {
        try {
          val value = scalar(evaluate(FormulaParser.parse(raw.trimmed().drop(1))))
          if (value is FormulaValue.Number && !value.value.isFinite()) CellResult(null, FormulaError.NUMBER) else CellResult(value, null)
        } catch (failure: FormulaFailure) {
          CellResult(null, failure.error)
        } finally {
          visiting -= cell
        }
      }
    results[cell] = result
    return result
  }

  private fun fail(error: FormulaError): Nothing = throw FormulaFailure(error)

  private fun value(cell: CellPosition): FormulaValue = if (cell.row < 0 || cell.column < 0) fail(FormulaError.REF) else result(cell).get()

  private fun scalar(operand: Operand): FormulaValue =
    when (operand) {
      is Operand.Value -> operand.value
      is Operand.Cells -> {
        val range = operand.range
        if (range.top != range.bottom || range.left != range.right) fail(FormulaError.VALUE)
        value(CellPosition(range.top, range.left))
      }
    }

  private fun scalar(node: FormulaNode): FormulaValue = scalar(evaluate(node))

  // Arguments

  /**
   * A range as far as the table goes: the cells past it are empty, and
   * `A1:ZZZ9999999` must not be walked cell by cell.
   */
  private fun cells(range: CellRange): List<CellPosition> =
    range.copy(
      bottom = minOf(range.bottom, maxOf(range.top, rows.size - 1)),
      right = minOf(range.right, maxOf(range.left, (rows.maxOfOrNull { it.size } ?: 1) - 1)),
    ).cells

  /**
   * Every argument as numbers: a range gives its numbers (text, TRUE / FALSE
   * and empty cells skipped), a value is converted.
   */
  private fun numbers(arguments: List<FormulaNode>): List<Double> = buildList {
    for (node in arguments) {
      when (val operand = evaluate(node)) {
        is Operand.Cells -> for (cell in cells(operand.range)) (value(cell) as? FormulaValue.Number)?.let { add(it.value) }
        is Operand.Value -> if (node != FormulaNode.Empty) add(operand.value.number())
      }
    }
  }

  /** Every argument as values, ranges spread out. */
  private fun spread(arguments: List<FormulaNode>): List<FormulaValue> = spreadResults(arguments).map { it.get() }

  private fun spreadResults(arguments: List<FormulaNode>): List<CellResult> = buildList {
    for (node in arguments) {
      val operand =
        try {
          evaluate(node)
        } catch (failure: FormulaFailure) {
          add(CellResult(null, failure.error))
          continue
        }
      when (operand) {
        is Operand.Cells -> addAll(results(operand.range))
        is Operand.Value -> if (node != FormulaNode.Empty) add(CellResult(operand.value, null))
      }
    }
  }

  /**
   * The cells' results, errors and all; only a range the formula itself is in
   * fails as a whole.
   */
  private fun results(range: CellRange): List<CellResult> {
    val cells = cells(range)
    if (cells.any { it in visiting }) fail(FormulaError.CIRCULAR)
    return cells.map(::result)
  }

  private fun range(node: FormulaNode): CellRange = (evaluate(node) as? Operand.Cells)?.range ?: fail(FormulaError.VALUE)

  private fun number(arguments: List<FormulaNode>, index: Int, fallback: Double? = null): Double {
    val node = arguments.getOrNull(index)
    if (node == null || node == FormulaNode.Empty) return fallback ?: fail(FormulaError.VALUE)
    return scalar(node).number()
  }

  private fun text(arguments: List<FormulaNode>, index: Int): String = scalar(arguments.getOrElse(index) { FormulaNode.Empty }).shown

  private fun needs(arguments: List<FormulaNode>, counts: IntRange) {
    if (arguments.size !in counts) fail(FormulaError.VALUE)
  }

  // Functions

  private fun average(list: List<Double>) = if (list.isEmpty()) fail(FormulaError.DIVISION) else list.sum() / list.size

  /** The numbers of SUMIF / AVERAGEIF's cells that meet the condition. */
  private fun matching(arguments: List<FormulaNode>): List<Double> {
    needs(arguments, 2..3)
    val range = range(arguments[0])
    val criteria = FormulaCriteria(scalar(arguments[1]))
    val target = if (arguments.size > 2) range(arguments[2]) else range
    return cells(range).filter { criteria.holds(value(it)) }.mapNotNull {
      (value(CellPosition(target.top + it.row - range.top, target.left + it.column - range.left)) as? FormulaValue.Number)?.value
    }
  }

  private fun booleans(arguments: List<FormulaNode>): List<Boolean> {
    val out = spread(arguments).filter { it !is FormulaValue.Text || it.value.trimmed().lower() in setOf("true", "false") }.map { it.boolean() }
    return out.ifEmpty { fail(FormulaError.VALUE) }
  }

  private fun rounded(arguments: List<FormulaNode>, rule: (Double) -> Double): Double {
    val value = number(arguments, 0)
    val factor = 10.0.pow(truncate(number(arguments, 1, 0.0)))
    val scaled = abs(value) * factor
    // 15 digits, so 1.005 × 100 counts as 100.5.
    val clean = if (scaled.isFinite()) BigDecimal(scaled).round(MathContext(15)).toDouble() else scaled
    return (if (value < 0) -1 else 1) * rule(clean) / factor
  }

  private fun multiple(arguments: List<FormulaNode>, rule: (Double) -> Double): Double {
    val significance = number(arguments, 1, 1.0)
    if (significance == 0.0) fail(FormulaError.DIVISION)
    return rule(number(arguments, 0) / significance) * significance
  }

  private fun logarithm(arguments: List<FormulaNode>, log: (Double) -> Double): Double {
    val value = number(arguments, 0)
    return if (value > 0) log(value) else fail(FormulaError.NUMBER)
  }

  private fun call(name: String, a: List<FormulaNode>): FormulaValue {
    fun number(value: Double) = FormulaValue.Number(value)
    fun number(value: Int) = FormulaValue.Number(value.toDouble())
    return when (name) {
      "SUM" -> number(numbers(a).sum())
      "AVERAGE", "AVG" -> number(average(numbers(a)))
      "MIN" -> number(numbers(a).minOrNull() ?: 0.0)
      "MAX" -> number(numbers(a).maxOrNull() ?: 0.0)
      "COUNT" -> number(spreadResults(a).count { it.value is FormulaValue.Number })
      "COUNTA" -> number(spreadResults(a).count { it.value?.isEmpty != true })
      "COUNTBLANK" -> {
        needs(a, 1..1)
        val range = range(a[0])
        number(range.count - results(range).count { it.value?.isEmpty != true })
      }
      "COUNTIF" -> {
        needs(a, 2..2)
        val criteria = FormulaCriteria(scalar(a[1]))
        val range = range(a[0])
        val inside = cells(range)
        val count = inside.count { criteria.holds(value(it)) }
        // The empty cells past the table's edge.
        number(count + if (criteria.holds(FormulaValue.EMPTY)) range.count - inside.size else 0)
      }
      "SUMIF" -> number(matching(a).sum())
      "AVERAGEIF" -> number(average(matching(a)))
      "PRODUCT" -> number(numbers(a).fold(1.0, Double::times))
      "MEDIAN" -> {
        val sorted = numbers(a).sorted().ifEmpty { fail(FormulaError.NUMBER) }
        val middle = sorted.size / 2
        number(if (sorted.size % 2 == 0) (sorted[middle - 1] + sorted[middle]) / 2 else sorted[middle])
      }
      "ROUND" -> number(rounded(a, ::roundHalfUp))
      "ROUNDUP" -> number(rounded(a, ::ceil))
      "ROUNDDOWN", "TRUNC" -> number(rounded(a, ::floor))
      "INT" -> number(floor(number(a, 0)))
      "FLOOR" -> number(multiple(a, ::floor))
      "CEILING", "CEIL" -> number(multiple(a, ::ceil))
      "ABS" -> number(abs(number(a, 0)))
      "SIGN" -> number(number(a, 0).let { if (it > 0) 1 else if (it < 0) -1 else 0 })
      "MOD" -> {
        val value = number(a, 0)
        val divisor = number(a, 1)
        if (divisor == 0.0) fail(FormulaError.DIVISION)
        number(value - divisor * floor(value / divisor))
      }
      "POWER", "POW" -> number(number(a, 0).pow(number(a, 1)))
      "SQRT" -> number(number(a, 0).let { if (it >= 0) sqrt(it) else fail(FormulaError.NUMBER) })
      "EXP" -> number(kotlin.math.exp(number(a, 0)))
      "LN" -> number(logarithm(a) { ln(it) })
      "LOG10" -> number(logarithm(a) { kotlin.math.log10(it) })
      "LOG" -> {
        val value = number(a, 0)
        val base = number(a, 1, 10.0)
        if (!(value > 0 && base > 0 && base != 1.0)) fail(FormulaError.NUMBER)
        number(ln(value) / ln(base))
      }
      "PI" -> number(Math.PI)
      "IF" -> {
        needs(a, 1..3)
        if (scalar(a[0]).boolean()) (if (a.size > 1) scalar(a[1]) else FormulaValue.Logical(true))
        else if (a.size > 2) scalar(a[2])
        else FormulaValue.Logical(false)
      }
      "IFERROR" -> {
        needs(a, 2..2)
        try {
          scalar(a[0])
        } catch (_: FormulaFailure) {
          scalar(a[1])
        }
      }
      "AND" -> FormulaValue.Logical(booleans(a).all { it })
      "OR" -> FormulaValue.Logical(booleans(a).any { it })
      "NOT" -> {
        needs(a, 1..1)
        FormulaValue.Logical(!scalar(a[0]).boolean())
      }
      "CONCAT", "CONCATENATE" -> FormulaValue.Text(spread(a).joinToString("") { it.shown })
      "LEN" -> number(text(a, 0).length)
      "LEFT" -> FormulaValue.Text(slice(text(a, 0), 0.0, maxOf(0.0, number(a, 1, 1.0))))
      "RIGHT" -> {
        val text = text(a, 0)
        FormulaValue.Text(slice(text, maxOf(0.0, text.length - truncate(maxOf(0.0, number(a, 1, 1.0)))), Double.POSITIVE_INFINITY))
      }
      "MID" -> {
        val start = number(a, 1)
        val count = number(a, 2)
        if (!(start >= 1 && count >= 0)) fail(FormulaError.VALUE)
        FormulaValue.Text(slice(text(a, 0), start - 1, start - 1 + count))
      }
      "UPPER" -> FormulaValue.Text(text(a, 0).uppercase(java.util.Locale.ROOT))
      "LOWER" -> FormulaValue.Text(text(a, 0).lower())
      "TRIM" -> FormulaValue.Text(text(a, 0).trimmed().split(' ').filter { it.isNotEmpty() }.joinToString(" "))
      "VALUE" -> number(FormulaValue.Text(text(a, 0)).number())
      else -> fail(FormulaError.NAME)
    }
  }

  /** JavaScript's `slice(from, to)`. */
  private fun slice(text: String, from: Double, to: Double): String {
    val start = minOf(from, text.length.toDouble()).toInt()
    val end = minOf(to, text.length.toDouble()).toInt()
    return if (start < end) text.substring(start, end) else ""
  }

  // Expressions

  private fun evaluate(node: FormulaNode): Operand =
    when (node) {
      is FormulaNode.Value -> Operand.Value(node.value)
      FormulaNode.Empty -> Operand.Value(FormulaValue.EMPTY)
      is FormulaNode.Error -> fail(node.error)
      is FormulaNode.Cells -> if (node.range.top < 0 || node.range.left < 0) fail(FormulaError.REF) else Operand.Cells(node.range)
      is FormulaNode.Unary -> {
        val value = scalar(node.argument)
        Operand.Value(
          when (node.operator) {
            "!" -> FormulaValue.Logical(!value.boolean())
            "-" -> FormulaValue.Number(-value.number())
            else -> FormulaValue.Number(value.number())
          })
      }
      is FormulaNode.Percent -> Operand.Value(FormulaValue.Number(scalar(node.argument).number() / 100))
      is FormulaNode.Binary -> Operand.Value(apply(node.operator, scalar(node.left), scalar(node.right)))
      is FormulaNode.Call -> Operand.Value(call(node.name, node.arguments))
    }

  private fun apply(operator: String, left: FormulaValue, right: FormulaValue): FormulaValue {
    when (operator) {
      "&&" -> return FormulaValue.Logical(left.boolean() && right.boolean())
      "||" -> return FormulaValue.Logical(left.boolean() || right.boolean())
      "&" -> return FormulaValue.Text(left.shown + right.shown)
      "=" -> return FormulaValue.Logical(left.orderTo(right) == 0.0)
      "<>" -> return FormulaValue.Logical(left.orderTo(right) != 0.0)
      "<" -> return FormulaValue.Logical(left.orderTo(right) < 0)
      ">" -> return FormulaValue.Logical(left.orderTo(right) > 0)
      "<=" -> return FormulaValue.Logical(left.orderTo(right) <= 0)
      ">=" -> return FormulaValue.Logical(left.orderTo(right) >= 0)
    }
    val l = left.number()
    val r = right.number()
    if ((operator == "/" || operator == "%") && r == 0.0) fail(FormulaError.DIVISION)
    return FormulaValue.Number(
      when (operator) {
        "+" -> l + r
        "-" -> l - r
        "*" -> l * r
        "/" -> l / r
        "%" -> l % r
        else -> l.pow(r)
      })
  }

  companion object {
    fun isFormula(text: String): Boolean = text.trimmed().startsWith("=")
  }
}
