import Foundation

/// Searching notes by title (fuzzy) and text (every word present).
public enum NoteSearch {
  public struct Match: Sendable {
    public var score: Double
    /// The matched characters, as UTF-16 offsets.
    public var offsets: [Int]
  }

  public struct Excerpt: Equatable, Sendable {
    public var text: String
    /// The words that matched, as UTF-16 ranges in `text`.
    public var ranges: [Range<Int>]
  }

  public struct Result: Identifiable, Sendable {
    public var id: String
    public var score: Double
    public var titleOffsets: [Int]
    public var excerpt: Excerpt?
  }

  /// Lowercase, each unit where it was.
  static func lowered(_ units: some Sequence<UInt16>) -> [UInt16] {
    units.map { unit in
      if unit < 0x80 { return unit >= 0x41 && unit <= 0x5A ? unit | 0x20 : unit }
      let lower = UnicodeScalar(unit).map { $0.properties.lowercaseMapping.utf16 }
      return lower?.count == 1 ? lower!.first! : unit
    }
  }

  private static func isSeparator(_ unit: UInt16) -> Bool {
    Unit.isSpace(unit) || unit == Unit.minus || unit == Unit.underscore || unit == Unit.slash || unit == Unit.dot
  }

  static func find(_ needle: [UInt16], in text: [UInt16], from start: Int = 0) -> Int? {
    guard let first = needle.first, text.count >= needle.count else { return nil }
    return text.withUnsafeBufferPointer { text in
      var at = start
      let last = text.count - needle.count
      while at <= last {
        if text[at] == first {
          var length = 1
          while length < needle.count, text[at + length] == needle[length] { length += 1 }
          if length == needle.count { return at }
        }
        at += 1
      }
      return nil
    }
  }

  /// All of `query`'s characters in `text`, in order. Word starts, runs and
  /// early matches score higher; an exact prefix wins outright.
  public static func fuzzy(_ query: String, in text: String) -> Match? {
    let units = Array(text.utf16)
    let lower = lowered(units)
    let wanted = lowered(query.split(whereSeparator: \.isWhitespace).joined(separator: " ").utf16)
    guard !wanted.isEmpty else { return Match(score: 0, offsets: []) }
    let length = Double(units.count) * 0.1

    if let at = find(wanted, in: lower) {
      let isWord = at == 0 || isSeparator(units[at - 1])
      let score = 1000 - Double(at) * 2 + (isWord ? 300 : 0) + (at == 0 ? 400 : 0) - length
      return Match(score: score, offsets: Array(at..<at + wanted.count))
    }

    var offsets: [Int] = []
    var score = 0.0
    var from = 0
    for unit in wanted where unit != Unit.space {
      guard let at = lower[from...].firstIndex(of: unit) else { return nil }
      let isCapital = at > 0 && units[at] != lower[at] && units[at - 1] == lower[at - 1]
      let isWordStart = at == 0 || isSeparator(units[at - 1]) || isCapital
      score += 10 + (offsets.last == at - 1 ? 15 : 0) + (isWordStart ? 20 : 0) - Double(min(at - from, 10))
      offsets.append(at)
      from = at + 1
    }
    return Match(score: score - length, offsets: offsets)
  }

  /// A short piece of `text` around the first of `terms`.
  static func excerpt(_ text: [UInt16], _ lower: [UInt16], terms: [[UInt16]], radius: Int = 40) -> Excerpt? {
    guard let first = terms.compactMap({ find($0, in: lower) }).min() else { return nil }
    var start = max(0, first - radius)
    if start > 0, let space = text[start..<first].firstIndex(where: Unit.isSpace) { start = space + 1 }
    var end = min(text.count, first + radius * 3)
    // Never half a character.
    if UTF16.isTrailSurrogate(text[start]) { start += 1 }
    if end < text.count, UTF16.isTrailSurrogate(text[end]) { end -= 1 }
    let words = String(decoding: text[start..<end], as: UTF16.self).split(whereSeparator: \.isWhitespace).joined(separator: " ")
    let shown = (start > 0 ? "…" : "") + words + (end < text.count ? "…" : "")
    let shownLower = lowered(shown.utf16)
    var ranges: [Range<Int>] = []
    for term in terms {
      var at = 0
      while let found = find(term, in: shownLower, from: at) {
        ranges.append(found..<found + term.count)
        at = found + term.count
      }
    }
    return Excerpt(text: shown, ranges: ranges.sorted { $0.lowerBound < $1.lowerBound })
  }
}

/// Keeps notes' plain text between searches, so typing in the search field
/// reads only the notes that changed.
public actor NoteSearcher {
  private struct Entry {
    var content: String
    var text: [UInt16]
    var lower: [UInt16]
  }

  private var entries: [String: Entry] = [:]

  public init() {}

  /// Best first.
  public func search(_ notes: [Note], for query: String, limit: Int = 100) async -> [NoteSearch.Result] {
    let query = query.trimmed()
    guard !query.isEmpty else { return [] }
    let terms = query.split(whereSeparator: \.isWhitespace).map { NoteSearch.lowered($0.utf16) }
    var results: [(result: NoteSearch.Result, modified: Date)] = []
    for (index, note) in notes.enumerated() {
      if index.isMultiple(of: 50) {
        await Task.yield()
        if Task.isCancelled { return [] }
      }
      let title = NoteSearch.fuzzy(query, in: note.title)
      let path = title == nil && !note.folder.isEmpty ? NoteSearch.fuzzy(query, in: note.folder + "/" + note.title) : nil
      let entry = entry(note)
      let isInText = terms.allSatisfy { NoteSearch.find($0, in: entry.lower) != nil }
      guard title != nil || path != nil || isInText else { continue }
      let score = (title.map { $0.score + 500 } ?? path?.score ?? 0) + (isInText ? 100 : 0)
      let excerpt = isInText ? NoteSearch.excerpt(entry.text, entry.lower, terms: terms) : nil
      results.append((.init(id: note.id, score: score, titleOffsets: title?.offsets ?? [], excerpt: excerpt), note.modified))
    }
    results.sort { ($0.result.score, $0.modified) > ($1.result.score, $1.modified) }
    return results.prefix(limit).map(\.result)
  }

  private func entry(_ note: Note) -> Entry {
    if let known = entries[note.id], identical(known.content, note.content) { return known }
    let text = Array(PlainText.all(note.content).utf16)
    let entry = Entry(content: note.content, text: text, lower: NoteSearch.lowered(text))
    entries[note.id] = entry
    return entry
  }
}
