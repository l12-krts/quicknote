import Foundation

/// Ten colors; everything else is mixed from them. The same themes, and the
/// same theme files, as the desktop app.
public struct Theme: Equatable, Sendable, Codable {
  public enum Key: String, CaseIterable, Sendable, Identifiable {
    case background = "bg"
    case surface, surface2, text, textSoft, muted, border, accent, accentSoft, danger

    public var id: String { rawValue }

    public var label: String {
      switch self {
      case .background: "Background"
      case .surface: "Cards and lists"
      case .surface2: "Raised surfaces"
      case .text: "Text"
      case .textSoft: "Secondary text"
      case .muted: "Hints and marks"
      case .border: "Lines"
      case .accent: "Accent"
      case .accentSoft: "Soft accent"
      case .danger: "Delete and errors"
      }
    }
  }

  public var name: String
  public var isDark: Bool
  public private(set) var colors: [String: ThemeColor]
  /// The shape it was made with, if its file carries one.
  public var shape: Shape?

  public subscript(key: Key) -> ThemeColor {
    get { colors[key.rawValue] ?? ThemeColor(red: 0.5, green: 0.5, blue: 0.5) }
    set {
      colors[key.rawValue] = newValue
      if key == .background { isDark = newValue.luminance <= 0.4 }
    }
  }

  private init(_ name: String, isDark: Bool, _ hexes: [String]) {
    self.name = name
    self.isDark = isDark
    colors = Dictionary(uniqueKeysWithValues: zip(Key.allCases, hexes).map { ($0.rawValue, ThemeColor($1)!) })
  }

  // MARK: Built in

  /// The system's black and white with Quicknote's accent.
  public static let systemDark = Theme(
    "System", isDark: true, ["#000000", "#1c1c1e", "#2c2c2e", "#ffffff", "#d1d1d6", "#8e8e93", "#38383a", "#7c9cff", "#a3b8ff", "#ff6961"])
  public static let systemLight = Theme(
    "System", isDark: false, ["#f2f2f7", "#ffffff", "#e5e5ea", "#000000", "#3a3a3c", "#7c7c80", "#d1d1d6", "#3364e0", "#4f7cf0", "#d70015"])

  public static let builtIn: [(id: String, theme: Theme)] = [
    ("dark", Theme("Dark", isDark: true, ["#151517", "#1c1c1f", "#27272b", "#ececef", "#c9c9cf", "#8c8c95", "#2d2d32", "#7c9cff", "#a3b8ff", "#f87171"])),
    ("light", Theme("Light", isDark: false, ["#ffffff", "#f7f7f8", "#ececef", "#1c1c1f", "#3b3b41", "#6f6f78", "#e3e3e7", "#3364e0", "#4f7cf0", "#d92d2d"])),
    ("nightsky", Theme("Night sky", isDark: true, ["#111827", "#162033", "#1f2b42", "#dfe8fb", "#b8c7e6", "#8699bd", "#26334d", "#5ea8f5", "#8cc1f7", "#f7768e"])),
    ("soulless", Theme("Soulless", isDark: true, ["#1b2027", "#20262e", "#2b333e", "#dce2ea", "#c5cdd8", "#8d99ab", "#333c48", "#7f9cc2", "#9fb5d3", "#d08770"])),
    ("hacker", Theme("Hacker", isDark: true, ["#030803", "#061006", "#0c1c0c", "#b4ffb4", "#8af08a", "#4fae4f", "#123412", "#39ff14", "#7dff63", "#ff5f56"])),
  ]

  public static let accents: [(name: String, color: ThemeColor)] = [
    ("Blue", "#7c9cff"), ("Violet", "#a78bfa"), ("Pink", "#f472b6"), ("Orange", "#fb923c"), ("Yellow", "#facc15"), ("Green", "#4ade80"), ("Teal", "#2dd4bf"),
  ].map { ($0.0, ThemeColor($0.1)!) }

  // MARK: Files

  /// A custom theme file: `.json`, or `.md` with a JSON object in it.
  public init?(file text: String, named fileName: String) {
    var candidates = [text]
    if let open = text.range(of: "```"), let line = text[open.upperBound...].firstIndex(of: "\n"), let close = text[line...].range(of: "```") {
      candidates.insert(String(text[line..<close.lowerBound]), at: 0)
    }
    if let open = text.firstIndex(of: "{"), let close = text.lastIndex(of: "}"), open < close { candidates.append(String(text[open...close])) }
    let name = VaultPath.splitExtension(fileName).stem
    for candidate in candidates {
      guard let object = try? JSONSerialization.jsonObject(with: Data(candidate.utf8)) as? [String: Any],
        let theme = Theme(object, fallbackName: name)
      else { continue }
      self = theme
      return
    }
    return nil
  }

  private init?(_ object: [String: Any], fallbackName: String) {
    let source = object.merging(object["colors"] as? [String: Any] ?? [:]) { $1 }
    func color(_ key: Key) -> ThemeColor? { (source[key.rawValue] as? String).flatMap { ThemeColor($0) } }
    guard let background = color(.background), let surface = color(.surface), let text = color(.text), let accent = color(.accent) else { return nil }
    let isLight = background.luminance > 0.4
    let base = Theme.builtIn[isLight ? 1 : 0].theme
    let given = source["name"] as? String ?? ""
    name = String((given.isEmpty ? fallbackName : given).prefix(40))
    isDark = !isLight
    colors = [:]
    for key in Key.allCases {
      colors[key.rawValue] =
        color(key)
        ?? {
          switch key {
          case .surface2: surface
          case .textSoft: text
          case .accentSoft: accent
          default: base[key]
          }
        }()
    }
    if let shape = object["shape"] as? [String: Any] {
      func percent(_ key: String) -> Double? { (shape[key] as? NSNumber)?.doubleValue }
      self.shape = Shape(radius: percent("radius"), density: percent("density"), lines: percent("lines"), shadows: percent("shadows"))
    }
  }

  /// The theme as such a file.
  public func file(with shape: Shape = .standard) -> String {
    var lines = ["  \"name\": \(NoteFile.quoted(name))"]
    lines += Key.allCases.map { "  \"\($0.rawValue)\": \"\(self[$0].hex)\"" }
    if shape != .standard {
      lines.append("  \"shape\": {\n    \"radius\": \(shape.radius),\n    \"density\": \(shape.density),\n    \"lines\": \(shape.lines),\n    \"shadows\": \(shape.shadows)\n  }")
    }
    return "{\n\(lines.joined(separator: ",\n"))\n}\n"
  }
}

/// Corners, spacing, line strength and shadows, in percent of the standard look.
public struct Shape: Codable, Hashable, Sendable {
  public var radius: Int { didSet { radius = Self.limit(radius, Self.radii) } }
  public var density: Int { didSet { density = Self.limit(density, Self.densities) } }
  public var lines: Int { didSet { lines = Self.limit(lines, Self.radii) } }
  public var shadows: Int { didSet { shadows = Self.limit(shadows, Self.shadowRange) } }

  public static let radii = 0...250
  public static let densities = 80...130
  public static let shadowRange = 0...200
  public static let standard = Shape()

  private static func limit(_ value: Int, _ range: ClosedRange<Int>) -> Int { min(range.upperBound, max(range.lowerBound, value)) }

  public init(radius: Double? = nil, density: Double? = nil, lines: Double? = nil, shadows: Double? = nil) {
    func percent(_ value: Double?, _ range: ClosedRange<Int>) -> Int {
      guard let value, value.isFinite else { return 100 }
      return Int(min(Double(range.upperBound), max(Double(range.lowerBound), value)).rounded())
    }
    self.radius = percent(radius, Self.radii)
    self.density = percent(density, Self.densities)
    self.lines = percent(lines, Self.radii)
    self.shadows = percent(shadows, Self.shadowRange)
  }
}
