package com.l12.quicknote.core

import java.io.File
import kotlinx.serialization.DeserializationStrategy
import kotlinx.serialization.Serializable
import kotlinx.serialization.builtins.ListSerializer
import kotlinx.serialization.json.Json
import org.junit.Assert.assertEquals
import org.junit.Test

/**
 * The same input, the same output as the desktop app's modules: the vectors the
 * iOS app's tests use too (see ios/QuicknoteKit/Tests/vectors.mjs).
 */
class VectorTest {
  private val json = Json { ignoreUnknownKeys = true }

  private fun <T> vectors(name: String, serializer: DeserializationStrategy<T>): T =
    json.decodeFromString(serializer, File(System.getProperty("vectors"), "$name.json").readText())

  @Serializable
  private class Change(val from: Int, val to: Int, val insert: String)

  @Serializable
  private class Merge(val base: String, val ours: String, val theirs: String, val clean: Boolean, val text: String, val changes: List<Change> = emptyList())

  @Test
  fun merges() {
    for (item in vectors("merge", ListSerializer(Merge.serializer()))) {
      val given = listOf(item.base, item.ours, item.theirs).toString()
      val result = mergeText(item.base, item.ours, item.theirs)
      assertEquals(given, item.clean to item.text, result.clean to result.text)
      assertEquals(given, item.changes.map { TextEdit(it.from upTo it.to, it.insert) }, textEdits(item.base, item.ours))
    }
  }

  @Serializable
  private class Parsed(val raw: String, val id: String? = null, val pinned: Boolean, val content: String, val again: String)

  @Serializable
  private class Notes(val parsed: List<Parsed>, val merged: List<Merge>)

  @Test
  fun noteFiles() {
    val vectors = vectors("notes", Notes.serializer())
    for (item in vectors.parsed) {
      val file = NoteFile.parse(item.raw)
      assertEquals(item.raw, listOf(item.id, item.pinned, item.content, item.again), listOf(file.meta.id, file.meta.pinned, file.content, file.encoded()))
    }
    for (item in vectors.merged) {
      val result = mergeNoteText(item.base, item.ours, item.theirs)
      assertEquals(listOf(item.base, item.ours, item.theirs).toString(), item.clean to item.text, result.clean to result.text)
    }
  }

  @Serializable
  private class Segment(val name: String, val safe: String, val path: String)

  @Serializable
  private class Key(val path: String, val key: String)

  @Serializable
  private class Rule(val path: String, val isProblem: Boolean, val isExcluded: Boolean, val isMergeable: Boolean)

  @Serializable
  private class Unique(val folder: String, val name: String, val path: String, val taken: List<String>)

  @Serializable
  private class Destination(val path: String, val destination: String, val back: String)

  @Serializable
  private class Attachment(val name: String, val safe: String)

  @Serializable
  private class Paths(val attachments: List<Attachment>, val segments: List<Segment>, val keys: List<Key>, val sync: List<Rule>, val unique: List<Unique>, val destinations: List<Destination>)

  @Test
  fun pathsAndNames() {
    val vectors = vectors("paths", Paths.serializer())
    for (item in vectors.segments) {
      assertEquals(item.name, item.safe, VaultPath.safeSegment(item.name))
      assertEquals(item.name, item.path, VaultPath.note("Folder/Sub", item.name))
    }
    for (item in vectors.attachments) assertEquals(item.name, item.safe, VaultPath.attachmentName(item.name))
    for (item in vectors.keys) assertEquals(item.path, item.key, VaultPath.key(item.path))
    for (item in vectors.sync) {
      assertEquals(item.path, item.isProblem, SyncPath.problem(item.path) != null)
      assertEquals(item.path, item.isExcluded, SyncPath.isExcluded(item.path))
      assertEquals(item.path, item.isMergeable, SyncPath.isMergeable(item.path))
    }
    for (item in vectors.unique) assertEquals(item.path, VaultPath.unique(item.folder, item.name, item.taken.toSet()))
    for (item in vectors.destinations) {
      assertEquals(item.destination, VaultPath.markdownDestination(item.path))
      assertEquals(item.back, VaultPath.destinationValue(item.destination))
    }
  }

  @Serializable
  private class Link(val from: Int, val to: Int, val target: String, val place: String, val alias: String)

  @Serializable
  private class Found(val text: String, val links: List<Link>, val retargeted: String)

  @Serializable
  private class Place(val id: String, val path: String)

  @Serializable
  private class Resolved(val target: String, val id: String? = null)

  @Serializable
  private class Links(val found: List<Found>, val notes: List<Place>, val resolved: List<Resolved>)

  @Test
  fun links() {
    val vectors = vectors("links", Links.serializer())
    val targets = mapOf("Plan" to "Work/Plan 2", "a" to "b", "real" to "real", "日本" to "Japan", "A" to "Z")
    for (item in vectors.found) {
      assertEquals(
        item.text, item.links.map { listOf(it.from, it.to, it.target, it.place, it.alias) },
        WikiLink.all(item.text).map { listOf(it.range.from, it.range.to, it.target, it.place, it.alias) })
      assertEquals(item.retargeted, WikiLink.retarget(item.text) { targets[it] })
    }
    val resolver = LinkResolver(vectors.notes.map { Note(it.id, it.path, "") })
    for (item in vectors.resolved) assertEquals(item.target, item.id, resolver.resolve(item.target))
  }

  @Serializable
  private class Shown(val formula: String, val shown: String, val kind: String)

  @Serializable
  private class Shift(val cell: String, val axis: String, val text: String, val at: Int, val count: Int)

  @Serializable
  private class Read(val text: String, val markdown: String, val rows: List<List<String>>, val align: List<String?>)

  @Serializable
  private class Edits(
    val insertRow: List<List<String>>, val deleteRow: List<List<String>>, val insertColumn: List<List<String>>, val deleteColumn: List<List<String>>,
    val paste: List<List<String>>, val sorted: List<List<String>>, val sortedDown: List<List<String>>, val sortedText: List<List<String>>,
  )

  @Serializable
  private class Completion(val start: Int, val end: Int, val names: List<String>)

  @Serializable
  private class Signature(val name: String, val argument: Int)

  @Serializable
  private class Typed(val text: String, val caret: Int, val completion: Completion? = null, val signature: Signature? = null)

  @Serializable
  private class Grid(val text: String, val rows: List<List<String>>? = null)

  @Serializable
  private class Tables(
    val grid: List<List<String>>, val shown: List<Shown>, val circular: List<List<String>>, val circularShown: List<List<String>>, val shifts: List<Shift>,
    val read: List<Read>, val edits: Edits, val typed: List<Typed>, val grids: List<Grid>,
  )

  @Test
  fun formulas() {
    val vectors = vectors("tables", Tables.serializer())
    for (item in vectors.shown) {
      val evaluator = TableEvaluator(vectors.grid + listOf(listOf(item.formula)))
      val cell = CellPosition(vectors.grid.size, 0)
      assertEquals(item.formula, item.shown to item.kind.uppercase(), evaluator.shown(cell) to evaluator.kind(cell).name)
    }
    val loop = TableEvaluator(vectors.circular)
    assertEquals(vectors.circularShown, vectors.circularShown.mapIndexed { row, cells -> cells.indices.map { loop.shown(CellPosition(row, it)) } })
    for (item in vectors.shifts) {
      val axis = if (item.axis == "row") FormulaEditing.Axis.ROW else FormulaEditing.Axis.COLUMN
      assertEquals(item.text, FormulaEditing.shift(item.cell, axis, item.at, item.count))
    }
    for (item in vectors.typed) {
      val completion = FormulaEditing.completion(item.text, item.caret)
      assertEquals(item.text, item.completion?.let { (it.start upTo it.end) to it.names }, completion?.let { it.range to it.functions.map { one -> one.name } })
      val signature = FormulaEditing.signature(item.text, item.caret)
      assertEquals(item.text, item.signature?.let { it.name to it.argument }, signature?.let { it.function.name to it.argument })
    }
  }

  @Test
  fun tables() {
    val vectors = vectors("tables", Tables.serializer())
    val names = mapOf(MarkdownTable.Alignment.START to "left", MarkdownTable.Alignment.CENTER to "center", MarkdownTable.Alignment.END to "right")
    for (item in vectors.read) {
      val table = MarkdownTable.parse(item.text)
      assertEquals(item.rows, table.rows)
      assertEquals(item.align, table.alignments.map { names[it] })
      assertEquals(item.markdown, table.markdown)
    }
    val table = MarkdownTable(vectors.grid)
    val edits = vectors.edits
    assertEquals(edits.insertRow, table.insertingRow(2).rows)
    assertEquals(edits.deleteRow, table.deletingRow(2).rows)
    assertEquals(edits.insertColumn, table.insertingColumn(1).rows)
    assertEquals(edits.deleteColumn, table.deletingColumn(1).rows)
    assertEquals(edits.paste, table.pasting(listOf(listOf("p", "q"), listOf("r")), CellPosition(5, 4)).rows)
    assertEquals(edits.sorted, table.sorted(1).rows)
    assertEquals(edits.sortedDown, table.sorted(2, descending = true).rows)
    assertEquals(edits.sortedText, table.sorted(0).rows)
    for (item in vectors.grids) assertEquals(item.text, item.rows, FormulaEditing.pastedGrid(item.text))
  }

  @Serializable
  private class Slice(val label: String, val percent: String, val value: Double, val id: Int)

  @Serializable
  private class Pie(val text: String, val slices: List<Slice>)

  @Serializable
  private class Graph(val expression: String, val isDrawn: Boolean)

  @Serializable
  private class Charts(val pies: List<Pie>, val graphs: List<Graph>)

  @Test
  fun charts() {
    val vectors = vectors("charts", Charts.serializer())
    for (item in vectors.pies) {
      assertEquals(
        item.text, item.slices.map { listOf(it.label, it.value, it.percent, it.id) },
        PieChart.parse(item.text).slices.map { listOf(it.label, it.value, it.percent, it.id) })
    }
    for (item in vectors.graphs) assertEquals(item.expression, item.isDrawn, GraphExpression.parse(item.expression) != null)
  }
}
