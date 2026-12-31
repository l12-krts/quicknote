/// `:name` tags: typing one and then a space turns it into the symbol. The same
/// ones as on the desktop.
public enum SymbolTags {
  public static let all: [String: String] = [
    "uparrow": "↑", "downarrow": "↓", "leftarrow": "←", "rightarrow": "→", "leftrightarrow": "↔", "implies": "⇒", "check": "✓", "cross": "✗",
    "deg": "°", "pm": "±", "times": "×", "div": "÷", "neq": "≠", "leq": "≤", "geq": "≥", "approx": "≈", "inf": "∞", "copy": "©", "reg": "®",
    "tm": "™", "ellipsis": "…", "mdash": "—", "ndash": "–", "bullet": "•", "section": "§",
  ]

  /// The tag that ends right at `end` in a line, and its symbol.
  public static func tag(_ units: [UInt16], in line: Range<Int>, endingAt end: Int) -> (range: Range<Int>, symbol: String)? {
    var start = end
    while start > line.lowerBound, (0x61...0x7A).contains(units[start - 1]) { start -= 1 }
    guard start < end, start > line.lowerBound, units[start - 1] == Unit.colon else { return nil }
    start -= 1
    // Not in the middle of a word or an address.
    if start > line.lowerBound, Unit.isWord(units[start - 1]) || units[start - 1] == Unit.colon { return nil }
    guard let symbol = all[String(decoding: units[start + 1..<end], as: UTF16.self)] else { return nil }
    return (start..<end, symbol)
  }
}
