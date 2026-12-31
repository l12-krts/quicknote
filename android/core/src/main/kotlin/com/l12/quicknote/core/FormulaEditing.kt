package com.l12.quicknote.core

/** What the bar over the keyboard needs while a formula is typed. */
object FormulaEditing {
  /** `cells`: with the color they share with their outline in the table. */
  data class Reference(val range: Range, val cells: CellRange, val color: Int)

  /** How many colors references cycle through. */
  private const val COLORS = 6

  /** The other end of a range whose first reference is at `index`. */
  private fun rangeEnd(tokens: List<FormulaToken>, index: Int): FormulaToken? =
    tokens.getOrNull(index + 2)?.takeIf { tokens[index + 1].kind == FormulaToken.Kind.Colon && it.kind is FormulaToken.Kind.Reference }

  private fun reference(token: FormulaToken) = (token.kind as FormulaToken.Kind.Reference).reference

  /** The cells a formula refers to, each with its color. */
  fun references(text: String): List<Reference> {
    val tokens = lexFormula(text)
    val out = LinkedHashMap<CellRange, Reference>()
    var at = 0
    while (at < tokens.size) {
      val token = tokens[at]
      if (token.kind is FormulaToken.Kind.Reference) {
        val end = rangeEnd(tokens, at)
        if (end != null) at += 2
        val cells = CellRange(reference(token).cell, reference(end ?: token).cell)
        if (cells !in out) out[cells] = Reference(token.range.from upTo (end ?: token).range.to, cells, out.size % COLORS)
      }
      at++
    }
    return out.values.toList()
  }

  /** `range`: what a pick replaces. */
  data class Completion(val range: Range, val functions: List<FormulaFunction>)

  /** The function name being typed at `caret`, where a value can start. */
  fun completion(text: String, caret: Int): Completion? {
    if (!TableEvaluator.isFormula(text) || caret > text.length) return null
    fun isLetter(char: Char) = char in 'a'..'z' || char in 'A'..'Z' || char == '_'
    fun isPart(char: Char) = isLetter(char) || char.isAsciiDigit() || char == '.'

    if ((0 until caret).count { text[it] == '"' } % 2 != 0) return null
    var start = caret
    while (start > 0 && isPart(text[start - 1])) start--
    while (start < caret && !isLetter(text[start])) start++
    if (start >= caret) return null
    val last = text.substring(0, start).trimmed().lastOrNull()
    if (last == null || last !in "-+*/^%&=<>!(,;") return null

    var end = caret
    while (end < text.length && isPart(text[end])) end++
    val prefix = text.substring(start, caret).uppercase()
    val functions = FormulaFunction.all.filter { it.name.startsWith(prefix) }
    if (functions.isEmpty()) return null
    // A name already written out and called needs no list.
    val word = text.substring(start, end).uppercase()
    if (text.substring(end).trimmed().startsWith("(") && functions.any { it.name == word }) return null
    return Completion(start upTo end, functions)
  }

  data class Signature(val function: FormulaFunction, val argument: Int)

  /** The innermost known function call the caret is in, and which argument. */
  fun signature(text: String, caret: Int): Signature? {
    val names = mutableListOf<String?>()
    val counts = mutableListOf<Int>()
    var previous: FormulaToken.Kind? = null
    for (token in lexFormula(text.take(caret))) {
      when (token.kind) {
        FormulaToken.Kind.Space -> continue
        FormulaToken.Kind.Open -> {
          names += (previous as? FormulaToken.Kind.Name)?.name
          counts += 0
        }
        FormulaToken.Kind.Close -> if (names.isNotEmpty()) {
          names.removeAt(names.lastIndex)
          counts.removeAt(counts.lastIndex)
        }
        FormulaToken.Kind.Comma -> if (counts.isNotEmpty()) counts[counts.lastIndex]++
        else -> {}
      }
      previous = token.kind
    }
    for (index in names.indices.reversed()) FormulaFunction.named(names[index] ?: continue)?.let { return Signature(it, counts[index]) }
    return null
  }

  enum class Axis { ROW, COLUMN }

  /**
   * A cell's text with its references moved for `count` rows or columns
   * inserted at `index` (or, below 0, deleted from there on), as Excel does:
   * references past the spot move, a range across it grows or shrinks, and a
   * reference to a deleted cell becomes #REF!.
   */
  fun shift(text: String, axis: Axis, index: Int, count: Int): String {
    if (!TableEvaluator.isFormula(text) || count == 0) return text
    val removed = maxOf(0, -count)

    fun place(reference: FormulaReference) = if (axis == Axis.ROW) reference.cell.row else reference.cell.column
    fun moved(reference: FormulaReference, value: Int) =
      reference.copy(cell = if (axis == Axis.ROW) reference.cell.copy(row = value) else reference.cell.copy(column = value)).text
    fun single(value: Int): Int? =
      when {
        value < index -> value
        count > 0 -> value + count
        value >= index + removed -> value - removed
        else -> null
      }
    fun span(from: Int, to: Int): Pair<Int, Int>? {
      if (count > 0) return (if (from >= index) from + count else from) to (if (to >= index) to + count else to)
      val last = index + removed - 1
      val start = if (from < index) from else if (from > last) from - removed else index
      val end = if (to < index) to else if (to > last) to - removed else index - 1
      return if (end < start) null else start to end
    }

    val tokens = lexFormula(text)
    val out = StringBuilder()
    var copied = 0
    var at = 0
    while (at < tokens.size) {
      val token = tokens[at]
      if (token.kind !is FormulaToken.Kind.Reference) {
        at++
        continue
      }
      val start = reference(token)
      var range = token.range
      val endToken = rangeEnd(tokens, at)
      val replacement =
        if (endToken != null) {
          val end = reference(endToken)
          range = range.from upTo endToken.range.to
          at += 2
          val isAscending = place(start) <= place(end)
          span(minOf(place(start), place(end)), maxOf(place(start), place(end)))?.let { (from, to) ->
            "${moved(start, if (isAscending) from else to)}:${moved(end, if (isAscending) to else from)}"
          }
        } else single(place(start))?.let { moved(start, it) }
      val shown = replacement ?: FormulaError.REF.shown
      if (!shown.equals(text.substring(range), ignoreCase = true)) {
        out.append(text, copied, range.from).append(shown)
        copied = range.to
      }
      at++
    }
    return out.append(text, copied, text.length).toString()
  }

  /**
   * Text copied from a spreadsheet (tab-separated, a row per line, quoted cells
   * may hold tabs, line breaks and `""`) as rows of cells, or null for text
   * that is a single value.
   */
  fun pastedGrid(text: String): List<List<String>>? {
    val source = text.withUnixLineBreaks.removeSuffix("\n")
    if ('\t' !in source && '\n' !in source) return null
    val rows = mutableListOf(mutableListOf<String>())
    var cell = StringBuilder()
    var at = 0
    while (at < source.length) {
      if (source[at] == '"' && cell.isEmpty()) {
        val quoted = quotedCell(source, at)
        if (quoted != null) {
          cell = StringBuilder(quoted.first)
          at = quoted.second
          continue
        }
      }
      when (source[at]) {
        '\t' -> {
          rows.last() += cell.toString()
          cell = StringBuilder()
        }
        '\n' -> {
          rows.last() += cell.toString()
          cell = StringBuilder()
          rows += mutableListOf<String>()
        }
        else -> cell.append(source[at])
      }
      at++
    }
    rows.last() += cell.toString()
    return rows
  }

  private fun quotedCell(source: String, start: Int): Pair<String, Int>? {
    val value = StringBuilder()
    var at = start + 1
    while (at < source.length) {
      if (source[at] == '"') {
        if (at + 1 >= source.length || source[at + 1] != '"') {
          val end = at + 1
          return if (end == source.length || source[end] == '\t' || source[end] == '\n') value.toString() to end else null
        }
        at++
      }
      value.append(source[at])
      at++
    }
    return null
  }
}

/** What the autocomplete offers and the argument hint shows. */
data class FormulaFunction(
  val name: String,
  /** `[optional]`, `…` for "and more". */
  val arguments: List<String>,
  val summary: String,
) {
  /**
   * Which of the arguments the one at `index` is: the last one before a `…`
   * stands for all the rest.
   */
  fun activeArgument(index: Int): Int? {
    if (arguments.isEmpty()) return null
    val isOpenEnded = arguments.last() == "…"
    val end = arguments.size - (if (isOpenEnded) 2 else 1)
    return if (index <= end) index else if (isOpenEnded) end else null
  }

  companion object {
    private fun of(name: String, arguments: String, summary: String) =
      FormulaFunction(name, if (arguments.isEmpty()) emptyList() else arguments.split(", "), summary)

    val all: List<FormulaFunction> = listOf(
      of("SUM", "number1, [number2], …", "Adds numbers"),
      of("AVERAGE", "number1, [number2], …", "The average of numbers"),
      of("MIN", "number1, [number2], …", "The smallest number"),
      of("MAX", "number1, [number2], …", "The largest number"),
      of("COUNT", "value1, [value2], …", "How many numbers there are"),
      of("COUNTA", "value1, [value2], …", "How many cells are not empty"),
      of("COUNTBLANK", "range", "How many cells are empty"),
      of("COUNTIF", "range, criteria", "How many cells meet a condition, like \">10\" or \"tea\""),
      of("SUMIF", "range, criteria, [sum_range]", "Adds the cells that meet a condition"),
      of("AVERAGEIF", "range, criteria, [average_range]", "The average of the cells that meet a condition"),
      of("PRODUCT", "number1, [number2], …", "Multiplies numbers"),
      of("MEDIAN", "number1, [number2], …", "The middle number"),
      of("ROUND", "number, [digits]", "Rounds to a number of digits"),
      of("ROUNDUP", "number, [digits]", "Rounds away from zero"),
      of("ROUNDDOWN", "number, [digits]", "Rounds toward zero"),
      of("INT", "number", "Rounds down to a whole number"),
      of("TRUNC", "number, [digits]", "Cuts off the decimals"),
      of("FLOOR", "number, [significance]", "Rounds down to a multiple of significance"),
      of("CEILING", "number, [significance]", "Rounds up to a multiple of significance"),
      of("ABS", "number", "The number without its sign"),
      of("SIGN", "number", "1, 0 or -1 by the sign of the number"),
      of("MOD", "number, divisor", "The remainder of a division"),
      of("POWER", "number, power", "A number raised to a power"),
      of("SQRT", "number", "The square root"),
      of("EXP", "number", "e raised to a power"),
      of("LN", "number", "The natural logarithm"),
      of("LOG", "number, [base]", "The logarithm (base 10 unless given)"),
      of("LOG10", "number", "The base-10 logarithm"),
      of("PI", "", "The number π"),
      of("IF", "condition, value_if_true, [value_if_false]", "One value if a condition holds, another if not"),
      of("IFERROR", "value, value_if_error", "A value, or another one if it is an error"),
      of("AND", "logical1, [logical2], …", "TRUE if all are true"),
      of("OR", "logical1, [logical2], …", "TRUE if any is true"),
      of("NOT", "logical", "The opposite of a logical value"),
      of("CONCAT", "text1, [text2], …", "Joins text"),
      of("LEN", "text", "The number of characters"),
      of("LEFT", "text, [count]", "The first characters"),
      of("RIGHT", "text, [count]", "The last characters"),
      of("MID", "text, start, count", "Characters from the middle"),
      of("UPPER", "text", "Text in capitals"),
      of("LOWER", "text", "Text in lower case"),
      of("TRIM", "text", "Text without extra spaces"),
      of("VALUE", "text", "The number written in text"),
    )

    private val byName = all.associateBy { it.name }.toMutableMap().also { known ->
      for ((alias, name) in mapOf("AVG" to "AVERAGE", "POW" to "POWER", "CEIL" to "CEILING", "CONCATENATE" to "CONCAT")) known[alias] = known.getValue(name).copy(name = alias)
    }

    fun named(name: String): FormulaFunction? = byName[name.uppercase()]
  }
}
