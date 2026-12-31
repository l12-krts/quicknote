import Foundation

/// How the app looks and what it shows where. Everything has a default, and a
/// value this version doesn't know (from a newer one, or a damaged file) falls
/// back to it alone, never the rest along with it.
public struct Preferences: Equatable, Sendable, Codable {
  // MARK: Look

  public enum Font: String, Codable, Sendable, CaseIterable, Identifiable {
    case system, rounded, serif, monospaced
    public var id: String { rawValue }
  }

  /// `system`, a built-in theme's id or `custom:<name>`.
  public var theme = "system"
  /// Over the theme's accent.
  public var accent: ThemeColor?
  public var customThemes: [Theme] = []
  public var shape = Shape.standard
  public var interfaceFont = Font.system
  public var noteFont = Font.system
  /// Points at the standard text size; Dynamic Type scales it.
  public var fontSize = 17.0
  public var lineSpacing = 1.3
  /// Bars and buttons in the accent's glass instead of clear.
  public var tintsGlass = false
  public var reducesMotion = false
  public var haptics = true

  public static let fontSizes = 12.0...26.0
  public static let lineSpacings = 1.0...2.0

  // MARK: Editor

  public enum MarkdownDisplay: String, Codable, Sendable, CaseIterable, Identifiable {
    /// Marks show around the caret.
    case nearCaret
    case hidden
    /// Everything as written.
    case source
    public var id: String { rawValue }
  }

  public var markdownDisplay = MarkdownDisplay.nearCaret
  /// What opens the block menu.
  public var blockTrigger = ":"
  public static let blockTriggers = [":", "/"]
  public var spellcheck = true
  public var autocorrect = true
  /// Load web embeds without being asked. Off: a site only hears from the
  /// phone when its embed is tapped.
  public var loadsEmbeds = false
  public var dailyFolder = "Journal"
  /// New notes go in the folder being looked at, not the vault's top.
  public var newNotesInFolder = true

  // MARK: Bars

  /// What can be done with a note, from its bars, menu, rows and swipes.
  public enum NoteAction: String, Codable, Sendable, CaseIterable, Identifiable {
    case checklist, attach, newNote, format, table, noteLink, undo, redo, find
    case pin, move, rename, duplicate, outline, mentions, graph, markdown, copy, info, dailyNote, delete
    public var id: String { rawValue }

    /// What makes sense on a row in the list.
    public static let forRows: [NoteAction] = [.pin, .move, .rename, .duplicate, .copy, .delete]
  }

  public enum HomeAction: String, Codable, Sendable, CaseIterable, Identifiable {
    case newNote, dailyNote, newTask, newFolder, graph, viewOptions, syncNow
    public var id: String { rawValue }
  }

  public enum FormatAction: String, Codable, Sendable, CaseIterable, Identifiable {
    case block, heading, bold, italic, strikethrough, highlight, code
    case checklist, bullets, numbers, quote, outdent, indent
    case noteLink, link, attach, table, math, date, undo, redo, hideKeyboard
    public var id: String { rawValue }
  }

  /// Beside the settings button, which always stays.
  public var homeTop: [HomeAction] = []
  /// Beside the search field.
  public var homeBar: [HomeAction] = [.newNote]
  public var noteBarLeading: [NoteAction] = [.checklist, .attach]
  public var noteBarTrailing: [NoteAction] = [.newNote]
  /// Beside the ⋯ menu.
  public var noteTop: [NoteAction] = []
  public var noteMenu: [NoteAction] = [
    .pin, .move, .rename, .duplicate, .find, .outline, .mentions, .graph, .markdown, .copy, .info, .delete,
  ]
  public var formatBar: [FormatAction] = [
    .block, .heading, .bold, .italic, .strikethrough, .checklist, .bullets, .numbers, .outdent, .indent, .noteLink, .link, .attach, .highlight, .code,
    .quote, .undo, .redo,
  ]

  // MARK: Notes list

  public struct List: Equatable, Sendable, Codable {
    public enum Layout: String, Codable, Sendable, CaseIterable, Identifiable {
      case list, compact, gallery
      public var id: String { rawValue }
    }

    public enum Grouping: String, Codable, Sendable, CaseIterable, Identifiable {
      case date, folder, none
      public var id: String { rawValue }
    }

    public enum Sort: String, Codable, Sendable, CaseIterable, Identifiable {
      case modified, created, title
      public var id: String { rawValue }
    }

    public var layout = Layout.list
    public var grouping = Grouping.date
    public var sort = Sort.modified
    public var isReversed = false
    public var previewLines = 1
    public var showsDate = true
    public var showsFolder = true
    public var showsThumbnail = true
    public var leadingSwipe: [NoteAction] = [.pin]
    public var trailingSwipe: [NoteAction] = [.delete, .move]

    public init() {}

    public init(from decoder: any Decoder) throws {
      let values = try decoder.container(keyedBy: CodingKeys.self)
      layout = values.value(.layout, or: layout)
      grouping = values.value(.grouping, or: grouping)
      sort = values.value(.sort, or: sort)
      isReversed = values.value(.isReversed, or: isReversed)
      previewLines = min(3, max(0, values.value(.previewLines, or: previewLines)))
      showsDate = values.value(.showsDate, or: showsDate)
      showsFolder = values.value(.showsFolder, or: showsFolder)
      showsThumbnail = values.value(.showsThumbnail, or: showsThumbnail)
      leadingSwipe = values.list(.leadingSwipe, or: leadingSwipe)
      trailingSwipe = values.list(.trailingSwipe, or: trailingSwipe)
    }
  }

  public var list = List()

  // MARK: Home

  public enum HomeSection: String, Codable, Sendable, CaseIterable, Identifiable {
    case capture, pinned, folders, tasks, calendar, recent, tags, notes
    public var id: String { rawValue }
  }

  /// In order. `notes` (all of them) can move but always stays.
  public var home: [HomeSection] = [.pinned, .folders, .notes] {
    didSet { if !home.contains(.notes) { home.append(.notes) } }
  }
  /// How many rows the tasks and recent notes sections show.
  public var sectionRows = 5
  public static let sectionRowCounts = 3...12

  // MARK: Reading and writing

  public init() {}

  public init(from decoder: any Decoder) throws {
    let values = try decoder.container(keyedBy: CodingKeys.self)
    theme = values.value(.theme, or: theme)
    accent = values.value(.accent, or: accent)
    customThemes = values.each(.customThemes, or: customThemes)
    shape = values.value(.shape, or: shape)
    interfaceFont = values.value(.interfaceFont, or: interfaceFont)
    noteFont = values.value(.noteFont, or: noteFont)
    fontSize = values.value(.fontSize, or: fontSize).limited(to: Self.fontSizes)
    lineSpacing = values.value(.lineSpacing, or: lineSpacing).limited(to: Self.lineSpacings)
    tintsGlass = values.value(.tintsGlass, or: tintsGlass)
    reducesMotion = values.value(.reducesMotion, or: reducesMotion)
    haptics = values.value(.haptics, or: haptics)
    markdownDisplay = values.value(.markdownDisplay, or: markdownDisplay)
    let trigger = values.value(.blockTrigger, or: blockTrigger)
    if Self.blockTriggers.contains(trigger) { blockTrigger = trigger }
    spellcheck = values.value(.spellcheck, or: spellcheck)
    autocorrect = values.value(.autocorrect, or: autocorrect)
    loadsEmbeds = values.value(.loadsEmbeds, or: loadsEmbeds)
    dailyFolder = values.value(.dailyFolder, or: dailyFolder)
    newNotesInFolder = values.value(.newNotesInFolder, or: newNotesInFolder)
    homeTop = values.list(.homeTop, or: homeTop)
    homeBar = values.list(.homeBar, or: homeBar)
    noteBarLeading = values.list(.noteBarLeading, or: noteBarLeading)
    noteBarTrailing = values.list(.noteBarTrailing, or: noteBarTrailing)
    noteTop = values.list(.noteTop, or: noteTop)
    noteMenu = values.list(.noteMenu, or: noteMenu)
    formatBar = values.list(.formatBar, or: formatBar)
    list = values.value(.list, or: list)
    let sections: [HomeSection] = values.list(.home, or: home)
    home = sections.contains(.notes) ? sections : sections + [.notes]
    sectionRows = min(Self.sectionRowCounts.upperBound, max(Self.sectionRowCounts.lowerBound, values.value(.sectionRows, or: sectionRows)))
  }

  // MARK: Themes

  public static let customPrefix = "custom:"

  /// The theme to draw with. `system` follows the phone.
  public func theme(systemIsDark: Bool) -> Theme {
    var chosen = systemIsDark ? Theme.systemDark : .systemLight
    if let builtIn = Theme.builtIn.first(where: { $0.id == theme })?.theme { chosen = builtIn }
    if theme.hasPrefix(Self.customPrefix), let custom = customThemes.first(where: { Self.customPrefix + $0.name == theme }) { chosen = custom }
    if let accent {
      chosen[.accent] = accent
      chosen[.accentSoft] = accent
    }
    return chosen
  }

  /// Adds a theme under a name of its own and selects it.
  public mutating func add(_ theme: Theme, replacing old: String? = nil) {
    var theme = theme
    if let old { customThemes.removeAll { $0.name == old } }
    let base = theme.name.trimmed().isEmpty ? "My theme" : theme.name.trimmed()
    theme.name = base
    var n = 2
    while customThemes.contains(where: { $0.name == theme.name }) {
      theme.name = "\(base) \(n)"
      n += 1
    }
    if let shape = theme.shape { self.shape = shape }
    customThemes.append(theme)
    self.theme = Self.customPrefix + theme.name
  }

  public mutating func removeTheme(named name: String) {
    customThemes.removeAll { $0.name == name }
    if theme == Self.customPrefix + name { theme = "system" }
  }
}

extension Comparable {
  fileprivate func limited(to range: ClosedRange<Self>) -> Self { min(range.upperBound, max(range.lowerBound, self)) }
}

private struct Lenient<Value: Decodable>: Decodable {
  var value: Value?
  init(from decoder: any Decoder) throws { value = try? Value(from: decoder) }
}

extension KeyedDecodingContainer {
  fileprivate func value<Value: Decodable>(_ key: Key, or fallback: Value) -> Value {
    (try? decodeIfPresent(Value.self, forKey: key)) ?? fallback
  }

  /// The elements that can be read.
  fileprivate func each<Value: Decodable>(_ key: Key, or fallback: [Value]) -> [Value] {
    guard let items = try? decodeIfPresent([Lenient<Value>].self, forKey: key) else { return fallback }
    return items.compactMap(\.value)
  }

  /// The choices this version knows, each once.
  fileprivate func list<Value: Decodable & Hashable>(_ key: Key, or fallback: [Value]) -> [Value] {
    var seen: Set<Value> = []
    return each(key, or: fallback).filter { seen.insert($0).inserted }
  }
}
