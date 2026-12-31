import Foundation

/// What the cells of a table show: formulas worked out, everything else as
/// written. The same rules as the desktop app (src/lib/tableFormula.js).
public final class TableEvaluator {
  public enum Kind: Sendable { case empty, number, text, boolean, error }

  private enum Operand {
    case value(FormulaValue)
    case range(CellRange)
  }

  private typealias CellResult = Result<FormulaValue, FormulaError>

  private let rows: [[String]]
  private var results: [CellPosition: CellResult] = [:]
  private var visiting: Set<CellPosition> = []

  public init(rows: [[String]]) { self.rows = rows }

  public static func isFormula(_ text: String) -> Bool { text.trimmed().hasPrefix("=") }

  public func shown(_ cell: CellPosition) -> String {
    let raw = raw(cell)
    guard Self.isFormula(raw) else { return raw }
    switch result(cell) {
    case .success(let value): return value.shown
    case .failure(let error): return error.rawValue
    }
  }

  public func error(_ cell: CellPosition) -> FormulaError? {
    guard Self.isFormula(raw(cell)), case .failure(let error) = result(cell) else { return nil }
    return error
  }

  public func kind(_ cell: CellPosition) -> Kind {
    switch result(cell) {
    case .failure: .error
    case .success(.number): .number
    case .success(.boolean): .boolean
    case .success(let value): value.isEmpty ? .empty : .text
    }
  }

  private func raw(_ cell: CellPosition) -> String {
    guard rows.indices.contains(cell.row), rows[cell.row].indices.contains(cell.column) else { return "" }
    return rows[cell.row][cell.column]
  }

  private func result(_ cell: CellPosition) -> CellResult {
    if let known = results[cell] { return known }
    let raw = raw(cell)
    let result: CellResult
    if !Self.isFormula(raw) {
      result = .success(FormulaValue(literal: raw))
    } else if !visiting.insert(cell).inserted || visiting.count > 400 {
      // Not remembered: the cell this started from is the one that fails.
      if visiting.count > 400 { visiting.remove(cell) }
      return .failure(.circular)
    } else {
      result = CellResult { () throws(FormulaError) in
        let value = try scalar(evaluate(FormulaParser.parse(String(raw.trimmed().dropFirst()))))
        if case .number(let number) = value, !number.isFinite { throw .number }
        return value
      }
      visiting.remove(cell)
    }
    results[cell] = result
    return result
  }

  private func value(_ cell: CellPosition) throws(FormulaError) -> FormulaValue {
    if cell.row < 0 || cell.column < 0 { throw .ref }
    return try result(cell).get()
  }

  private func scalar(_ operand: Operand) throws(FormulaError) -> FormulaValue {
    switch operand {
    case .value(let value): return value
    case .range(let range):
      guard range.top == range.bottom, range.left == range.right else { throw .value }
      return try value(CellPosition(row: range.top, column: range.left))
    }
  }

  // MARK: Arguments

  /// A range as far as the table goes: the cells past it are empty, and
  /// `A1:ZZZ9999999` must not be walked cell by cell.
  private func cells(_ range: CellRange) -> [CellPosition] {
    var range = range
    range.bottom = min(range.bottom, max(range.top, rows.count - 1))
    range.right = min(range.right, max(range.left, (rows.map(\.count).max() ?? 1) - 1))
    return range.cells
  }

  /// Every argument as numbers: a range gives its numbers (text, TRUE / FALSE
  /// and empty cells skipped), a value is converted.
  private func numbers(_ arguments: [FormulaNode]) throws(FormulaError) -> [Double] {
    var out: [Double] = []
    for node in arguments {
      switch try evaluate(node) {
      case .range(let range):
        for cell in cells(range) {
          if case .number(let number) = try value(cell) { out.append(number) }
        }
      case .value(let value):
        if !node.isEmpty { out.append(try value.number()) }
      }
    }
    return out
  }

  /// Every argument as values, ranges spread out.
  private func spread(_ arguments: [FormulaNode]) throws(FormulaError) -> [FormulaValue] {
    var out: [FormulaValue] = []
    for result in try spreadResults(arguments) { out.append(try result.get()) }
    return out
  }

  private func spreadResults(_ arguments: [FormulaNode]) throws(FormulaError) -> [CellResult] {
    var out: [CellResult] = []
    for node in arguments {
      let operand: Operand
      do throws(FormulaError) {
        operand = try evaluate(node)
      } catch {
        out.append(.failure(error))
        continue
      }
      switch operand {
      case .range(let range): out += try results(range)
      case .value(let value): if !node.isEmpty { out.append(.success(value)) }
      }
    }
    return out
  }

  /// The cells' results, errors and all; only a range the formula itself is in
  /// fails as a whole.
  private func results(_ range: CellRange) throws(FormulaError) -> [CellResult] {
    let cells = cells(range)
    if cells.contains(where: visiting.contains) { throw .circular }
    return cells.map { result($0) }
  }

  private func range(_ node: FormulaNode) throws(FormulaError) -> CellRange {
    guard case .range(let range) = try evaluate(node) else { throw .value }
    return range
  }

  private func number(_ arguments: [FormulaNode], _ index: Int, or fallback: Double? = nil) throws(FormulaError) -> Double {
    guard index < arguments.count, !arguments[index].isEmpty else {
      guard let fallback else { throw .value }
      return fallback
    }
    return try scalar(evaluate(arguments[index])).number()
  }

  private func text(_ arguments: [FormulaNode], _ index: Int) throws(FormulaError) -> String {
    try scalar(evaluate(index < arguments.count ? arguments[index] : .empty)).shown
  }

  private func needs(_ arguments: [FormulaNode], _ counts: ClosedRange<Int>) throws(FormulaError) {
    guard counts.contains(arguments.count) else { throw .value }
  }

  // MARK: Functions

  private func average(_ list: [Double]) throws(FormulaError) -> Double {
    guard !list.isEmpty else { throw .division }
    return list.reduce(0, +) / Double(list.count)
  }

  /// The numbers of SUMIF / AVERAGEIF's cells that meet the condition.
  private func matching(_ arguments: [FormulaNode]) throws(FormulaError) -> [Double] {
    try needs(arguments, 2...3)
    let range = try range(arguments[0])
    let criteria = FormulaCriteria(try scalar(evaluate(arguments[1])))
    let target = arguments.count > 2 ? try self.range(arguments[2]) : range
    var picked: [Double] = []
    for cell in cells(range) {
      guard criteria.holds(for: try value(cell)) else { continue }
      let taken = CellPosition(row: target.top + cell.row - range.top, column: target.left + cell.column - range.left)
      if case .number(let number) = try value(taken) { picked.append(number) }
    }
    return picked
  }

  private func booleans(_ arguments: [FormulaNode]) throws(FormulaError) -> [Bool] {
    var out: [Bool] = []
    for value in try spread(arguments) {
      if case .text(let text) = value, !["true", "false"].contains(text.trimmed().lowercased()) { continue }
      out.append(try value.boolean())
    }
    guard !out.isEmpty else { throw .value }
    return out
  }

  private static func round(_ value: Double, _ digits: Double, _ rule: FloatingPointRoundingRule) -> Double {
    let factor = pow(10, digits.rounded(.towardZero))
    let scaled = abs(value) * factor
    // 15 digits, so 1.005 × 100 counts as 100.5.
    let clean = Double(String(format: "%.14e", scaled)) ?? scaled
    return (value < 0 ? -1 : 1) * clean.rounded(rule) / factor
  }

  private func multiple(_ arguments: [FormulaNode], _ rule: FloatingPointRoundingRule) throws(FormulaError) -> Double {
    let significance = try number(arguments, 1, or: 1)
    if significance == 0 { throw .division }
    return (try number(arguments, 0) / significance).rounded(rule) * significance
  }

  private func logarithm(_ arguments: [FormulaNode], _ log: (Double) -> Double) throws(FormulaError) -> Double {
    let value = try number(arguments, 0)
    guard value > 0 else { throw .number }
    return log(value)
  }

  private func call(_ name: String, _ a: [FormulaNode]) throws(FormulaError) -> FormulaValue {
    switch name {
    case "SUM": return .number(try numbers(a).reduce(0, +))
    case "AVERAGE", "AVG": return .number(try average(numbers(a)))
    case "MIN": return .number(try numbers(a).min() ?? 0)
    case "MAX": return .number(try numbers(a).max() ?? 0)
    case "COUNT":
      return .number(Double(try spreadResults(a).count { if case .success(.number) = $0 { true } else { false } }))
    case "COUNTA": return .number(Double(try spreadResults(a).count { $0 != .success(.empty) }))
    case "COUNTBLANK":
      try needs(a, 1...1)
      let range = try range(a[0])
      let filled = try results(range).count { $0 != .success(.empty) }
      return .number(Double((range.bottom - range.top + 1) * (range.right - range.left + 1) - filled))
    case "COUNTIF":
      try needs(a, 2...2)
      let criteria = FormulaCriteria(try scalar(evaluate(a[1])))
      let range = try range(a[0])
      let inside = cells(range)
      var count = 0
      for cell in inside where criteria.holds(for: try value(cell)) { count += 1 }
      // The empty cells past the table's edge.
      if criteria.holds(for: .empty) { count += (range.bottom - range.top + 1) * (range.right - range.left + 1) - inside.count }
      return .number(Double(count))
    case "SUMIF": return .number(try matching(a).reduce(0, +))
    case "AVERAGEIF": return .number(try average(matching(a)))
    case "PRODUCT": return .number(try numbers(a).reduce(1, *))
    case "MEDIAN":
      let sorted = try numbers(a).sorted()
      guard !sorted.isEmpty else { throw .number }
      let middle = sorted.count / 2
      return .number(sorted.count.isMultiple(of: 2) ? (sorted[middle - 1] + sorted[middle]) / 2 : sorted[middle])
    case "ROUND": return .number(Self.round(try number(a, 0), try number(a, 1, or: 0), .toNearestOrAwayFromZero))
    case "ROUNDUP": return .number(Self.round(try number(a, 0), try number(a, 1, or: 0), .up))
    case "ROUNDDOWN", "TRUNC": return .number(Self.round(try number(a, 0), try number(a, 1, or: 0), .down))
    case "INT": return .number(try number(a, 0).rounded(.down))
    case "FLOOR": return .number(try multiple(a, .down))
    case "CEILING", "CEIL": return .number(try multiple(a, .up))
    case "ABS": return .number(abs(try number(a, 0)))
    case "SIGN":
      let value = try number(a, 0)
      return .number(value > 0 ? 1 : value < 0 ? -1 : 0)
    case "MOD":
      let value = try number(a, 0)
      let divisor = try number(a, 1)
      if divisor == 0 { throw .division }
      return .number(value - divisor * (value / divisor).rounded(.down))
    case "POWER", "POW": return .number(pow(try number(a, 0), try number(a, 1)))
    case "SQRT":
      let value = try number(a, 0)
      guard value >= 0 else { throw .number }
      return .number(value.squareRoot())
    case "EXP": return .number(exp(try number(a, 0)))
    case "LN": return .number(try logarithm(a) { log($0) })
    case "LOG10": return .number(try logarithm(a) { log10($0) })
    case "LOG":
      let value = try number(a, 0)
      let base = try number(a, 1, or: 10)
      guard value > 0, base > 0, base != 1 else { throw .number }
      return .number(log(value) / log(base))
    case "PI": return .number(.pi)
    case "IF":
      try needs(a, 1...3)
      if try scalar(evaluate(a[0])).boolean() { return a.count > 1 ? try scalar(evaluate(a[1])) : .boolean(true) }
      return a.count > 2 ? try scalar(evaluate(a[2])) : .boolean(false)
    case "IFERROR":
      try needs(a, 2...2)
      if let value = try? scalar(evaluate(a[0])) { return value }
      return try scalar(evaluate(a[1]))
    case "AND": return .boolean(try booleans(a).allSatisfy(\.self))
    case "OR": return .boolean(try booleans(a).contains(true))
    case "NOT":
      try needs(a, 1...1)
      return .boolean(try !scalar(evaluate(a[0])).boolean())
    case "CONCAT", "CONCATENATE": return .text(try spread(a).map(\.shown).joined())
    case "LEN": return .number(Double(try text(a, 0).utf16.count))
    case "LEFT": return .text(Self.slice(try text(a, 0), 0, max(0, try number(a, 1, or: 1))))
    case "RIGHT":
      let text = try text(a, 0)
      let count = max(0, try number(a, 1, or: 1)).rounded(.towardZero)
      return .text(Self.slice(text, max(0, Double(text.utf16.count) - count), .infinity))
    case "MID":
      let start = try number(a, 1)
      let count = try number(a, 2)
      guard start >= 1, count >= 0 else { throw .value }
      return .text(Self.slice(try text(a, 0), start - 1, start - 1 + count))
    case "UPPER": return .text(try text(a, 0).uppercased())
    case "LOWER": return .text(try text(a, 0).lowercased())
    case "TRIM": return .text(try text(a, 0).trimmed().split(separator: " ").joined(separator: " "))
    case "VALUE": return .number(try FormulaValue.text(text(a, 0)).number())
    default: throw .name
    }
  }

  /// JavaScript's `slice(from, to)`, in UTF-16.
  private static func slice(_ text: String, _ from: Double, _ to: Double) -> String {
    let units = Array(text.utf16)
    let start = Int(min(from, Double(units.count)))
    let end = Int(min(to, Double(units.count)))
    return start < end ? String(decoding: units[start..<end], as: UTF16.self) : ""
  }

  // MARK: Expressions

  private func evaluate(_ node: FormulaNode) throws(FormulaError) -> Operand {
    switch node {
    case .value(let value): return .value(value)
    case .empty: return .value(.empty)
    case .error(let error): throw error
    case .range(let range):
      if range.top < 0 || range.left < 0 { throw .ref }
      return .range(range)
    case .unary(let op, let argument):
      let value = try scalar(evaluate(argument))
      if op == "!" { return .value(.boolean(try !value.boolean())) }
      return .value(.number(op == "-" ? -(try value.number()) : try value.number()))
    case .percent(let argument): return .value(.number(try scalar(evaluate(argument)).number() / 100))
    case .binary(let op, let left, let right):
      return .value(try Self.apply(op, scalar(evaluate(left)), scalar(evaluate(right))))
    case .call(let name, let arguments): return .value(try call(name, arguments))
    }
  }

  private static func apply(_ op: String, _ left: FormulaValue, _ right: FormulaValue) throws(FormulaError) -> FormulaValue {
    switch op {
    case "&&": return .boolean(try left.boolean() ? right.boolean() : false)
    case "||": return .boolean(try left.boolean() ? true : right.boolean())
    case "&": return .text(left.shown + right.shown)
    case "=": return .boolean(left.order(to: right) == 0)
    case "<>": return .boolean(left.order(to: right) != 0)
    case "<": return .boolean(left.order(to: right) < 0)
    case ">": return .boolean(left.order(to: right) > 0)
    case "<=": return .boolean(left.order(to: right) <= 0)
    case ">=": return .boolean(left.order(to: right) >= 0)
    default: break
    }
    let l = try left.number()
    let r = try right.number()
    switch op {
    case "+": return .number(l + r)
    case "-": return .number(l - r)
    case "*": return .number(l * r)
    case "/":
      if r == 0 { throw .division }
      return .number(l / r)
    case "%":
      if r == 0 { throw .division }
      return .number(l.truncatingRemainder(dividingBy: r))
    default: return .number(pow(l, r))
    }
  }
}
