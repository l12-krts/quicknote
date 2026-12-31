import Foundation

/// What a note's first line carries, because a path can't.
public struct NoteMeta: Equatable, Sendable {
  public var id: String?
  public var createdAt: String?
  public var updatedAt: String?
  public var pinned: Bool

  public init(id: String? = nil, createdAt: String? = nil, updatedAt: String? = nil, pinned: Bool = false) {
    self.id = id
    self.createdAt = createdAt
    self.updatedAt = updatedAt
    self.pinned = pinned
  }
}

/// A note on disk: `<folder>/<title>.md`, starting with a one-line comment
///
///     <!-- quicknote: {"id":"n-…","createdAt":"…","updatedAt":"…"} -->
///
/// then plain Markdown. The text must be the same, byte for byte, as what the
/// desktop app writes: sync compares hashes.
public struct NoteFile: Equatable, Sendable {
  public var meta: NoteMeta
  public var content: String
  public var hasHeader: Bool

  public init(meta: NoteMeta, content: String, hasHeader: Bool = true) {
    self.meta = meta
    self.content = content
    self.hasHeader = hasHeader
  }

  public init(parsing raw: String) {
    let text = raw.withUnixLineBreaks
    var body = Substring(text)
    if body.unicodeScalars.first == "\u{FEFF}" { body.unicodeScalars.removeFirst() }
    guard let (json, rest) = Self.header(of: body) else {
      self.init(meta: NoteMeta(), content: String(body), hasHeader: false)
      return
    }
    // A broken comment is still a header: dropped rather than shown.
    let object = (try? JSONSerialization.jsonObject(with: Data(json.utf8))) as? [String: Any] ?? [:]
    let text2 = { (key: String) -> String? in (object[key] as? String).flatMap { $0.isEmpty ? nil : $0 } }
    self.init(
      meta: NoteMeta(id: text2("id"), createdAt: text2("createdAt"), updatedAt: text2("updatedAt"), pinned: object["pinned"] as? Bool ?? false),
      content: String(rest)
    )
  }

  private static func header(of text: Substring) -> (json: String, rest: Substring)? {
    let isSpace = { (byte: UInt8) in byte == 0x20 || (0x09...0x0D).contains(byte) }
    var bytes = text.utf8
    func take(_ prefix: String) -> Bool {
      guard bytes.starts(with: prefix.utf8) else { return false }
      bytes = bytes.dropFirst(prefix.utf8.count)
      return true
    }
    guard take("<!--") else { return nil }
    bytes = bytes.drop(while: isSpace)
    guard take("quicknote:"), let end = Substring(bytes).range(of: "-->", options: .literal) else { return nil }
    let json = String(Substring(bytes)[..<end.lowerBound])
    bytes = text.utf8[end.upperBound...].drop { $0 == 0x20 || $0 == 0x09 }
    if bytes.first == 0x0A { bytes = bytes.dropFirst() }
    return (json, Substring(bytes))
  }

  /// Deterministic: the same note always gives the same text.
  public func encoded() -> String {
    var fields: [String] = []
    if let id = meta.id { fields.append("\"id\":" + Self.quoted(id)) }
    if let createdAt = meta.createdAt { fields.append("\"createdAt\":" + Self.quoted(createdAt)) }
    if let updatedAt = meta.updatedAt { fields.append("\"updatedAt\":" + Self.quoted(updatedAt)) }
    if meta.pinned { fields.append("\"pinned\":true") }
    // '-->' can only occur inside a string, where '>' may be escaped.
    let json = "{" + fields.joined(separator: ",") + "}"
    return "<!-- quicknote: " + json.replacingOccurrences(of: "-->", with: "--\\u003e") + " -->\n" + content
  }

  /// A JSON string exactly as `JSON.stringify` writes it.
  static func quoted(_ value: String) -> String {
    var out = "\""
    for scalar in value.unicodeScalars {
      switch scalar {
      case "\"": out += "\\\""
      case "\\": out += "\\\\"
      case "\u{08}": out += "\\b"
      case "\u{0C}": out += "\\f"
      case "\n": out += "\\n"
      case "\r": out += "\\r"
      case "\t": out += "\\t"
      case _ where scalar.value < 0x20:
        let digits = String(scalar.value, radix: 16)
        out += "\\u" + String(repeating: "0", count: 4 - digits.count) + digits
      default: out.unicodeScalars.append(scalar)
      }
    }
    return out + "\""
  }

  /// The id in a note file's first line, if it has one.
  public static func id(of raw: String) -> String? {
    NoteFile(parsing: raw).meta.id
  }

  public static func newID(now: Date = Date()) -> String {
    let millis = String(Int(now.timeIntervalSince1970 * 1000), radix: 36)
    let random = (0..<6).map { _ in "0123456789abcdefghijklmnopqrstuvwxyz".randomElement()! }
    return "n-" + millis + String(random)
  }
}

/// Times as the notes carry them: ISO 8601 with milliseconds, in UTC.
public enum Stamp {
  private static let withFraction = Date.ISO8601FormatStyle(includingFractionalSeconds: true)
  private static let plain = Date.ISO8601FormatStyle()

  public static func text(_ date: Date = Date()) -> String {
    withFraction.format(date)
  }

  public static func date(_ text: String?) -> Date? {
    guard let text, !text.isEmpty else { return nil }
    if let date = try? withFraction.parse(text) { return date }
    if let date = try? plain.parse(text) { return date }
    // "2026-12-01": midnight, UTC.
    return try? plain.parse(text + "T00:00:00Z")
  }
}
