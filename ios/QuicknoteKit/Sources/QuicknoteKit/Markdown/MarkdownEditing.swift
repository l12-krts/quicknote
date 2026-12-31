import Foundation

/// A change to a note's text: `text` in place of `range`, then the selection.
/// Offsets are UTF-16, the selection's in the new text.
public struct EditorChange: Equatable, Sendable {
  public var range: Range<Int>
  public var text: String
  public var selection: Range<Int>

  public init(range: Range<Int>, text: String, selection: Range<Int>) {
    self.range = range
    self.text = text
    self.selection = selection
  }

  public func applied(to content: String) -> String {
    let units = Array(content.utf16)
    return String(decoding: units[..<range.lowerBound] + Array(text.utf16) + units[range.upperBound...], as: UTF16.self)
  }
}

/// What the editor's buttons and keys do to the text. The same results as the
/// desktop's commands.
public struct MarkdownEditing {
  public let note: MarkdownText
  public let selection: Range<Int>

  public init(_ note: MarkdownText, selection: Range<Int>) {
    self.note = note
    let end = note.units.count
    self.selection = min(end, selection.lowerBound)..<min(end, max(selection.lowerBound, selection.upperBound))
  }

  private var units: [UInt16] { note.units }
  private var firstLine: Int { note.lineIndex(at: selection.lowerBound) }
  private var selectedLines: ClosedRange<Int> {
    var last = note.lineIndex(at: selection.upperBound)
    // A selection up to the start of a line doesn't mean that line.
    if last > firstLine, note.lines[last].range.lowerBound == selection.upperBound { last -= 1 }
    return firstLine...last
  }

  // MARK: Around the selection

  public enum Wrap: String, Sendable {
    case bold = "**"
    case italic = "*"
    case strikethrough = "~~"
    case highlight = "=="
    case code = "`"

    var kind: MarkdownInline.Kind {
      switch self {
      case .bold: .strong
      case .italic: .emphasis
      case .strikethrough: .strikethrough
      case .highlight: .highlight
      case .code: .code
      }
    }
  }

  /// The formatting the selection is in.
  public func isWrapped(in wrap: Wrap) -> Bool { span(of: wrap) != nil }

  private func span(of wrap: Wrap) -> MarkdownInline.Span? {
    let line = note.lines[firstLine]
    guard selection.upperBound <= line.range.upperBound else { return nil }
    return note.spans(in: line).first {
      $0.kind == wrap.kind && $0.range.lowerBound <= selection.lowerBound && $0.range.upperBound >= selection.upperBound
        // Right outside the marks is outside.
        && !(selection.isEmpty && (selection.lowerBound == $0.range.lowerBound || selection.lowerBound == $0.range.upperBound))
    }
  }

  /// Format the selection, or the word the caret is in; undone when it already
  /// is.
  public func toggle(_ wrap: Wrap) -> EditorChange {
    let mark = Array(wrap.rawValue.utf16)
    if let span = span(of: wrap) {
      func moved(_ offset: Int) -> Int { min(max(offset, span.content.lowerBound), span.content.upperBound) - (span.content.lowerBound - span.range.lowerBound) }
      return EditorChange(range: span.range, text: note[span.content], selection: moved(selection.lowerBound)..<moved(selection.upperBound))
    }
    // The empty pair a press before this one made.
    let (from, to) = (selection.lowerBound, selection.upperBound)
    if from == to, from >= mark.count, to + mark.count <= units.count, Array(units[from - mark.count..<from]) == mark, Array(units[to..<to + mark.count]) == mark {
      return EditorChange(range: from - mark.count..<to + mark.count, text: "", selection: from - mark.count..<from - mark.count)
    }
    var range = selection
    if range.isEmpty {
      range = word(at: from) ?? range
    } else {
      // Marks don't hold on to spaces.
      while !range.isEmpty, Unit.isSpace(units[range.lowerBound]) { range = range.lowerBound + 1..<range.upperBound }
      while !range.isEmpty, Unit.isSpace(units[range.upperBound - 1]) { range = range.lowerBound..<range.upperBound - 1 }
    }
    // A pair per line: formatting doesn't cross line breaks.
    let lines = note[range].lines()
    let text = lines.map { line in
      guard lines.count > 1 else { return wrap.rawValue + line + wrap.rawValue }
      let units = Array(line.utf16)
      let start = MarkdownText.listItem(units, 0..<units.count)?.end ?? 0
      let content = String(decoding: units[start...], as: UTF16.self)
      return content.trimmed().isEmpty ? line : String(decoding: units[..<start], as: UTF16.self) + wrap.rawValue + content + wrap.rawValue
    }.joined(separator: "\n")
    if lines.count > 1 { return EditorChange(range: range, text: text, selection: range.lowerBound..<range.lowerBound + text.utf16.count) }
    let start = selection.isEmpty ? from + mark.count : range.lowerBound + mark.count
    return EditorChange(range: range, text: text, selection: start..<(selection.isEmpty ? start : start + range.count))
  }

  /// The word around a caret inside it; at a word's edge there is none.
  private func word(at offset: Int) -> Range<Int>? {
    func isPart(_ at: Int) -> Bool { units.indices.contains(at) && Unit.isWord(units[at]) }
    guard isPart(offset - 1), isPart(offset) else { return nil }
    var (start, end) = (offset, offset)
    while isPart(start - 1) { start -= 1 }
    while isPart(end) { end += 1 }
    return start..<end
  }

  /// `[selection](address)`; a selected address becomes the link's target.
  public func link(to address: String? = nil) -> EditorChange {
    let text = note[selection]
    let isAddress = (text.hasPrefix("https://") || text.hasPrefix("http://")) && !text.contains(where: \.isWhitespace)
    let start = selection.lowerBound
    if isAddress, address == nil { return EditorChange(range: selection, text: "[](\(text))", selection: start + 1..<start + 1) }
    let insert = "[\(text)](\(address.map(VaultPath.markdownDestination) ?? ""))"
    let caret = text.isEmpty ? start + 1 : address == nil ? start + insert.utf16.count - 1 : start + insert.utf16.count
    return EditorChange(range: selection, text: insert, selection: caret..<caret)
  }

  public func noteLink() -> EditorChange {
    let start = selection.lowerBound + 2
    return EditorChange(range: selection, text: "[[\(note[selection])]]", selection: start..<start + selection.count)
  }

  // MARK: Lines

  public enum Prefix: Sendable { case bullet, ordered, task, quote }

  /// Rewrites what the selected lines start with. The caret stays with its text.
  private func relined(_ change: (MarkdownText.Line, _ index: Int) -> (remove: Range<Int>, insert: String)?) -> EditorChange {
    let lines = selectedLines
    let range = note.lines[lines.lowerBound].range.lowerBound..<note.lines[lines.upperBound].range.upperBound
    var out: [UInt16] = []
    var (from, to) = (selection.lowerBound, selection.upperBound)
    var index = 0
    var copied = range.lowerBound
    for line in lines {
      guard let (remove, insert) = change(note.lines[line], index) else { continue }
      index += 1
      out += units[copied..<remove.lowerBound]
      out += Array(insert.utf16)
      copied = remove.upperBound
      let grown = insert.utf16.count - remove.count
      func moved(_ offset: Int, _ original: Int) -> Int {
        if original < remove.lowerBound { return offset }
        // In what's replaced: past it.
        if original <= remove.upperBound { return offset + (remove.upperBound - original) + grown }
        return offset + grown
      }
      (from, to) = (moved(from, selection.lowerBound), moved(to, selection.upperBound))
    }
    out += units[copied..<range.upperBound]
    return EditorChange(range: range, text: String(decoding: out, as: UTF16.self), selection: from..<max(from, to))
  }

  /// Where a line's indentation ends, past any `>`.
  private func textStart(_ line: MarkdownText.Line) -> Int {
    var at = line.quoteMarker.upperBound
    while at < line.range.upperBound, Unit.isBlank(units[at]) { at += 1 }
    return at
  }

  private func isBlock(_ line: MarkdownText.Line) -> Bool {
    if case .block = line.kind { true } else { false }
  }

  /// Turn the selected lines into list items or quotes, or back when they all
  /// are. Another list's mark is replaced, not stacked on.
  public func toggle(_ prefix: Prefix) -> EditorChange {
    func has(_ line: MarkdownText.Line) -> Bool {
      switch (prefix, line.kind) {
      case (.bullet, .bullet), (.ordered, .ordered), (.task, .task): true
      case (.quote, _): line.quote > 0
      default: false
      }
    }
    let lines = selectedLines.map { note.lines[$0] }.filter { !isBlock($0) }
    let filled = lines.count > 1 ? lines.filter { $0.kind != .blank } : lines
    let isOn = !filled.isEmpty && filled.allSatisfy(has)
    var number = 0
    return relined { line, _ in
      if isBlock(line) || (line.kind == .blank && lines.count > 1) { return nil }
      if prefix == .quote {
        let start = line.range.lowerBound
        return isOn ? (line.quoteMarker, "") : line.quote > 0 ? nil : (start..<start, "> ")
      }
      let start = textStart(line)
      let end = line.isListItem ? line.marker.upperBound : start
      if isOn { return (start..<end, "") }
      if case .heading = line.kind {} else if case .divider = line.kind { return nil }
      number += 1
      return (start..<end, prefix == .bullet ? "- " : prefix == .ordered ? "\(number). " : "- [ ] ")
    }
  }

  /// The heading level of the caret's line, 0 for text.
  public var headingLevel: Int {
    if case .heading(let level) = note.lines[firstLine].kind { level } else { 0 }
  }

  /// 0: plain text. The same level again is plain text too.
  public func setHeading(_ level: Int) -> EditorChange {
    relined { line, _ in
      if isBlock(line) { return nil }
      var current = 0
      if case .heading(let found) = line.kind { current = found }
      let start = line.quoteMarker.upperBound
      let end = current > 0 || line.isListItem ? line.marker.upperBound : start
      return (start..<end, current == level || level == 0 ? "" : String(repeating: "#", count: level) + " ")
    }
  }

  /// Tick or untick the task on a line.
  public func toggleTask(line index: Int) -> EditorChange? {
    guard case .task(let isDone) = note.lines[index].kind, let box = NoteTask.box(note, line: index) else { return nil }
    return EditorChange(range: box..<box + 1, text: isDone ? " " : "x", selection: selection)
  }

  /// Nest list items deeper: under the item above, as far as its text starts.
  public func indent() -> EditorChange {
    let first = selectedLines.lowerBound
    var step = "  "
    if first > 0, case .ordered(let number) = note.lines[first - 1].kind { step = String(repeating: " ", count: number.count + 1) }
    return relined { line, _ in
      if isBlock(line) || line.kind == .blank { return nil }
      let start = line.quoteMarker.upperBound
      return (start..<start, step)
    }
  }

  public func outdent() -> EditorChange {
    relined { line, _ in
      if isBlock(line) { return nil }
      let start = line.quoteMarker.upperBound
      var end = start
      if end < line.range.upperBound, units[end] == Unit.tab {
        end += 1
      } else {
        while end < line.range.upperBound, units[end] == Unit.space, end - start < 4 { end += 1 }
        // Back to where the item it's under starts.
        if let parent = parentIndent(of: line, columns: end - start) { end = start + (end - start - parent) }
      }
      return end > start ? (start..<end, "") : nil
    }
  }

  private func parentIndent(of line: MarkdownText.Line, columns: Int) -> Int? {
    guard line.isListItem, line.depth > 0 else { return nil }
    let index = note.lineIndex(at: line.range.lowerBound)
    for above in note.lines[..<index].reversed() {
      guard above.isListItem else { continue }
      let indent = textStart(above) - above.quoteMarker.upperBound
      if above.depth < line.depth, indent < columns { return indent }
    }
    return nil
  }

  // MARK: Blocks

  /// `text` on lines of its own at the caret: on its line when that's empty,
  /// else after it. `caret`: an offset in `text`.
  public func insertBlock(_ text: String, caret: Int? = nil, selecting length: Int = 0) -> EditorChange {
    var line = note.lines[firstLine]
    if case .block(let index) = line.kind { line = note.lines[note.blocks[index].lines.upperBound - 1] }
    let isEmpty = units[line.range].allSatisfy(Unit.isSpace)
    let range = isEmpty ? line.range : line.range.upperBound..<line.range.upperBound
    // At the end of the note, a line after it to go on writing.
    let insert = (isEmpty ? "" : "\n") + text + (range.upperBound >= units.count ? "\n" : "")
    let at = range.lowerBound + (isEmpty ? 0 : 1) + (caret ?? text.utf16.count)
    return EditorChange(range: range, text: insert, selection: at..<at + length)
  }

  /// Text put in place of the selection.
  public func insert(_ text: String) -> EditorChange {
    let end = selection.lowerBound + text.utf16.count
    return EditorChange(range: selection, text: text, selection: end..<end)
  }

  // MARK: Keys

  /// Return: a list goes on, a quote or callout too; on an empty item it ends.
  /// Nil for a plain line break.
  public func newline() -> EditorChange? {
    let line = note.lines[firstLine]
    let at = selection.lowerBound
    guard !isBlock(line), at >= line.marker.upperBound, line.isListItem || line.quote > 0 else { return nil }
    let isEmpty = units[line.marker.upperBound..<line.range.upperBound].allSatisfy(Unit.isSpace)
    if isEmpty, selection.isEmpty {
      if line.isListItem, line.depth > 0 { return MarkdownEditing(note, selection: at..<at).outdent() }
      // A mark for nothing: gone. In a quote's list, the quote stays.
      let start = line.isListItem ? line.quoteMarker.upperBound : line.range.lowerBound
      return EditorChange(range: start..<line.range.upperBound, text: "", selection: start..<start)
    }
    let isAtEnd = units[at..<max(at, line.range.upperBound)].allSatisfy(Unit.isSpace)
    // A quote is one line unless it's a callout or broken in the middle.
    if !line.isListItem, line.callout == nil, isAtEnd { return nil }
    let quote = note[line.quoteMarker]
    var prefix = line.quote > 0 && !quote.hasSuffix(" ") ? quote + " " : quote
    if line.isListItem {
      prefix += note[line.quoteMarker.upperBound..<textStart(line)]
      switch line.kind {
      case .task: prefix += number(after: line).map { $0 + " [ ] " } ?? "\(mark(of: line)) [ ] "
      case .ordered: prefix += (number(after: line) ?? "1.") + " "
      default: prefix += "\(mark(of: line)) "
      }
    }
    let end = at + 1 + prefix.utf16.count
    return EditorChange(range: selection, text: "\n" + prefix, selection: end..<end)
  }

  private func mark(of line: MarkdownText.Line) -> String { note[textStart(line)..<textStart(line) + 1] }

  private func number(after line: MarkdownText.Line) -> String? {
    var digits = textStart(line)
    let start = digits
    while digits < line.range.upperBound, Unit.isDigit(units[digits]) { digits += 1 }
    guard digits > start, let number = Int(note[start..<digits]) else { return nil }
    return "\(number + 1)" + note[digits..<digits + 1]
  }

  /// Backspace right after a line's mark takes the whole mark, not a piece of
  /// it. Nil for a plain delete.
  public func backspace() -> EditorChange? {
    let line = note.lines[firstLine]
    let at = selection.lowerBound
    guard selection.isEmpty, !isBlock(line) else { return nil }
    var start: Int
    if let callout = line.callout, callout.isTitle, at == callout.marker.upperBound {
      start = callout.marker.lowerBound
    } else if !line.marker.isEmpty, at == line.marker.upperBound {
      if line.isListItem {
        start = textStart(line)
        // Nested: one step out first.
        if line.depth > 0, start > line.quoteMarker.upperBound { return outdent() }
      } else if case .heading = line.kind {
        start = line.quoteMarker.upperBound
      } else {
        start = line.range.lowerBound
      }
    } else {
      return nil
    }
    start = min(start, at)
    return start < at ? EditorChange(range: start..<at, text: "", selection: start..<start) : nil
  }

  // MARK: Suggestions

  public enum Trigger: Equatable, Sendable {
    /// `[[` and what's typed after it.
    case noteLink(query: String, range: Range<Int>)
    /// The block menu's character and what's typed after it.
    case block(query: String, range: Range<Int>)
  }

  /// What the caret is in the middle of typing.
  public func trigger(blockTrigger: String) -> Trigger? {
    let line = note.lines[firstLine]
    guard selection.isEmpty, !isBlock(line) else { return nil }
    let at = selection.lowerBound
    let before = Array(units[line.range.lowerBound..<at])
    if note.spans(in: line).contains(where: { $0.kind == .code && $0.range.lowerBound < at && $0.range.upperBound > at }) { return nil }

    if let open = before.indices.dropLast().last(where: { before[$0] == Unit.openBracket && before[$0 + 1] == Unit.openBracket }) {
      let query = before[(open + 2)...]
      if !query.contains(where: { $0 == Unit.closeBracket || $0 == Unit.pipe }) {
        var end = at
        // The brackets that were closed with it.
        if at + 1 < units.count, units[at] == Unit.closeBracket, units[at + 1] == Unit.closeBracket { end += 2 }
        return .noteLink(query: String(decoding: query, as: UTF16.self), range: line.range.lowerBound + open..<end)
      }
    }
    if let mark = blockTrigger.utf16.first, let open = before.lastIndex(of: mark) {
      let isAtStart = open == 0 || Unit.isSpace(before[open - 1])
      let query = before[(open + 1)...]
      if isAtStart, query.count < 20, query.allSatisfy({ Unit.isWord($0) }) {
        return .block(query: String(decoding: query, as: UTF16.self), range: line.range.lowerBound + open..<at)
      }
    }
    return nil
  }
}
