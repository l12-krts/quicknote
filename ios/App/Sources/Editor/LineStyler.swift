import QuicknoteKit
import SwiftUI
import UIKit

extension NSAttributedString.Key {
  /// A color drawn behind the text in a rounded shape: code, highlights.
  static let chip = NSAttributedString.Key("quicknote.chip")
  /// A formula drawn in place of its source.
  static let formula = NSAttributedString.Key("quicknote.formula")
}

/// Turns a line of a note into text attributes: the whole look of the editor's
/// text. Marks that aren't shown keep their place in the text but take no room.
final class LineStyler {
  var look: Look { didSet { if look != oldValue { reset() } } }
  var display: Preferences.MarkdownDisplay

  private(set) var size: CGFloat = 17
  private(set) var body = UIFont.systemFont(ofSize: 17)
  /// The room for a list item's mark.
  private(set) var gutter: CGFloat = 34
  private var fonts: [FontKey: UIFont] = [:]
  private var paragraphs: [ParagraphKey: NSParagraphStyle] = [:]
  private static let hiddenSize: CGFloat = 0.01

  private struct FontKey: Hashable {
    var size: CGFloat
    var style: InlineStyle
    var weight: CGFloat
  }

  private struct ParagraphKey: Hashable {
    var first: CGFloat = 0
    var rest: CGFloat = 0
    var tail: CGFloat = 0
    var height: CGFloat
    var maximum: CGFloat = 0
    var spacing: CGFloat = 0
    var before: CGFloat = 0
    var after: CGFloat = 0
  }

  /// Marks around text, and where the caret has to be for them to show.
  struct Mark: Equatable {
    var range: Range<Int>
    var near: Range<Int>
  }

  init(look: Look, display: Preferences.MarkdownDisplay) {
    self.look = look
    self.display = display
    reset()
  }

  private func reset() {
    size = look.textSize
    fonts = [:]
    paragraphs = [:]
    body = look.noteFont(size)
    gutter = (size * 2).rounded()
  }

  nonisolated static func headingScale(_ level: Int) -> CGFloat {
    switch level {
    case 1: 1.62
    case 2: 1.32
    case 3: 1.14
    default: 1
    }
  }

  // MARK: Fonts and paragraphs

  private func font(_ size: CGFloat, _ style: InlineStyle, weight: UIFont.Weight) -> UIFont {
    let key = FontKey(size: size, style: style.intersection([.bold, .italic, .code, .math]), weight: weight.rawValue)
    if let font = fonts[key] { return font }
    let isMono = style.contains(.code) || style.contains(.math)
    let font = look.noteFont(
      isMono ? size * 0.9 : size, weight: style.contains(.bold) ? (weight.rawValue > UIFont.Weight.bold.rawValue ? weight : .bold) : weight,
      isItalic: style.contains(.italic), isMono: isMono)
    fonts[key] = font
    return font
  }

  private func paragraph(_ key: ParagraphKey) -> NSParagraphStyle {
    if let style = paragraphs[key] { return style }
    let style = NSMutableParagraphStyle()
    style.firstLineHeadIndent = key.first
    style.headIndent = key.rest
    style.tailIndent = -key.tail
    style.minimumLineHeight = key.height
    style.maximumLineHeight = key.maximum
    style.lineSpacing = key.spacing
    style.paragraphSpacingBefore = key.before
    style.paragraphSpacing = key.after
    paragraphs[key] = style
    return style
  }

  /// Of text nobody typed yet.
  var plain: [NSAttributedString.Key: Any] {
    [
      .font: body, .foregroundColor: look.uiColor(.text),
      .paragraphStyle: paragraph(ParagraphKey(height: body.lineHeight, spacing: spacing(body.lineHeight))),
    ]
  }

  private func spacing(_ lineHeight: CGFloat) -> CGFloat { lineHeight * (look.lineSpacing - 1) }

  // MARK: Marks

  /// The marks on a line that come and go with the caret.
  func marks(_ index: Int, in note: MarkdownText) -> [Mark] {
    let line = note.lines[index]
    switch line.kind {
    case .block, .blank: return []
    case .divider: return [Mark(range: line.marker.upperBound..<line.range.upperBound, near: line.range)]
    default: break
    }
    var marks: [Mark] = []
    if case .heading = line.kind { marks.append(Mark(range: line.quoteMarker.upperBound..<line.marker.upperBound, near: line.range)) }
    if let callout = line.callout, callout.isTitle { marks.append(Mark(range: callout.marker, near: callout.marker)) }
    for span in note.spans(in: line) where span.kind != .tag {
      if case .address = span.kind, span.markers.isEmpty { continue }
      for marker in span.markers { marks.append(Mark(range: marker, near: span.range)) }
    }
    return marks
  }

  // MARK: Lines

  struct Run {
    var range: NSRange
    var attributes: [NSAttributedString.Key: Any]
  }

  /// `shown`: how far a mark is out, from 0 to 1. `room`: the height of a block
  /// drawn as one thing, nil for one shown as text.
  func runs(_ index: Int, in note: MarkdownText, shown: (Range<Int>) -> CGFloat, room: (Int) -> CGFloat?) -> [Run] {
    let line = note.lines[index]
    // The line break belongs to its line.
    let end = min(line.range.upperBound + 1, note.units.count)
    let whole = NSRange(location: line.range.lowerBound, length: end - line.range.lowerBound)
    if display == .source { return source(line, whole, in: note) }
    if case .block(let block) = line.kind {
      if let height = room(block) {
        let isFirst = note.blocks[block].lines.lowerBound == index
        return [Run(range: whole, attributes: collapsed(height: isFirst ? height : Self.hiddenSize))]
      }
      return code(line, index, whole, in: note)
    }

    let style = lineStyle(line)
    var runs: [Run] = []
    let count = line.range.count
    if count > 0 {
      var styles = [InlineStyle](repeating: [], count: count)
      // 0: shown; 1: never shown; 2 and up: a mark that comes and goes.
      var hides = [Int](repeating: 0, count: count)
      let from = line.range.lowerBound
      var formulas: [(at: Int, formula: Formula, isHidden: Bool)] = []
      let marks = marks(index, in: note)
      let amounts = marks.map { shown($0.range) }
      for at in line.quoteMarker { hides[at - from] = 1 }
      if line.isListItem { for at in line.marker { hides[at - from] = 1 } }
      if case .paragraph = line.kind, line.depth > 0 {
        // The indentation of text under a list item is the gutter's.
        for at in line.marker.upperBound..<line.range.upperBound {
          guard note.units[at] == 0x20 || note.units[at] == 0x09 else { break }
          hides[at - from] = 1
        }
      }
      for (number, mark) in marks.enumerated() { for at in mark.range { hides[at - from] = number + 2 } }
      for span in note.spans(in: line) {
        let style = InlineStyle(span.kind)
        for at in span.kind == .tag ? span.range : span.content { styles[at - from].formUnion(style) }
        if span.kind == .math, let first = span.markers.first, shown(first) == 0, let formula = Formula.inline(note[span.content], look: look, size: size) {
          formulas.append((span.range.lowerBound, formula, true))
          for at in span.range { hides[at - from] = 1 }
        }
      }
      var at = 0
      while at < count {
        var end = at + 1
        while end < count, styles[end] == styles[at], hides[end] == hides[at] { end += 1 }
        let amount: CGFloat = hides[at] == 0 ? 1 : hides[at] == 1 ? 0 : amounts[hides[at] - 2]
        runs.append(Run(
          range: NSRange(location: from + at, length: end - at),
          attributes: attributes(styles[at], style, isMark: hides[at] != 0, amount: amount)))
        at = end
      }
      for item in formulas {
        var attributes = attributes([], style, isMark: true, amount: 0)
        attributes[.kern] = item.formula.size.width + 1
        attributes[.formula] = item.formula
        runs.append(Run(range: NSRange(location: item.at, length: 1), attributes: attributes))
      }
      if let tallest = formulas.map(\.formula.size.height).max(), tallest > style.font.lineHeight {
        var key = style.paragraph
        key.height = tallest + 4
        let taller = paragraph(key)
        for index in runs.indices { runs[index].attributes[.paragraphStyle] = taller }
        runs.append(Run(range: whole, attributes: [.paragraphStyle: taller]))
      }
    }
    if whole.length > count {
      runs.append(Run(range: NSRange(location: line.range.upperBound, length: 1), attributes: attributes([], style, isMark: false, amount: 1)))
    }
    return runs
  }

  private struct LineStyle {
    var size: CGFloat
    var weight: UIFont.Weight
    var color: UIColor
    var font: UIFont
    var paragraph: ParagraphKey
    /// Done tasks.
    var isStruck: Bool
  }

  private func lineStyle(_ line: MarkdownText.Line) -> LineStyle {
    var size = size
    var weight = UIFont.Weight.regular
    var color = look.uiColor(.text)
    var isStruck = false
    switch line.kind {
    case .heading(let level):
      size = (size * Self.headingScale(level)).rounded()
      weight = .bold
    case .task(let isDone): if isDone { (color, isStruck) = (look.uiColor(.muted), true) }
    default: break
    }
    let isTitle = line.callout?.isTitle == true
    if isTitle { (weight, color) = (.semibold, UIColor(Callout(line.callout!.type, look: look).color)) }
    if line.quote > 0, line.callout == nil { color = look.uiColor(.textSoft) }
    let font = font(size, [], weight: weight)
    var key = ParagraphKey(height: font.lineHeight, spacing: spacing(body.lineHeight))
    if case .heading(let level) = line.kind {
      key.before = (self.size * (level == 1 ? 0.75 : level == 2 ? 0.65 : 0.5)).rounded()
      key.after = (self.size * 0.15).rounded()
    }
    var indent: CGFloat = 0
    if line.quote > 0 { indent += CGFloat(line.quote) * 16 }
    if line.callout != nil {
      indent += 2
      key.tail = 14
    }
    if isTitle {
      indent += size * 1.45
      key.before = 8
    }
    if line.isListItem {
      indent += gutter * (1 + CGFloat(line.depth) * 0.8)
      key.after = 2
    } else if line.depth > 0 {
      indent += gutter * (1 + CGFloat(line.depth - 1) * 0.8)
    }
    if line.kind == .divider { (key.before, key.after) = (4, 4) }
    (key.first, key.rest) = (indent, indent)
    return LineStyle(size: size, weight: weight, color: color, font: font, paragraph: key, isStruck: isStruck)
  }

  /// The font a line is written in.
  func font(of line: MarkdownText.Line) -> UIFont {
    if display == .source { return look.noteFont(size * 0.92, isMono: true) }
    if case .block = line.kind { return look.noteFont(size * 0.86, isMono: true) }
    return lineStyle(line).font
  }

  private func attributes(_ style: InlineStyle, _ line: LineStyle, isMark: Bool, amount: CGFloat) -> [NSAttributedString.Key: Any] {
    var out: [NSAttributedString.Key: Any] = [.paragraphStyle: paragraph(line.paragraph)]
    if isMark {
      if amount <= 0 {
        out[.font] = font(Self.hiddenSize, [], weight: .regular)
        out[.foregroundColor] = UIColor.clear
      } else {
        out[.font] = amount >= 1 ? font(line.size, [], weight: line.weight) : look.noteFont(max(Self.hiddenSize, line.size * amount), weight: line.weight)
        out[.foregroundColor] = look.uiColor(.muted).withAlphaComponent(min(1, amount))
      }
      return out
    }
    out[.font] = font(line.size, style, weight: line.weight)
    var color = line.color
    if style.contains(.link) || style.contains(.tag) { color = look.uiColor(.accent) }
    out[.foregroundColor] = color
    if style.contains(.link) {
      out[.underlineStyle] = NSUnderlineStyle.single.rawValue
      out[.underlineColor] = look.uiColor(.accent).withAlphaComponent(0.6)
    }
    if style.contains(.strike) || line.isStruck { out[.strikethroughStyle] = NSUnderlineStyle.single.rawValue }
    if style.contains(.highlight) { out[.chip] = look.uiColor(.accent).withAlphaComponent(0.26) }
    if style.contains(.code) { out[.chip] = UIColor(look.raised) }
    return out
  }

  /// Lines behind a block's view: the first makes the room for it.
  private func collapsed(height: CGFloat) -> [NSAttributedString.Key: Any] {
    [
      .font: font(Self.hiddenSize, [], weight: .regular), .foregroundColor: UIColor.clear,
      .paragraphStyle: paragraph(ParagraphKey(height: height, maximum: height)),
    ]
  }

  // MARK: Code

  static let codePadding: CGFloat = 14

  private func code(_ line: MarkdownText.Line, _ index: Int, _ whole: NSRange, in note: MarkdownText) -> [Run] {
    guard case .block(let at) = line.kind else { return [] }
    let block = note.blocks[at]
    let codeSize = size * 0.86
    let font = look.noteFont(codeSize, isMono: true)
    let isOpening = block.lines.lowerBound == index
    let isFence = isOpening || (block.isClosed && index == block.lines.upperBound - 1)
    var key = ParagraphKey(first: Self.codePadding, rest: Self.codePadding, tail: Self.codePadding, height: font.lineHeight, spacing: font.lineHeight * 0.18)
    if isOpening { key.before = 6 }
    if index == block.lines.upperBound - 1 { key.after = 6 }
    let isPlain: Bool =
      switch block.kind {
      case .frontMatter: true
      default: false
      }
    let base: [NSAttributedString.Key: Any] = [
      .font: isFence ? look.noteFont(codeSize * 0.85, isMono: true) : font,
      .foregroundColor: isFence || isPlain ? look.uiColor(.muted) : look.uiColor(.text), .paragraphStyle: paragraph(key),
    ]
    var runs = [Run(range: whole, attributes: base)]
    if case .code(let language) = block.kind, !isFence, !line.range.isEmpty {
      for token in CodeColors.tokens(note[line.range], language: language) {
        var attributes = base
        attributes[.foregroundColor] =
          switch token.kind {
          case .comment: look.uiColor(.muted)
          case .string: UIColor(look.chartColor(2))
          case .number: UIColor(look.chartColor(1))
          case .keyword: look.uiColor(.accent)
          }
        runs.append(Run(range: NSRange(location: line.range.lowerBound + token.range.location, length: token.range.length), attributes: attributes))
      }
    }
    return runs
  }

  // MARK: Source

  /// Everything as written, with the marks paler than the text.
  private func source(_ line: MarkdownText.Line, _ whole: NSRange, in note: MarkdownText) -> [Run] {
    let mono = look.noteFont(size * 0.92, isMono: true)
    let key = ParagraphKey(height: mono.lineHeight, spacing: spacing(mono.lineHeight))
    var base: [NSAttributedString.Key: Any] = [.font: mono, .foregroundColor: look.uiColor(.text), .paragraphStyle: paragraph(key)]
    if case .heading = line.kind { base[.font] = look.noteFont(size * 0.92, weight: .bold, isMono: true) }
    if case .block = line.kind { base[.foregroundColor] = look.uiColor(.textSoft) }
    var runs = [Run(range: whole, attributes: base)]
    var pale = base
    pale[.foregroundColor] = look.uiColor(.muted)
    var marks = [line.marker]
    if let callout = line.callout { marks.append(callout.marker) }
    for span in note.spans(in: line) {
      marks += span.markers
      var attributes = base
      let style = InlineStyle(span.kind)
      if style.contains(.bold) || style.contains(.italic) {
        attributes[.font] = look.noteFont(size * 0.92, weight: style.contains(.bold) ? .bold : .regular, isItalic: style.contains(.italic), isMono: true)
      }
      if style.contains(.link) || style.contains(.tag) { attributes[.foregroundColor] = look.uiColor(.accent) }
      if style.contains(.strike) { attributes[.strikethroughStyle] = NSUnderlineStyle.single.rawValue }
      runs.append(Run(range: NSRange(span.content), attributes: attributes))
    }
    runs += marks.filter { !$0.isEmpty }.map { Run(range: NSRange($0), attributes: pale) }
    return runs
  }
}

/// A callout's color and icon, by its type.
struct Callout {
  var color: ThemeColor
  var icon: String

  init(_ type: String, look: Look) {
    func shaded(_ hex: String) -> ThemeColor {
      let color = ThemeColor(hex)!
      return look.theme.isDark ? color : color.mixed(with: ThemeColor(red: 0, green: 0, blue: 0), 0.2)
    }
    switch type {
    case "tip", "success", "check", "done": (color, icon) = (shaded("#3fb950"), type == "tip" ? "lightbulb.fill" : "checkmark.circle.fill")
    case "warning", "caution", "attention", "important": (color, icon) = (shaded("#d29922"), "exclamationmark.triangle.fill")
    case "danger", "error", "bug", "failure": (color, icon) = (look.theme[.danger], type == "bug" ? "ladybug.fill" : "xmark.octagon.fill")
    case "question", "help", "faq", "example": (color, icon) = (shaded("#a371f7"), type == "example" ? "list.bullet.rectangle.fill" : "questionmark.circle.fill")
    case "quote", "cite": (color, icon) = (look.theme[.muted], "quote.opening")
    default: (color, icon) = (look.theme[.accent], "info.circle.fill")
    }
  }
}

/// Enough coloring to read code by, for any language, a line at a time.
enum CodeColors {
  enum Kind { case comment, string, number, keyword }
  struct Token {
    var kind: Kind
    var range: NSRange
  }

  private static let keywords =
    "as|async|await|break|case|catch|class|const|continue|def|default|defer|do|elif|else|enum|export|extension|extends|false|final|finally|fn|for|from|func|function|go|guard|if|impl|import|in|interface|is|lambda|let|loop|match|mod|mut|new|nil|None|not|null|or|and|override|package|private|protected|protocol|public|pub|return|select|self|static|struct|super|switch|this|throw|throws|trait|true|True|False|try|type|typeof|undefined|use|var|void|where|while|with|yield|insert|update|delete|create|table|join|group|order|by|SELECT|FROM|WHERE|INSERT|UPDATE|DELETE|CREATE|TABLE|JOIN|GROUP|ORDER|BY|AND|OR|NOT|NULL"

  private static let slashes = try! NSRegularExpression(
    pattern: #"(//.*$|/\*.*?(?:\*/|$))|("(?:[^"\\]|\\.)*"?|'(?:[^'\\]|\\.)*'?|`(?:[^`\\]|\\.)*`?)|\b(0x[0-9a-fA-F]+|\d[\d_]*(?:\.\d+)?)\b|\b("# + keywords + #")\b"#)
  private static let hashes = try! NSRegularExpression(
    pattern: #"(#.*$|--\s.*$)|("(?:[^"\\]|\\.)*"?|'(?:[^'\\]|\\.)*'?)|\b(0x[0-9a-fA-F]+|\d[\d_]*(?:\.\d+)?)\b|\b("# + keywords + #")\b"#)
  private static let usesHashes: Set<String> = ["py", "python", "rb", "ruby", "sh", "bash", "zsh", "shell", "yaml", "yml", "toml", "ini", "r", "perl", "sql", "dockerfile", "make", "makefile"]

  static func tokens(_ line: String, language: String) -> [Token] {
    if line.utf16.count > 2000 || language.isEmpty || ["text", "txt", "plain", "md", "markdown"].contains(language.lowercased()) { return [] }
    let expression = usesHashes.contains(language.lowercased()) ? hashes : slashes
    return expression.matches(in: line, range: NSRange(location: 0, length: line.utf16.count)).compactMap { match in
      let kinds: [Kind] = [.comment, .string, .number, .keyword]
      return kinds.indices.first { match.range(at: $0 + 1).location != NSNotFound }.map { Token(kind: kinds[$0], range: match.range(at: $0 + 1)) }
    }
  }
}
