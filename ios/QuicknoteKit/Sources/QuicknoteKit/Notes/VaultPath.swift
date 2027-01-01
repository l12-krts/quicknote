import Foundation

/// Paths inside a vault: relative, `/` between the parts.
public enum VaultPath {
  public static let attachments = "attachments"
  public static let trash = ".trash"

  public static func join(_ parts: String...) -> String {
    parts
      .flatMap { $0.split(whereSeparator: { $0 == "/" || $0 == "\\" }) }
      .filter { $0 != "." }
      .joined(separator: "/")
  }

  public static func parent(_ path: String) -> String {
    guard let slash = path.lastIndex(of: "/") else { return "" }
    return String(path[..<slash])
  }

  public static func name(_ path: String) -> String {
    guard let slash = path.lastIndex(of: "/") else { return path }
    return String(path[path.index(after: slash)...])
  }

  public static func isNote(_ path: String) -> Bool {
    path.lowercased().hasSuffix(".md")
  }

  /// A file name as (stem, extension with its dot).
  static func splitExtension(_ name: String) -> (stem: String, ext: String) {
    guard let dot = name.lastIndex(of: "."), dot > name.startIndex else { return (name, "") }
    return (String(name[..<dot]), String(name[dot...]))
  }

  /// A note's title: its file name without `.md`.
  public static func title(_ path: String) -> String {
    let name = name(path)
    return isNote(name) ? String(name.dropLast(3)) : name
  }

  public static func note(folder: String, title: String) -> String {
    join(folder, safeSegment(title) + ".md")
  }

  /// The identity of a path: Windows and macOS ignore letter case and Unicode
  /// normalization in file names, and so does the server.
  public static func key(_ path: String) -> String {
    path.precomposedStringWithCanonicalMapping.loweredForKeys()
  }

  /// `path` itself or anything inside it.
  public static func isInside(_ path: String, folder: String) -> Bool {
    key(path).hasPrefix(key(folder) + "/")
  }

  private static let forbidden = Set<Unicode.Scalar>("<>:\"|?*".unicodeScalars)

  static func isReservedOnWindows(_ stem: String) -> Bool {
    let name = stem.lowercased()
    if ["con", "prn", "aux", "nul"].contains(name) { return true }
    guard name.utf8.count == 4, name.hasPrefix("com") || name.hasPrefix("lpt"), let digit = name.utf8.last else { return false }
    return (UInt8(ascii: "1")...UInt8(ascii: "9")).contains(digit)
  }

  // File systems and sync take names of up to 255 bytes: this leaves room for
  // an extension and a number.
  private static let maxNameScalars = 120
  private static let maxNameBytes = 240

  /// A name that is safe as one file or folder name on every system.
  /// `reserved`: characters to leave free for what comes after it.
  public static func safeSegment(_ value: String, fallback: String = "Untitled", reserved: Int = 0) -> String {
    func stripEdges(_ text: String) -> String {
      var text = Substring(text.trimmed())
      while let last = text.unicodeScalars.last, last == "." || last == " " { text.unicodeScalars.removeLast() }
      return String(text)
    }
    var cleaned = String.UnicodeScalarView()
    for scalar in value.unicodeScalars {
      if scalar == "/" || scalar == "\\" {
        cleaned.append("-")
      } else if !forbidden.contains(scalar), scalar.value > 0x1F, !(0x7F...0x9F).contains(scalar.value) {
        cleaned.append(scalar)
      }
    }
    var segment = Substring(stripEdges(stripEdges(String(cleaned)).prefixScalars(maxNameScalars - reserved, maxBytes: maxNameBytes - reserved)))
    while segment.unicodeScalars.first == "." { segment.unicodeScalars.removeFirst() }
    if segment.isEmpty { return fallback }
    let stem = segment.prefix { $0 != "." }
    if isReservedOnWindows(String(stem).trimmed()) { return stem + "_" + segment.dropFirst(stem.count) }
    return String(segment)
  }

  /// The name a file gets as an attachment: one that syncs, with its extension
  /// whole. Sync passes over some names (Office's lock files "~$…", Thumbs.db).
  public static func attachmentName(_ name: String) -> String {
    let scalars = Array(name.unicodeScalars)
    var cut = scalars.count
    if let dot = scalars.lastIndex(of: "."), dot > 0, (1...10).contains(scalars.count - dot - 1),
      scalars[(dot + 1)...].allSatisfy({ $0.isASCII && ($0.properties.isAlphabetic || $0.properties.numericType != nil) }) {
      cut = dot
    }
    func text(_ part: ArraySlice<Unicode.Scalar>) -> String {
      var view = String.UnicodeScalarView()
      view.append(contentsOf: part)
      return String(view)
    }
    var safe = safeSegment(text(scalars[..<cut]), fallback: "attachment", reserved: scalars.count - cut) + text(scalars[cut...])
    if safe.lowercased().hasSuffix(".qn-tmp") { safe += "_" }
    return SyncPath.isExcluded(safe) ? "_" + safe : safe
  }

  /// A folder someone typed, each part safe as a name.
  public static func safeFolder(_ value: String) -> String {
    value.split { $0 == "/" || $0 == "\\" }.map { safeSegment(String($0), fallback: "") }.filter { !$0.isEmpty }.joined(separator: "/")
  }

  /// `name` inside `folder`, numbered (` 1`, ` 2`, …) until its key isn't taken.
  public static func unique(folder: String, name: String, taken: Set<String>) -> String {
    let (stem, ext) = splitExtension(name)
    var candidate = join(folder, name)
    var n = 1
    while taken.contains(key(candidate)) {
      candidate = join(folder, "\(stem) \(n)\(ext)")
      n += 1
    }
    return candidate
  }

  /// A Markdown link destination for a path: in `<angle brackets>` when it needs them.
  public static func markdownDestination(_ path: String) -> String {
    let needsBrackets = path.isEmpty || path.unicodeScalars.contains { "()<>".unicodeScalars.contains($0) || $0.properties.isWhitespace }
    guard needsBrackets else { return path }
    return "<" + path.replacingOccurrences(of: "<", with: "%3C").replacingOccurrences(of: ">", with: "%3E") + ">"
  }

  /// The inverse: a destination as written in a link, as a path or URL.
  public static func destinationValue(_ destination: String) -> String {
    let value = destination.trimmed()
    if value.hasPrefix("<"), value.hasSuffix(">"), value.count >= 2 { return String(value.dropFirst().dropLast()) }
    return value.split(whereSeparator: \.isWhitespace).first.map(String.init) ?? ""
  }
}
