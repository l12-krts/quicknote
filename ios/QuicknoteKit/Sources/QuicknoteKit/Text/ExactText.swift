import Foundation

// Text as the desktop app and the sync server see it. Swift compares strings by
// canonical equivalence ("é" is "e" + "´") and treats "\r\n" as one character;
// files are compared byte by byte, so whatever decides what a file holds goes
// through here.

/// Whether two texts are the same bytes.
public func identical(_ a: String, _ b: String) -> Bool {
  a.utf8.elementsEqual(b.utf8)
}

extension String {
  /// Lowercase as JavaScript and Rust do it, including the final sigma
  /// (`ΟΔΟΣ` → `οδος`), which `lowercased()` leaves out.
  func loweredForKeys() -> String {
    if utf8.allSatisfy({ $0 < 0x80 }) { return lowercased() }
    let scalars = Array(unicodeScalars)
    var out = String.UnicodeScalarView()
    for (index, scalar) in scalars.enumerated() {
      if scalar == "\u{3A3}" {
        out.append(Self.isFinalSigma(scalars, at: index) ? "\u{3C2}" : "\u{3C3}")
      } else {
        out.append(contentsOf: scalar.properties.lowercaseMapping.unicodeScalars)
      }
    }
    return String(out)
  }

  private static func isFinalSigma(_ scalars: [Unicode.Scalar], at index: Int) -> Bool {
    let before = scalars[..<index].last { !$0.properties.isCaseIgnorable }
    let after = scalars[(index + 1)...].first { !$0.properties.isCaseIgnorable }
    return (before?.properties.isCased ?? false) && !(after?.properties.isCased ?? false)
  }

  /// The text with `\r\n` and lone `\r` as `\n`.
  public var withUnixLineBreaks: String {
    guard utf8.contains(0x0D) else { return self }
    var out: [UInt8] = []
    out.reserveCapacity(utf8.count)
    var previousWasReturn = false
    for byte in utf8 {
      if byte == 0x0D {
        out.append(0x0A)
      } else if !(byte == 0x0A && previousWasReturn) {
        out.append(byte)
      }
      previousWasReturn = byte == 0x0D
    }
    return String(decoding: out, as: UTF8.self)
  }

  /// The first `count` code points.
  func prefixScalars(_ count: Int) -> String {
    String(String.UnicodeScalarView(unicodeScalars.prefix(count)))
  }

  /// Of at most `count` scalars that take at most `maxBytes` as UTF-8.
  func prefixScalars(_ count: Int, maxBytes: Int) -> String {
    var kept = String.UnicodeScalarView()
    var bytes = 0
    for scalar in unicodeScalars.prefix(count) {
      bytes += UTF8.width(scalar)
      if bytes > maxBytes { break }
      kept.append(scalar)
    }
    return String(kept)
  }

  func trimmed() -> String {
    trimmingCharacters(in: .whitespacesAndNewlines.union(CharacterSet(charactersIn: "\u{FEFF}")))
  }

  /// Lines without their breaks; "\r\n" isn't treated as a break of its own.
  func lines() -> [String] {
    utf8.split(separator: 0x0A, omittingEmptySubsequences: false).map { String(Substring($0)) }
  }
}

/// Bytes as text when they are valid UTF-8.
public func decodeUTF8(_ data: Data) -> String? {
  String(validating: data, as: UTF8.self)
}
