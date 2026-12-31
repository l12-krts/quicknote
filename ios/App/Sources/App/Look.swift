import QuicknoteKit
import SwiftUI
import UIKit

extension Color {
  init(_ color: ThemeColor) { self.init(.sRGB, red: color.red, green: color.green, blue: color.blue, opacity: color.alpha) }
}

extension UIColor {
  convenience init(_ color: ThemeColor) { self.init(red: color.red, green: color.green, blue: color.blue, alpha: color.alpha) }
}

extension ThemeColor {
  init(_ color: Color) {
    var (red, green, blue, alpha): (CGFloat, CGFloat, CGFloat, CGFloat) = (0, 0, 0, 0)
    UIColor(color).getRed(&red, green: &green, blue: &blue, alpha: &alpha)
    self.init(red: red, green: green, blue: blue, alpha: alpha)
  }
}

/// The colors, shapes and fonts of the moment, worked out from the preferences.
struct Look: Equatable {
  var theme: Theme
  var shape: QuicknoteKit.Shape
  var interfaceFont: Preferences.Font
  var noteFont: Preferences.Font
  var fontSize: Double
  var lineSpacing: Double
  var tintsGlass: Bool
  /// Plain fades instead of movement: asked for here or in the system.
  var reducesMotion: Bool

  init(_ preferences: Preferences, isDark: Bool, reducesMotion: Bool) {
    theme = preferences.theme(systemIsDark: isDark)
    shape = preferences.shape
    interfaceFont = preferences.interfaceFont
    noteFont = preferences.noteFont
    fontSize = preferences.fontSize
    lineSpacing = preferences.lineSpacing
    tintsGlass = preferences.tintsGlass
    self.reducesMotion = reducesMotion || preferences.reducesMotion
  }

  static let standard = Look(Preferences(), isDark: true, reducesMotion: false)

  // MARK: Colors

  var background: Color { Color(theme[.background]) }
  var surface: Color { Color(theme[.surface]) }
  var raised: Color { Color(theme[.surface2]) }
  var text: Color { Color(theme[.text]) }
  var textSoft: Color { Color(theme[.textSoft]) }
  var muted: Color { Color(theme[.muted]) }
  var accent: Color { Color(theme[.accent]) }
  var danger: Color { Color(theme[.danger]) }
  var line: Color { Color(theme[.border]).opacity(lineStrength) }
  /// The accent under white icons and text: the accents of dark themes are too
  /// bright for them.
  var accentFill: Color { Color(theme[.accent].underWhite()) }
  /// Text on the accent.
  var onAccent: Color { theme[.accent].luminance > 0.45 ? .black : .white }

  /// What a note is written on: the system's light look has white pages on gray.
  var pageColor: ThemeColor { theme.name == "System" && !theme.isDark ? theme[.surface] : theme[.background] }
  /// Cards on a page.
  var cardColor: ThemeColor { theme.name == "System" && !theme.isDark ? theme[.background] : theme[.surface] }
  var page: Color { Color(pageColor) }
  var card: Color { Color(cardColor) }

  private var lineStrength: Double { min(1, Double(shape.lines) / 100) }
  var lineWidth: CGFloat { shape.lines == 0 ? 0 : shape.lines > 150 ? 1 : 1 / max(1, UITraitCollection.current.displayScale) }

  func uiColor(_ key: Theme.Key) -> UIColor { UIColor(theme[key]) }

  /// The slices and curves of charts, the first in the accent.
  static let chartHexes = ["#7c9cff", "#fb923c", "#4ade80", "#f472b6", "#facc15", "#2dd4bf", "#a78bfa", "#94a3b8"]
  func chartColor(_ index: Int) -> Color {
    let at = index % PieChart.colors
    if at == 0 { return accent }
    let color = ThemeColor(Self.chartHexes[at])!
    // Bright colors are too faint on a white page.
    return Color(theme.isDark ? color : color.mixed(with: ThemeColor(red: 0, green: 0, blue: 0), 0.25))
  }

  // MARK: Shape

  func corner(_ standard: CGFloat) -> CGFloat { standard * CGFloat(shape.radius) / 100 }
  func space(_ standard: CGFloat) -> CGFloat { standard * CGFloat(shape.density) / 100 }
  var cardCorner: CGFloat { corner(22) }
  var shadowStrength: Double { Double(shape.shadows) / 100 }

  var glass: Glass { tintsGlass ? .regular.tint(accent.opacity(0.4)) : .regular }

  // MARK: Fonts

  func font(_ style: Font.TextStyle, _ weight: Font.Weight? = nil) -> Font {
    .system(style, design: interfaceFont.design, weight: weight)
  }

  /// A note's text size, with the system's text size counted in.
  var textSize: CGFloat { UIFontMetrics(forTextStyle: .body).scaledValue(for: fontSize) }

  func noteFont(_ size: CGFloat, weight: UIFont.Weight = .regular, isItalic: Bool = false, isMono: Bool = false) -> UIFont {
    let base = UIFont.systemFont(ofSize: size, weight: weight)
    var descriptor = base.fontDescriptor
    let design: UIFontDescriptor.SystemDesign = isMono ? .monospaced : noteFont.uiDesign
    if design != .default, let designed = descriptor.withDesign(design) { descriptor = designed }
    if isItalic, let italic = descriptor.withSymbolicTraits(descriptor.symbolicTraits.union(.traitItalic)) { descriptor = italic }
    return UIFont(descriptor: descriptor, size: size)
  }

  // MARK: Motion

  var spring: Animation { reducesMotion ? .easeOut(duration: 0.2) : .snappy(duration: 0.35) }
  var soft: Animation { reducesMotion ? .easeOut(duration: 0.2) : .smooth(duration: 0.3) }
}

extension Preferences.Font {
  var design: Font.Design {
    switch self {
    case .system: .default
    case .rounded: .rounded
    case .serif: .serif
    case .monospaced: .monospaced
    }
  }

  var uiDesign: UIFontDescriptor.SystemDesign {
    switch self {
    case .system: .default
    case .rounded: .rounded
    case .serif: .serif
    case .monospaced: .monospaced
    }
  }

  var label: String {
    switch self {
    case .system: "San Francisco"
    case .rounded: "Rounded"
    case .serif: "New York"
    case .monospaced: "Mono"
    }
  }
}

extension EnvironmentValues {
  @Entry var look = Look.standard
}
