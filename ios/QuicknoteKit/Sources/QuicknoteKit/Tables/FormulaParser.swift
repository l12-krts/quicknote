import Foundation

indirect enum FormulaNode {
  case value(FormulaValue)
  /// An argument left out (`IF(A1,,2)`).
  case empty
  case error(FormulaError)
  case range(CellRange)
  case unary(String, FormulaNode)
  case percent(FormulaNode)
  case binary(String, FormulaNode, FormulaNode)
  case call(String, [FormulaNode])

  var isEmpty: Bool {
    if case .empty = self { true } else { false }
  }
}

struct FormulaParser {
  private let tokens: [FormulaToken]
  private var at = 0
  /// How deep the expression being read is nested; a pasted `((((…` must not
  /// use up the stack.
  private var depth = 0

  /// `source`: what comes after the `=`.
  static func parse(_ source: String) throws(FormulaError) -> FormulaNode {
    var parser = FormulaParser(tokens: lexFormula(source).filter { $0.kind != .space })
    let node = try parser.expression()
    guard parser.at == parser.tokens.count else { throw .parse }
    return node
  }

  private init(tokens: [FormulaToken]) { self.tokens = tokens }

  private func peek(_ offset: Int = 0) -> FormulaToken? {
    tokens.indices.contains(at + offset) ? tokens[at + offset] : nil
  }

  private mutating func take(_ operators: Set<String>) -> String? {
    guard case .op(let op)? = peek()?.kind, operators.contains(op) else { return nil }
    at += 1
    return op
  }

  private mutating func expression() throws(FormulaError) -> FormulaNode {
    depth += 1
    defer { depth -= 1 }
    guard depth < 120 else { throw .parse }
    var left = try comparison()
    while let op = take(["&&", "||"]) { left = .binary(op, left, try comparison()) }
    return left
  }

  private mutating func comparison() throws(FormulaError) -> FormulaNode {
    var left = try concatenation()
    while let op = take(["=", "<>", "<", ">", "<=", ">="]) { left = .binary(op, left, try concatenation()) }
    return left
  }

  private mutating func concatenation() throws(FormulaError) -> FormulaNode {
    var left = try additive()
    while let op = take(["&"]) { left = .binary(op, left, try additive()) }
    return left
  }

  private mutating func additive() throws(FormulaError) -> FormulaNode {
    var left = try multiplicative()
    while let op = take(["+", "-"]) { left = .binary(op, left, try multiplicative()) }
    return left
  }

  private mutating func multiplicative() throws(FormulaError) -> FormulaNode {
    var left = try power()
    while true {
      if let op = take(["*", "/"]) {
        left = .binary(op, left, try power())
      } else if peek()?.kind == .op("%"), peek(1)?.isOperandStart == true {
        // `A1 % 3`: the remainder; a `%` with no value after it is a percent.
        at += 1
        left = .binary("%", left, try power())
      } else {
        return left
      }
    }
  }

  private mutating func power() throws(FormulaError) -> FormulaNode {
    var left = try unary()
    while let op = take(["^"]) { left = .binary(op, left, try unary()) }
    return left
  }

  private mutating func unary() throws(FormulaError) -> FormulaNode {
    if let op = take(["-", "+", "!"]) {
      depth += 1
      defer { depth -= 1 }
      guard depth < 120 else { throw .parse }
      return .unary(op, try unary())
    }
    return try percent()
  }

  private mutating func percent() throws(FormulaError) -> FormulaNode {
    var node = try primary()
    while peek()?.kind == .op("%"), peek(1)?.isOperandStart != true {
      at += 1
      node = .percent(node)
    }
    return node
  }

  private mutating func argument() throws(FormulaError) -> FormulaNode {
    if peek()?.kind == .comma || peek()?.kind == .close { return .empty }
    return try expression()
  }

  private mutating func expect(_ kind: FormulaToken.Kind) throws(FormulaError) {
    guard peek()?.kind == kind else { throw .parse }
    at += 1
  }

  private mutating func primary() throws(FormulaError) -> FormulaNode {
    guard let token = peek() else { throw .parse }
    at += 1
    switch token.kind {
    case .number(let value): return .value(.number(value))
    case .string(let value, let isClosed):
      guard isClosed else { throw .parse }
      return .value(.text(value))
    case .error(let error): return .error(error)
    case .reference(let start):
      guard peek()?.kind == .colon else { return .range(CellRange(start.cell, start.cell)) }
      at += 1
      guard case .reference(let end)? = peek()?.kind else { throw .parse }
      at += 1
      return .range(CellRange(start.cell, end.cell))
    case .name(let name, _):
      if peek()?.kind == .open {
        at += 1
        var arguments: [FormulaNode] = []
        if peek()?.kind != .close {
          arguments.append(try argument())
          while peek()?.kind == .comma {
            at += 1
            arguments.append(try argument())
          }
        }
        try expect(.close)
        return .call(name, arguments)
      }
      guard name == "TRUE" || name == "FALSE" else { throw .name }
      return .value(.boolean(name == "TRUE"))
    case .open:
      let node = try expression()
      try expect(.close)
      return node
    default: throw .parse
    }
  }
}
