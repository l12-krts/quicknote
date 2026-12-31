import Foundation

/// What the formula bar needs while a formula is typed. Offsets are UTF-16.
public enum FormulaEditing {
  public enum Highlight: Hashable, Sendable {
    case function, number, string, boolean, error, unknown
    /// Cells, with the color they share with their outline in the table.
    case cells(CellRange, color: Int)
  }

  /// How many colors references cycle through.
  public static let referenceColors = 6

  public static func highlights(_ text: String) -> [(range: Range<Int>, highlight: Highlight)] {
    let tokens = lexFormula(text)
    var colors: [CellRange: Int] = [:]
    var out: [(range: Range<Int>, highlight: Highlight)] = []
    var at = 0
    while at < tokens.count {
      let token = tokens[at]
      at += 1
      switch token.kind {
      case .reference(let start):
        var end = start
        var range = token.range
        if let (last, lastRange) = rangeEnd(tokens, after: at - 1) {
          end = last
          range = token.range.lowerBound..<lastRange.upperBound
          at += 2
        }
        let cells = CellRange(start.cell, end.cell)
        let color = colors[cells] ?? colors.count % referenceColors
        colors[cells] = color
        out.append((range, .cells(cells, color: color)))
      case .name(let name, let isCall):
        let isKnown = isCall ? FormulaFunction.named(name) != nil : name == "TRUE" || name == "FALSE"
        out.append((token.range, !isKnown ? .unknown : isCall ? .function : .boolean))
      case .number: out.append((token.range, .number))
      case .string: out.append((token.range, .string))
      case .error: out.append((token.range, .error))
      default: break
      }
    }
    return out
  }

  /// The other end of a range whose first reference is at `index`.
  private static func rangeEnd(_ tokens: [FormulaToken], after index: Int) -> (FormulaReference, Range<Int>)? {
    guard index + 2 < tokens.count, tokens[index + 1].kind == .colon,
      case .reference(let end) = tokens[index + 2].kind
    else { return nil }
    return (end, tokens[index + 2].range)
  }

  /// The cells a formula refers to, each with its color.
  public static func references(_ text: String) -> [(cells: CellRange, color: Int)] {
    var seen: Set<CellRange> = []
    return highlights(text).compactMap { _, highlight in
      guard case .cells(let cells, let color) = highlight, seen.insert(cells).inserted else { return nil }
      return (cells, color)
    }
  }

  public struct Completion: Equatable, Sendable {
    /// What a pick replaces.
    public var range: Range<Int>
    public var functions: [FormulaFunction]
  }

  /// The function name being typed at `caret`, where a value can start.
  public static func completion(_ text: String, caret: Int) -> Completion? {
    let units = Array(text.utf16)
    guard TableEvaluator.isFormula(text), caret <= units.count else { return nil }
    func isLetter(_ unit: UInt16) -> Bool { unit < 128 && ((65...90).contains(unit & 0xDF) || unit == 95) }
    func isPart(_ unit: UInt16) -> Bool { isLetter(unit) || (48...57).contains(unit) || unit == 46 }

    guard units[..<caret].count(where: { $0 == 34 }).isMultiple(of: 2) else { return nil }
    var start = caret
    while start > 0, isPart(units[start - 1]) { start -= 1 }
    while start < caret, !isLetter(units[start]) { start += 1 }
    guard start < caret else { return nil }
    let lead = String(decoding: units[..<start], as: UTF16.self).trimmed()
    guard let last = lead.last, "-+*/^%&=<>!(,;".contains(last) else { return nil }

    var end = caret
    while end < units.count, isPart(units[end]) { end += 1 }
    let prefix = String(decoding: units[start..<caret], as: UTF16.self).uppercased()
    let functions = FormulaFunction.all.filter { $0.name.hasPrefix(prefix) }
    guard !functions.isEmpty else { return nil }
    // A name already written out and called needs no list.
    let word = String(decoding: units[start..<end], as: UTF16.self).uppercased()
    let after = String(decoding: units[end...], as: UTF16.self).trimmed()
    if after.hasPrefix("("), functions.contains(where: { $0.name == word }) { return nil }
    return Completion(range: start..<end, functions: functions)
  }

  /// The innermost known function call the caret is in, and which argument.
  public static func signature(_ text: String, caret: Int) -> (function: FormulaFunction, argument: Int)? {
    let before = String(decoding: Array(text.utf16).prefix(caret), as: UTF16.self)
    var calls: [(name: String?, argument: Int)] = []
    var previous: FormulaToken.Kind?
    for token in lexFormula(before) where token.kind != .space {
      switch token.kind {
      case .open:
        if case .name(let name, _)? = previous { calls.append((name, 0)) } else { calls.append((nil, 0)) }
      case .close: _ = calls.popLast()
      case .comma: if !calls.isEmpty { calls[calls.count - 1].argument += 1 }
      default: break
      }
      previous = token.kind
    }
    for call in calls.reversed() {
      if let name = call.name, let function = FormulaFunction.named(name) { return (function, call.argument) }
    }
    return nil
  }

  public enum Axis: Sendable { case row, column }

  /// A cell's text with its references moved for `count` rows or columns
  /// inserted at `index` (or, below 0, deleted from there on), as Excel does:
  /// references past the spot move, a range across it grows or shrinks, and a
  /// reference to a deleted cell becomes #REF!.
  public static func shift(_ text: String, _ axis: Axis, at index: Int, by count: Int) -> String {
    guard TableEvaluator.isFormula(text), count != 0 else { return text }
    let removed = max(0, -count)

    func place(_ reference: FormulaReference) -> Int { axis == .row ? reference.cell.row : reference.cell.column }
    func moved(_ reference: FormulaReference, to value: Int) -> String {
      var reference = reference
      if axis == .row { reference.cell.row = value } else { reference.cell.column = value }
      return reference.text
    }
    func single(_ value: Int) -> Int? {
      if value < index { return value }
      if count > 0 { return value + count }
      return value >= index + removed ? value - removed : nil
    }
    func span(_ from: Int, _ to: Int) -> (Int, Int)? {
      if count > 0 { return (from >= index ? from + count : from, to >= index ? to + count : to) }
      let last = index + removed - 1
      let start = from < index ? from : from > last ? from - removed : index
      let end = to < index ? to : to > last ? to - removed : index - 1
      return end < start ? nil : (start, end)
    }

    let units = Array(text.utf16)
    let tokens = lexFormula(text)
    var out: [UInt16] = []
    var copied = 0
    var at = 0
    while at < tokens.count {
      defer { at += 1 }
      guard case .reference(let start) = tokens[at].kind else { continue }
      var range = tokens[at].range
      let replacement: String
      if let (end, endRange) = rangeEnd(tokens, after: at) {
        range = range.lowerBound..<endRange.upperBound
        at += 2
        let isAscending = place(start) <= place(end)
        if let (from, to) = span(min(place(start), place(end)), max(place(start), place(end))) {
          replacement = "\(moved(start, to: isAscending ? from : to)):\(moved(end, to: isAscending ? to : from))"
        } else {
          replacement = FormulaError.ref.rawValue
        }
      } else {
        replacement = single(place(start)).map { moved(start, to: $0) } ?? FormulaError.ref.rawValue
      }
      if replacement.uppercased() != String(decoding: units[range], as: UTF16.self).uppercased() {
        out += units[copied..<range.lowerBound] + Array(replacement.utf16)
        copied = range.upperBound
      }
    }
    return String(decoding: out + units[copied...], as: UTF16.self)
  }

  /// Text copied from a spreadsheet (tab-separated, a row per line, quoted cells
  /// may hold tabs, line breaks and `""`) as rows of cells, or nil for text
  /// that is a single value.
  public static func pastedGrid(_ text: String) -> [[String]]? {
    var source = Array(text.withUnixLineBreaks.unicodeScalars)
    if source.last == "\n" { source.removeLast() }
    guard source.contains("\t") || source.contains("\n") else { return nil }

    var rows: [[String]] = [[]]
    var cell = String.UnicodeScalarView()
    var at = 0
    while at < source.count {
      if source[at] == "\"", cell.isEmpty, let (value, end) = quotedCell(source, from: at) {
        cell = value
        at = end
        continue
      }
      switch source[at] {
      case "\t":
        rows[rows.count - 1].append(String(cell))
        cell = .init()
      case "\n":
        rows[rows.count - 1].append(String(cell))
        cell = .init()
        rows.append([])
      default: cell.append(source[at])
      }
      at += 1
    }
    rows[rows.count - 1].append(String(cell))
    return rows
  }

  private static func quotedCell(_ source: [Unicode.Scalar], from start: Int) -> (String.UnicodeScalarView, end: Int)? {
    var value = String.UnicodeScalarView()
    var at = start + 1
    while at < source.count {
      if source[at] == "\"" {
        guard at + 1 < source.count, source[at + 1] == "\"" else {
          let end = at + 1
          return end == source.count || source[end] == "\t" || source[end] == "\n" ? (value, end) : nil
        }
        at += 1
      }
      value.append(source[at])
      at += 1
    }
    return nil
  }
}
