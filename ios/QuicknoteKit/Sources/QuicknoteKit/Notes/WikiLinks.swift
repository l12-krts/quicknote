import Foundation

/// `[[Target#Heading|Shown text]]` in a note's text.
public struct WikiLink: Equatable, Sendable {
  /// From the first `[` to past the last `]`, in UTF-16.
  public var range: Range<Int>
  /// All of it before the bar: a title can have a `#` in it, which only the
  /// notes tell (`LinkResolver.split`).
  public var reference: String
  public var target: String
  /// `#Heading` or `^block`, with its mark.
  public var place: String
  public var alias: String

  /// Every link outside code.
  public static func all(in text: String) -> [WikiLink] {
    guard text.utf8.contains(0x5B), text.contains("[[") else { return [] }
    let units = Array(text.utf16)
    let code = codeRanges(units)
    var links: [WikiLink] = []
    var skipped = 0
    var at = 0
    while at + 1 < units.count {
      guard units[at] == Unit.openBracket, units[at + 1] == Unit.openBracket else {
        at += 1
        continue
      }
      var end = at + 2
      while end < units.count, units[end] != Unit.openBracket, units[end] != Unit.closeBracket, units[end] != Unit.newline { end += 1 }
      guard end > at + 2, end + 1 < units.count, units[end] == Unit.closeBracket, units[end + 1] == Unit.closeBracket else {
        at += 1
        continue
      }
      while skipped < code.count, code[skipped].upperBound <= at { skipped += 1 }
      if skipped == code.count || !code[skipped].contains(at) {
        links.append(WikiLink(range: at..<end + 2, inner: String(decoding: units[at + 2..<end], as: UTF16.self)))
      }
      at = end + 2
    }
    return links
  }

  private init(range: Range<Int>, inner: String) {
    let bar = inner.firstIndex(of: "|")
    let reference = inner[..<(bar ?? inner.endIndex)]
    let mark = reference.firstIndex { $0 == "#" || $0 == "^" } ?? reference.endIndex
    self.range = range
    self.reference = String(reference).trimmed()
    target = String(reference[..<mark]).trimmed()
    place = String(reference[mark...])
    alias = bar.map { String(inner[inner.index(after: $0)...]).trimmed() } ?? ""
  }

  /// `text` with links pointed elsewhere. `target` gives the new target for a
  /// link, or nil to leave it; its heading and shown text are kept. `resolver`
  /// tells the target from the heading; without it the target ends at the first `#`.
  public static func retarget(_ text: String, among resolver: LinkResolver? = nil, _ target: (String) -> String?) -> String {
    let units = Array(text.utf16)
    var out: [UInt16] = []
    var copied = 0
    for link in all(in: text) {
      let known = resolver?.split(link.reference)
      let (name, place) = (known?.target ?? link.target, known?.place ?? link.place)
      guard !name.isEmpty, let next = target(name), next != name else { continue }
      out += units[copied..<link.range.lowerBound]
      out += Array("[[\(next)\(place)\(link.alias.isEmpty ? "" : "|" + link.alias)]]".utf16)
      copied = link.range.upperBound
    }
    return copied == 0 ? text : String(decoding: out + units[copied...], as: UTF16.self)
  }

  /// Fenced blocks and code spans, where `[[` is just text.
  static func codeRanges(_ units: [UInt16]) -> [Range<Int>] {
    guard units.contains(where: { $0 == Unit.backtick || $0 == Unit.tilde }) else { return [] }
    var ranges: [Range<Int>] = []
    var fence: (mark: UInt16, count: Int, start: Int)?
    var start = 0
    while start <= units.count {
      var end = start
      while end < units.count, units[end] != Unit.newline { end += 1 }
      defer { start = end + 1 }

      var at = start
      while at < end, at - start < 3, units[at] == Unit.space { at += 1 }
      var run = at
      while run < end, units[run] == units[at], units[at] == Unit.backtick || units[at] == Unit.tilde { run += 1 }
      if let open = fence {
        if run - at >= open.count, units[at] == open.mark, units[run..<end].allSatisfy(Unit.isSpace) {
          ranges.append(open.start..<end)
          fence = nil
        }
      } else if run - at >= 3 {
        fence = (units[at], run - at, start)
      } else {
        ranges += codeSpans(units, start..<end)
      }
    }
    if let fence { ranges.append(fence.start..<units.count) }
    return ranges
  }

  private static func codeSpans(_ units: [UInt16], _ line: Range<Int>) -> [Range<Int>] {
    var ranges: [Range<Int>] = []
    var at = line.lowerBound
    while at < line.upperBound {
      guard units[at] == Unit.backtick else {
        at += 1
        continue
      }
      var open = at
      while open < line.upperBound, units[open] == Unit.backtick { open += 1 }
      var close = open
      while close < line.upperBound, units[close] != Unit.backtick { close += 1 }
      var end = close
      while end < line.upperBound, units[end] == Unit.backtick, end - close < open - at { end += 1 }
      if end - close == open - at {
        ranges.append(at..<end)
        at = end
      } else {
        // The run closes itself halfway.
        let half = (open - at) / 2
        if half > 0 { ranges.append(at..<at + 2 * half) }
        at += max(1, 2 * half)
      }
    }
    return ranges
  }
}

/// Which note a link points to.
public struct LinkResolver: Sendable {
  private var byPath: [String: String] = [:]
  private var byTitle: [String: String] = [:]

  /// Among notes sharing a title, the first in `notes`.
  public init(_ notes: some Sequence<Note>) {
    for note in notes {
      let title = Self.key(note.title)
      func add(_ key: String, to map: inout [String: String]) {
        if !key.isEmpty, map[key] == nil { map[key] = note.id }
      }
      add(Self.key(note.folder.isEmpty ? note.title : note.folder + "/" + note.title), to: &byPath)
      add(Self.key(note.path.hasSuffix(".md") ? String(note.path.dropLast(3)) : note.path), to: &byPath)
      add(title, to: &byTitle)
    }
  }

  /// `folder/title`, however it's spelled: `\` as `/`, parts trimmed, lowercase.
  static func key(_ value: String) -> String {
    value.replacing("\\", with: "/").split(separator: "/").map { String($0).trimmed() }.filter { !$0.isEmpty }
      .joined(separator: "/").lowercased()
  }

  /// `Title#Heading` names a place in a note.
  static func withoutPlace(_ target: String) -> String {
    String(target.prefix { $0 != "#" && $0 != "^" })
  }

  /// The id of the note. A full path wins over a bare title.
  public func resolve(_ target: String) -> String? { split(target).id }

  /// The note, and where in the reference its name ends. The longest name that
  /// is a note's wins, so a title with a `#` in it matches, with or without a
  /// heading after it.
  func split(_ reference: String) -> (id: String?, target: String, place: String) {
    var end = reference.endIndex
    while true {
      let key = Self.key(String(reference[..<end]))
      if !key.isEmpty, let found = byPath[key] ?? byTitle[key] {
        return (found, String(reference[..<end]).trimmed(), String(reference[end...]))
      }
      guard let mark = reference[..<end].lastIndex(where: { $0 == "#" || $0 == "^" }) else { break }
      end = mark
    }
    let target = Self.withoutPlace(reference)
    return (nil, target.trimmed(), String(reference.dropFirst(target.count)))
  }
}

public enum NoteLinks {
  private static func canLink(_ text: String) -> Bool {
    !text.isEmpty && !text.contains { "[]|\n".contains($0) }
  }

  /// What goes between the brackets for a note: its title, or `folder/title`
  /// when another note shares it. Nil when it can't be a link's target.
  public static func target(for note: Note, among notes: some Sequence<Note>) -> String? {
    let key = LinkResolver.key(note.title)
    return target(for: note, isShared: notes.contains { $0.id != note.id && LinkResolver.key($0.title) == key })
  }

  private static func target(for note: Note, isShared: Bool) -> String? {
    guard canLink(note.title.trimmed()) else { return nil }
    let text = isShared && !note.folder.isEmpty ? "\(note.folder)/\(note.title.trimmed())" : note.title.trimmed()
    return canLink(text) ? text : nil
  }

  public struct Suggestion: Identifiable, Hashable, Sendable {
    public var id: String
    public var title: String
    public var folder: String
    /// What goes between the brackets.
    public var link: String
  }

  /// The notes to offer after `[[`: titles that start with what's typed first,
  /// then a word in the title, then anywhere in `folder/title`; in the order of
  /// `notes` within each.
  public static func suggestions(_ notes: [Note], for query: String, excluding excluded: String? = nil, limit: Int = 8) -> [Suggestion] {
    let needle = LinkResolver.key(query)
    var titles: [String: Int] = [:]
    for note in notes { titles[LinkResolver.key(note.title), default: 0] += 1 }

    var ranked: [[Suggestion]] = [[], [], [], []]
    for note in notes where note.id != excluded {
      let title = LinkResolver.key(note.title)
      let path = LinkResolver.key(note.folder.isEmpty ? note.title : note.folder + "/" + note.title)
      let rank: Int
      if needle.isEmpty {
        rank = 3
      } else if title == needle || path == needle {
        rank = 0
      } else if title.hasPrefix(needle) || path.hasPrefix(needle) {
        rank = 1
      } else if title.split(whereSeparator: { $0.isWhitespace || "-_.,:;/".contains($0) }).contains(where: { $0.hasPrefix(needle) }) {
        rank = 2
      } else if path.contains(needle) {
        rank = 3
      } else {
        continue
      }
      guard let link = target(for: note, isShared: titles[title, default: 0] > 1) else { continue }
      ranked[rank].append(Suggestion(id: note.id, title: note.title, folder: note.folder, link: link))
    }
    return Array(ranked.joined().prefix(limit))
  }

  /// Where the note a link to a missing note creates goes.
  public static func place(for target: String) -> (folder: String, title: String)? {
    let parts = LinkResolver.withoutPlace(target).replacing("\\", with: "/").split(separator: "/")
      .map { String($0).trimmed() }.filter { !$0.isEmpty && $0 != "." && $0 != ".." }
    guard let title = parts.last else { return nil }
    return (parts.dropLast().joined(separator: "/"), title)
  }
}
