import QuicknoteKit
import SwiftUI
import UIKit

/// Where a row stands in its card.
struct RowPlace: Equatable {
  var isFirst: Bool
  var isLast: Bool
  static let only = RowPlace(isFirst: true, isLast: true)

  init(isFirst: Bool, isLast: Bool) {
    self.isFirst = isFirst
    self.isLast = isLast
  }

  init(_ index: Int, of count: Int) { self.init(isFirst: index == 0, isLast: index == count - 1) }
}

/// A piece of a card in a list: the rows draw it themselves, so corners, lines,
/// spacing and shadows are the user's.
struct CardRowStyle: ButtonStyle {
  let place: RowPlace
  var lineInset: CGFloat = 16
  @Environment(\.look) private var look

  func makeBody(configuration: Configuration) -> some View {
    configuration.label
      .cardRow(place, lineInset: lineInset, isPressed: configuration.isPressed)
      .animation(configuration.isPressed ? nil : .easeOut(duration: 0.25), value: configuration.isPressed)
  }
}

private struct CardRow: ViewModifier {
  let place: RowPlace
  let lineInset: CGFloat
  let isPressed: Bool
  @Environment(\.look) private var look

  private var shape: UnevenRoundedRectangle {
    let (top, bottom) = (place.isFirst ? look.cardCorner : 0, place.isLast ? look.cardCorner : 0)
    return UnevenRoundedRectangle(topLeadingRadius: top, bottomLeadingRadius: bottom, bottomTrailingRadius: bottom, topTrailingRadius: top, style: .continuous)
  }

  func body(content: Content) -> some View {
    content
      .padding(.horizontal, 16)
      .padding(.vertical, look.space(11))
      .frame(maxWidth: .infinity, alignment: .leading)
      .background(isPressed ? look.raised : look.surface, in: shape)
      .overlay(alignment: .bottom) {
        if !place.isLast, look.lineWidth > 0 {
          Rectangle().fill(look.line).frame(height: look.lineWidth).padding(.leading, lineInset)
        }
      }
      .contentShape(shape)
      .shadow(color: .black.opacity(look.theme.isDark || !place.isLast ? 0 : 0.05 * look.shadowStrength), radius: 6, y: 3)
  }
}

extension View {
  func cardRow(_ place: RowPlace, lineInset: CGFloat = 16, isPressed: Bool = false) -> some View {
    modifier(CardRow(place: place, lineInset: lineInset, isPressed: isPressed))
  }

  /// A row that draws its own card.
  func bareRow(top: CGFloat = 0, bottom: CGFloat = 0) -> some View {
    listRowInsets(EdgeInsets(top: top, leading: 16, bottom: bottom, trailing: 16))
      .listRowSeparator(.hidden)
      .listRowBackground(Color.clear)
  }

  /// Lists made of such rows.
  func cardList(_ look: Look) -> some View {
    listStyle(.plain)
      .environment(\.defaultMinListRowHeight, 1)
      .scrollContentBackground(.hidden)
      .background(look.background)
  }
}

/// The one button of a bar that stands out, for a new note or when done: the
/// accent color with a white icon. The other buttons' icons are the text's color.
struct AccentButton: View {
  let label: String
  let icon: String
  let action: () -> Void
  @Environment(\.look) private var look

  init(_ label: String, icon: String, action: @escaping () -> Void) {
    self.label = label
    self.icon = icon
    self.action = action
  }

  var body: some View {
    Button(action: action) {
      Label {
        Text(label)
      } icon: {
        if let image { Image(uiImage: image) } else { Image(systemName: icon) }
      }
    }
    .buttonStyle(.glassProminent)
    .tint(look.accentFill)
  }

  /// Drawn in white, because glass mixes its tint into icons it colors itself.
  private var image: UIImage? {
    UIImage(systemName: icon, withConfiguration: UIImage.SymbolConfiguration(textStyle: .body, scale: .large))?
      .withTintColor(.white, renderingMode: .alwaysOriginal)
  }
}

/// A section's title in the list, like the date groups in Notes.
struct SectionTitle<Trailing: View>: View {
  let text: String
  @ViewBuilder var trailing: Trailing
  @Environment(\.look) private var look

  var body: some View {
    HStack(alignment: .firstTextBaseline) {
      Text(text)
        .font(look.font(.title3, .bold))
        .accessibilityAddTraits(.isHeader)
      Spacer()
      trailing
    }
    .padding(.horizontal, 4)
    .bareRow(top: look.space(22), bottom: look.space(9))
  }
}

extension SectionTitle where Trailing == EmptyView {
  init(_ text: String) { self.init(text: text) { EmptyView() } }
}

/// A square of a file in the vault.
struct Thumbnail: View {
  let url: URL
  var size: CGFloat
  @State private var image: UIImage?
  @Environment(\.look) private var look

  var body: some View {
    ZStack {
      look.raised
      if let image {
        Image(uiImage: image).resizable().scaledToFill().transition(.opacity)
      }
    }
    .task(id: url) {
      let loaded = await ImageLoader.shared.image(url, width: size)
      withAnimation(.easeOut(duration: 0.2)) { image = loaded }
    }
    .accessibilityHidden(true)
  }
}
