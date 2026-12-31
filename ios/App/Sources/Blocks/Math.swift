import QuicknoteKit
import SwiftMath
import SwiftUI
import UIKit

/// TeX drawn as a picture.
final class Formula: NSObject {
  let image: UIImage
  /// How far it reaches below the line it stands on.
  let descent: CGFloat
  var size: CGSize { image.size }

  private init(image: UIImage, descent: CGFloat) {
    self.image = image
    self.descent = descent
  }

  private struct Key: Hashable {
    var tex: String
    var size: CGFloat
    var color: ThemeColor
    var isDisplay: Bool
  }

  private enum Made {
    case formula(Formula)
    case failed
  }

  private static var made: [Key: Made] = [:]

  /// Nil for TeX this can't draw: its source is shown then.
  static func inline(_ tex: String, look: Look, size: CGFloat) -> Formula? { make(tex, look: look, size: size, isDisplay: false) }
  static func display(_ tex: String, look: Look, size: CGFloat) -> Formula? { make(tex, look: look, size: size, isDisplay: true) }

  private static func make(_ tex: String, look: Look, size: CGFloat, isDisplay: Bool) -> Formula? {
    let tex = tex.trimmingCharacters(in: .whitespacesAndNewlines)
    if tex.isEmpty { return nil }
    let key = Key(tex: tex, size: size, color: look.theme[.text], isDisplay: isDisplay)
    if let made = made[key] { if case .formula(let formula) = made { return formula } else { return nil } }
    if made.count > 400 { made = [:] }
    var picture = MathImage(latex: tex, fontSize: size * 1.08, textColor: UIColor(look.theme[.text]), labelMode: isDisplay ? .display : .text, textAlignment: .left)
    let (error, image, layout) = picture.asImage()
    guard error == nil, let image, image.size.width > 0 else {
      made[key] = .failed
      return nil
    }
    let formula = Formula(image: image, descent: layout?.descent ?? 0)
    made[key] = .formula(formula)
    return formula
  }
}

struct MathBlock: View {
  let tex: String
  @Environment(\.look) private var look

  var body: some View {
    let trimmed = tex.trimmingCharacters(in: .whitespacesAndNewlines)
    if trimmed.isEmpty {
      BlockHint(icon: "function", text: "Empty formula")
    } else if let formula = Formula.display(trimmed, look: look, size: look.textSize * 1.1) {
      ScrollView(.horizontal) {
        Image(uiImage: formula.image)
          .padding(.vertical, 10)
          .containerRelativeFrame(.horizontal, alignment: .center) { width, _ in max(width, formula.size.width) }
      }
      .scrollIndicators(.hidden)
      .scrollBounceBehavior(.basedOnSize, axes: .horizontal)
      .accessibilityLabel(trimmed)
    } else {
      // Not something this can draw: the source, as it is.
      VStack(alignment: .leading, spacing: 6) {
        Text(trimmed).font(.system(size: look.textSize * 0.86, design: .monospaced))
        Text("This formula can’t be drawn on the phone").font(look.font(.caption)).foregroundStyle(look.muted)
      }
      .padding(12)
      .frame(maxWidth: .infinity, alignment: .leading)
      .background(look.card, in: .rect(cornerRadius: look.corner(12), style: .continuous))
    }
  }
}

/// What an empty or unfinished block says.
struct BlockHint: View {
  let icon: String
  let text: String
  @Environment(\.look) private var look

  var body: some View {
    Label(text, systemImage: icon)
      .font(look.font(.subheadline))
      .foregroundStyle(look.muted)
      .padding(14)
      .frame(maxWidth: .infinity, alignment: .leading)
      .background(look.card, in: .rect(cornerRadius: look.corner(14), style: .continuous))
  }
}
