import Foundation

/// A number written the way the desktop app writes it (JavaScript's
/// `String(number)`), so both apps show the same text for the same value.
public func numberText(_ value: Double) -> String {
  if value.isNaN { return "NaN" }
  if value.isInfinite { return value < 0 ? "-Infinity" : "Infinity" }
  if value == 0 { return "0" }
  if value.rounded(.towardZero) == value, abs(value) < 9_007_199_254_740_992 { return String(Int(value)) }

  // The shortest digits that read back as this number, and where the point goes.
  let written = "\(abs(value))".lowercased()
  let halves = written.split(separator: "e")
  let parts = halves[0].split(separator: ".", omittingEmptySubsequences: false)
  let whole = String(parts[0])
  let fraction = parts.count > 1 ? String(parts[1]) : ""
  var digits = whole + fraction
  var point = whole.count + (halves.count > 1 ? Int(halves[1]) ?? 0 : 0)
  while digits.hasPrefix("0"), digits.count > 1 {
    digits.removeFirst()
    point -= 1
  }
  while digits.hasSuffix("0"), digits.count > 1 { digits.removeLast() }

  let sign = value < 0 ? "-" : ""
  if point > 21 || point < -5 {
    let exponent = point - 1
    let mantissa = digits.count > 1 ? "\(digits.prefix(1)).\(digits.dropFirst())" : digits
    return "\(sign)\(mantissa)e\(exponent < 0 ? "-" : "+")\(abs(exponent))"
  }
  if point <= 0 { return "\(sign)0.\(String(repeating: "0", count: -point))\(digits)" }
  if digits.count <= point { return sign + digits + String(repeating: "0", count: point - digits.count) }
  return "\(sign)\(digits.prefix(point)).\(digits.dropFirst(point))"
}

/// Text written as a plain number (`1.5`, `-2e3`, `40%`), or nil.
func plainNumber(_ text: some StringProtocol) -> Double? {
  let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
  let isPercent = trimmed.hasSuffix("%")
  let body = Array((isPercent ? String(trimmed.dropLast()) : trimmed).utf8)
  var at = 0
  func digits() -> Int {
    let from = at
    while at < body.count, (48...57).contains(body[at]) { at += 1 }
    return at - from
  }
  if at < body.count, body[at] == 43 || body[at] == 45 { at += 1 }
  let whole = digits()
  var fraction = 0
  if at < body.count, body[at] == 46 {
    at += 1
    fraction = digits()
  }
  guard whole + fraction > 0 else { return nil }
  if at < body.count, body[at] == 101 || body[at] == 69 {
    at += 1
    if at < body.count, body[at] == 43 || body[at] == 45 { at += 1 }
    guard digits() > 0 else { return nil }
  }
  guard at == body.count, let value = strictDouble(String(decoding: body, as: UTF8.self)) else { return nil }
  return isPercent ? value / 100 : value
}

/// `Double(_:)` for text already known to be a number, however it is spelled
/// (`.5`, `5.`).
func strictDouble(_ text: String) -> Double? {
  if let value = Double(text) { return value }
  return strtod(text, nil)
}
