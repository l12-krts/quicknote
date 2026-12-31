import QuicknoteKit
import UIKit

/// Draws what stands behind and beside the text: chips, code blocks, quote
/// bars, bullets and numbers. TextKit calls it on the main thread only.
nonisolated final class EditorLayoutManager: NSLayoutManager {
  nonisolated(unsafe) weak var controller: EditorController?

  override func drawBackground(forGlyphRange glyphs: NSRange, at origin: CGPoint) {
    super.drawBackground(forGlyphRange: glyphs, at: origin)
    let controller = controller
    MainActor.assumeIsolated { controller?.paint(glyphs, at: origin) }
  }

  override func drawGlyphs(forGlyphRange glyphs: NSRange, at origin: CGPoint) {
    super.drawGlyphs(forGlyphRange: glyphs, at: origin)
    let controller = controller
    MainActor.assumeIsolated { controller?.paintFormulas(glyphs, at: origin) }
  }
}

extension EditorController {
  private var layout: NSLayoutManager { textView.layoutManager }

  /// All of a line: its rows of text, in the text container.
  func lineRect(_ index: Int) -> CGRect {
    let line = markdown.lines[index]
    let length = textView.textStorage.length
    if line.range.lowerBound >= length {
      let extra = layout.extraLineFragmentRect
      if extra.height > 0 { return extra }
    }
    let end = min(line.range.upperBound + 1, length)
    let glyphs = layout.glyphRange(forCharacterRange: NSRange(location: min(line.range.lowerBound, max(0, length - 1)), length: max(0, end - line.range.lowerBound)), actualCharacterRange: nil)
    if glyphs.length == 0 { return layout.extraLineFragmentRect }
    let first = layout.lineFragmentRect(forGlyphAt: glyphs.location, effectiveRange: nil)
    let last = layout.lineFragmentRect(forGlyphAt: NSMaxRange(glyphs) - 1, effectiveRange: nil)
    return first.union(last)
  }

  /// Where the text of a line's first row stands.
  func baseline(_ index: Int) -> CGFloat {
    let line = markdown.lines[index]
    guard line.range.lowerBound < textView.textStorage.length else {
      return layout.extraLineFragmentRect.minY + styler.body.ascender
    }
    let glyph = layout.glyphIndexForCharacter(at: line.range.lowerBound)
    return layout.lineFragmentRect(forGlyphAt: glyph, effectiveRange: nil).minY + layout.location(forGlyphAt: glyph).y
  }

  /// The lines whose text is in a range of glyphs.
  func lines(in glyphs: NSRange) -> Range<Int> {
    guard glyphs.length > 0, !markdown.lines.isEmpty else { return 0..<0 }
    let characters = layout.characterRange(forGlyphRange: glyphs, actualGlyphRange: nil)
    let first = markdown.lineIndex(at: characters.location)
    let last = markdown.lineIndex(at: max(characters.location, NSMaxRange(characters) - 1))
    return first..<min(last, markdown.lines.count - 1) + 1
  }

  // MARK: Painting

  func paint(_ glyphs: NSRange, at origin: CGPoint) {
    guard let context = UIGraphicsGetCurrentContext(), styler.display != .source, markdown.units.count == textView.textStorage.length else { return }
    let look = styler.look
    context.saveGState()
    context.translateBy(x: origin.x, y: origin.y)
    defer { context.restoreGState() }

    var paintedBlock = -1
    var quoteEnd = -1
    for index in lines(in: glyphs) {
      let line = markdown.lines[index]
      switch line.kind {
      case .block(let block):
        guard block != paintedBlock else { continue }
        paintedBlock = block
        paintCode(block, look)
      case .bullet: paintBullet(line, index, look)
      case .ordered(let number): paintNumber(number, line, index, look)
      case .divider:
        let rect = lineRect(index)
        look.uiColor(.border).setFill()
        UIRectFill(CGRect(x: 0, y: rect.midY - 0.5, width: rect.width, height: 1))
      default: break
      }
      if line.quote > 0, index > quoteEnd { quoteEnd = paintQuote(at: index, look) }
    }
    paintChips(glyphs)
  }

  private func paintCode(_ block: Int, _ look: Look) {
    let item = markdown.blocks[block]
    if room(for: block) != nil { return }
    let rect = lineRect(item.lines.lowerBound).union(lineRect(item.lines.upperBound - 1)).insetBy(dx: 0, dy: 1)
    UIColor(look.cardColor).setFill()
    UIBezierPath(roundedRect: rect, cornerRadius: look.corner(14)).fill()
  }

  /// The middle of a list item's mark.
  private func markCenter(_ line: MarkdownText.Line, _ index: Int) -> CGPoint {
    let quote = CGFloat(line.quote) * 16 + (line.callout == nil ? 0 : 2)
    let x = quote + styler.gutter * (CGFloat(line.depth) * 0.8 + 0.5)
    return CGPoint(x: x, y: baseline(index) - styler.body.capHeight / 2)
  }

  private func paintBullet(_ line: MarkdownText.Line, _ index: Int, _ look: Look) {
    let center = markCenter(line, index)
    let radius = styler.size * 0.17
    let circle = CGRect(x: center.x - radius, y: center.y - radius, width: radius * 2, height: radius * 2)
    look.uiColor(.textSoft).set()
    switch line.depth % 3 {
    case 0: UIBezierPath(ovalIn: circle).fill()
    case 1:
      let path = UIBezierPath(ovalIn: circle.insetBy(dx: 0.6, dy: 0.6))
      path.lineWidth = 1.2
      path.stroke()
    default: UIBezierPath(rect: circle.insetBy(dx: 0.8, dy: 0.8)).fill()
    }
  }

  private func paintNumber(_ number: String, _ line: MarkdownText.Line, _ index: Int, _ look: Look) {
    let font = styler.body
    let text = NSAttributedString(string: number, attributes: [
      .font: UIFont(descriptor: font.fontDescriptor.addingAttributes([
        .featureSettings: [[UIFontDescriptor.FeatureKey.type: kNumberSpacingType, UIFontDescriptor.FeatureKey.selector: kMonospacedNumbersSelector]]
      ]), size: font.pointSize),
      .foregroundColor: look.uiColor(.textSoft),
    ])
    let size = text.size()
    let end = markCenter(line, index).x + styler.gutter * 0.28
    text.draw(at: CGPoint(x: end - size.width, y: baseline(index) - font.ascender))
  }

  /// The bar or the box of the quote a line is in. Returns its last line.
  private func paintQuote(at index: Int, _ look: Look) -> Int {
    func isSame(_ other: Int) -> Bool {
      guard markdown.lines.indices.contains(other) else { return false }
      let (a, b) = (markdown.lines[index], markdown.lines[other])
      return b.quote > 0 && (a.callout == nil) == (b.callout == nil)
    }
    var first = index
    while markdown.lines[first].callout?.isTitle != true, isSame(first - 1) { first -= 1 }
    var last = index
    while isSame(last + 1), markdown.lines[last + 1].callout?.isTitle != true { last += 1 }
    var rect = lineRect(first).union(lineRect(last))
    if let callout = markdown.lines[first].callout {
      let kind = Callout(callout.type, look: look)
      let color = UIColor(kind.color)
      rect = rect.insetBy(dx: 0, dy: 1)
      rect.size.height += 4
      color.withAlphaComponent(look.theme.isDark ? 0.13 : 0.1).setFill()
      UIBezierPath(roundedRect: rect, cornerRadius: look.corner(14)).fill()
      if callout.isTitle {
        let configuration = UIImage.SymbolConfiguration(pointSize: styler.size * 0.95, weight: .semibold)
        if let icon = UIImage(systemName: kind.icon, withConfiguration: configuration)?.withTintColor(color, renderingMode: .alwaysOriginal) {
          let y = baseline(first) - styler.body.capHeight / 2
          icon.draw(at: CGPoint(x: 13 + styler.size * 0.6 - icon.size.width / 2, y: y - icon.size.height / 2))
        }
      }
    } else {
      look.uiColor(.accent).withAlphaComponent(0.55).setFill()
      for level in 0..<(markdown.lines[first...last].map(\.quote).max() ?? 1) {
        let deep = (first...last).filter { markdown.lines[$0].quote > level }
        guard let from = deep.first, let to = deep.last else { continue }
        let part = lineRect(from).union(lineRect(to))
        UIBezierPath(roundedRect: CGRect(x: CGFloat(level) * 16, y: part.minY, width: 3, height: part.height), cornerRadius: 1.5).fill()
      }
    }
    return last
  }

  private func paintChips(_ glyphs: NSRange) {
    let characters = layout.characterRange(forGlyphRange: glyphs, actualGlyphRange: nil)
    let radius = min(6, styler.look.corner(5))
    textView.textStorage.enumerateAttribute(.chip, in: characters) { value, range, _ in
      guard let color = value as? UIColor else { return }
      color.setFill()
      let chip = layout.glyphRange(forCharacterRange: range, actualCharacterRange: nil)
      let font = textView.textStorage.attribute(.font, at: range.location, effectiveRange: nil) as? UIFont ?? styler.body
      layout.enumerateLineFragments(forGlyphRange: chip) { [layout] fragment, _, container, line, _ in
        let part = NSIntersectionRange(line, chip)
        guard part.length > 0 else { return }
        let box = layout.boundingRect(forGlyphRange: part, in: container)
        let base = fragment.minY + layout.location(forGlyphAt: part.location).y
        let rect = CGRect(x: box.minX - 3, y: base - font.ascender - 1, width: box.width + 6, height: font.ascender - font.descender + 2)
        UIBezierPath(roundedRect: rect, cornerRadius: radius).fill()
      }
    }
  }

  func paintFormulas(_ glyphs: NSRange, at origin: CGPoint) {
    let characters = layout.characterRange(forGlyphRange: glyphs, actualGlyphRange: nil)
    textView.textStorage.enumerateAttribute(.formula, in: characters) { value, range, _ in
      guard let formula = value as? Formula else { return }
      let glyph = layout.glyphIndexForCharacter(at: range.location)
      let fragment = layout.lineFragmentRect(forGlyphAt: glyph, effectiveRange: nil)
      let place = layout.location(forGlyphAt: glyph)
      formula.image.draw(at: CGPoint(x: origin.x + fragment.minX + place.x, y: origin.y + fragment.minY + place.y - formula.size.height + formula.descent))
    }
  }

  // MARK: The caret

  /// The caret as tall as the text it's in, whatever the line's spacing is and
  /// however small a hidden mark next to it.
  func caretRect(at offset: Int, from rect: CGRect) -> CGRect {
    guard markdown.units.count == textView.textStorage.length, !markdown.lines.isEmpty else { return rect }
    let index = markdown.lineIndex(at: offset)
    let line = markdown.lines[index]
    var rect = rect
    if case .block(let block) = line.kind, room(for: block) != nil {
      let item = markdown.blocks[block]
      let box = lineRect(item.lines.lowerBound)
      let isBefore = offset <= item.range.lowerBound
      rect.origin = CGPoint(x: textView.textContainerInset.left - 1, y: textView.textContainerInset.top + (isBefore ? box.minY : box.maxY - styler.body.lineHeight))
      rect.size.height = styler.body.lineHeight
      return rect
    }
    let font = styler.font(of: line)
    let height = font.ascender - font.descender
    let length = textView.textStorage.length
    var base: CGFloat
    if offset >= length, length == 0 || markdown.units[length - 1] == 0x0A {
      base = layout.extraLineFragmentRect.minY + font.ascender
      if layout.extraLineFragmentRect.height == 0 { return rect }
    } else {
      let glyph = layout.glyphIndexForCharacter(at: min(offset, length - 1))
      base = layout.lineFragmentRect(forGlyphAt: glyph, effectiveRange: nil).minY + layout.location(forGlyphAt: glyph).y
    }
    base += textView.textContainerInset.top
    rect.origin.y = base - font.ascender
    rect.size.height = height
    if line.range.isEmpty || offset == line.range.lowerBound || rect.minX < textView.textContainerInset.left { rect.origin.x = max(rect.minX, textView.textContainerInset.left) }
    return rect
  }
}
