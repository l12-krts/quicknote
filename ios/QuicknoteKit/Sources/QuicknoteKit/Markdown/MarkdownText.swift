import Foundation

/// A note's Markdown, line by line, as people type it in a notes app: a quote is
/// only its `>` lines, a table ends at the first line without a pipe, `---` is
/// always a divider (never a heading's underline) and any number starts a list.
/// The same reading as the desktop editor. Offsets are UTF-16, as in the text
/// views.
public struct MarkdownText: Sendable {
  public struct Line: Equatable, Sendable {
    public enum Kind: Equatable, Sendable {
      case blank, paragraph, divider
      case heading(Int)
      case bullet
      /// The number as written, with its `.` or `)`.
      case ordered(String)
      case task(isDone: Bool)
      /// A line of the block at this index.
      case block(Int)
    }

    public struct Callout: Equatable, Sendable {
      /// `note`, `warning`, …
      public var type: String
      public var isTitle: Bool
      /// `[!note] ` on the title line.
      public var marker: Range<Int>
    }

    /// Without the line break.
    public var range: Range<Int>
    public var kind: Kind
    /// What stands in front of the text: indentation, `> `, `- [ ] `, `## `.
    public var marker: Range<Int>
    /// How deep the list item is nested.
    public var depth = 0
    /// How many `>` the line starts with, and where they are.
    public var quote = 0
    public var quoteMarker: Range<Int>
    public var callout: Callout?

    public var content: Range<Int> { (callout?.isTitle == true ? callout!.marker.upperBound : marker.upperBound)..<range.upperBound }

    public var isListItem: Bool {
      switch kind {
      case .bullet, .ordered, .task: true
      default: false
      }
    }
  }

  /// Lines that belong together and are drawn as one thing.
  public struct Block: Equatable, Sendable {
    public enum Kind: Equatable, Sendable {
      case code(language: String)
      case table, math, frontMatter
      case pie, graph, embed
      case spoiler(title: String)
      /// An image or a file alone on its line.
      case file(destination: String, name: String, width: Int?)
      /// `![[Note]]` alone on its line.
      case note(target: String)
    }

    public var kind: Kind
    public var lines: Range<Int>
    public var range: Range<Int>
    /// What's between the fences (or the whole block, when it has none).
    public var body: Range<Int>
    /// Still being typed when false: its closing fence is missing.
    public var isClosed = true
  }

  public private(set) var units: [UInt16]
  public private(set) var lines: [Line] = []
  public private(set) var blocks: [Block] = []

  public init(_ text: String) { self.init(units: Array(text.utf16)) }

  public init(units: [UInt16]) {
    self.units = units
    scan()
  }

  public subscript(range: Range<Int>) -> String { String(decoding: units[range], as: UTF16.self) }

  /// The line holding an offset; one at a line's end belongs to that line.
  public func lineIndex(at offset: Int) -> Int {
    var low = 0
    var high = lines.count - 1
    while low < high {
      let middle = (low + high + 1) / 2
      if lines[middle].range.lowerBound <= offset { low = middle } else { high = middle - 1 }
    }
    return low
  }

  // MARK: Scanning

  private var lineRanges: [Range<Int>] {
    var out: [Range<Int>] = []
    var start = 0
    for at in units.indices where units[at] == Unit.newline {
      out.append(start..<at)
      start = at + 1
    }
    out.append(start..<units.count)
    return out
  }

  private mutating func scan() {
    let ranges = lineRanges
    lines.reserveCapacity(ranges.count)
    var list: [Int] = []  // the indentation of the list items this line is in
    var callout: String?
    var at = 0

    while at < ranges.count {
      if let block = block(at, ranges) {
        for index in block.lines {
          let range = ranges[index]
          lines.append(Line(range: range, kind: .block(blocks.count), marker: range.lowerBound..<range.lowerBound, quoteMarker: range.lowerBound..<range.lowerBound))
        }
        blocks.append(block)
        at = block.lines.upperBound
        if indentation(ranges[block.lines.lowerBound]).columns == 0 { list = [] }
        callout = nil
        continue
      }

      var line = Line(range: ranges[at], kind: .paragraph, marker: ranges[at].lowerBound..<ranges[at].lowerBound, quoteMarker: ranges[at].lowerBound..<ranges[at].lowerBound)
      let start = quote(&line)
      if line.quote == 0 {
        callout = nil
      } else {
        list = []
        if let title = calloutTitle(line.range, from: start) {
          callout = title.type
          line.callout = title
        } else if let callout {
          line.callout = .init(type: callout, isTitle: false, marker: start..<start)
        }
      }
      inner(&line, from: start, &list)
      lines.append(line)
      at += 1
    }
  }

  private func indentation(_ range: Range<Int>, from start: Int? = nil) -> (columns: Int, end: Int) {
    var columns = 0
    var at = start ?? range.lowerBound
    while at < range.upperBound {
      if units[at] == Unit.space { columns += 1 } else if units[at] == Unit.tab { columns += 4 - columns % 4 } else { break }
      at += 1
    }
    return (columns, at)
  }

  private func isBlank(_ range: Range<Int>) -> Bool { units[range].allSatisfy(Unit.isSpace) }

  private func trimmed(_ range: Range<Int>) -> Range<Int> {
    var range = range
    while !range.isEmpty, Unit.isSpace(units[range.lowerBound]) { range = range.lowerBound + 1..<range.upperBound }
    while !range.isEmpty, Unit.isSpace(units[range.upperBound - 1]) { range = range.lowerBound..<range.upperBound - 1 }
    return range
  }

  /// The `>`s a line starts with. Returns where its text starts.
  private func quote(_ line: inout Line) -> Int {
    var at = line.range.lowerBound
    while true {
      let (columns, end) = indentation(line.range, from: at)
      guard columns <= 3, end < line.range.upperBound, units[end] == Unit.greater else { break }
      line.quote += 1
      at = end + 1
      if at < line.range.upperBound, units[at] == Unit.space { at += 1 }
    }
    line.quoteMarker = line.range.lowerBound..<at
    line.marker = line.quoteMarker
    return at
  }

  private func calloutTitle(_ range: Range<Int>, from start: Int) -> Line.Callout? {
    guard start + 3 < range.upperBound, units[start] == Unit.openBracket, units[start + 1] == Unit.exclamation else { return nil }
    var end = start + 2
    while end < range.upperBound, Unit.isWord(units[end]) { end += 1 }
    guard end > start + 2, end < range.upperBound, units[end] == Unit.closeBracket else { return nil }
    let type = self[start + 2..<end].lowercased()
    end += 1
    if end < range.upperBound, units[end] == Unit.plus || units[end] == Unit.minus { end += 1 }
    if end < range.upperBound, units[end] == Unit.space { end += 1 }
    return .init(type: type, isTitle: true, marker: start..<end)
  }

  /// What the line is, past its quote marks.
  private func inner(_ line: inout Line, from start: Int, _ list: inout [Int]) {
    let range = start..<line.range.upperBound
    if isBlank(range) {
      line.kind = .blank
      return
    }
    let (columns, at) = indentation(range)
    if isDivider(at..<range.upperBound) {
      line.kind = .divider
      list = []
      return
    }
    if let item = Self.listItem(units, at..<range.upperBound) {
      while let last = list.last, columns < last + 2 { list.removeLast() }
      line.depth = list.count
      list.append(columns)
      line.kind = item.kind
      line.marker = line.range.lowerBound..<item.end
      return
    }
    if columns == 0 { list = [] }
    if columns <= 3 {
      var hashes = at
      while hashes < range.upperBound, units[hashes] == Unit.hash { hashes += 1 }
      let level = hashes - at
      if (1...6).contains(level), hashes < range.upperBound, Unit.isBlank(units[hashes]) {
        line.kind = .heading(level)
        line.marker = line.range.lowerBound..<indentation(range, from: hashes).end
        list = []
        return
      }
    }
    line.depth = list.isEmpty || columns == 0 ? 0 : list.count
  }

  static func listItem(_ units: [UInt16], _ range: Range<Int>) -> (kind: Line.Kind, end: Int)? {
    var at = range.lowerBound
    guard at < range.upperBound else { return nil }
    var number: String?
    if units[at] == Unit.minus || units[at] == Unit.star || units[at] == Unit.plus {
      at += 1
    } else {
      while at < range.upperBound, Unit.isDigit(units[at]) { at += 1 }
      guard (1...9).contains(at - range.lowerBound), at < range.upperBound, units[at] == Unit.dot || units[at] == Unit.closeParen else { return nil }
      at += 1
      number = String(decoding: units[range.lowerBound..<at], as: UTF16.self)
    }
    guard at < range.upperBound, Unit.isBlank(units[at]) else { return nil }
    let afterMark = at + 1
    while at < range.upperBound, Unit.isBlank(units[at]) { at += 1 }
    if at + 2 < range.upperBound, units[at] == Unit.openBracket, units[at + 2] == Unit.closeBracket {
      let mark = units[at + 1]
      let isDone = mark == 0x78 || mark == 0x58
      let end = at + 3
      if isDone || mark == Unit.space, end == range.upperBound || Unit.isBlank(units[end]) {
        return (.task(isDone: isDone), min(end + 1, range.upperBound))
      }
    }
    return (number.map { .ordered($0) } ?? .bullet, afterMark)
  }

  private func isDivider(_ range: Range<Int>) -> Bool {
    guard let mark = units[range].first, mark == Unit.minus || mark == Unit.star || mark == Unit.underscore else { return false }
    var count = 0
    for unit in units[range] {
      if unit == mark { count += 1 } else if !Unit.isSpace(unit) { return false }
    }
    return count >= 3
  }

  // MARK: Blocks

  private func block(_ index: Int, _ ranges: [Range<Int>]) -> Block? {
    let range = ranges[index]
    guard let first = units[range].first(where: { !Unit.isSpace($0) }) else { return nil }
    if index == 0, first == Unit.minus, let block = frontMatter(ranges) { return block }
    switch first {
    case Unit.backtick, Unit.tilde: return fenced(index, ranges)
    case Unit.dollar: return math(index, ranges)
    case Unit.exclamation: return file(index, range)
    default: return units[range].contains(Unit.pipe) ? table(index, ranges) : nil
    }
  }

  private func block(_ kind: Block.Kind, _ lines: Range<Int>, _ ranges: [Range<Int>], body: Range<Int>? = nil, isClosed: Bool = true) -> Block {
    let range = ranges[lines.lowerBound].lowerBound..<ranges[lines.upperBound - 1].upperBound
    return Block(kind: kind, lines: lines, range: range, body: body ?? range, isClosed: isClosed)
  }

  private func frontMatter(_ ranges: [Range<Int>]) -> Block? {
    func isMark(_ range: Range<Int>) -> Bool { units[range].elementsEqual([Unit.minus, Unit.minus, Unit.minus]) }
    guard isMark(ranges[0]), let end = ranges.indices.dropFirst().first(where: { isMark(ranges[$0]) }) else { return nil }
    return block(.frontMatter, 0..<end + 1, ranges)
  }

  /// A fence's mark and length, and what follows it.
  private func fence(_ range: Range<Int>) -> (mark: UInt16, count: Int, info: Range<Int>)? {
    let (columns, at) = indentation(range)
    guard columns <= 3, at < range.upperBound, units[at] == Unit.backtick || units[at] == Unit.tilde else { return nil }
    var end = at
    while end < range.upperBound, units[end] == units[at] { end += 1 }
    guard end - at >= 3 else { return nil }
    let info = trimmed(end..<range.upperBound)
    if units[at] == Unit.backtick, units[info].contains(Unit.backtick) { return nil }
    return (units[at], end - at, info)
  }

  private func fenced(_ index: Int, _ ranges: [Range<Int>]) -> Block? {
    guard let opening = fence(ranges[index]) else { return nil }
    let end = ranges.indices[(index + 1)...].first { line in
      guard let closing = fence(ranges[line]) else { return false }
      return closing.mark == opening.mark && closing.count >= opening.count && closing.info.isEmpty
    }
    let last = end ?? ranges.count - 1
    let info = self[opening.info]
    let name = info.prefix { !$0.isWhitespace }
    let kind: Block.Kind =
      switch name.lowercased() {
      case "qn-pie": .pie
      case "qn-graph": .graph
      case "qn-embed": .embed
      case "math": .math
      case "qn-spoiler": .spoiler(title: info.dropFirst(name.count).trimmingCharacters(in: .whitespaces))
      default: .code(language: String(name))
      }
    let from = min(ranges[index].upperBound + 1, units.count)
    let to = end.map { max(from, ranges[$0].lowerBound - 1) } ?? units.count
    return block(kind, index..<last + 1, ranges, body: from..<to, isClosed: end != nil)
  }

  private func math(_ index: Int, _ ranges: [Range<Int>]) -> Block? {
    let text = trimmed(ranges[index])
    func isDollars(_ at: Int) -> Bool { at >= text.lowerBound && units[at] == Unit.dollar && units[at + 1] == Unit.dollar }
    guard text.count >= 2, isDollars(text.lowerBound) else { return nil }
    if text.count > 4, isDollars(text.upperBound - 2) {
      return block(.math, index..<index + 1, ranges, body: text.lowerBound + 2..<text.upperBound - 2)
    }
    guard text.count == 2 else { return nil }
    for line in index + 1..<max(index + 1, ranges.count) {
      let closing = trimmed(ranges[line])
      guard closing.count >= 2, units[closing.upperBound - 1] == Unit.dollar, units[closing.upperBound - 2] == Unit.dollar else { continue }
      let from = ranges[index].upperBound + 1
      let to = closing.count == 2 ? ranges[line].lowerBound - 1 : closing.upperBound - 2
      return block(.math, index..<line + 1, ranges, body: from..<max(from, to))
    }
    return nil
  }

  private func table(_ index: Int, _ ranges: [Range<Int>]) -> Block? {
    guard index + 1 < ranges.count, indentation(ranges[index]).columns <= 3, units[ranges[index]].first(where: { !Unit.isBlank($0) }) != Unit.greater,
      isTableDelimiter(ranges[index + 1]), hasPipe(ranges[index])
    else { return nil }
    let columns = MarkdownTable.cells(self[ranges[index]]).count
    guard MarkdownTable.cells(self[ranges[index + 1]]).count == columns else { return nil }
    var end = index + 2
    while end < ranges.count, hasPipe(ranges[end]) { end += 1 }
    return block(.table, index..<end, ranges)
  }

  /// A cheap look first: most lines aren't one.
  private func isTableDelimiter(_ range: Range<Int>) -> Bool {
    var hasDash = false
    for unit in units[range] {
      if unit == Unit.minus { hasDash = true } else if unit != Unit.pipe, unit != Unit.colon, !Unit.isSpace(unit) { return false }
    }
    return hasDash && units[range].contains { $0 == Unit.pipe } && MarkdownTable.isDelimiter(self[range])
  }

  private func hasPipe(_ range: Range<Int>) -> Bool {
    range.contains { units[$0] == Unit.pipe && ($0 == range.lowerBound || units[$0 - 1] != Unit.backslash) }
  }

  private func file(_ index: Int, _ range: Range<Int>) -> Block? {
    let text = trimmed(range)
    guard let span = MarkdownInline.image(units, at: text.lowerBound, in: text), span.range == text else { return nil }
    let lines = index..<index + 1
    switch span.kind {
    case .image(let destination) where !destination.isEmpty:
      var name = self[span.content]
      var width: Int?
      if let bar = name.lastIndex(of: "|"), let size = Int(name[name.index(after: bar)...]) {
        width = size
        name = String(name[..<bar])
      }
      return Block(kind: .file(destination: destination, name: name, width: width), lines: lines, range: range, body: text)
    case .wikiEmbed(let target):
      let isFile = target.contains(".") && !VaultPath.isNote(target) && !VaultPath.splitExtension(VaultPath.name(target)).ext.contains(" ")
      return Block(kind: isFile ? .file(destination: target, name: "", width: nil) : .note(target: target), lines: lines, range: range, body: text)
    default: return nil
    }
  }

  // MARK: What's in it

  /// The formatting in a line's text.
  public func spans(in line: Line) -> [MarkdownInline.Span] {
    switch line.kind {
    case .block, .blank, .divider: []
    default: MarkdownInline.spans(units, in: line.content)
    }
  }

  public struct Heading: Equatable, Sendable, Identifiable {
    public var level: Int
    public var title: String
    public var offset: Int
    public var id: Int { offset }
  }

  public var headings: [Heading] {
    lines.compactMap { line in
      guard case .heading(let level) = line.kind else { return nil }
      return Heading(level: level, title: PlainText.inline(units, line.content), offset: line.range.lowerBound)
    }
  }
}

/// UTF-16 code units by name.
enum Unit {
  static let tab: UInt16 = 0x09
  static let newline: UInt16 = 0x0A
  static let space: UInt16 = 0x20
  static let exclamation: UInt16 = 0x21
  static let hash: UInt16 = 0x23
  static let dollar: UInt16 = 0x24
  static let openParen: UInt16 = 0x28
  static let closeParen: UInt16 = 0x29
  static let star: UInt16 = 0x2A
  static let plus: UInt16 = 0x2B
  static let minus: UInt16 = 0x2D
  static let dot: UInt16 = 0x2E
  static let slash: UInt16 = 0x2F
  static let colon: UInt16 = 0x3A
  static let less: UInt16 = 0x3C
  static let equals: UInt16 = 0x3D
  static let greater: UInt16 = 0x3E
  static let openBracket: UInt16 = 0x5B
  static let backslash: UInt16 = 0x5C
  static let closeBracket: UInt16 = 0x5D
  static let underscore: UInt16 = 0x5F
  static let backtick: UInt16 = 0x60
  static let pipe: UInt16 = 0x7C
  static let tilde: UInt16 = 0x7E

  static func isBlank(_ unit: UInt16) -> Bool { unit == space || unit == tab }
  static func isDigit(_ unit: UInt16) -> Bool { unit >= 0x30 && unit <= 0x39 }

  static func isSpace(_ unit: UInt16) -> Bool {
    if unit < 0x80 { return unit == space || (unit >= 0x09 && unit <= 0x0D) }
    return unit == 0xFEFF || (UnicodeScalar(unit)?.properties.isWhitespace ?? false)
  }

  /// A letter, a digit or `_`. Half of a surrogate pair isn't one.
  static func isWord(_ unit: UInt16) -> Bool {
    if unit < 0x80 { return isDigit(unit) || (unit & 0xDF >= 0x41 && unit & 0xDF <= 0x5A) || unit == underscore }
    guard let scalar = UnicodeScalar(unit) else { return false }
    return scalar.properties.isAlphabetic || scalar.properties.numericType != nil
  }

  static func isPunctuation(_ unit: UInt16) -> Bool {
    if unit < 0x80 { return unit > 0x20 && unit < 0x7F && (!isWord(unit) || unit == underscore) }
    switch UnicodeScalar(unit)?.properties.generalCategory {
    case .connectorPunctuation, .dashPunctuation, .openPunctuation, .closePunctuation, .initialPunctuation, .finalPunctuation, .otherPunctuation,
      .mathSymbol, .currencySymbol, .modifierSymbol, .otherSymbol:
      return true
    default: return false
    }
  }
}
