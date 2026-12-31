package com.l12.quicknote.core

import java.text.Collator

/**
 * A pipe table in a note: rows of cell text, the header row first. Read and
 * written exactly as the desktop app does, so a table edited on the phone
 * changes only where it was edited. A value: an edit gives a new one.
 */
class MarkdownTable(rows: List<List<String>>, alignments: List<Alignment?> = emptyList()) {
  enum class Alignment { START, CENTER, END }

  /** All rows have the same number of cells. */
  val rows: List<List<String>>
  val alignments: List<Alignment?>

  init {
    val filled = rows.ifEmpty { listOf(listOf("")) }
    val width = maxOf(1, filled.maxOf { it.size })
    this.rows = filled.map { row -> if (row.size == width) row else row + List(width - row.size) { "" } }
    this.alignments = List(width) { alignments.getOrNull(it) }
  }

  val rowCount get() = rows.size
  val columnCount get() = alignments.size

  override fun equals(other: Any?) = other is MarkdownTable && rows == other.rows && alignments == other.alignments
  override fun hashCode() = rows.hashCode() * 31 + alignments.hashCode()

  operator fun contains(cell: CellPosition) = cell.row in rows.indices && cell.column in alignments.indices
  operator fun get(cell: CellPosition): String = rows[cell.row][cell.column]

  // Writing

  /** The table as Markdown, columns padded to line up. */
  val markdown: String
    get() {
      val cells = rows.map { it.map(::written) }
      val widths = alignments.indices.map { column -> maxOf(3, cells.maxOf { displayWidth(it[column]) }) }
      fun line(cells: List<String>) = cells.joinToString(" | ", "| ", " |")
      val delimiter = widths.mapIndexed { column, width ->
        when (alignments[column]) {
          Alignment.CENTER -> ":" + "-".repeat(width - 2) + ":"
          Alignment.END -> "-".repeat(width - 1) + ":"
          Alignment.START -> ":" + "-".repeat(width - 1)
          null -> "-".repeat(width)
        }
      }
      val lines = cells.map { row -> line(row.mapIndexed { column, text -> padded(text, widths[column], alignments[column]) }) }.toMutableList()
      lines.add(1, line(delimiter))
      return lines.joinToString("\n")
    }

  // Editing

  fun setting(cell: CellPosition, text: String): MarkdownTable =
    MarkdownTable(rows.mapIndexed { index, row -> if (index == cell.row) row.toMutableList().also { it[cell.column] = text } else row }, alignments)

  private fun shifted(rows: List<List<String>>, axis: FormulaEditing.Axis, index: Int, count: Int) =
    rows.map { row -> row.map { FormulaEditing.shift(it, axis, index, count) } }

  /** A blank row in front of the one at `index`. */
  fun insertingRow(index: Int): MarkdownTable =
    MarkdownTable(shifted(rows, FormulaEditing.Axis.ROW, index, 1).toMutableList().also { it.add(index, List(columnCount) { "" }) }, alignments)

  /** The last row can't go; it's emptied instead. */
  fun deletingRow(index: Int): MarkdownTable {
    if (rowCount <= 1) return MarkdownTable(listOf(List(columnCount) { "" }), alignments)
    return MarkdownTable(shifted(rows.filterIndexed { at, _ -> at != index }, FormulaEditing.Axis.ROW, index, -1), alignments)
  }

  fun insertingColumn(index: Int): MarkdownTable =
    MarkdownTable(
      shifted(rows, FormulaEditing.Axis.COLUMN, index, 1).map { row -> row.toMutableList().also { it.add(index, "") } },
      alignments.toMutableList().also { it.add(index, null) })

  fun deletingColumn(index: Int): MarkdownTable {
    if (columnCount <= 1) return MarkdownTable(rows.map { listOf("") }, alignments)
    val left = rows.map { row -> row.filterIndexed { at, _ -> at != index } }
    return MarkdownTable(shifted(left, FormulaEditing.Axis.COLUMN, index, -1), alignments.filterIndexed { at, _ -> at != index })
  }

  fun aligning(column: Int, alignment: Alignment?): MarkdownTable = MarkdownTable(rows, alignments.toMutableList().also { it[column] = alignment })

  /**
   * The rows below the header sorted by what a column shows: numbers, then
   * text (A→Z, regardless of case), then TRUE / FALSE; empty cells last.
   */
  fun sorted(column: Int, descending: Boolean = false): MarkdownTable {
    class Keyed(val row: List<String>, val kind: TableEvaluator.Kind, val shown: String)
    val ranks = listOf(TableEvaluator.Kind.NUMBER, TableEvaluator.Kind.TEXT, TableEvaluator.Kind.BOOLEAN, TableEvaluator.Kind.ERROR, TableEvaluator.Kind.EMPTY)
    val evaluator = TableEvaluator(rows)
    val collator = Collator.getInstance()
    val keyed = rows.indices.drop(1).map { CellPosition(it, column) }.map { Keyed(rows[it.row], evaluator.kind(it), evaluator.shown(it)) }
    val sorted = keyed.sortedWith { a, b ->
      if (a.kind == TableEvaluator.Kind.EMPTY || b.kind == TableEvaluator.Kind.EMPTY) return@sortedWith ranks.indexOf(a.kind).compareTo(ranks.indexOf(b.kind))
      val order =
        if (a.kind != b.kind) ranks.indexOf(a.kind).compareTo(ranks.indexOf(b.kind))
        else if (a.kind == TableEvaluator.Kind.NUMBER) (plainNumber(a.shown) ?: 0.0).compareTo(plainNumber(b.shown) ?: 0.0)
        else collator.compare(a.shown.lower(), b.shown.lower())
      if (descending) -order else order
    }
    return MarkdownTable(listOf(rows[0]) + sorted.map { it.row }, alignments)
  }

  /** Cells pasted from `cell` on; the table grows to fit them. */
  fun pasting(grid: List<List<String>>, cell: CellPosition): MarkdownTable {
    val width = maxOf(columnCount, cell.column + (grid.maxOfOrNull { it.size } ?: 0))
    val rows = List(maxOf(rowCount, cell.row + grid.size)) { row ->
      List(width) { column -> grid.getOrNull(row - cell.row)?.getOrNull(column - cell.column) ?: this.rows.getOrNull(row)?.getOrNull(column) ?: "" }
    }
    return MarkdownTable(rows, alignments)
  }

  companion object {
    fun parse(markdown: String): MarkdownTable {
      val rows = mutableListOf<List<String>>()
      var alignments = emptyList<Alignment?>()
      markdown.split('\n').filter { it.trimmed().isNotEmpty() }.forEachIndexed { index, line ->
        if (index == 1 && isDelimiter(line)) alignments = cells(line).map(::alignment) else rows += cells(line)
      }
      return MarkdownTable(rows, alignments)
    }

    /** One row's cells: split on `|` not escaped by `\`, edge pipes dropped. */
    internal fun cells(line: String): List<String> {
      var text = line.trimmed().removePrefix("|")
      if (text.endsWith("|") && !text.endsWith("\\|")) text = text.dropLast(1)
      val cells = mutableListOf<String>()
      val current = StringBuilder()
      var at = 0
      while (at < text.length) {
        if (text[at] == '\\' && at + 1 < text.length && text[at + 1] == '|') {
          current.append('|')
          at += 2
          continue
        }
        if (text[at] == '|') {
          cells += current.toString().trimmed()
          current.setLength(0)
        } else current.append(text[at])
        at++
      }
      cells += current.toString().trimmed()
      return cells
    }

    /** The `| --- | :-: |` row under the header. */
    fun isDelimiter(line: String): Boolean = cells(line).all { cell ->
      val dashes = cell.filterNot { it.isSpace() }.removePrefix(":").removeSuffix(":")
      dashes.isNotEmpty() && dashes.all { it == '-' }
    }

    private fun alignment(cell: String): Alignment? {
      val value = cell.filterNot { it.isSpace() }
      val isStart = value.startsWith(":")
      return if (value.endsWith(":")) (if (isStart) Alignment.CENTER else Alignment.END) else if (isStart) Alignment.START else null
    }

    private fun written(cell: String) = cell.withUnixLineBreaks.replace('\n', ' ').replace("|", "\\|").trimmed()

    /** Wide (CJK, emoji) characters count as two, so columns line up in a monospaced view. */
    private fun displayWidth(text: String): Int = text.codePoints().map { point ->
      when (point) {
        in 0x1100..0x115F, in 0x2E80..0xA4CF, in 0xAC00..0xD7A3, in 0xF900..0xFAFF, in 0xFE30..0xFE4F, in 0xFF00..0xFF60, in 0xFFE0..0xFFE6 -> 2
        else -> if (point >= 0x1F300) 2 else 1
      }
    }.sum()

    private fun padded(text: String, width: Int, alignment: Alignment?): String {
      val gap = maxOf(0, width - displayWidth(text))
      val left = if (alignment == Alignment.END) gap else if (alignment == Alignment.CENTER) gap / 2 else 0
      return " ".repeat(left) + text + " ".repeat(gap - left)
    }
  }
}
