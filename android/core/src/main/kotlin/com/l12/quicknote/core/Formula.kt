package com.l12.quicknote.core

/** The errors a formula can come to, as the cell shows them. */
enum class FormulaError(val shown: String) {
  REF("#REF!"),
  NAME("#NAME?"),
  VALUE("#VALUE!"),
  DIVISION("#DIV/0!"),
  NUMBER("#NUM!"),
  NOT_AVAILABLE("#N/A"),
  CIRCULAR("#CIRC!"),
  PARSE("#ERR!"),
}

internal class FormulaFailure(val error: FormulaError) : Exception(error.shown, null, false, false)

private fun fail(error: FormulaError): Nothing = throw FormulaFailure(error)

/** A cell's place in a table, from 0. */
data class CellPosition(val row: Int, val column: Int) {
  /** `A1` */
  val name: String get() = "${columnLabel(column)}${row + 1}"

  companion object {
    fun columnLabel(index: Int): String {
      var n = index
      var label = ""
      do {
        label = ('A' + n % 26) + label
        n = n / 26 - 1
      } while (n >= 0)
      return label
    }

    internal fun columnIndex(label: String): Int = label.uppercase().fold(0) { sum, letter -> sum * 26 + (letter - 'A' + 1) } - 1
  }
}

/** Cells from one corner to the other, both included. */
data class CellRange(val top: Int, val left: Int, val bottom: Int, val right: Int) {
  constructor(a: CellPosition, b: CellPosition) : this(minOf(a.row, b.row), minOf(a.column, b.column), maxOf(a.row, b.row), maxOf(a.column, b.column))

  operator fun contains(cell: CellPosition) = cell.row in top..bottom && cell.column in left..right

  internal val cells: List<CellPosition> get() = (top..bottom).flatMap { row -> (left..right).map { CellPosition(row, it) } }
  internal val count: Int get() = (bottom - top + 1) * (right - left + 1)
}

internal data class FormulaReference(val cell: CellPosition, val isRowFixed: Boolean, val isColumnFixed: Boolean) {
  val text: String
    get() = (if (isColumnFixed) "$" else "") + CellPosition.columnLabel(cell.column) + (if (isRowFixed) "$" else "") + (cell.row + 1)
}

/** `range`: offsets into the formula. */
internal data class FormulaToken(val kind: Kind, val range: Range) {
  sealed interface Kind {
    data object Space : Kind
    data object Open : Kind
    data object Close : Kind
    data object Comma : Kind
    data object Colon : Kind
    data object Unknown : Kind
    data class Number(val value: Double) : Kind
    data class Text(val value: String, val isClosed: Boolean) : Kind
    data class Error(val error: FormulaError) : Kind
    data class Operator(val name: String) : Kind
    data class Reference(val reference: FormulaReference) : Kind
    /** Upper-cased; `isCall` when an opening parenthesis follows. */
    data class Name(val name: String, val isCall: Boolean) : Kind
  }

  val isOperandStart: Boolean
    get() = when (kind) {
      is Kind.Number, is Kind.Text, is Kind.Reference, is Kind.Name, is Kind.Open, is Kind.Error -> true
      else -> false
    }
}

private fun Char.isLatin() = this in 'a'..'z' || this in 'A'..'Z'
private fun Char.isNamePart() = isLatin() || isAsciiDigit() || this == '_' || this == '.'

/**
 * A formula's tokens. Lenient: it never fails, so it serves the parser, the
 * highlighting and the reference moves, even for a formula still being typed.
 */
internal fun lexFormula(source: String): List<FormulaToken> {
  val tokens = mutableListOf<FormulaToken>()
  var at = 0

  fun skip(from: Int, matches: (Char) -> Boolean): Int {
    var end = from
    while (end < source.length && matches(source[end])) end++
    return end
  }
  fun callFollows(from: Int) = skip(from) { it.isSpace() }.let { it < source.length && source[it] == '(' }
  fun push(kind: FormulaToken.Kind, end: Int) {
    tokens += FormulaToken(kind, at upTo end)
    at = end
  }

  fun numberEnd(): Int? {
    var i = skip(at) { it.isAsciiDigit() }
    val whole = i - at
    var fraction = 0
    if (i < source.length && source[i] == '.') {
      val end = skip(i + 1) { it.isAsciiDigit() }
      fraction = end - i - 1
      if (whole > 0 || fraction > 0) i = end
    }
    if (whole + fraction == 0) return null
    if (i < source.length && source[i] in "eE") {
      var digits = i + 1
      if (digits < source.length && source[digits] in "+-") digits++
      val end = skip(digits) { it.isAsciiDigit() }
      if (end > digits) i = end
    }
    return i
  }

  fun reference(): Pair<FormulaReference, Int>? {
    var i = at
    val isColumnFixed = source[i] == '$'
    if (isColumnFixed) i++
    val letters = i
    while (i < source.length && source[i].isLatin() && i - letters < 3) i++
    if (i == letters) return null
    val label = source.substring(letters, i)
    val isRowFixed = i < source.length && source[i] == '$'
    if (isRowFixed) i++
    val digits = i
    while (i < source.length && source[i].isAsciiDigit() && i - digits < 7) i++
    if (i == digits || (i < source.length && source[i].isNamePart()) || callFollows(i)) return null
    val cell = CellPosition(source.substring(digits, i).toInt() - 1, CellPosition.columnIndex(label))
    return FormulaReference(cell, isRowFixed, isColumnFixed) to i
  }

  while (at < source.length) {
    val char = source[at]
    if (char.isSpace()) {
      push(FormulaToken.Kind.Space, skip(at) { it.isSpace() })
      continue
    }
    if (char == '"') {
      val value = StringBuilder()
      var end = at + 1
      var isClosed = false
      while (end < source.length) {
        if (source[end] == '"') {
          if (end + 1 < source.length && source[end + 1] == '"') {
            value.append('"')
            end += 2
            continue
          }
          isClosed = true
          end++
          break
        }
        value.append(source[end++])
      }
      push(FormulaToken.Kind.Text(value.toString(), isClosed), end)
      continue
    }
    if (char == '#') {
      val error = FormulaError.entries.firstOrNull { source.startsWith(it.shown, at, ignoreCase = true) }
      if (error != null) {
        push(FormulaToken.Kind.Error(error), at + error.shown.length)
        continue
      }
    }
    val two = source.substring(at, minOf(source.length, at + 2))
    if (two in setOf("<=", ">=", "<>", "==", "!=", "&&", "||")) {
      push(FormulaToken.Kind.Operator(if (two == "==") "=" else if (two == "!=") "<>" else two), at + 2)
      continue
    }
    if (char in "+-*/^%&=<>!") {
      push(FormulaToken.Kind.Operator(char.toString()), at + 1)
      continue
    }
    val mark =
      when (char) {
        '(' -> FormulaToken.Kind.Open
        ')' -> FormulaToken.Kind.Close
        ',', ';' -> FormulaToken.Kind.Comma
        ':' -> FormulaToken.Kind.Colon
        else -> null
      }
    if (mark != null) {
      push(mark, at + 1)
      continue
    }
    val number = numberEnd()
    if (number != null) {
      push(FormulaToken.Kind.Number(source.substring(at, number).toDoubleOrNull() ?: 0.0), number)
      continue
    }
    val reference = reference()
    if (reference != null) {
      push(FormulaToken.Kind.Reference(reference.first), reference.second)
      continue
    }
    if (char.isLatin() || char == '_') {
      val end = skip(at) { it.isNamePart() }
      push(FormulaToken.Kind.Name(source.substring(at, end).uppercase(), callFollows(end)), end)
      continue
    }
    push(FormulaToken.Kind.Unknown, at + 1)
  }
  return tokens
}

internal sealed interface FormulaNode {
  data class Value(val value: FormulaValue) : FormulaNode
  /** An argument left out (`IF(A1,,2)`). */
  data object Empty : FormulaNode
  data class Error(val error: FormulaError) : FormulaNode
  data class Cells(val range: CellRange) : FormulaNode
  data class Unary(val operator: String, val argument: FormulaNode) : FormulaNode
  data class Percent(val argument: FormulaNode) : FormulaNode
  data class Binary(val operator: String, val left: FormulaNode, val right: FormulaNode) : FormulaNode
  data class Call(val name: String, val arguments: List<FormulaNode>) : FormulaNode
}

internal class FormulaParser private constructor(private val tokens: List<FormulaToken>) {
  private var at = 0
  /**
   * How deep the expression being read is nested; a pasted `((((…` must not
   * use up the stack.
   */
  private var depth = 0

  private fun peek(offset: Int = 0) = tokens.getOrNull(at + offset)

  private fun take(vararg operators: String): String? {
    val name = (peek()?.kind as? FormulaToken.Kind.Operator)?.name ?: return null
    if (name !in operators) return null
    at++
    return name
  }

  private inline fun <T> nested(read: () -> T): T {
    if (++depth >= 120) fail(FormulaError.PARSE)
    return read().also { depth-- }
  }

  private inline fun chain(vararg operators: String, next: () -> FormulaNode): FormulaNode {
    var left = next()
    while (true) left = FormulaNode.Binary(take(*operators) ?: return left, left, next())
  }

  private fun expression(): FormulaNode = nested { chain("&&", "||") { comparison() } }
  private fun comparison(): FormulaNode = chain("=", "<>", "<", ">", "<=", ">=") { concatenation() }
  private fun concatenation(): FormulaNode = chain("&") { additive() }
  private fun additive(): FormulaNode = chain("+", "-") { multiplicative() }

  private val isPercent get() = (peek()?.kind as? FormulaToken.Kind.Operator)?.name == "%"

  private fun multiplicative(): FormulaNode {
    var left = power()
    while (true) {
      val operator = take("*", "/")
      left =
        if (operator != null) {
          FormulaNode.Binary(operator, left, power())
        } else if (isPercent && peek(1)?.isOperandStart == true) {
          // `A1 % 3`: the remainder; a `%` with no value after it is a percent.
          at++
          FormulaNode.Binary("%", left, power())
        } else return left
    }
  }

  private fun power(): FormulaNode = chain("^") { unary() }

  private fun unary(): FormulaNode {
    val operator = take("-", "+", "!") ?: return percent()
    return nested { FormulaNode.Unary(operator, unary()) }
  }

  private fun percent(): FormulaNode {
    var node = primary()
    while (isPercent && peek(1)?.isOperandStart != true) {
      at++
      node = FormulaNode.Percent(node)
    }
    return node
  }

  private fun argument(): FormulaNode =
    if (peek()?.kind == FormulaToken.Kind.Comma || peek()?.kind == FormulaToken.Kind.Close) FormulaNode.Empty else expression()

  private fun expect(kind: FormulaToken.Kind) {
    if (peek()?.kind != kind) fail(FormulaError.PARSE)
    at++
  }

  private fun primary(): FormulaNode {
    val token = peek() ?: fail(FormulaError.PARSE)
    at++
    when (val kind = token.kind) {
      is FormulaToken.Kind.Number -> return FormulaNode.Value(FormulaValue.Number(kind.value))
      is FormulaToken.Kind.Text -> return if (kind.isClosed) FormulaNode.Value(FormulaValue.Text(kind.value)) else fail(FormulaError.PARSE)
      is FormulaToken.Kind.Error -> return FormulaNode.Error(kind.error)
      is FormulaToken.Kind.Reference -> {
        val start = kind.reference.cell
        if (peek()?.kind != FormulaToken.Kind.Colon) return FormulaNode.Cells(CellRange(start, start))
        at++
        val end = peek()?.kind as? FormulaToken.Kind.Reference ?: fail(FormulaError.PARSE)
        at++
        return FormulaNode.Cells(CellRange(start, end.reference.cell))
      }
      is FormulaToken.Kind.Name -> {
        if (peek()?.kind == FormulaToken.Kind.Open) {
          at++
          val arguments = mutableListOf<FormulaNode>()
          if (peek()?.kind != FormulaToken.Kind.Close) {
            arguments += argument()
            while (peek()?.kind == FormulaToken.Kind.Comma) {
              at++
              arguments += argument()
            }
          }
          expect(FormulaToken.Kind.Close)
          return FormulaNode.Call(kind.name, arguments)
        }
        if (kind.name != "TRUE" && kind.name != "FALSE") fail(FormulaError.NAME)
        return FormulaNode.Value(FormulaValue.Logical(kind.name == "TRUE"))
      }
      FormulaToken.Kind.Open -> return expression().also { expect(FormulaToken.Kind.Close) }
      else -> fail(FormulaError.PARSE)
    }
  }

  companion object {
    /** `source`: what comes after the `=`. */
    fun parse(source: String): FormulaNode {
      val parser = FormulaParser(lexFormula(source).filter { it.kind != FormulaToken.Kind.Space })
      val node = parser.expression()
      if (parser.at != parser.tokens.size) fail(FormulaError.PARSE)
      return node
    }
  }
}

/** What a cell or an expression comes to. Empty text is an empty cell. */
internal sealed interface FormulaValue {
  data class Number(val value: Double) : FormulaValue
  data class Text(val value: String) : FormulaValue
  data class Logical(val value: Boolean) : FormulaValue

  val isEmpty: Boolean get() = this == EMPTY

  fun number(): Double =
    when (this) {
      is Number -> value
      is Logical -> if (value) 1.0 else 0.0
      is Text -> if (value.isEmpty()) 0.0 else plainNumber(value) ?: fail(FormulaError.VALUE)
    }

  fun boolean(): Boolean =
    when (this) {
      is Logical -> value
      is Number -> value != 0.0
      is Text ->
        when {
          value.isEmpty() -> false
          value.trimmed().equals("TRUE", ignoreCase = true) -> true
          value.trimmed().equals("FALSE", ignoreCase = true) -> false
          else -> fail(FormulaError.VALUE)
        }
    }

  val shown: String
    get() = when (this) {
      is Number -> shown(value)
      is Logical -> if (value) "TRUE" else "FALSE"
      is Text -> value
    }

  private val rank get() = if (this is Number) 0 else if (this is Text) 1 else 2

  fun isSameKind(other: FormulaValue) = rank == other.rank

  /**
   * Excel's order: numbers < text < booleans; text regardless of case; an
   * empty cell counts as 0, "" or FALSE, whichever it's compared with.
   */
  fun orderTo(other: FormulaValue): Double {
    fun filled(value: FormulaValue, other: FormulaValue) =
      if (!value.isEmpty) value else if (other is Number) Number(0.0) else if (other is Logical) Logical(false) else EMPTY
    val a = filled(this, other)
    val b = filled(other, this)
    return when {
      a is Number && b is Number -> a.value - b.value
      a is Logical && b is Logical -> a.value.compareTo(b.value).toDouble()
      a is Text && b is Text -> a.value.lower().compareTo(b.value.lower()).toDouble()
      else -> (a.rank - b.rank).toDouble()
    }
  }

  companion object {
    val EMPTY = Text("")

    /** What a cell's plain text stands for. */
    fun literal(raw: String): FormulaValue {
      val trimmed = raw.trimmed()
      if (trimmed.isEmpty()) return EMPTY
      plainNumber(trimmed)?.let { return Number(it) }
      if (trimmed.equals("true", ignoreCase = true)) return Logical(true)
      if (trimmed.equals("false", ignoreCase = true)) return Logical(false)
      return Text(raw)
    }

    fun shown(value: Double): String {
      val scaled = value * 1e10
      return numberText(if (scaled.isFinite()) roundHalfUp(scaled) / 1e10 else scaled / 1e10)
    }
  }
}

/** JavaScript's `Math.round`: halves go up. */
internal fun roundHalfUp(value: Double): Double {
  val down = kotlin.math.floor(value)
  return if (value - down >= 0.5) down + 1 else down
}

/**
 * A COUNTIF / SUMIF condition: 5, "tea", ">10", "<>done", "t*" (wildcards `*`
 * and `?`, text only).
 */
internal class FormulaCriteria(criteria: FormulaValue) {
  private val test: (FormulaValue) -> Boolean = make(criteria)

  fun holds(value: FormulaValue): Boolean = test(value)

  private fun make(criteria: FormulaValue): (FormulaValue) -> Boolean {
    if (criteria !is FormulaValue.Text) return { !it.isEmpty && it.orderTo(criteria) == 0.0 }
    val found = listOf("<=", ">=", "<>", "<", ">", "=").firstOrNull { criteria.value.startsWith(it) }
    val operator = found ?: "="
    val operand = criteria.value.drop(found?.length ?: 0)
    if (operand.isEmpty()) return { it.isEmpty == (operator != "<>") }
    val value = FormulaValue.literal(operand)
    if (value is FormulaValue.Text && (operator == "=" || operator == "<>")) {
      // `*` any characters, `?` any one; no line breaks.
      val pattern = Regex(value.value.lower().map { if (it == '*') ".*" else if (it == '?') "." else Regex.escape(it.toString()) }.joinToString(""))
      return { pattern.matches(it.shown.lower()) == (operator == "=") }
    }
    return { cell ->
      if (cell.isEmpty || !cell.isSameKind(value)) operator == "<>"
      else {
        val order = cell.orderTo(value)
        when (operator) {
          "=" -> order == 0.0
          "<>" -> order != 0.0
          "<" -> order < 0
          ">" -> order > 0
          "<=" -> order <= 0
          else -> order >= 0
        }
      }
    }
  }
}
