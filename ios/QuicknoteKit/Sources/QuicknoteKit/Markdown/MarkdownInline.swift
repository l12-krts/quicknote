import Foundation

/// Formatting inside a line of text.
public enum MarkdownInline {
  public enum Kind: Hashable, Sendable {
    case strong, emphasis, strikethrough, highlight, code, math, tag
    /// A `\` in front of a character that would mean something.
    case escape
    case link(String)
    case image(String)
    /// An address written out, or in `<…>`.
    case address(String)
    case wikiLink(String)
    case wikiEmbed(String)
  }

  public struct Span: Hashable, Sendable {
    public var kind: Kind
    public var range: Range<Int>
    /// What's shown when the marks aren't.
    public var content: Range<Int>

    /// The marks around the content.
    public var markers: [Range<Int>] {
      [range.lowerBound..<content.lowerBound, content.upperBound..<range.upperBound].filter { !$0.isEmpty }
    }
  }

  /// In the order they start.
  public static func spans(_ units: [UInt16], in range: Range<Int>) -> [Span] {
    var scanner = Scanner(units: units, range: range)
    scanner.run()
    return scanner.spans.sorted { ($0.range.lowerBound, $1.range.upperBound) < ($1.range.lowerBound, $0.range.upperBound) }
  }

  /// `![name](destination)` or `![[target]]` at an offset.
  static func image(_ units: [UInt16], at start: Int, in range: Range<Int>) -> Span? {
    let scanner = Scanner(units: units, range: range)
    return scanner.wikiLink(at: start) ?? scanner.link(at: start)
  }

  private struct Delimiter {
    var mark: UInt16
    var range: Range<Int>
    var canOpen: Bool
    var canClose: Bool
    let length: Int
  }

  fileprivate struct Scanner {
    let units: [UInt16]
    let range: Range<Int>
    var spans: [Span] = []
    private var delimiters: [Delimiter] = []

    init(units: [UInt16], range: Range<Int>) {
      self.units = units
      self.range = range
    }

    private func unit(_ at: Int) -> UInt16? { range.contains(at) ? units[at] : nil }
    private func text(_ range: Range<Int>) -> String { String(decoding: units[range], as: UTF16.self) }
    private func find(_ unit: UInt16, from start: Int) -> Int? {
      var at = start
      while at < range.upperBound {
        if units[at] == unit { return at }
        at += 1
      }
      return nil
    }

    mutating func run() {
      // Past the end of a link's text: where the link itself ends.
      var jumps: [Int: Int] = [:]
      var at = range.lowerBound
      while at < range.upperBound {
        if let end = jumps[at] {
          at = end
          continue
        }
        let unit = units[at]
        // Letters and spaces, most of any text, start nothing (but an address).
        if unit > 0x7F || Unit.isSpace(unit) || Unit.isDigit(unit) {
          at += 1
          continue
        }
        if Unit.isWord(unit), unit != Unit.underscore {
          if let span = address(at: at) {
            spans.append(span)
            at = span.range.upperBound
          } else {
            while at < range.upperBound, Unit.isWord(units[at]), units[at] != Unit.underscore { at += 1 }
          }
          continue
        }
        switch unit {
        case Unit.backslash:
          if let next = self.unit(at + 1), next < 0x80, Unit.isPunctuation(next) {
            spans.append(Span(kind: .escape, range: at..<at + 2, content: at + 1..<at + 2))
            at += 2
          } else {
            at += 1
          }
        case Unit.backtick:
          let (span, end) = code(at: at)
          if let span { spans.append(span) }
          at = end
        case Unit.exclamation, Unit.openBracket:
          if let span = wikiLink(at: at) {
            spans.append(span)
            at = span.range.upperBound
          } else if let span = link(at: at) {
            spans.append(span)
            // The text goes on to be read for formatting; an image's doesn't.
            if case .image = span.kind {
              at = span.range.upperBound
            } else {
              jumps[span.content.upperBound] = span.range.upperBound
              at = span.content.lowerBound
            }
          } else {
            at += 1
          }
        case Unit.less, Unit.dollar, Unit.equals, Unit.hash:
          let found: Span? =
            switch unit {
            case Unit.less: bracketedAddress(at: at)
            case Unit.dollar: math(at: at)
            case Unit.equals: highlight(at: at)
            default: tag(at: at)
            }
          if let found {
            spans.append(found)
            at = found.kind == .highlight ? at + 2 : found.range.upperBound
          } else {
            at += 1
            while unit == Unit.equals, self.unit(at) == unit { at += 1 }
          }
        case Unit.star, Unit.underscore, Unit.tilde: at = delimiter(at: at)
        default: at += 1
        }
      }
      pairDelimiters()
    }

    // MARK: Things with an end of their own

    /// A run of backticks up to the next as long. When there is none, two
    /// halves of the run close each other.
    private func code(at start: Int) -> (Span?, end: Int) {
      var open = start
      while unit(open) == Unit.backtick { open += 1 }
      let count = open - start
      var close = open
      while let c = unit(close), c != Unit.backtick { close += 1 }
      var end = close
      while unit(end) == Unit.backtick, end - close < count { end += 1 }
      if end - close == count {
        return (Span(kind: .code, range: start..<end, content: open..<close), end)
      }
      return (nil, open)
    }

    func wikiLink(at start: Int) -> Span? {
      let isEmbed = unit(start) == Unit.exclamation
      let open = isEmbed ? start + 1 : start
      guard unit(open) == Unit.openBracket, unit(open + 1) == Unit.openBracket else { return nil }
      var end = open + 2
      var bar: Int?
      while let c = unit(end), c != Unit.closeBracket {
        if c == Unit.openBracket { return nil }
        if c == Unit.pipe, bar == nil { bar = end }
        end += 1
      }
      guard end > open + 2, unit(end) == Unit.closeBracket, unit(end + 1) == Unit.closeBracket else { return nil }
      let target = text(open + 2..<(bar ?? end)).trimmed()
      let shown = bar.map { $0 + 1 } ?? open + 2
      return Span(kind: isEmbed ? .wikiEmbed(target) : .wikiLink(target), range: start..<end + 2, content: shown..<end)
    }

    /// `[text](destination "title")`, the image form too.
    func link(at start: Int) -> Span? {
      let isImage = unit(start) == Unit.exclamation
      let open = isImage ? start + 1 : start
      guard unit(open) == Unit.openBracket else { return nil }
      var depth = 0
      var close = open
      while let c = unit(close) {
        if c == Unit.backslash {
          close += 2
          continue
        }
        if c == Unit.openBracket { depth += 1 }
        if c == Unit.closeBracket {
          depth -= 1
          if depth == 0 { break }
        }
        close += 1
      }
      guard unit(close) == Unit.closeBracket, unit(close + 1) == Unit.openParen else { return nil }

      var at = close + 2
      while let c = unit(at), Unit.isSpace(c) { at += 1 }
      let from = at
      if unit(at) == Unit.less {
        guard let end = find(Unit.greater, from: at) else { return nil }
        at = end + 1
      } else {
        var parens = 0
        while let c = unit(at), !Unit.isSpace(c) {
          if c == Unit.backslash {
            at += 2
            continue
          }
          if c == Unit.openParen { parens += 1 }
          if c == Unit.closeParen {
            if parens == 0 { break }
            parens -= 1
          }
          at += 1
        }
      }
      at = min(at, range.upperBound)
      let destination = VaultPath.destinationValue(text(from..<at))
      while let c = unit(at), Unit.isSpace(c) { at += 1 }
      if let quote = unit(at), quote == 0x22 || quote == 0x27 {
        guard let end = find(quote, from: at + 1) else { return nil }
        at = end + 1
        while let c = unit(at), Unit.isSpace(c) { at += 1 }
      }
      guard unit(at) == Unit.closeParen else { return nil }
      return Span(kind: isImage ? .image(destination) : .link(destination), range: start..<at + 1, content: open + 1..<close)
    }

    private func bracketedAddress(at start: Int) -> Span? {
      guard let end = find(Unit.greater, from: start + 1) else { return nil }
      let inside = text(start + 1..<end)
      guard !inside.contains(where: \.isWhitespace) else { return nil }
      let isWeb = inside.lowercased().hasPrefix("http://") || inside.lowercased().hasPrefix("https://")
      let isMail = inside.contains("@") && !inside.contains(":")
      guard isWeb || isMail else { return nil }
      return Span(kind: .address(isMail ? "mailto:" + inside : inside), range: start..<end + 1, content: start + 1..<end)
    }

    /// `https://…` or `www.…` at the start of a word.
    private func address(at start: Int) -> Span? {
      let first = units[start] | 0x20
      guard first == 0x68 || first == 0x77 else { return nil }
      let prefix = text(start..<min(range.upperBound, start + 8)).lowercased()
      guard let scheme = ["https://", "http://", "www."].first(where: prefix.hasPrefix) else { return nil }
      var end = start
      while let c = unit(end), !Unit.isSpace(c), c != Unit.less, c != Unit.pipe { end += 1 }
      // Punctuation at the end belongs to the sentence, and so does a `)` with no `(`.
      while end > start, let last = unit(end - 1) {
        if last == Unit.closeParen {
          let inside = units[start..<end]
          if inside.count(where: { $0 == Unit.openParen }) >= inside.count(where: { $0 == Unit.closeParen }) { break }
        } else if !"?!.,:;*_~'\"]".utf16.contains(last) {
          break
        }
        end -= 1
      }
      guard end - start > scheme.utf16.count else { return nil }
      let shown = text(start..<end)
      return Span(kind: .address(scheme == "www." ? "https://" + shown : shown), range: start..<end, content: start..<end)
    }

    private func math(at start: Int) -> Span? {
      if start > range.lowerBound {
        let before = units[start - 1]
        if before == Unit.dollar || Unit.isWord(before) { return nil }
      }
      guard let next = unit(start + 1), next != Unit.dollar, !Unit.isSpace(next) else { return nil }
      var at = start + 1
      while let c = unit(at) {
        if c == Unit.backslash {
          at += 2
          continue
        }
        if c == Unit.dollar {
          let after = unit(at + 1)
          if Unit.isSpace(units[at - 1]) || after == Unit.dollar || after.map(Unit.isWord) == true { return nil }
          return Span(kind: .math, range: start..<at + 1, content: start + 1..<at)
        }
        at += 1
      }
      return nil
    }

    private func highlight(at start: Int) -> Span? {
      guard unit(start + 1) == Unit.equals, start == range.lowerBound || units[start - 1] != Unit.equals,
        let next = unit(start + 2), next != Unit.equals, !Unit.isSpace(next), let end = find(Unit.equals, from: start + 2),
        unit(end + 1) == Unit.equals, unit(end + 2) != Unit.equals, !Unit.isSpace(units[end - 1])
      else { return nil }
      return Span(kind: .highlight, range: start..<end + 2, content: start + 2..<end)
    }

    private func tag(at start: Int) -> Span? {
      if start > range.lowerBound {
        let before = units[start - 1]
        guard Unit.isSpace(before) || before == Unit.openParen else { return nil }
      }
      var end = start + 1
      var hasName = false
      while let c = unit(end), Unit.isWord(c) || c == Unit.minus || c == Unit.slash {
        if !Unit.isDigit(c) { hasName = true }
        end += 1
      }
      guard hasName else { return nil }
      return Span(kind: .tag, range: start..<end, content: start..<end)
    }

    // MARK: Emphasis, as CommonMark pairs it

    private mutating func delimiter(at start: Int) -> Int {
      let mark = units[start]
      var end = start
      while unit(end) == mark { end += 1 }
      let before = start > range.lowerBound ? units[start - 1] : Unit.space
      let after = unit(end) ?? Unit.space
      let leftFlanking = !Unit.isSpace(after) && (!Unit.isPunctuation(after) || Unit.isSpace(before) || Unit.isPunctuation(before))
      let rightFlanking = !Unit.isSpace(before) && (!Unit.isPunctuation(before) || Unit.isSpace(after) || Unit.isPunctuation(after))
      let isUnderscore = mark == Unit.underscore
      if mark == Unit.tilde, end - start != 2 { return end }
      delimiters.append(
        Delimiter(
          mark: mark, range: start..<end,
          canOpen: leftFlanking && (!isUnderscore || !rightFlanking || Unit.isPunctuation(before)),
          canClose: rightFlanking && (!isUnderscore || !leftFlanking || Unit.isPunctuation(after)),
          length: end - start))
      return end
    }

    private mutating func pairDelimiters() {
      var closer = 0
      while closer < delimiters.count {
        guard delimiters[closer].canClose, !delimiters[closer].range.isEmpty else {
          closer += 1
          continue
        }
        let close = delimiters[closer]
        let found = delimiters[..<closer].lastIndex { open in
          guard open.canOpen, open.mark == close.mark, !open.range.isEmpty else { return false }
          let isEitherBoth = open.canClose || close.canOpen
          return !isEitherBoth || !(open.length + close.length).isMultiple(of: 3) || (open.length.isMultiple(of: 3) && close.length.isMultiple(of: 3))
        }
        guard let opener = found else {
          closer += 1
          continue
        }
        let open = delimiters[opener].range
        let width = open.count >= 2 && close.range.count >= 2 ? 2 : 1
        let content = open.upperBound..<close.range.lowerBound
        spans.append(
          Span(
            kind: close.mark == Unit.tilde ? .strikethrough : width == 2 ? .strong : .emphasis,
            range: content.lowerBound - width..<content.upperBound + width, content: content))
        delimiters[opener].range = open.lowerBound..<open.upperBound - width
        delimiters[closer].range = close.range.lowerBound + width..<close.range.upperBound
        // What's between can't pair with anything outside.
        for index in opener + 1..<closer { delimiters[index].range = 0..<0 }
      }
    }
  }
}
