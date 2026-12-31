import QuicknoteKit
import SwiftUI
import UniformTypeIdentifiers

enum SettingsPage: String, Hashable, CaseIterable, Identifiable {
  case theme, text, shape, bars, list, home, editor, sync, vaults, about
  var id: String { rawValue }

  var label: String {
    switch self {
    case .theme: "Colors"
    case .text: "Fonts and text"
    case .shape: "Shape and motion"
    case .bars: "Buttons and toolbars"
    case .list: "Notes list"
    case .home: "Home screen"
    case .editor: "Editor"
    case .sync: "Sync"
    case .vaults: "Vaults"
    case .about: "About"
    }
  }

  var icon: String {
    switch self {
    case .theme: "paintpalette.fill"
    case .text: "textformat"
    case .shape: "square.on.circle"
    case .bars: "rectangle.bottomthird.inset.filled"
    case .list: "list.bullet.rectangle.fill"
    case .home: "house.fill"
    case .editor: "pencil.line"
    case .sync: "arrow.triangle.2.circlepath"
    case .vaults: "tray.2.fill"
    case .about: "info.circle.fill"
    }
  }

  var tint: Color {
    switch self {
    case .theme: .pink
    case .text: .indigo
    case .shape: .orange
    case .bars: .blue
    case .list: .teal
    case .home: .green
    case .editor: .purple
    case .sync: .cyan
    case .vaults: .brown
    case .about: .gray
    }
  }
}

/// Everything about how the app looks and works, over the app itself: at half
/// height, changes show behind it.
struct SettingsView: View {
  let start: SettingsPage?
  @Environment(AppModel.self) private var app
  @Environment(\.look) private var look
  @Environment(\.dismiss) private var dismiss
  @State private var path: [SettingsPage]
  @State private var detent = PresentationDetent.large

  init(start: SettingsPage?) {
    self.start = start
    _path = State(initialValue: start.map { [$0] } ?? [])
  }

  var body: some View {
    NavigationStack(path: $path) {
      List {
        section("Customize", [.theme, .text, .shape, .bars, .list, .home])
        section("Notes", [.editor, .sync, .vaults])
        section(nil, [.about])
      }
      .settingsStyle(look)
      .navigationTitle("Settings")
      .navigationBarTitleDisplayMode(.inline)
      .toolbar { done }
      .navigationDestination(for: SettingsPage.self) { page in
        Group {
          switch page {
          case .theme: ThemeSettings()
          case .text: TextSettings()
          case .shape: ShapeSettings()
          case .bars: BarSettings()
          case .list: ListSettings()
          case .home: HomeSettings()
          case .editor: EditorSettings()
          case .sync: SyncSettingsView()
          case .vaults: VaultSettings()
          case .about: AboutView()
          }
        }
        .settingsStyle(look)
        .navigationTitle(page.label)
        .navigationBarTitleDisplayMode(.inline)
        .toolbar { done }
      }
    }
    .presentationDetents([.medium, .large], selection: $detent)
    .presentationBackgroundInteraction(.enabled(upThrough: .medium))
    .prompts(inSheet: true)
  }

  private var done: some ToolbarContent {
    ToolbarItem(placement: .confirmationAction) {
      Button("Done", systemImage: "checkmark", role: .close) { dismiss() }.accessibilityIdentifier("settings-done")
    }
  }

  private func section(_ title: String?, _ pages: [SettingsPage]) -> some View {
    Section {
      ForEach(pages) { page in
        NavigationLink(value: page) {
          HStack(spacing: 14) {
            Image(systemName: page.icon)
              .font(.system(size: 15, weight: .semibold))
              .foregroundStyle(.white)
              .frame(width: 30, height: 30)
              .background(page.tint.gradient, in: .rect(cornerRadius: 8, style: .continuous))
            Text(page.label).font(look.font(.body))
            Spacer()
            if page == .sync, let status = app.status { SyncBadge(tone: status.summary().tone) }
          }
        }
        .accessibilityIdentifier("settings-\(page.rawValue)")
      }
    } header: {
      if let title { Text(title) }
    }
    .listRowBackground(look.surface)
  }
}

/// A button that is a row of its own.
struct RowButtonStyle: ButtonStyle {
  @Environment(\.look) private var look
  @Environment(\.isEnabled) private var isEnabled

  func makeBody(configuration: Configuration) -> some View {
    configuration.label
      .foregroundStyle(!isEnabled ? look.muted : configuration.role == .destructive ? look.danger : look.accent)
      .frame(maxWidth: .infinity, alignment: .leading)
      .contentShape(.rect)
      .opacity(configuration.isPressed ? 0.5 : 1)
  }
}

/// The small print under a group of settings.
struct Footnote: View {
  let text: String
  @Environment(\.look) private var look

  init(_ text: String) { self.text = text }

  var body: some View { Text(text).foregroundStyle(look.muted) }
}

extension View {
  func settingsStyle(_ look: Look) -> some View {
    scrollContentBackground(.hidden)
      .background(look.background)
  }
}

// MARK: - Colors

private struct ThemeSettings: View {
  @Environment(AppModel.self) private var app
  @Environment(\.look) private var look
  @State private var editing: ThemeDraft?
  @State private var isImporting = false
  @State private var exported: ThemeFile?

  private struct Choice: Identifiable {
    var id: String
    var theme: Theme
    var name: String
  }

  private var choices: [Choice] {
    [Choice(id: "system", theme: look.theme.isDark ? .systemDark : .systemLight, name: "System")]
      + Theme.builtIn.map { Choice(id: $0.id, theme: $0.theme, name: $0.theme.name) }
      + app.preferences.customThemes.map { Choice(id: Preferences.customPrefix + $0.name, theme: $0, name: $0.name) }
  }

  var body: some View {
    @Bindable var app = app
    List {
      Section("Theme") {
        LazyVGrid(columns: [GridItem(.adaptive(minimum: 98), spacing: 12)], spacing: 14) {
          ForEach(choices) { choice in
            Button {
              withAnimation(look.soft) { app.preferences.theme = choice.id }
            } label: {
              ThemeCard(theme: choice.theme, name: choice.name, isOn: app.preferences.theme == choice.id)
            }
            .buttonStyle(PressedStyle())
            .accessibilityIdentifier("theme-\(choice.id)")
            .contextMenu {
              Button("Edit a copy", systemImage: "slider.horizontal.3") { edit(choice, isCopy: true) }
              if choice.id.hasPrefix(Preferences.customPrefix) {
                Button("Edit", systemImage: "pencil") { edit(choice, isCopy: false) }
                Button("Save as a file", systemImage: "square.and.arrow.down") { exported = ThemeFile(theme: choice.theme, text: choice.theme.file(with: app.preferences.shape)) }
                Button("Delete", systemImage: "trash", role: .destructive) { withAnimation { app.preferences.removeTheme(named: choice.name) } }
              }
            }
          }
        }
        .padding(.vertical, 6)
      }
      .listRowBackground(Color.clear)
      .listRowInsets(EdgeInsets(top: 0, leading: 4, bottom: 0, trailing: 4))

      Section("Accent") {
        ScrollView(.horizontal) {
          HStack(spacing: 14) {
            swatch(nil, name: "The theme’s")
            ForEach(Theme.accents, id: \.name) { swatch($0.color, name: $0.name) }
            ColorPicker("Own accent", selection: Binding(get: { look.accent }, set: { app.preferences.accent = ThemeColor($0) }), supportsOpacity: false).labelsHidden()
          }
          .padding(.vertical, 6)
        }
        .scrollIndicators(.hidden)
        Toggle("Tint the glass", isOn: $app.preferences.tintsGlass)
      }
      .listRowBackground(look.surface)

      Section {
        Button("Make Your Own Theme", systemImage: "paintbrush") {
          edit(Choice(id: "", theme: look.theme, name: "My theme"), isCopy: true)
        }
        .buttonStyle(RowButtonStyle())
        Button("Open a Theme File", systemImage: "square.and.arrow.down") { isImporting = true }.buttonStyle(RowButtonStyle())
      } footer: {
        Footnote("Theme files are the desktop app’s: JSON, or Markdown with the JSON in it.")
      }
      .listRowBackground(look.surface)
    }
    .sheet(item: $editing) { draft in
      ThemeEditor(draft: draft).environment(\.look, look).tint(look.accent).foregroundStyle(look.text)
    }
    .fileImporter(isPresented: $isImporting, allowedContentTypes: [.json, .plainText, UTType(filenameExtension: "md") ?? .text]) { result in
      do {
        let url = try result.get()
        let isAllowed = url.startAccessingSecurityScopedResource()
        defer { if isAllowed { url.stopAccessingSecurityScopedResource() } }
        guard let theme = Theme(file: String(decoding: try Data(contentsOf: url), as: UTF8.self), named: url.lastPathComponent) else {
          app.show("That file isn’t a theme", icon: "exclamationmark.triangle")
          return
        }
        withAnimation(look.soft) { app.preferences.add(theme) }
      } catch {
        app.show(error)
      }
    }
    .fileExporter(isPresented: Binding(get: { exported != nil }, set: { if !$0 { exported = nil } }), document: exported, contentType: .json, defaultFilename: exported?.theme.name) { _ in }
  }

  private func edit(_ choice: Choice, isCopy: Bool) {
    var theme = choice.theme
    if isCopy, !choice.id.isEmpty { theme.name = "\(choice.name) copy" } else if isCopy { theme.name = choice.name }
    editing = ThemeDraft(theme: theme, original: isCopy ? nil : choice.name)
  }

  private func swatch(_ color: ThemeColor?, name: String) -> some View {
    let isOn = app.preferences.accent == color
    let shown = color.map { Color($0) } ?? Color(app.preferences.theme(systemIsDark: look.theme.isDark, ignoringAccent: true)[.accent])
    return Button {
      withAnimation(look.soft) { app.preferences.accent = color }
    } label: {
      Circle()
        .fill(shown)
        .frame(width: 30, height: 30)
        .overlay { if color == nil { Image(systemName: "a.circle").foregroundStyle(.white.opacity(0.9)) } }
        .padding(4)
        .overlay { Circle().strokeBorder(isOn ? look.text : .clear, lineWidth: 2) }
    }
    .buttonStyle(.plain)
    .accessibilityLabel(name)
    .accessibilityAddTraits(isOn ? .isSelected : [])
  }
}

extension Preferences {
  func theme(systemIsDark: Bool, ignoringAccent: Bool) -> Theme {
    var plain = self
    if ignoringAccent { plain.accent = nil }
    return plain.theme(systemIsDark: systemIsDark)
  }
}

private struct ThemeCard: View {
  let theme: Theme
  let name: String
  let isOn: Bool
  @Environment(\.look) private var look

  var body: some View {
    VStack(spacing: 7) {
      ZStack(alignment: .topLeading) {
        Color(theme[.background])
        VStack(alignment: .leading, spacing: 5) {
          Capsule().fill(Color(theme[.text])).frame(width: 40, height: 6)
          VStack(alignment: .leading, spacing: 5) {
            Capsule().fill(Color(theme[.textSoft])).frame(width: 52, height: 4)
            Capsule().fill(Color(theme[.muted])).frame(width: 36, height: 4)
          }
          .padding(7)
          .frame(maxWidth: .infinity, alignment: .leading)
          .background(Color(theme[.surface]), in: .rect(cornerRadius: 7))
          Circle().fill(Color(theme[.accent])).frame(width: 13, height: 13).frame(maxWidth: .infinity, alignment: .trailing)
        }
        .padding(10)
      }
      .frame(height: 84)
      .clipShape(.rect(cornerRadius: 16, style: .continuous))
      .overlay { RoundedRectangle(cornerRadius: 16, style: .continuous).strokeBorder(isOn ? look.accent : look.line, lineWidth: isOn ? 2.5 : 1) }
      Text(name).font(look.font(.caption, isOn ? .semibold : .regular)).foregroundStyle(isOn ? look.text : look.muted).lineLimit(1)
    }
    .accessibilityElement(children: .combine)
    .accessibilityAddTraits(isOn ? .isSelected : [])
  }
}

struct ThemeDraft: Identifiable {
  let id = UUID()
  var theme: Theme
  var original: String?
}

private struct ThemeEditor: View {
  @State var draft: ThemeDraft
  @Environment(AppModel.self) private var app
  @Environment(\.look) private var look
  @Environment(\.dismiss) private var dismiss

  var body: some View {
    NavigationStack {
      Form {
        Section {
          ThemeCard(theme: draft.theme, name: draft.theme.name, isOn: false).frame(maxWidth: 170).frame(maxWidth: .infinity)
        }
        .listRowBackground(Color.clear)
        Section("Name") { TextField("My theme", text: $draft.theme.name) }.listRowBackground(look.surface)
        Section {
          ForEach(Theme.Key.allCases) { key in
            ColorPicker(key.label, selection: Binding(get: { Color(draft.theme[key]) }, set: { draft.theme[key] = ThemeColor($0) }), supportsOpacity: false)
          }
        } header: {
          Text("Colors")
        } footer: {
          let contrast = draft.theme[.text].contrast(with: draft.theme[.background])
          if contrast < 4.5 { Label("The text is hard to read on this background.", systemImage: "exclamationmark.triangle.fill").foregroundStyle(.orange) }
        }
        .listRowBackground(look.surface)
      }
      .scrollContentBackground(.hidden)
      .background(look.background)
      .navigationTitle(draft.original == nil ? "New Theme" : "Edit Theme")
      .navigationBarTitleDisplayMode(.inline)
      .toolbar {
        ToolbarItem(placement: .cancellationAction) { Button("Cancel", systemImage: "xmark", role: .cancel) { dismiss() } }
        ToolbarItem(placement: .confirmationAction) {
          Button("Save", systemImage: "checkmark", role: .confirm) {
            // An accent over the theme's would hide the new one.
            app.preferences.accent = nil
            withAnimation(look.soft) { app.preferences.add(draft.theme, replacing: draft.original) }
            dismiss()
          }
        }
      }
    }
  }
}

struct ThemeFile: FileDocument {
  static let readableContentTypes: [UTType] = [.json]
  var theme: Theme
  var text: String

  init(theme: Theme, text: String) { (self.theme, self.text) = (theme, text) }

  init(configuration: ReadConfiguration) throws { throw CocoaError(.featureUnsupported) }

  func fileWrapper(configuration: WriteConfiguration) throws -> FileWrapper { FileWrapper(regularFileWithContents: Data(text.utf8)) }
}

// MARK: - Text and shape

private struct ValueSlider: View {
  let title: String
  @Binding var value: Double
  let range: ClosedRange<Double>
  let step: Double
  let shown: String
  @Environment(\.look) private var look

  var body: some View {
    VStack(alignment: .leading, spacing: 6) {
      HStack {
        Text(title)
        Spacer()
        Text(shown).monospacedDigit().foregroundStyle(look.muted).contentTransition(.numericText())
      }
      Slider(value: $value, in: range, step: step) { Text(title) }
    }
    .padding(.vertical, 2)
  }
}

private struct TextSettings: View {
  @Environment(AppModel.self) private var app
  @Environment(\.look) private var look

  var body: some View {
    @Bindable var app = app
    List {
      Section {
        VStack(alignment: .leading, spacing: look.textSize * (look.lineSpacing - 1) + 4) {
          Text("Notes look like this").font(.system(size: look.textSize * 1.4, weight: .bold, design: look.noteFont.design))
          Text("The quick brown fox jumps over the lazy dog, then writes it down in Markdown.")
            .font(.system(size: look.textSize, design: look.noteFont.design))
            .lineSpacing(look.textSize * (look.lineSpacing - 1))
        }
        .padding(.vertical, 6)
      }
      .listRowBackground(look.page)
      Section("Notes") {
        fontPicker("Font", $app.preferences.noteFont)
        ValueSlider(title: "Text size", value: $app.preferences.fontSize, range: Preferences.fontSizes, step: 1, shown: "\(Int(app.preferences.fontSize))")
        ValueSlider(title: "Line spacing", value: $app.preferences.lineSpacing, range: Preferences.lineSpacings, step: 0.05, shown: "\(Int((app.preferences.lineSpacing * 100).rounded()))%")
      }
      .listRowBackground(look.surface)
      Section {
        fontPicker("Font", $app.preferences.interfaceFont)
      } header: {
        Text("Lists, bars and menus")
      } footer: {
        Footnote("Sizes also follow the text size in the phone’s own settings.")
      }
      .listRowBackground(look.surface)
    }
  }

  private func fontPicker(_ title: String, _ font: Binding<Preferences.Font>) -> some View {
    Picker(title, selection: font) {
      ForEach(Preferences.Font.allCases) { Text($0.label).fontDesign($0.design).tag($0) }
    }
  }
}

private struct ShapeSettings: View {
  @Environment(AppModel.self) private var app
  @Environment(\.look) private var look

  private func percent(_ path: WritableKeyPath<QuicknoteKit.Shape, Int>) -> Binding<Double> {
    Binding(get: { Double(app.preferences.shape[keyPath: path]) }, set: { app.preferences.shape[keyPath: path] = Int($0) })
  }

  var body: some View {
    @Bindable var app = app
    let shape = app.preferences.shape
    List {
      Section("Shape") {
        ValueSlider(title: "Corners", value: percent(\.radius), range: 0...200, step: 10, shown: "\(shape.radius)%")
        ValueSlider(title: "Spacing", value: percent(\.density), range: 80...130, step: 5, shown: "\(shape.density)%")
        ValueSlider(title: "Lines", value: percent(\.lines), range: 0...250, step: 25, shown: shape.lines == 0 ? "None" : "\(shape.lines)%")
        ValueSlider(title: "Shadows", value: percent(\.shadows), range: 0...200, step: 25, shown: shape.shadows == 0 ? "None" : "\(shape.shadows)%")
        Button("Reset") { withAnimation(look.spring) { app.preferences.shape = .standard } }.buttonStyle(RowButtonStyle()).disabled(shape == .standard)
      }
      .listRowBackground(look.surface)
      Section {
        Toggle("Less motion", isOn: $app.preferences.reducesMotion)
        Toggle("Haptics", isOn: $app.preferences.haptics)
      } header: {
        Text("Motion and touch")
      } footer: {
        Footnote("Notes open with a zoom out of their row. With less motion they fade in.")
      }
      .listRowBackground(look.surface)
    }
  }
}

// MARK: - List and home

private struct ListSettings: View {
  @Environment(AppModel.self) private var app
  @Environment(\.look) private var look

  var body: some View {
    @Bindable var app = app
    List {
      Section("Layout") {
        Picker("Layout", selection: $app.preferences.list.layout) {
          ForEach(Preferences.List.Layout.allCases) { Label($0.label, systemImage: $0.icon).tag($0) }
        }
        .pickerStyle(.segmented)
        .accessibilityIdentifier("layout")
        if app.preferences.list.layout != .compact {
          Stepper("Preview lines: \(app.preferences.list.previewLines)", value: $app.preferences.list.previewLines, in: 0...3)
          Toggle("Folder", isOn: $app.preferences.list.showsFolder)
          Toggle("Pictures", isOn: $app.preferences.list.showsThumbnail)
        }
        Toggle("Date", isOn: $app.preferences.list.showsDate)
      }
      .listRowBackground(look.surface)
      Section("Order") {
        Picker("Group by", selection: $app.preferences.list.grouping) { ForEach(Preferences.List.Grouping.allCases) { Text($0.label).tag($0) } }
        Picker("Sort by", selection: $app.preferences.list.sort) { ForEach(Preferences.List.Sort.allCases) { Text($0.label).tag($0) } }
        Toggle("Reversed", isOn: $app.preferences.list.isReversed)
      }
      .listRowBackground(look.surface)
      Section("Swipes") {
        NavigationLink("Swipe right") { ActionPicker(title: "Swipe Right", chosen: $app.preferences.list.leadingSwipe, choices: Preferences.NoteAction.forRows, limit: 3) }
        NavigationLink("Swipe left") { ActionPicker(title: "Swipe Left", chosen: $app.preferences.list.trailingSwipe, choices: Preferences.NoteAction.forRows, limit: 3) }
      }
      .listRowBackground(look.surface)
    }
  }
}

private struct HomeSettings: View {
  @Environment(AppModel.self) private var app
  @Environment(\.look) private var look

  var body: some View {
    @Bindable var app = app
    ActionPicker(
      title: "Home screen", chosen: $app.preferences.home, choices: Preferences.HomeSection.allCases, required: [.notes],
      footer: "Drag to change the order. All notes can move but always stays."
    ) {
      Section {
        Stepper("Tasks and recent notes: \(app.preferences.sectionRows)", value: $app.preferences.sectionRows, in: Preferences.sectionRowCounts)
      }
      .listRowBackground(look.surface)
    }
  }
}

/// Choose from a set and put the chosen ones in order.
struct ActionPicker<Action: ActionLabel, Extra: View>: View {
  let title: String
  @Binding var chosen: [Action]
  let choices: [Action]
  var limit = Int.max
  var required: [Action] = []
  var footer = "Drag to change the order."
  @ViewBuilder var extra: Extra
  @Environment(\.look) private var look

  var body: some View {
    let left = choices.filter { !chosen.contains($0) }
    List {
      Section {
        ForEach(chosen) { action in
          HStack(spacing: 12) {
            Button {
              withAnimation(look.spring) { chosen.removeAll { $0 == action } }
            } label: {
              Image(systemName: "minus.circle.fill").font(.title3).foregroundStyle(required.contains(action) ? look.muted.opacity(0.4) : .red)
            }
            .buttonStyle(.plain)
            .disabled(required.contains(action))
            .accessibilityLabel("Remove \(action.label)")
            Label(action.label, systemImage: action.icon)
          }
        }
        .onMove { chosen.move(fromOffsets: $0, toOffset: $1) }
        if chosen.isEmpty { Text("Nothing here").foregroundStyle(look.muted) }
      } header: {
        Text("Shown")
      } footer: {
        Footnote(footer)
      }
      .listRowBackground(look.surface)
      if !left.isEmpty {
        Section("More") {
          ForEach(left) { action in
            HStack(spacing: 12) {
              Button {
                withAnimation(look.spring) { chosen.append(action) }
              } label: {
                Image(systemName: "plus.circle.fill").font(.title3).foregroundStyle(chosen.count >= limit ? look.muted.opacity(0.4) : .green)
              }
              .buttonStyle(.plain)
              .disabled(chosen.count >= limit)
              .accessibilityLabel("Add \(action.label)")
              Label(action.label, systemImage: action.icon).foregroundStyle(look.textSoft)
            }
          }
        }
        .listRowBackground(look.surface)
      }
      extra
    }
    .environment(\.editMode, .constant(.active))
    .settingsStyle(look)
    .navigationTitle(title)
    .navigationBarTitleDisplayMode(.inline)
  }
}

extension ActionPicker where Extra == EmptyView {
  init(title: String, chosen: Binding<[Action]>, choices: [Action], limit: Int = .max, footer: String = "Drag to change the order.") {
    self.init(title: title, chosen: chosen, choices: choices, limit: limit, required: [], footer: footer) { EmptyView() }
  }
}

private struct BarSettings: View {
  @Environment(AppModel.self) private var app
  @Environment(\.look) private var look

  /// The note bar's buttons: what's there with the keyboard away.
  private let barActions = Preferences.NoteAction.allCases.filter { $0 != .rename }

  var body: some View {
    @Bindable var app = app
    List {
      Section {
        link("Beside the settings button", app.preferences.homeTop) { ActionPicker(title: "Top of the List", chosen: $app.preferences.homeTop, choices: Preferences.HomeAction.allCases, limit: 3) }
        link("Beside the search field", app.preferences.homeBar) { ActionPicker(title: "Bottom of the List", chosen: $app.preferences.homeBar, choices: Preferences.HomeAction.allCases, limit: 3) }
      } header: {
        Text("Notes list")
      }
      .listRowBackground(look.surface)
      Section("Note") {
        link("Bottom left", app.preferences.noteBarLeading) { ActionPicker(title: "Bottom Left", chosen: $app.preferences.noteBarLeading, choices: barActions, limit: 5) }
        link("Bottom right", app.preferences.noteBarTrailing) { ActionPicker(title: "Bottom Right", chosen: $app.preferences.noteBarTrailing, choices: barActions, limit: 3) }
        link("Beside the menu", app.preferences.noteTop) { ActionPicker(title: "Top Right", chosen: $app.preferences.noteTop, choices: barActions, limit: 3) }
        link("The ⋯ menu", app.preferences.noteMenu) { ActionPicker(title: "The Menu", chosen: $app.preferences.noteMenu, choices: Preferences.NoteAction.allCases) }
      }
      .listRowBackground(look.surface)
      Section("Over the keyboard") {
        link("Formatting", app.preferences.formatBar) { ActionPicker(title: "Formatting", chosen: $app.preferences.formatBar, choices: Preferences.FormatAction.allCases) }
      }
      .listRowBackground(look.surface)
      Section {
        Button("Reset All Bars", role: .destructive) {
          let standard = Preferences()
          withAnimation(look.spring) {
            app.preferences.homeTop = standard.homeTop
            app.preferences.homeBar = standard.homeBar
            app.preferences.noteBarLeading = standard.noteBarLeading
            app.preferences.noteBarTrailing = standard.noteBarTrailing
            app.preferences.noteTop = standard.noteTop
            app.preferences.noteMenu = standard.noteMenu
            app.preferences.formatBar = standard.formatBar
          }
        }
        .buttonStyle(RowButtonStyle())
      }
      .listRowBackground(look.surface)
    }
  }

  private func link<Action: ActionLabel>(_ title: String, _ actions: [Action], @ViewBuilder _ picker: @escaping () -> some View) -> some View {
    NavigationLink {
      picker()
    } label: {
      VStack(alignment: .leading, spacing: 7) {
        Text(title)
        HStack(spacing: 11) {
          if actions.isEmpty { Text("Nothing").font(.footnote) }
          ForEach(actions.prefix(9)) { Image(systemName: $0.icon).font(.footnote) }
        }
        .foregroundStyle(look.muted)
      }
    }
  }
}

// MARK: - Editor, vaults, about

private struct EditorSettings: View {
  @Environment(AppModel.self) private var app
  @Environment(\.look) private var look

  var body: some View {
    @Bindable var app = app
    List {
      Section {
        Picker("Markdown marks", selection: $app.preferences.markdownDisplay) {
          Text("Near the caret").tag(Preferences.MarkdownDisplay.nearCaret)
          Text("Never").tag(Preferences.MarkdownDisplay.hidden)
          Text("Always, as plain source").tag(Preferences.MarkdownDisplay.source)
        }
        .pickerStyle(.inline)
        .labelsHidden()
      } header: {
        Text("Show Markdown marks")
      } footer: {
        Footnote("Marks are the ** and # that format the text. Notes stay Markdown files either way.")
      }
      .listRowBackground(look.surface)
      Section {
        Picker("Block menu opens with", selection: $app.preferences.blockTrigger) { ForEach(Preferences.blockTriggers, id: \.self) { Text($0).tag($0) } }
        Toggle("Check spelling", isOn: $app.preferences.spellcheck)
        Toggle("Correct while typing", isOn: $app.preferences.autocorrect)
      } header: {
        Text("Writing")
      }
      .listRowBackground(look.surface)
      Section {
        Toggle("Load web pages right away", isOn: $app.preferences.loadsEmbeds)
      } footer: {
        Footnote("Off, a page or a video in a note loads when you tap it, so its site doesn’t hear from your phone before.")
      }
      .listRowBackground(look.surface)
      Section {
        LabeledContent("Daily notes folder") {
          TextField("Journal", text: $app.preferences.dailyFolder).multilineTextAlignment(.trailing).autocorrectionDisabled()
        }
        Toggle("New notes go in the open folder", isOn: $app.preferences.newNotesInFolder)
      } footer: {
        Footnote("Quick capture and the calendar write in the day’s note, like \(app.preferences.dailyFolder)/\(AppModel.day()).")
      }
      .listRowBackground(look.surface)
    }
  }
}

private struct VaultSettings: View {
  @Environment(AppModel.self) private var app
  @Environment(\.look) private var look
  @State private var deleting: VaultList.Vault?

  var body: some View {
    List {
      Section {
        ForEach(app.vaults.vaults) { vault in
          Button {
            app.openVault(vault.id)
          } label: {
            HStack {
              VStack(alignment: .leading, spacing: 2) {
                Text(vault.name)
                Text(app.sync.settings.links[vault.id].map { "Syncs with “\($0.name)”" } ?? "On this phone only").font(look.font(.footnote)).foregroundStyle(look.muted)
              }
              Spacer()
              if vault.id == app.vaults.openID { Image(systemName: "checkmark").foregroundStyle(look.accent) }
            }
            .contentShape(.rect)
          }
          .foregroundStyle(look.text)
          .swipeActions {
            Button("Delete", systemImage: "trash", role: .destructive) { deleting = vault }
            Button("Rename", systemImage: "pencil") { app.prompt = .renameVault(id: vault.id, name: vault.name) }.tint(.teal)
          }
          .contextMenu {
            Button("Rename", systemImage: "pencil") { app.prompt = .renameVault(id: vault.id, name: vault.name) }
            Button("Delete", systemImage: "trash", role: .destructive) { deleting = vault }
          }
        }
        Button("New Vault", systemImage: "plus") { app.prompt = .newVault }.buttonStyle(RowButtonStyle())
      } footer: {
        Footnote("Each vault is a folder of Markdown files. You can see them in the Files app, under On My iPhone → Quicknote.")
      }
      .listRowBackground(look.surface)
    }
    .confirmationDialog("Delete “\(deleting?.name ?? "")” from this phone?", isPresented: Binding(get: { deleting != nil }, set: { if !$0 { deleting = nil } }), titleVisibility: .visible, presenting: deleting) { vault in
      Button("Delete Vault", role: .destructive) { Task { await app.deleteVault(vault.id) } }
    } message: { vault in
      Text(app.sync.settings.links[vault.id] == nil ? "Its notes are only on this phone. This can’t be undone." : "The notes stay on the server and on your other devices.")
    }
  }
}

private struct AboutView: View {
  @Environment(\.look) private var look

  private var version: String {
    let info = Bundle.main.infoDictionary
    return "\(info?["CFBundleShortVersionString"] as? String ?? "") (\(info?["CFBundleVersion"] as? String ?? ""))"
  }

  var body: some View {
    List {
      Section {
        VStack(spacing: 10) {
          Image("Logo").resizable().scaledToFit().frame(width: 84, height: 84)
          Text("Quicknote").font(look.font(.title2, .bold))
          Text("Version \(version)").foregroundStyle(look.muted)
        }
        .frame(maxWidth: .infinity)
        .padding(.vertical, 12)
      }
      .listRowBackground(Color.clear)
      Section {
        Link(destination: URL(string: "https://github.com/l12-krts/quicknote")!) { Label("Source code", systemImage: "chevron.left.forwardslash.chevron.right") }
        Link(destination: URL(string: "https://github.com/mgriebling/SwiftMath")!) { Label("Formulas by SwiftMath (MIT)", systemImage: "function") }
      }
      .listRowBackground(look.surface)
    }
  }
}
