import Foundation

/// Markdown as plain text: for previews, snippets, titles and counting words.
public enum PlainText {
  /// A line's text without its marks; links by their name.
  static func inline(_ units: [UInt16], _ range: Range<Int>) -> String {
    let spans = MarkdownInline.spans(units, in: range)
    if spans.isEmpty { return String(decoding: units[range], as: UTF16.self).trimmed() }
    var hidden = spans.flatMap { span -> [Range<Int>] in
      switch span.kind {
      case .address, .tag: []
      default: span.markers
      }
    }
    hidden.sort { $0.lowerBound < $1.lowerBound }
    var out: [UInt16] = []
    var at = range.lowerBound
    for mark in hidden where mark.upperBound > at {
      if mark.lowerBound > at { out += units[at..<mark.lowerBound] }
      at = mark.upperBound
    }
    if at < range.upperBound { out += units[at..<range.upperBound] }
    return String(decoding: out, as: UTF16.self).trimmed()
  }

  public static func inline(_ text: String) -> String {
    let units = Array(text.utf16)
    return inline(units, 0..<units.count)
  }

  /// A block as text, nil when there is nothing to read in it.
  private static func text(_ block: MarkdownText.Block, in note: MarkdownText) -> String? {
    switch block.kind {
    case .code: note[block.body]
    case .table:
      MarkdownTable(markdown: note[block.range]).rows
        .map { $0.filter { !$0.isEmpty }.map(inline).joined(separator: " ") }
        .joined(separator: "\n")
    case .spoiler(let title): title + "\n" + note[block.body]
    case .file(_, let name, _): name.isEmpty ? nil : name
    case .note(let target): target
    case .pie: note[block.body]
    case .math, .graph, .embed, .frontMatter: nil
    }
  }

  /// All of a note, for searching and counting.
  public static func all(_ content: String) -> String {
    let note = MarkdownText(content)
    var parts: [String] = []
    var at = 0
    while at < note.lines.count {
      let line = note.lines[at]
      if case .block(let index) = line.kind {
        if let text = text(note.blocks[index], in: note) { parts.append(text) }
        at = note.blocks[index].lines.upperBound
        continue
      }
      if line.kind != .blank, line.kind != .divider { parts.append(inline(note.units, line.content)) }
      at += 1
    }
    return parts.joined(separator: "\n")
  }

  /// The first lines of a note on one line, for a row in a list.
  public static func preview(_ content: String, limit: Int = 160) -> String {
    // Enough of it, however long the note is.
    let head = content.utf8.count > 6000 ? String(content.prefix(3000)) : content
    let note = MarkdownText(head)
    var out = ""
    var at = 0
    while at < note.lines.count, out.count < limit {
      let line = note.lines[at]
      var text = ""
      switch line.kind {
      case .block(let index):
        let block = note.blocks[index]
        if case .spoiler(let title) = block.kind { text = title } else { text = self.text(block, in: note) ?? "" }
        at = block.lines.upperBound
      case .blank, .divider: at += 1
      default:
        text = inline(note.units, line.content)
        at += 1
      }
      text = text.split(whereSeparator: \.isWhitespace).joined(separator: " ")
      if !text.isEmpty { out += (out.isEmpty ? "" : " ") + text }
    }
    return out.count > limit ? String(out.prefix(limit - 1)).trimmed() + "…" : out
  }

  /// A title for a note that wasn't given one: its first line of text.
  public static func title(for content: String) -> String? {
    let note = MarkdownText(String(content.prefix(2000)))
    for line in note.lines {
      if case .block = line.kind { continue }
      let text = inline(note.units, line.content)
      if !text.isEmpty { return String(text.prefix(60)).trimmed() }
    }
    return nil
  }

  public struct Count: Equatable, Sendable {
    public var words = 0
    public var characters = 0
  }

  public static func count(_ content: String) -> Count {
    let text = all(content)
    var count = Count()
    var isInWord = false
    for character in text {
      if !character.isWhitespace { count.characters += 1 }
      let isWordPart = character.isLetter || character.isNumber
      if isWordPart, !isInWord { count.words += 1 }
      isInWord = isWordPart || (isInWord && "'’_-".contains(character))
    }
    return count
  }
}
