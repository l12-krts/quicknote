import Foundation

/// A color of a theme: components from 0 to 1.
public struct ThemeColor: Hashable, Sendable {
  public var red: Double
  public var green: Double
  public var blue: Double
  public var alpha: Double

  public init(red: Double, green: Double, blue: Double, alpha: Double = 1) {
    self.red = red
    self.green = green
    self.blue = blue
    self.alpha = alpha
  }

  /// `#rgb`, `#rrggbb`, `#rrggbbaa`, `rgb(…)`, `hsl(…)` or a common name, as in
  /// theme files.
  public init?(_ text: String) {
    let text = text.trimmed().lowercased()
    if text.hasPrefix("#") {
      self.init(hex: String(text.dropFirst()))
    } else if let open = text.firstIndex(of: "("), text.hasSuffix(")") {
      let name = text[..<open]
      let parts = text[text.index(after: open)...].dropLast().split { " ,/".contains($0) }
      self.init(function: String(name), parts.map(String.init))
    } else if let hex = Self.names[text] {
      self.init(hex: hex)
    } else {
      return nil
    }
  }

  private init?(hex: String) {
    var digits = Array(hex)
    if digits.count == 3 || digits.count == 4 { digits = digits.flatMap { [$0, $0] } }
    guard digits.count == 6 || digits.count == 8, let value = UInt32(String(digits), radix: 16) else { return nil }
    let all = digits.count == 6 ? value << 8 | 0xFF : value
    func channel(_ shift: UInt32) -> Double { Double(all >> shift & 0xFF) / 255 }
    self.init(red: channel(24), green: channel(16), blue: channel(8), alpha: channel(0))
  }

  private init?(function: String, _ parts: [String]) {
    func number(_ text: String, whole: Double) -> Double? {
      text.hasSuffix("%") ? Double(text.dropLast()).map { $0 / 100 } : Double(text).map { $0 / whole }
    }
    guard parts.count == 3 || parts.count == 4 else { return nil }
    let alpha = parts.count == 4 ? number(parts[3], whole: 1) ?? 1 : 1
    switch function {
    case "rgb", "rgba":
      guard let red = number(parts[0], whole: 255), let green = number(parts[1], whole: 255), let blue = number(parts[2], whole: 255) else { return nil }
      self.init(red: red.clamped, green: green.clamped, blue: blue.clamped, alpha: alpha.clamped)
    case "hsl", "hsla":
      let degrees = parts[0].hasSuffix("deg") ? String(parts[0].dropLast(3)) : parts[0]
      guard let hue = Double(degrees), let saturation = number(parts[1], whole: 100)?.clamped, let light = number(parts[2], whole: 100)?.clamped else { return nil }
      let reach = saturation * min(light, 1 - light)
      func channel(_ n: Double) -> Double {
        let k = (n + hue / 30).truncatingRemainder(dividingBy: 12)
        let at = k < 0 ? k + 12 : k
        return light - reach * max(-1, min(at - 3, 9 - at, 1))
      }
      self.init(red: channel(0), green: channel(8), blue: channel(4), alpha: alpha.clamped)
    default: return nil
    }
  }

  private static let names = [
    "black": "000000", "white": "ffffff", "red": "ff0000", "green": "008000", "blue": "0000ff", "yellow": "ffff00", "orange": "ffa500",
    "purple": "800080", "pink": "ffc0cb", "gray": "808080", "grey": "808080", "teal": "008080", "navy": "000080", "cyan": "00ffff",
    "magenta": "ff00ff", "lime": "00ff00", "maroon": "800000", "olive": "808000", "silver": "c0c0c0", "gold": "ffd700", "indigo": "4b0082",
    "violet": "ee82ee", "brown": "a52a2a", "crimson": "dc143c", "coral": "ff7f50", "salmon": "fa8072", "turquoise": "40e0d0", "tomato": "ff6347",
  ]

  public var hex: String {
    func byte(_ value: Double) -> String {
      let digits = String(Int((value.clamped * 255).rounded()), radix: 16)
      return digits.count == 1 ? "0" + digits : digits
    }
    return "#" + byte(red) + byte(green) + byte(blue) + (alpha < 0.999 ? byte(alpha) : "")
  }

  /// Relative luminance, from 0 (black) to 1 (white).
  public var luminance: Double {
    func linear(_ c: Double) -> Double { c <= 0.03928 ? c / 12.92 : pow((c + 0.055) / 1.055, 2.4) }
    return 0.2126 * linear(red) + 0.7152 * linear(green) + 0.0722 * linear(blue)
  }

  public func contrast(with other: ThemeColor) -> Double {
    let (a, b) = (luminance, other.luminance)
    return (max(a, b) + 0.05) / (min(a, b) + 0.05)
  }

  /// This color, or a darker shade of it on which white is easy to see.
  public func underWhite(contrast: Double = 4.5) -> ThemeColor {
    let white = ThemeColor(red: 1, green: 1, blue: 1)
    let black = ThemeColor(red: 0, green: 0, blue: 0, alpha: alpha)
    var (shade, amount) = (self, 0.0)
    while shade.contrast(with: white) < contrast, amount < 1 {
      amount += 0.02
      shade = mixed(with: black, amount)
    }
    return shade
  }

  public func mixed(with other: ThemeColor, _ amount: Double) -> ThemeColor {
    func mix(_ a: Double, _ b: Double) -> Double { a + (b - a) * amount }
    return ThemeColor(red: mix(red, other.red), green: mix(green, other.green), blue: mix(blue, other.blue), alpha: mix(alpha, other.alpha))
  }
}

extension Double {
  fileprivate var clamped: Double { Swift.min(1, Swift.max(0, self)) }
}

extension ThemeColor: Codable {
  public init(from decoder: any Decoder) throws {
    let text = try decoder.singleValueContainer().decode(String.self)
    guard let color = ThemeColor(text) else {
      throw DecodingError.dataCorrupted(.init(codingPath: decoder.codingPath, debugDescription: "“\(text)” isn’t a color"))
    }
    self = color
  }

  public func encode(to encoder: any Encoder) throws {
    var container = encoder.singleValueContainer()
    try container.encode(hex)
  }
}
