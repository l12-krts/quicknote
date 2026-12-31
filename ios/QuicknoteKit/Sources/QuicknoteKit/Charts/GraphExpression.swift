import Foundation

/// A line of a ```` ```qn-graph ```` block: an expression in `x`, like
/// `sin(x) / 2`.
public struct GraphExpression: Equatable, Sendable, Identifiable {
  private indirect enum Node: Equatable, Sendable {
    case number(Double)
    case x
    case negative(Node)
    case binary(UInt8, Node, Node)
    case call(String, [Node])
  }

  /// As written, without a `y =`.
  public let text: String
  private let node: Node
  public var id: String { text }

  /// How many graphs a block draws.
  public static let limit = 4

  /// The expressions in a block's text that can be drawn.
  public static func all(in body: String) -> [GraphExpression] {
    Array(lines(in: body).prefix(limit).compactMap { GraphExpression($0) })
  }

  public static func lines(in body: String) -> [String] {
    body.lines().map { $0.trimmed() }.filter { !$0.isEmpty }
  }

  public init?(_ line: String) {
    var text = line.trimmed()
    if text.lowercased().hasPrefix("y"), let equals = text.firstIndex(of: "="),
      text[text.index(after: text.startIndex)..<equals].allSatisfy(\.isWhitespace) {
      text = String(text[text.index(after: equals)...]).trimmed()
    }
    self.text = text
    var parser = Parser(bytes: Array(text.replacing("**", with: "^").utf8))
    guard let node = parser.sum(), parser.isAtEnd else { return nil }
    self.node = node
  }

  /// Nil where the function has no value.
  public func value(at x: Double) -> Double? {
    let value = Self.evaluate(node, x)
    return value.isFinite ? value : nil
  }

  /// Points to draw, in runs: a new one after each gap or jump off the scale.
  public func curves(from: Double = -10, to: Double = 10, steps: Int = 240) -> [[(x: Double, y: Double)]] {
    var runs: [[(x: Double, y: Double)]] = [[]]
    for step in 0...steps {
      let x = from + (to - from) * Double(step) / Double(steps)
      if let y = value(at: x), abs(y) < 1000 {
        // 1/x and tan(x) leave at the top and come back at the bottom.
        if let last = runs.last!.last, abs(y - last.y) > 20, (y > 0) != (last.y > 0) { runs.append([]) }
        runs[runs.count - 1].append((x, y))
      } else if !runs.last!.isEmpty {
        runs.append([])
      }
    }
    return runs.filter { $0.count > 1 }
  }

  private static func evaluate(_ node: Node, _ x: Double) -> Double {
    switch node {
    case .number(let value): return value
    case .x: return x
    case .negative(let node): return -evaluate(node, x)
    case .binary(let op, let left, let right):
      let (a, b) = (evaluate(left, x), evaluate(right, x))
      switch op {
      case UInt8(ascii: "+"): return a + b
      case UInt8(ascii: "-"): return a - b
      case UInt8(ascii: "*"): return a * b
      case UInt8(ascii: "/"): return a / b
      default: return pow(a, b)
      }
    case .call(let name, let nodes):
      let values = nodes.map { evaluate($0, x) }
      switch name {
      case "sin": return sin(values[0])
      case "cos": return cos(values[0])
      case "tan": return tan(values[0])
      case "sqrt": return values[0].squareRoot()
      case "abs": return abs(values[0])
      case "log": return log(values[0])
      case "exp": return exp(values[0])
      case "floor": return values[0].rounded(.down)
      case "ceil": return values[0].rounded(.up)
      case "round": return roundHalfUp(values[0])
      case "pow": return pow(values[0], values[1])
      case "min": return values.contains(where: \.isNaN) ? .nan : values.min()!
      default: return values.contains(where: \.isNaN) ? .nan : values.max()!
      }
    }
  }

  private static let arguments: [String: ClosedRange<Int>] = [
    "sin": 1...1, "cos": 1...1, "tan": 1...1, "sqrt": 1...1, "abs": 1...1, "log": 1...1, "exp": 1...1, "floor": 1...1, "ceil": 1...1, "round": 1...1,
    "pow": 2...2, "min": 1...20, "max": 1...20,
  ]

  private struct Parser {
    let bytes: [UInt8]
    var at = 0
    var depth = 0

    init(bytes: [UInt8]) { self.bytes = bytes }

    var isAtEnd: Bool { bytes[at...].allSatisfy { $0 == 0x20 || $0 == 0x09 } }

    mutating func take(_ options: String) -> UInt8? {
      while at < bytes.count, bytes[at] == 0x20 || bytes[at] == 0x09 { at += 1 }
      guard at < bytes.count, options.utf8.contains(bytes[at]) else { return nil }
      at += 1
      return bytes[at - 1]
    }

    mutating func sum() -> Node? {
      depth += 1
      defer { depth -= 1 }
      guard depth < 60, var left = product() else { return nil }
      while let op = take("+-") {
        guard let right = product() else { return nil }
        left = .binary(op, left, right)
      }
      return left
    }

    mutating func product() -> Node? {
      guard var left = signed() else { return nil }
      while let op = take("*/") {
        guard let right = signed() else { return nil }
        left = .binary(op, left, right)
      }
      return left
    }

    mutating func signed() -> Node? {
      depth += 1
      defer { depth -= 1 }
      guard depth < 60 else { return nil }
      guard let sign = take("+-") else { return power() }
      return signed().map { sign == UInt8(ascii: "-") ? .negative($0) : $0 }
    }

    mutating func power() -> Node? {
      guard let base = value() else { return nil }
      guard take("^") != nil else { return base }
      return signed().map { .binary(UInt8(ascii: "^"), base, $0) }
    }

    mutating func value() -> Node? {
      if take("(") != nil {
        guard let inside = sum(), take(")") != nil else { return nil }
        return inside
      }
      let start = at
      while at < bytes.count, (48...57).contains(bytes[at]) || bytes[at] == 46 { at += 1 }
      if at > start { return Double(String(decoding: bytes[start..<at], as: UTF8.self)).map { .number($0) } }
      while at < bytes.count, (65...90).contains(bytes[at] & 0xDF), bytes[at] < 128 { at += 1 }
      let name = String(decoding: bytes[start..<at], as: UTF8.self)
      switch name {
      case "x": return .x
      case "PI": return .number(.pi)
      case "E": return .number(M_E)
      default: break
      }
      guard let counts = GraphExpression.arguments[name], take("(") != nil else { return nil }
      var values: [Node] = []
      repeat {
        guard let value = sum() else { return nil }
        values.append(value)
      } while take(",") != nil
      guard take(")") != nil, counts.contains(values.count) else { return nil }
      return .call(name, values)
    }
  }
}
