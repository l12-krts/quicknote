import QuicknoteKit
import SwiftUI
import UIKit

/// How a piece of a line looks.
nonisolated struct InlineStyle: OptionSet, Hashable, Sendable {
  let rawValue: UInt16
  static let bold = InlineStyle(rawValue: 1)
  static let italic = InlineStyle(rawValue: 2)
  static let strike = InlineStyle(rawValue: 4)
  static let highlight = InlineStyle(rawValue: 8)
  static let code = InlineStyle(rawValue: 16)
  static let math = InlineStyle(rawValue: 32)
  static let link = InlineStyle(rawValue: 64)
  static let tag = InlineStyle(rawValue: 128)

  init(rawValue: UInt16) { self.rawValue = rawValue }

  init(_ kind: MarkdownInline.Kind) {
    self =
      switch kind {
      case .strong: .bold
      case .emphasis: .italic
      case .strikethrough: .strike
      case .highlight: .highlight
      case .code: .code
      case .math: .math
      case .tag: .tag
      case .escape: []
      case .link, .image, .address, .wikiLink, .wikiEmbed: .link
      }
  }
}

/// Where a link goes.
enum LinkTarget: Hashable {
  case web(String)
  case note(String)
  /// A file of the vault, or a note by its path.
  case file(String)

  init?(_ kind: MarkdownInline.Kind) {
    switch kind {
    case .link(let destination), .image(let destination): self.init(destination: destination)
    case .address(let address): self = .web(address.contains("://") || address.hasPrefix("mailto:") ? address : address.contains("@") ? "mailto:\(address)" : "https://\(address)")
    case .wikiLink(let target), .wikiEmbed(let target): self = .note(target)
    default: return nil
    }
  }

  init?(destination: String) {
    if destination.isEmpty { return nil }
    if let scheme = URLComponents(string: destination)?.scheme?.lowercased() {
      guard ["http", "https", "mailto", "tel"].contains(scheme) else { return nil }
      self = .web(destination)
    } else {
      self = .file(destination)
    }
  }

  private static let scheme = "quicknote-link"

  /// For the links in SwiftUI's texts.
  var url: URL? {
    var parts = URLComponents()
    parts.scheme = Self.scheme
    switch self {
    case .web(let address): return URL(string: address)
    case .note(let target): (parts.host, parts.queryItems) = ("note", [URLQueryItem(name: "to", value: target)])
    case .file(let path): (parts.host, parts.queryItems) = ("file", [URLQueryItem(name: "to", value: path)])
    }
    return parts.url
  }

  init(url: URL) {
    guard url.scheme == Self.scheme, let to = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems?.first?.value else {
      self = .web(url.absoluteString)
      return
    }
    self = url.host() == "note" ? .note(to) : .file(to)
  }
}

struct InlineRun {
  var text: String
  var style: InlineStyle
  var link: LinkTarget?
}

/// A line of Markdown as text that can be shown, without its marks.
enum InlineText {
  static func runs(_ units: [UInt16], _ range: Range<Int>) -> [InlineRun] {
    let spans = MarkdownInline.spans(units, in: range)
    if spans.isEmpty { return range.isEmpty ? [] : [InlineRun(text: String(decoding: units[range], as: UTF16.self), style: [])] }
    var styles = [InlineStyle](repeating: [], count: range.count)
    var links = [LinkTarget?](repeating: nil, count: range.count)
    var isHidden = [Bool](repeating: false, count: range.count)
    for span in spans {
      let style = InlineStyle(span.kind)
      let link = LinkTarget(span.kind)
      for at in span.content {
        styles[at - range.lowerBound].formUnion(style)
        if let link { links[at - range.lowerBound] = link }
      }
      if span.kind != .tag { for mark in span.markers { for at in mark { isHidden[at - range.lowerBound] = true } } }
      if span.kind == .tag { for at in span.range { styles[at - range.lowerBound].formUnion(.tag) } }
    }
    var runs: [InlineRun] = []
    var at = 0
    while at < range.count {
      if isHidden[at] {
        at += 1
        continue
      }
      var end = at + 1
      while end < range.count, !isHidden[end], styles[end] == styles[at], links[end] == links[at] { end += 1 }
      runs.append(InlineRun(text: String(decoding: units[range.lowerBound + at..<range.lowerBound + end], as: UTF16.self), style: styles[at], link: links[at]))
      at = end
    }
    return runs
  }

  static func attributed(_ text: String, look: Look, size: CGFloat) -> AttributedString {
    let units = Array(text.utf16)
    return attributed(units, 0..<units.count, look: look, size: size)
  }

  static func attributed(_ units: [UInt16], _ range: Range<Int>, look: Look, size: CGFloat, weight: Font.Weight = .regular) -> AttributedString {
    var out = AttributedString()
    for run in runs(units, range) {
      // A cell's own line breaks.
      var piece = AttributedString(run.text.replacingOccurrences(of: "<br>", with: "\n"))
      let isMono = run.style.contains(.code) || run.style.contains(.math)
      var font = Font.system(size: isMono ? size * 0.9 : size, weight: run.style.contains(.bold) ? .bold : weight, design: isMono ? .monospaced : look.noteFont.design)
      if run.style.contains(.italic) { font = font.italic() }
      piece.font = font
      if run.style.contains(.strike) { piece.strikethroughStyle = .single }
      if run.style.contains(.highlight) { piece.backgroundColor = look.accent.opacity(0.28) }
      if run.style.contains(.code) { piece.backgroundColor = look.raised }
      if run.style.contains(.tag) { piece.foregroundColor = look.accent }
      if let link = run.link, let url = link.url {
        piece.link = url
        piece.foregroundColor = look.accent
        piece.underlineStyle = .single
      }
      out += piece
    }
    return out
  }

  /// The same for UIKit's labels: a table's cells.
  static func attributed(_ text: String, look: Look, size: CGFloat, weight: UIFont.Weight, alignment: NSTextAlignment) -> NSAttributedString {
    let units = Array(text.utf16)
    let out = NSMutableAttributedString()
    let paragraph = NSMutableParagraphStyle()
    paragraph.alignment = alignment
    for run in runs(units, 0..<units.count) {
      let isMono = run.style.contains(.code) || run.style.contains(.math)
      var attributes: [NSAttributedString.Key: Any] = [
        .font: look.noteFont(
          isMono ? size * 0.9 : size, weight: run.style.contains(.bold) ? .bold : weight, isItalic: run.style.contains(.italic), isMono: isMono),
        .foregroundColor: look.uiColor(.text),
        .paragraphStyle: paragraph,
      ]
      if run.style.contains(.strike) { attributes[.strikethroughStyle] = NSUnderlineStyle.single.rawValue }
      if run.style.contains(.highlight) { attributes[.backgroundColor] = look.uiColor(.accent).withAlphaComponent(0.28) }
      if run.style.contains(.tag) { attributes[.foregroundColor] = look.uiColor(.accent) }
      if run.link != nil {
        attributes[.foregroundColor] = look.uiColor(.accent)
        attributes[.underlineStyle] = NSUnderlineStyle.single.rawValue
      }
      // A cell's own line breaks.
      out.append(NSAttributedString(string: run.text.replacingOccurrences(of: "<br>", with: "\n"), attributes: attributes))
    }
    return out
  }
}
