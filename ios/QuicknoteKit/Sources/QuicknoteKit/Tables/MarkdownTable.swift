import Foundation

/// A pipe table in a note: rows of cell text, the header row first. Read and
/// written exactly as the desktop app does, so a table edited on the phone
/// changes only where it was edited.
public struct MarkdownTable: Equatable, Sendable {
  public enum Alignment: Sendable { case leading, center, trailing }

  /// All rows have the same number of cells.
  public private(set) var rows: [[String]]
  public private(set) var alignments: [Alignment?]

  public var rowCount: Int { rows.count }
  public var columnCount: Int { alignments.count }

  public init(rows: [[String]], alignments: [Alignment?] = []) {
    let rows = rows.isEmpty ? [[""]] : rows
    let width = max(1, rows.map(\.count).max() ?? 1)
    self.rows = rows.map { $0 + Array(repeating: "", count: width - $0.count) }
    self.alignments = Array((alignments + Array(repeating: nil, count: width)).prefix(width))
  }

  public init(markdown: String) {
    var rows: [[String]] = []
    var alignments: [Alignment?] = []
    for (index, line) in markdown.lines().filter({ !$0.trimmed().isEmpty }).enumerated() {
      if index == 1, Self.isDelimiter(line) {
        alignments = Self.cells(line).map(Self.alignment)
      } else {
        rows.append(Self.cells(line))
      }
    }
    self.init(rows: rows, alignments: alignments)
  }

  /// One row's cells: split on `|` not escaped by `\`, edge pipes dropped.
  static func cells(_ line: String) -> [String] {
    var text = Substring(line.trimmed()).unicodeScalars
    if text.first == "|" { text.removeFirst() }
    if text.last == "|", text.dropLast().last != "\\" { text.removeLast() }
    var cells: [String] = []
    var current = String.UnicodeScalarView()
    var at = text.startIndex
    while at < text.endIndex {
      let next = text.index(after: at)
      if text[at] == "\\", next < text.endIndex, text[next] == "|" {
        current.append("|")
        at = text.index(after: next)
        continue
      }
      if text[at] == "|" {
        cells.append(String(current).trimmed())
        current = .init()
      } else {
        current.append(text[at])
      }
      at = next
    }
    cells.append(String(current).trimmed())
    return cells
  }

  /// The `| --- | :-: |` row under the header.
  public static func isDelimiter(_ line: String) -> Bool {
    cells(line).allSatisfy { cell in
      var dashes = Substring(cell.filter { !$0.isWhitespace })
      if dashes.first == ":" { dashes.removeFirst() }
      if dashes.last == ":" { dashes.removeLast() }
      return !dashes.isEmpty && dashes.allSatisfy { $0 == "-" }
    }
  }

  private static func alignment(_ cell: String) -> Alignment? {
    let value = cell.filter { !$0.isWhitespace }
    return switch (value.hasPrefix(":"), value.hasSuffix(":")) {
    case (true, true): .center
    case (false, true): .trailing
    case (true, false): .leading
    case (false, false): nil
    }
  }

  // MARK: Writing

  /// The table as Markdown, columns padded to line up.
  public var markdown: String {
    let cells = rows.map { $0.map(Self.written) }
    let widths = alignments.indices.map { column in max(3, cells.map { Self.displayWidth($0[column]) }.max() ?? 0) }
    func line(_ cells: [String]) -> String { "| \(cells.joined(separator: " | ")) |" }
    let delimiter = zip(widths, alignments).map { width, alignment in
      func dashes(_ count: Int) -> String { String(repeating: "-", count: count) }
      return switch alignment {
      case .center: ":\(dashes(width - 2)):"
      case .trailing: "\(dashes(width - 1)):"
      case .leading: ":\(dashes(width - 1))"
      case nil: dashes(width)
      }
    }
    var lines = cells.map { row in line(row.indices.map { Self.padded(row[$0], to: widths[$0], alignments[$0]) }) }
    lines.insert(line(delimiter), at: 1)
    return lines.joined(separator: "\n")
  }

  private static func written(_ cell: String) -> String {
    cell.withUnixLineBreaks.replacing("\n", with: " ").replacing("|", with: "\\|").trimmed()
  }

  /// Wide (CJK, emoji) characters count as two, so columns line up in a
  /// monospaced view.
  private static func displayWidth(_ text: String) -> Int {
    text.unicodeScalars.reduce(0) { width, scalar in
      let isWide =
        switch scalar.value {
        case 0x1100...0x115F, 0x2E80...0xA4CF, 0xAC00...0xD7A3, 0xF900...0xFAFF, 0xFE30...0xFE4F, 0xFF00...0xFF60, 0xFFE0...0xFFE6: true
        case 0x1F300...: true
        default: false
        }
      return width + (isWide ? 2 : 1)
    }
  }

  private static func padded(_ text: String, to width: Int, _ alignment: Alignment?) -> String {
    let gap = max(0, width - displayWidth(text))
    let left = alignment == .trailing ? gap : alignment == .center ? gap / 2 : 0
    return String(repeating: " ", count: left) + text + String(repeating: " ", count: gap - left)
  }

  // MARK: Editing

  public subscript(cell: CellPosition) -> String {
    get { rows[cell.row][cell.column] }
    set { rows[cell.row][cell.column] = newValue }
  }

  private mutating func shift(_ axis: FormulaEditing.Axis, at index: Int, by count: Int) {
    rows = rows.map { $0.map { FormulaEditing.shift($0, axis, at: index, by: count) } }
  }

  /// A blank row in front of the one at `index`.
  public mutating func insertRow(at index: Int) {
    shift(.row, at: index, by: 1)
    rows.insert(Array(repeating: "", count: columnCount), at: index)
  }

  /// The last row can't go; it's emptied instead.
  public mutating func deleteRow(at index: Int) {
    guard rowCount > 1 else {
      rows = [Array(repeating: "", count: columnCount)]
      return
    }
    rows.remove(at: index)
    shift(.row, at: index, by: -1)
  }

  public mutating func insertColumn(at index: Int) {
    shift(.column, at: index, by: 1)
    for row in rows.indices { rows[row].insert("", at: index) }
    alignments.insert(nil, at: index)
  }

  public mutating func deleteColumn(at index: Int) {
    guard columnCount > 1 else {
      rows = rows.map { _ in [""] }
      return
    }
    for row in rows.indices { rows[row].remove(at: index) }
    alignments.remove(at: index)
    shift(.column, at: index, by: -1)
  }

  public mutating func align(column: Int, _ alignment: Alignment?) {
    alignments[column] = alignment
  }

  /// The rows below the header sorted by what a column shows: numbers, then
  /// text (A→Z, regardless of case), then TRUE / FALSE; empty cells last.
  public mutating func sort(byColumn column: Int, descending: Bool = false) {
    let evaluator = TableEvaluator(rows: rows)
    func rank(_ kind: TableEvaluator.Kind) -> Int {
      switch kind {
      case .number: 0
      case .text: 1
      case .boolean: 2
      case .error: 3
      case .empty: 4
      }
    }
    let keyed = rows.indices.dropFirst().map { row in
      let cell = CellPosition(row: row, column: column)
      return (row: row, kind: evaluator.kind(cell), shown: evaluator.shown(cell))
    }
    let sorted = keyed.sorted { a, b in
      if a.kind == .empty || b.kind == .empty { return a.kind == b.kind ? a.row < b.row : b.kind == .empty }
      let order: ComparisonResult
      if a.kind != b.kind {
        order = rank(a.kind) < rank(b.kind) ? .orderedAscending : .orderedDescending
      } else if a.kind == .number {
        let (x, y) = (plainNumber(a.shown) ?? 0, plainNumber(b.shown) ?? 0)
        order = x < y ? .orderedAscending : x > y ? .orderedDescending : .orderedSame
      } else {
        order = a.shown.lowercased().compare(b.shown.lowercased(), locale: .current)
      }
      if order == .orderedSame { return a.row < b.row }
      return order == (descending ? .orderedDescending : .orderedAscending)
    }
    rows = [rows[0]] + sorted.map { rows[$0.row] }
  }

  /// Cells pasted from `cell` on; the table grows to fit them.
  public mutating func paste(_ grid: [[String]], at cell: CellPosition) {
    var rows = rows
    let width = max(columnCount, cell.column + (grid.map(\.count).max() ?? 0))
    while rows.count < cell.row + grid.count { rows.append([]) }
    rows = rows.map { $0 + Array(repeating: "", count: max(0, width - $0.count)) }
    for (row, line) in grid.enumerated() {
      for (column, text) in line.enumerated() { rows[cell.row + row][cell.column + column] = text }
    }
    self = MarkdownTable(rows: rows, alignments: alignments)
  }
}

