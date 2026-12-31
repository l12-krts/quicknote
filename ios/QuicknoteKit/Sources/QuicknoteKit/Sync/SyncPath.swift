import Foundation

/// Which files of a vault sync, and the rules a synced path must follow: the
/// same as the server's (server/src/paths.rs), so every system can hold it.
public enum SyncPath {
  private static let maxPathBytes = 1024
  private static let maxSegmentBytes = 255
  private static let maxDepth = 32
  private static let forbidden = Set<Unicode.Scalar>("<>:\"|?*\\".unicodeScalars)
  /// Files systems and other apps leave behind, never the user's.
  private static let junk: Set<String> = [".ds_store", "thumbs.db", "desktop.ini", "ehthumbs.db", "icon\r"]

  /// Is the file at `a` spelled differently at `b` (the same key)? Only the
  /// file's own name counts, and Unicode normalization alone is no difference.
  static func respelled(_ a: String, _ b: String) -> Bool {
    VaultPath.name(a) != VaultPath.name(b)
  }

  /// Why a path can't be synced, or nil if it can.
  public static func problem(_ path: String) -> String? {
    if path.isEmpty { return "empty path" }
    if path.utf8.count > maxPathBytes { return "path too long" }
    let segments = path.split(separator: "/", omittingEmptySubsequences: false)
    if segments.count > maxDepth { return "path too deep" }
    for segment in segments {
      if segment.isEmpty { return "empty segment" }
      if segment.utf8.count > maxSegmentBytes { return "name too long" }
      if segment.utf8.first == UInt8(ascii: ".") { return "hidden name" }
      if let last = segment.utf8.last, last == UInt8(ascii: ".") || last == UInt8(ascii: " ") { return "name ends with a dot or space" }
      if segment.unicodeScalars.contains(where: { forbidden.contains($0) || $0.properties.generalCategory == .control }) {
        return "character other systems refuse"
      }
      var stem = String(segment.prefix { $0 != "." })
      while stem.unicodeScalars.last?.properties.isWhitespace == true { stem.unicodeScalars.removeLast() }
      if VaultPath.isReservedOnWindows(stem) { return "name reserved on Windows" }
    }
    return nil
  }

  /// The app's own or the system's files, never synced.
  public static func isExcluded(_ path: String) -> Bool {
    let segments = path.split(separator: "/", omittingEmptySubsequences: false)
    let name = (segments.last ?? "").lowercased()
    if segments.contains(where: { $0.utf8.first == UInt8(ascii: ".") || $0 == "node_modules" }) { return true }
    return name.hasSuffix(".qn-tmp") || junk.contains(name) || name.hasPrefix("~$")
  }

  /// Can the file be merged line by line (else both versions are kept)?
  static func isMergeable(_ path: String) -> Bool {
    let path = path.lowercased()
    return [".md", ".markdown", ".txt"].contains { path.hasSuffix($0) }
  }

  /// "Plan.md" → "Plan (conflict Laptop 2026-12-06).md", numbered when taken.
  static func conflictName(_ path: String, device: String, date: Date, taken: Set<String>) -> String {
    let folder = VaultPath.parent(path)
    let (stem, ext) = VaultPath.splitExtension(VaultPath.name(path))
    let cleaned = String(String.UnicodeScalarView(device.unicodeScalars.filter { !forbidden.contains($0) && $0 != "/" && $0.value > 0x1F }))
    let who = String(cleaned.trimmed().prefix(40))
    let label = "conflict \(who.isEmpty ? "device" : who) \(Stamp.text(date).prefix(10))"
    return firstFree(taken) { n in VaultPath.join(folder, "\(stem) (\(label)\(n > 1 ? " \(n)" : ""))\(ext)") }
  }

  /// "Untitled.md" → "Untitled 1.md", the first free one.
  static func freeName(_ path: String, taken: Set<String>) -> String {
    let (stem, ext) = VaultPath.splitExtension(VaultPath.name(path))
    return firstFree(taken) { n in VaultPath.join(VaultPath.parent(path), "\(stem) \(n)\(ext)") }
  }

  static func firstFree(_ taken: Set<String>, _ name: (Int) -> String) -> String {
    var n = 1
    while taken.contains(VaultPath.key(name(n))) { n += 1 }
    return name(n)
  }
}
