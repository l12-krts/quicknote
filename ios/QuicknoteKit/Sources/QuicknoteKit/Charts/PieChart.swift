import Foundation

/// The data of a ```` ```qn-pie ```` block: a `Label: amount` per line.
public struct PieChart: Equatable, Sendable {
  public struct Item: Equatable, Sendable {
    public var label: String
    /// As typed: `1,5` and `40%` count too.
    public var amount: String

    public init(label: String, amount: String) {
      self.label = label
      self.amount = amount
    }

    public var value: Double? {
      var text = amount.trimmed()
      if text.hasSuffix("%") { text.removeLast() }
      return plainNumber(text.replacing(",", with: ".", maxReplacements: 1)).flatMap { $0.isFinite ? $0 : nil }
    }
  }

  public struct Slice: Identifiable, Equatable, Sendable {
    /// The item's place, which keeps its color.
    public var id: Int
    public var label: String
    public var value: Double
    public var share: Double

    public var percent: String {
      let percent = share * 100
      return percent >= 10 || percent == 0 ? "\(Int(percent.rounded()))%" : "\(numberText((percent * 10).rounded() / 10))%"
    }
  }

  /// How many colors slices cycle through.
  public static let colors = 8

  public var items: [Item]

  public init(items: [Item]) { self.items = items }

  /// Slices are on lines of their own, or separated by `,` or `;` (but a comma
  /// between two digits of an amount is a decimal comma: `Tea:1,5`).
  public init(_ text: String) {
    let units = Array(text.withUnixLineBreaks.trimmed())
    var parts = [""]
    for (at, character) in units.enumerated() {
      let isDecimal = character == "," && parts.last!.last?.isNumber == true && at + 1 < units.count && units[at + 1].isNumber && parts.last!.contains(":")
      if character == ";" || character == "\n" || (character == "," && !isDecimal) {
        parts.append("")
      } else {
        parts[parts.count - 1].append(character)
      }
    }
    items = parts.compactMap { part in
      let colon = part.lastIndex(of: ":")
      let label = colon.map { String(part[..<$0]).trimmed() } ?? ""
      let amount = String(colon.map { part[part.index(after: $0)...] } ?? part[...]).trimmed()
      return label.isEmpty && amount.isEmpty ? nil : Item(label: label, amount: amount)
    }
  }

  /// The block's text, a slice per line.
  public var text: String {
    items.enumerated().compactMap { index, item in
      let label = item.label.split { ",;:\n".contains($0) || $0.isWhitespace }.joined(separator: " ")
      if label.isEmpty, item.value == nil { return nil }
      return "\(label.isEmpty ? "Slice \(index + 1)" : label): \(numberText(item.value ?? 0))"
    }.joined(separator: "\n")
  }

  public var total: Double { items.compactMap(\.value).filter { $0 > 0 }.reduce(0, +) }

  public var slices: [Slice] {
    let total = total
    return items.enumerated().compactMap { index, item in
      guard let value = item.value, value > 0 else { return nil }
      let label = item.label.trimmed()
      return Slice(id: index, label: label.isEmpty ? "Slice \(index + 1)" : label, value: value, share: value / total)
    }
  }
}
