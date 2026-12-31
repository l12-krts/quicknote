import Foundation

/// What a cell or an expression comes to. Empty text is an empty cell.
enum FormulaValue: Equatable {
  case number(Double)
  case text(String)
  case boolean(Bool)

  static let empty = FormulaValue.text("")
  var isEmpty: Bool { self == .empty }

  /// What a cell's plain text stands for.
  init(literal raw: String) {
    let trimmed = raw.trimmed()
    if trimmed.isEmpty {
      self = .empty
    } else if let number = plainNumber(trimmed) {
      self = .number(number)
    } else if trimmed.lowercased() == "true" {
      self = .boolean(true)
    } else if trimmed.lowercased() == "false" {
      self = .boolean(false)
    } else {
      self = .text(raw)
    }
  }

  func number() throws(FormulaError) -> Double {
    switch self {
    case .number(let value): return value
    case .boolean(let value): return value ? 1 : 0
    case .text(let text):
      if text.isEmpty { return 0 }
      guard let value = plainNumber(text) else { throw .value }
      return value
    }
  }

  var shown: String {
    switch self {
    case .number(let value): Self.shown(value)
    case .boolean(let value): value ? "TRUE" : "FALSE"
    case .text(let text): text
    }
  }

  static func shown(_ value: Double) -> String {
    let scaled = value * 1e10
    guard scaled.isFinite else { return numberText(scaled / 1e10) }
    return numberText(roundHalfUp(scaled) / 1e10)
  }

  func boolean() throws(FormulaError) -> Bool {
    switch self {
    case .boolean(let value): return value
    case .number(let value): return value != 0
    case .text(let text):
      if text.isEmpty { return false }
      switch text.trimmed().uppercased() {
      case "TRUE": return true
      case "FALSE": return false
      default: throw .value
      }
    }
  }

  private var rank: Int {
    switch self {
    case .number: 0
    case .text: 1
    case .boolean: 2
    }
  }

  func isSameKind(as other: FormulaValue) -> Bool { rank == other.rank }

  /// Excel's order: numbers < text < booleans; text regardless of case; an
  /// empty cell counts as 0, "" or FALSE, whichever it's compared with.
  func order(to other: FormulaValue) -> Double {
    func filled(_ value: FormulaValue, _ other: FormulaValue) -> FormulaValue {
      guard value.isEmpty else { return value }
      switch other {
      case .number: return .number(0)
      case .boolean: return .boolean(false)
      case .text: return .empty
      }
    }
    switch (filled(self, other), filled(other, self)) {
    case (.number(let a), .number(let b)): return a - b
    case (.boolean(let a), .boolean(let b)): return (a ? 1 : 0) - (b ? 1 : 0)
    case (.text(let a), .text(let b)):
      let left = Array(a.lowercased().utf16)
      let right = Array(b.lowercased().utf16)
      return left == right ? 0 : left.lexicographicallyPrecedes(right) ? -1 : 1
    case (let a, let b): return Double(a.rank - b.rank)
    }
  }
}

/// JavaScript's `Math.round`: halves go up.
func roundHalfUp(_ value: Double) -> Double {
  let down = value.rounded(.down)
  return value - down >= 0.5 ? down + 1 : down
}

/// A COUNTIF / SUMIF condition: 5, "tea", ">10", "<>done", "t*" (wildcards `*`
/// and `?`, text only).
struct FormulaCriteria {
  private enum Test {
    case equals(FormulaValue)
    case isEmpty(Bool)
    case matches([Character], isWanted: Bool)
    case compares(String, FormulaValue)
  }

  private let test: Test

  init(_ criteria: FormulaValue) {
    guard case .text(let text) = criteria else {
      test = .equals(criteria)
      return
    }
    let found = ["<=", ">=", "<>", "<", ">", "="].first { text.hasPrefix($0) }
    let op = found ?? "="
    let operand = String(text.dropFirst(found?.count ?? 0))
    if operand.isEmpty {
      test = .isEmpty(op != "<>")
      return
    }
    let value = FormulaValue(literal: operand)
    if case .text(let pattern) = value, op == "=" || op == "<>" {
      test = .matches(Array(pattern.lowercased()), isWanted: op == "=")
    } else {
      test = .compares(op, value)
    }
  }

  func holds(for value: FormulaValue) -> Bool {
    switch test {
    case .equals(let wanted): return !value.isEmpty && value.order(to: wanted) == 0
    case .isEmpty(let wanted): return value.isEmpty == wanted
    case .matches(let pattern, let isWanted):
      return Self.matches(pattern, Array(value.shown.lowercased())) == isWanted
    case .compares(let op, let operand):
      if value.isEmpty || !value.isSameKind(as: operand) { return op == "<>" }
      let order = value.order(to: operand)
      switch op {
      case "=": return order == 0
      case "<>": return order != 0
      case "<": return order < 0
      case ">": return order > 0
      case "<=": return order <= 0
      default: return order >= 0
      }
    }
  }

  /// `*` any characters, `?` any one; no line breaks.
  private static func matches(_ pattern: [Character], _ text: [Character]) -> Bool {
    var p = 0
    var t = 0
    var star: (pattern: Int, text: Int)?
    while t < text.count {
      if p < pattern.count, pattern[p] == "*" {
        star = (p, t)
        p += 1
      } else if p < pattern.count, pattern[p] == text[t] || (pattern[p] == "?" && !text[t].isNewline) {
        p += 1
        t += 1
      } else if let last = star, !text[last.text].isNewline {
        star = (last.pattern, last.text + 1)
        p = last.pattern + 1
        t = last.text + 1
      } else {
        return false
      }
    }
    while p < pattern.count, pattern[p] == "*" { p += 1 }
    return p == pattern.count
  }
}
