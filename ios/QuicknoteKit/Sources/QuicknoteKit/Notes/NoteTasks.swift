import Foundation

/// A `- [ ] …` line in a note.
public struct NoteTask: Hashable, Sendable {
  public var line: Int
  /// As written, formatting and all: what the task is found by.
  public var text: String
  public var isDone: Bool
  public var depth: Int

  /// As plain text.
  public var label: String { PlainText.inline(text) }

  /// A note's tasks; code and front matter don't count.
  public static func all(in content: String) -> [NoteTask] {
    // Most notes have none.
    guard content.utf8.contains(0x5D), content.contains("[ ]") || content.contains("[x]") || content.contains("[X]") else { return [] }
    let note = MarkdownText(content)
    return note.lines.enumerated().compactMap { index, line in
      guard case .task(let isDone) = line.kind, line.quote == 0 else { return nil }
      let text = note[line.content].trimmed()
      return text.isEmpty ? nil : NoteTask(line: index, text: text, isDone: isDone, depth: line.depth)
    }
  }

  /// The note's text with this task ticked or not. The note may have changed
  /// since it was listed: a task that moved is found by its text; nil means
  /// it's gone.
  public func setting(done: Bool, in content: String) -> String? {
    let same = Self.all(in: content).filter { identical($0.text, text) }
    guard let found = same.min(by: { abs($0.line - line) < abs($1.line - line) }) else { return nil }
    let note = MarkdownText(content)
    guard let box = Self.box(note, line: found.line) else { return nil }
    var units = note.units
    units[box] = done ? 0x78 : Unit.space
    return String(decoding: units, as: UTF16.self)
  }

  /// Where the mark between the brackets is.
  public static func box(_ note: MarkdownText, line index: Int) -> Int? {
    let line = note.lines[index]
    guard case .task = line.kind else { return nil }
    return line.marker.last { note.units[$0] == Unit.closeBracket }.map { $0 - 1 }
  }

  /// `content` with a line added at its end.
  public static func append(_ line: String, to content: String) -> String {
    var text = Substring(content)
    while text.last?.isWhitespace == true { text.removeLast() }
    return (text.isEmpty ? "" : text + "\n") + line + "\n"
  }
}
