import Foundation

/// The errors a formula can come to, as the cell shows them.
public enum FormulaError: String, Error, Sendable, CaseIterable {
  case ref = "#REF!"
  case name = "#NAME?"
  case value = "#VALUE!"
  case division = "#DIV/0!"
  case number = "#NUM!"
  case notAvailable = "#N/A"
  case circular = "#CIRC!"
  case parse = "#ERR!"
}

/// A cell's place in a table, from 0.
public struct CellPosition: Hashable, Sendable {
  public var row: Int
  public var column: Int

  public init(row: Int, column: Int) {
    self.row = row
    self.column = column
  }

  /// `A1`
  public var name: String { "\(Self.columnLabel(column))\(row + 1)" }

  public static func columnLabel(_ index: Int) -> String {
    var n = index
    var label = ""
    repeat {
      label = String(UnicodeScalar(UInt8(65 + n % 26))) + label
      n = n / 26 - 1
    } while n >= 0
    return label
  }

  static func columnIndex(_ label: some Sequence<UInt16>) -> Int {
    label.reduce(0) { $0 * 26 + Int(($1 & 0xDF) - 64) } - 1
  }
}

/// Cells from one corner to the other, both included.
public struct CellRange: Hashable, Sendable {
  public var top: Int
  public var left: Int
  public var bottom: Int
  public var right: Int

  init(_ a: CellPosition, _ b: CellPosition) {
    top = min(a.row, b.row)
    left = min(a.column, b.column)
    bottom = max(a.row, b.row)
    right = max(a.column, b.column)
  }

  public func contains(_ cell: CellPosition) -> Bool {
    (top...bottom).contains(cell.row) && (left...right).contains(cell.column)
  }

  var cells: [CellPosition] {
    (top...bottom).flatMap { row in (left...right).map { CellPosition(row: row, column: $0) } }
  }
}

struct FormulaReference: Hashable {
  var cell: CellPosition
  var isRowFixed: Bool
  var isColumnFixed: Bool

  var text: String {
    "\(isColumnFixed ? "$" : "")\(CellPosition.columnLabel(cell.column))\(isRowFixed ? "$" : "")\(cell.row + 1)"
  }
}

struct FormulaToken {
  enum Kind: Equatable {
    case space, open, close, comma, colon, unknown
    case number(Double)
    case string(String, isClosed: Bool)
    case error(FormulaError)
    case op(String)
    case reference(FormulaReference)
    /// Upper-cased; `isCall` when an opening parenthesis follows.
    case name(String, isCall: Bool)
  }

  var kind: Kind
  /// UTF-16 offsets into the formula.
  var range: Range<Int>

  var isOperandStart: Bool {
    switch kind {
    case .number, .string, .reference, .name, .open, .error: true
    default: false
    }
  }
}

/// A formula's tokens. Lenient: it never fails, so it serves the parser, the
/// highlighting and the reference moves, even for a formula still being typed.
func lexFormula(_ source: String) -> [FormulaToken] {
  let units = Array(source.utf16)
  var tokens: [FormulaToken] = []
  var at = 0

  func isDigit(_ unit: UInt16) -> Bool { (48...57).contains(unit) }
  func isLetter(_ unit: UInt16) -> Bool { (65...90).contains(unit & 0xDF) && unit < 128 }
  func isNamePart(_ unit: UInt16) -> Bool { isLetter(unit) || isDigit(unit) || unit == 95 || unit == 46 }
  func isSpace(_ unit: UInt16) -> Bool { UnicodeScalar(unit)?.properties.isWhitespace ?? false || unit == 0xFEFF }
  func text(_ from: Int, _ to: Int) -> String { String(decoding: units[from..<to], as: UTF16.self) }
  func callFollows(_ from: Int) -> Bool {
    var i = from
    while i < units.count, isSpace(units[i]) { i += 1 }
    return i < units.count && units[i] == 40
  }
  func push(_ kind: FormulaToken.Kind, to end: Int) {
    tokens.append(FormulaToken(kind: kind, range: at..<end))
    at = end
  }

  func numberEnd() -> Int? {
    var i = at
    while i < units.count, isDigit(units[i]) { i += 1 }
    let whole = i - at
    var fraction = 0
    if i < units.count, units[i] == 46 {
      var j = i + 1
      while j < units.count, isDigit(units[j]) { j += 1 }
      fraction = j - i - 1
      if whole > 0 || fraction > 0 { i = j }
    }
    guard whole + fraction > 0 else { return nil }
    if i < units.count, units[i] & 0xDF == 69, units[i] < 128 {
      var j = i + 1
      if j < units.count, units[j] == 43 || units[j] == 45 { j += 1 }
      let digits = j
      while j < units.count, isDigit(units[j]) { j += 1 }
      if j > digits { i = j }
    }
    return i
  }

  func reference() -> (FormulaReference, end: Int)? {
    var i = at
    let isColumnFixed = units[i] == 36
    if isColumnFixed { i += 1 }
    let letters = i
    while i < units.count, isLetter(units[i]), i - letters < 3 { i += 1 }
    guard i > letters else { return nil }
    let label = units[letters..<i]
    let isRowFixed = i < units.count && units[i] == 36
    if isRowFixed { i += 1 }
    let digits = i
    while i < units.count, isDigit(units[i]), i - digits < 7 { i += 1 }
    guard i > digits, i == units.count || !isNamePart(units[i]), !callFollows(i) else { return nil }
    let cell = CellPosition(row: Int(text(digits, i))! - 1, column: CellPosition.columnIndex(label))
    return (FormulaReference(cell: cell, isRowFixed: isRowFixed, isColumnFixed: isColumnFixed), i)
  }

  while at < units.count {
    let unit = units[at]
    if isSpace(unit) {
      var end = at
      while end < units.count, isSpace(units[end]) { end += 1 }
      push(.space, to: end)
      continue
    }
    if unit == 34 {
      var end = at + 1
      var value: [UInt16] = []
      var isClosed = false
      while end < units.count {
        if units[end] == 34 {
          if end + 1 < units.count, units[end + 1] == 34 {
            value.append(34)
            end += 2
            continue
          }
          isClosed = true
          end += 1
          break
        }
        value.append(units[end])
        end += 1
      }
      push(.string(String(decoding: value, as: UTF16.self), isClosed: isClosed), to: end)
      continue
    }
    if unit == 35 {
      let rest = text(at, min(units.count, at + 7)).uppercased()
      if let error = FormulaError.allCases.first(where: { rest.hasPrefix($0.rawValue) }) {
        push(.error(error), to: at + error.rawValue.utf16.count)
        continue
      }
    }
    let two = text(at, min(units.count, at + 2))
    if ["<=", ">=", "<>", "==", "!=", "&&", "||"].contains(two) {
      push(.op(two == "==" ? "=" : two == "!=" ? "<>" : two), to: at + 2)
      continue
    }
    if "+-*/^%&=<>!".utf16.contains(unit) {
      push(.op(text(at, at + 1)), to: at + 1)
      continue
    }
    switch unit {
    case 40: push(.open, to: at + 1); continue
    case 41: push(.close, to: at + 1); continue
    case 44, 59: push(.comma, to: at + 1); continue
    case 58: push(.colon, to: at + 1); continue
    default: break
    }
    if let end = numberEnd() {
      push(.number(strictDouble(text(at, end)) ?? 0), to: end)
      continue
    }
    if let (found, end) = reference() {
      push(.reference(found), to: end)
      continue
    }
    if isLetter(unit) || unit == 95 {
      var end = at
      while end < units.count, isNamePart(units[end]) { end += 1 }
      push(.name(text(at, end).uppercased(), isCall: callFollows(end)), to: end)
      continue
    }
    push(.unknown, to: at + 1)
  }
  return tokens
}
