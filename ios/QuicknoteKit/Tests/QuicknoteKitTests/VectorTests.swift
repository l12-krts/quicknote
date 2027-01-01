import Foundation
import Testing

@testable import QuicknoteKit

/// The same input, the same output as the desktop app's modules (see
/// ../vectors.mjs).
@Suite struct VectorTests {
  private func vectors<Value: Decodable>(_ name: String, as type: Value.Type = Value.self) throws -> Value {
    let url = try #require(Bundle.module.url(forResource: name, withExtension: "json", subdirectory: "Vectors"))
    return try JSONDecoder().decode(Value.self, from: Data(contentsOf: url))
  }

  // MARK: Merging

  private struct Merge: Decodable {
    struct Change: Decodable {
      var from: Int
      var to: Int
      var insert: String
    }
    var base: String
    var ours: String
    var theirs: String
    var clean: Bool
    var text: String
    var changes: [Change]
  }

  @Test func merges() throws {
    for item in try vectors("merge", as: [Merge].self) {
      let result = mergeText(base: item.base, ours: item.ours, theirs: item.theirs)
      #expect(result.clean == item.clean && identical(result.text, item.text), "base: \(item.base.debugDescription)\nours: \(item.ours.debugDescription)\ntheirs: \(item.theirs.debugDescription)")
      let edits = textEdits(from: item.base, to: item.ours)
      #expect(edits == item.changes.map { TextEdit(range: $0.from..<$0.to, insert: $0.insert) })
    }
  }

  // MARK: Note files

  private struct Notes: Decodable {
    struct Parsed: Decodable {
      var raw: String
      var id: String?
      var pinned: Bool
      var content: String
      var again: String
    }
    struct Merged: Decodable {
      var base: String
      var ours: String
      var theirs: String
      var clean: Bool
      var text: String
    }
    var parsed: [Parsed]
    var merged: [Merged]
  }

  @Test func noteFiles() throws {
    let vectors = try vectors("notes", as: Notes.self)
    for item in vectors.parsed {
      let file = NoteFile(parsing: item.raw)
      #expect(file.meta.id == item.id && file.meta.pinned == item.pinned && identical(file.content, item.content), "\(item.raw.debugDescription)")
      #expect(identical(file.encoded(), item.again), "\(item.raw.debugDescription)")
    }
    for item in vectors.merged {
      let result = mergeNoteText(base: item.base, ours: item.ours, theirs: item.theirs)
      #expect(result.clean == item.clean && identical(result.text, item.text), "\(item.base.debugDescription)\n\(item.ours.debugDescription)\n\(item.theirs.debugDescription)")
    }
  }

  // MARK: Paths

  private struct Paths: Decodable {
    struct Segment: Decodable { var name, safe, path: String }
    struct Key: Decodable { var path, key: String }
    struct Rule: Decodable {
      var path: String
      var isProblem, isExcluded, isMergeable: Bool
    }
    struct Unique: Decodable {
      var folder, name, path: String
      var taken: [String]
    }
    struct Destination: Decodable { var path, destination, back: String }
    struct Attachment: Decodable { var name, safe: String }
    var attachments: [Attachment]
    var segments: [Segment]
    var keys: [Key]
    var sync: [Rule]
    var unique: [Unique]
    var destinations: [Destination]
  }

  @Test func pathsAndNames() throws {
    let vectors = try vectors("paths", as: Paths.self)
    for item in vectors.segments {
      #expect(identical(VaultPath.safeSegment(item.name), item.safe), "\(item.name.debugDescription)")
      #expect(identical(VaultPath.note(folder: "Folder/Sub", title: item.name), item.path), "\(item.name.debugDescription)")
    }
    for item in vectors.attachments { #expect(identical(VaultPath.attachmentName(item.name), item.safe), "\(item.name.debugDescription)") }
    for item in vectors.keys { #expect(identical(VaultPath.key(item.path), item.key), "\(item.path.debugDescription)") }
    for item in vectors.sync {
      #expect((SyncPath.problem(item.path) != nil) == item.isProblem, "\(item.path)")
      #expect(SyncPath.isExcluded(item.path) == item.isExcluded, "\(item.path)")
      #expect(SyncPath.isMergeable(item.path) == item.isMergeable, "\(item.path)")
    }
    for item in vectors.unique { #expect(VaultPath.unique(folder: item.folder, name: item.name, taken: Set(item.taken)) == item.path) }
    for item in vectors.destinations {
      #expect(VaultPath.markdownDestination(item.path) == item.destination)
      #expect(VaultPath.destinationValue(item.destination) == item.back)
    }
  }

  // MARK: Links

  private struct Links: Decodable {
    struct Found: Decodable {
      struct Link: Decodable {
        var from, to: Int
        var target, place, alias: String
      }
      var text: String
      var links: [Link]
      var retargeted: String
    }
    struct Place: Decodable { var id, title, folder, path: String }
    struct Resolved: Decodable {
      var target: String
      var id: String?
    }
    var found: [Found]
    var notes: [Place]
    var resolved: [Resolved]
  }

  @Test func links() throws {
    let vectors = try vectors("links", as: Links.self)
    let targets = ["Plan": "Work/Plan 2", "a": "b", "real": "real", "日本": "Japan", "A": "Z"]
    for item in vectors.found {
      let links = WikiLink.all(in: item.text)
      #expect(links.map(\.range) == item.links.map { $0.from..<$0.to }, "\(item.text)")
      #expect(links.map(\.target) == item.links.map(\.target), "\(item.text)")
      #expect(links.map(\.place) == item.links.map(\.place), "\(item.text)")
      #expect(links.map(\.alias) == item.links.map(\.alias), "\(item.text)")
      #expect(WikiLink.retarget(item.text) { targets[$0] } == item.retargeted)
    }
    let resolver = LinkResolver(vectors.notes.map { Note(id: $0.id, path: $0.path, file: NoteFile(meta: NoteMeta(), content: ""), mtime: 0) })
    for item in vectors.resolved { #expect(resolver.resolve(item.target) == item.id, "\(item.target)") }
  }

  // MARK: Tables

  private struct Tables: Decodable {
    struct Shown: Decodable { var formula, shown, kind: String }
    struct Shift: Decodable {
      var cell, axis, text: String
      var at, count: Int
    }
    struct Read: Decodable {
      var text, markdown: String
      var rows: [[String]]
      var align: [String?]
    }
    struct Edits: Decodable { var insertRow, deleteRow, insertColumn, deleteColumn, paste, sorted, sortedDown, sortedText: [[String]] }
    struct Typed: Decodable {
      struct Completion: Decodable {
        var start, end: Int
        var names: [String]
      }
      struct Signature: Decodable {
        var name: String
        var argument: Int
      }
      var text: String
      var caret: Int
      var completion: Completion?
      var signature: Signature?
    }
    struct Grid: Decodable {
      var text: String
      var rows: [[String]]?
    }
    var grid: [[String]]
    var shown: [Shown]
    var circular, circularShown: [[String]]
    var shifts: [Shift]
    var read: [Read]
    var edits: Edits
    var typed: [Typed]
    var grids: [Grid]
  }

  @Test func formulas() throws {
    let vectors = try vectors("tables", as: Tables.self)
    for item in vectors.shown {
      let evaluator = TableEvaluator(rows: vectors.grid + [[item.formula]])
      let cell = CellPosition(row: vectors.grid.count, column: 0)
      #expect(evaluator.shown(cell) == item.shown, "\(item.formula)")
      #expect("\(evaluator.kind(cell))" == item.kind, "\(item.formula)")
    }
    let loop = TableEvaluator(rows: vectors.circular)
    for (row, cells) in vectors.circularShown.enumerated() {
      for (column, shown) in cells.enumerated() { #expect(loop.shown(CellPosition(row: row, column: column)) == shown) }
    }
    for item in vectors.shifts {
      #expect(FormulaEditing.shift(item.cell, item.axis == "row" ? .row : .column, at: item.at, by: item.count) == item.text, "\(item)")
    }
    for item in vectors.typed {
      let completion = FormulaEditing.completion(item.text, caret: item.caret)
      #expect(completion?.range == item.completion.map { $0.start..<$0.end }, "\(item.text)")
      #expect(completion?.functions.map(\.name) == item.completion?.names, "\(item.text)")
      let signature = FormulaEditing.signature(item.text, caret: item.caret)
      #expect(signature?.function.name == item.signature?.name && signature?.argument == item.signature?.argument, "\(item.text)")
    }
  }

  @Test func tables() throws {
    let vectors = try vectors("tables", as: Tables.self)
    for item in vectors.read {
      let table = MarkdownTable(markdown: item.text)
      #expect(table.rows == item.rows)
      let names: [MarkdownTable.Alignment: String] = [.leading: "left", .center: "center", .trailing: "right"]
      #expect(table.alignments.map { $0.flatMap { names[$0] } } == item.align)
      #expect(table.markdown == item.markdown)
    }
    func edited(_ edit: (inout MarkdownTable) -> Void) -> [[String]] {
      var table = MarkdownTable(rows: vectors.grid)
      edit(&table)
      return table.rows
    }
    #expect(edited { $0.insertRow(at: 2) } == vectors.edits.insertRow)
    #expect(edited { $0.deleteRow(at: 2) } == vectors.edits.deleteRow)
    #expect(edited { $0.insertColumn(at: 1) } == vectors.edits.insertColumn)
    #expect(edited { $0.deleteColumn(at: 1) } == vectors.edits.deleteColumn)
    #expect(edited { $0.paste([["p", "q"], ["r"]], at: CellPosition(row: 5, column: 4)) } == vectors.edits.paste)
    #expect(edited { $0.sort(byColumn: 1) } == vectors.edits.sorted)
    #expect(edited { $0.sort(byColumn: 2, descending: true) } == vectors.edits.sortedDown)
    #expect(edited { $0.sort(byColumn: 0) } == vectors.edits.sortedText)
    for item in vectors.grids { #expect(FormulaEditing.pastedGrid(item.text) == item.rows, "\(item.text.debugDescription)") }
  }

  // MARK: Charts

  private struct Charts: Decodable {
    struct Pie: Decodable {
      struct Slice: Decodable {
        var label, percent: String
        var value: Double
        var id: Int
      }
      var text: String
      var slices: [Slice]
    }
    struct Graph: Decodable {
      var expression: String
      var isDrawn: Bool
    }
    var pies: [Pie]
    var graphs: [Graph]
  }

  @Test func charts() throws {
    let vectors = try vectors("charts", as: Charts.self)
    for item in vectors.pies {
      let slices = PieChart(item.text).slices
      #expect(slices.map(\.label) == item.slices.map(\.label), "\(item.text)")
      #expect(slices.map(\.value) == item.slices.map(\.value), "\(item.text)")
      #expect(slices.map(\.percent) == item.slices.map(\.percent), "\(item.text)")
      #expect(slices.map(\.id) == item.slices.map(\.id), "\(item.text)")
    }
    for item in vectors.graphs { #expect((GraphExpression(item.expression) != nil) == item.isDrawn, "\(item.expression)") }
  }
}
