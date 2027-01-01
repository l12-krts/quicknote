import QuicknoteKit
import SwiftUI
import UIKit

/// The first screen: the vault's name, then its sections, then every note.
struct HomeView: View {
  @Environment(AppModel.self) private var app
  @Environment(\.look) private var look
  @State private var search = ""
  @State private var results: [NoteSearch.Result]?

  /// The compose button alone at the end of the bar.
  private var hasComposeButton: Bool { app.preferences.homeBar == [.newNote] }
  private var isSearching: Bool { !search.trimmingCharacters(in: .whitespaces).isEmpty }

  var body: some View {
    List {
      if !isSearching { HomeHeader().bareRow(top: 8, bottom: 0) }
      if let store = app.store, store.isLoaded {
        if isSearching {
          SearchResults(query: search, results: results)
        } else {
          if let status = app.status, status.needsAttention { AttentionRow(status: status).bareRow(top: 16) }
          ForEach(app.preferences.home) { section in
            HomeSectionView(section: section, store: store)
          }
          Color.clear.frame(height: 24).bareRow()
        }
      }
    }
    .cardList(look)
    .overlay(alignment: .top) { BarCover() }
    .overlay { if hasComposeButton { ComposeSource(id: "compose") } }
    .background { NavigationReader(navigator: app.navigator).accessibilityHidden(true) }
    .animation(look.spring, value: app.store?.version)
    .animation(look.spring, value: app.preferences.list)
    .animation(look.spring, value: app.preferences.home)
    .overlay {
      if let store = app.store, store.isLoaded, store.list.isEmpty, !isSearching { EmptyVault() }
      if app.store?.isLoaded == false { ProgressView().controlSize(.large) }
    }
    .refreshable {
      app.sync.syncNow(app.store?.id)
      await app.store?.refresh()
    }
    .searchable(text: $search, prompt: "Search")
    // The bar at the top would go, and the list jump up into its place.
    .searchPresentationToolbarBehavior(.avoidHidingContent)
    .navigationTitle(app.vaultName)
    .toolbar(removing: .title)
    .navigationBarTitleDisplayMode(.inline)
    .toolbar {
      ToolbarItem(placement: .topBarLeading) { VaultMenu() }
        .sharedBackgroundVisibility(.hidden)
      if !app.preferences.homeTop.isEmpty {
        ToolbarItemGroup(placement: .topBarTrailing) {
          ForEach(app.preferences.homeTop) { HomeActionButton(action: $0) }
        }
        ToolbarSpacer(.fixed, placement: .topBarTrailing)
      }
      ToolbarItem(placement: .topBarTrailing) {
        Button("Settings and Customize", systemImage: "slider.horizontal.3") { app.sheet = .settings(nil) }
          .tint(look.text)
          .accessibilityIdentifier("settings")
      }
      DefaultToolbarItem(kind: .search, placement: .bottomBar)
      ToolbarSpacer(.flexible, placement: .bottomBar)
      if hasComposeButton {
        ToolbarItem(placement: .bottomBar) { HomeActionButton(action: .newNote, source: "compose") }
      } else {
        ToolbarItemGroup(placement: .bottomBar) {
          ForEach(app.preferences.homeBar) { HomeActionButton(action: $0) }
        }
      }
    }
    .task(id: SearchKey(query: isSearching ? search : "", vault: app.store?.id, version: app.store?.version)) {
      guard isSearching, let store = app.store else {
        results = nil
        return
      }
      let found = await store.searcher.search(store.list, for: search)
      if !Task.isCancelled { withAnimation(look.soft) { results = found } }
    }
    .task(id: app.store?.version) {
      // The links, tags and tasks follow a little behind the notes.
      try? await Task.sleep(for: .milliseconds(150))
      if !Task.isCancelled { await app.store?.updateIndex() }
    }
  }
}

/// Where a new note grows out of: right behind the compose button. The button
/// itself leaves with its bar halfway through, and the zoom would stop there.
struct ComposeSource: View {
  let id: String
  @Environment(\.zoomSpace) private var zoom

  var body: some View {
    Color.clear
      .overlay(alignment: .bottomTrailing) {
        if let zoom {
          Color.clear
            .frame(width: 48, height: 48)
            .matchedTransitionSource(id: id, in: zoom) { $0.clipShape(.rect(cornerRadius: 24)) }
            .padding(28)
        }
      }
      .ignoresSafeArea()
      .allowsHitTesting(false)
      .accessibilityHidden(true)
  }
}

private struct SearchKey: Equatable {
  var query: String
  var vault: String?
  var version: Int?
}

struct HomeActionButton: View {
  let action: Preferences.HomeAction
  var source: String?
  @Environment(AppModel.self) private var app
  @Environment(\.look) private var look

  var body: some View {
    if action == .viewOptions {
      Menu { ViewOptionsMenu() } label: { Label(action.label, systemImage: action.icon) }
        .tint(look.text)
    } else if action == .newNote {
      AccentButton(action.label, icon: action.icon) { run() }
        .accessibilityIdentifier(action.rawValue)
    } else {
      Button(action.label, systemImage: action.icon) { run() }
        .tint(look.text)
        .accessibilityIdentifier(action.rawValue)
    }
  }

  private func run() {
    switch action {
    case .newNote: app.newNote(from: source)
    case .dailyNote: app.openDailyNote()
    case .newTask: app.prompt = .newTask
    case .newFolder: app.prompt = .newFolder(parent: "")
    case .graph: app.go(.graph)
    case .viewOptions: break
    case .syncNow:
      app.sync.syncNow()
      app.show(app.status == nil ? "This vault doesn’t sync yet" : "Syncing…", icon: "arrow.triangle.2.circlepath")
    }
  }
}

/// Sorting and layout, right from a bar.
struct ViewOptionsMenu: View {
  @Environment(AppModel.self) private var app

  var body: some View {
    @Bindable var app = app
    Picker("Layout", selection: $app.preferences.list.layout) {
      ForEach(Preferences.List.Layout.allCases) { Label($0.label, systemImage: $0.icon).tag($0) }
    }
    Picker("Group by", selection: $app.preferences.list.grouping) {
      ForEach(Preferences.List.Grouping.allCases) { Text($0.label).tag($0) }
    }
    .pickerStyle(.menu)
    Picker("Sort by", selection: $app.preferences.list.sort) {
      ForEach(Preferences.List.Sort.allCases) { Text($0.label).tag($0) }
    }
    .pickerStyle(.menu)
    Toggle("Reversed", isOn: $app.preferences.list.isReversed)
  }
}

extension Preferences.List.Layout {
  var label: String {
    switch self {
    case .list: "List"
    case .compact: "Compact"
    case .gallery: "Gallery"
    }
  }

  var icon: String {
    switch self {
    case .list: "list.bullet"
    case .compact: "list.dash"
    case .gallery: "square.grid.2x2"
    }
  }
}

extension Preferences.List.Grouping {
  var label: String {
    switch self {
    case .date: "Date"
    case .folder: "Folder"
    case .none: "Nothing"
    }
  }
}

extension Preferences.List.Sort {
  var label: String {
    switch self {
    case .modified: "Last edited"
    case .created: "Created"
    case .title: "Title"
    }
  }
}

/// Hides the rows behind the bar, because the vault's name has no glass under
/// it. The system's own hard edge would do, but it keeps the status bar and the
/// buttons in their old colors when the phone changes between light and dark.
private struct BarCover: View {
  @Environment(\.look) private var look

  var body: some View {
    GeometryReader { proxy in
      VStack(spacing: 0) {
        look.background.frame(height: proxy.safeAreaInsets.top)
        LinearGradient(colors: [look.background, look.background.opacity(0)], startPoint: .top, endPoint: .bottom).frame(height: 8)
      }
      .offset(y: -proxy.safeAreaInsets.top)
    }
    .allowsHitTesting(false)
    .accessibilityHidden(true)
  }
}

/// The vault's name, which is also the menu that switches vaults. It stands in
/// the bar, on a line with the settings button.
private struct VaultMenu: View {
  @Environment(AppModel.self) private var app
  @Environment(\.look) private var look

  var body: some View {
    Menu {
      Picker("Vault", selection: Binding(get: { app.vaults.openID ?? "" }, set: { app.openVault($0) })) {
        ForEach(app.vaults.vaults) { vault in
          Label(vault.name, systemImage: app.sync.settings.links[vault.id] == nil ? "folder" : "folder.badge.gearshape").tag(vault.id)
        }
      }
      .pickerStyle(.inline)
      Divider()
      Button("New vault…", systemImage: "plus") { app.prompt = .newVault }
      Button("Manage vaults…", systemImage: "slider.horizontal.3") { app.sheet = .settings(.vaults) }
    } label: {
      HStack(spacing: 8) {
        Text(app.vaultName)
          .font(look.font(.largeTitle, .bold))
          .lineLimit(1)
          .minimumScaleFactor(0.6)
          .frame(width: nameWidth, alignment: .leading)
          .fixedSize(horizontal: false, vertical: true)
        Image(systemName: "chevron.down")
          .font(.system(size: 15, weight: .semibold))
          .foregroundStyle(look.muted.opacity(0.6))
      }
      .foregroundStyle(look.text)
      .contentShape(.rect)
    }
    .tint(look.text)
    // In line with the list's titles, which start further left than the bar's text.
    .padding(.leading, -10)
    .accessibilityLabel("\(app.vaultName), switch vault")
    .accessibilityIdentifier("vault-menu")
  }

  /// The bar gives its items as little width as they take, and the name would
  /// shrink. So it asks for its own width, up to what the other buttons leave.
  private var nameWidth: CGFloat {
    let size = UIFont.preferredFont(forTextStyle: .largeTitle).pointSize
    var font = UIFont.systemFont(ofSize: size, weight: .bold)
    if let designed = font.fontDescriptor.withDesign(app.preferences.interfaceFont.uiDesign) { font = UIFont(descriptor: designed, size: size) }
    let width = (app.vaultName as NSString).size(withAttributes: [.font: font]).width
    return min(ceil(width) + 2, max(100, 240 - 48 * CGFloat(app.preferences.homeTop.count)))
  }
}

/// How many notes there are, and how their sync is doing.
private struct HomeHeader: View {
  @Environment(AppModel.self) private var app
  @Environment(\.look) private var look

  var body: some View {
    Group {
      if let store = app.store, store.isLoaded { subtitle(store) } else { Text(" ").font(look.font(.subheadline, .medium)) }
    }
    .padding(.horizontal, 4)
    .frame(maxWidth: .infinity, alignment: .leading)
  }

  private func subtitle(_ store: VaultStore) -> some View {
    TimelineView(.periodic(from: .now, by: 30)) { context in
      HStack(spacing: 6) {
        let count = store.list.count
        Text("\(count) \(count == 1 ? "Note" : "Notes")").contentTransition(.numericText())
        if let status = app.status {
          let summary = status.summary(now: context.date)
          Text("·")
          SyncBadge(tone: summary.tone)
          Text(summary.label).lineLimit(1).contentTransition(.opacity)
        }
        if store.saveError != nil { Label("Not saved", systemImage: "exclamationmark.triangle.fill").foregroundStyle(look.danger) }
      }
      .font(look.font(.subheadline, .medium))
      .foregroundStyle(look.muted)
    }
    .accessibilityElement(children: .combine)
    .accessibilityIdentifier("home-status")
  }
}

struct SyncBadge: View {
  let tone: SyncStatus.Tone
  @Environment(\.look) private var look

  var body: some View {
    ZStack {
      // Two images, or the one that comes after would still be turning.
      if tone == .busy {
        Image(systemName: icon)
          .symbolEffect(.rotate, options: .repeat(.continuous), isActive: !look.reducesMotion)
          .transition(.opacity)
      } else {
        Image(systemName: icon)
          .contentTransition(.symbolEffect(.replace))
          .transition(.opacity)
      }
    }
    .foregroundStyle(color)
    .font(.caption.weight(.semibold))
    .animation(.easeOut(duration: 0.2), value: tone)
    .accessibilityHidden(true)
  }

  private var icon: String {
    switch tone {
    case .ok: "checkmark.circle.fill"
    case .busy: "arrow.triangle.2.circlepath"
    case .muted: "icloud.slash"
    case .warning: "exclamationmark.circle.fill"
    case .error: "exclamationmark.triangle.fill"
    }
  }

  private var color: Color {
    switch tone {
    case .ok: .green
    case .busy, .muted: look.muted
    case .warning: .orange
    case .error: look.danger
    }
  }
}

/// Conflicts and held deletes wait for an answer.
private struct AttentionRow: View {
  let status: SyncStatus
  @Environment(AppModel.self) private var app
  @Environment(\.look) private var look

  var body: some View {
    Button {
      app.sheet = status.conflicts.isEmpty ? .heldDeletes : .conflicts
    } label: {
      HStack(spacing: 12) {
        Image(systemName: "exclamationmark.circle.fill").font(.title3).foregroundStyle(.orange)
        VStack(alignment: .leading, spacing: 2) {
          Text(title).font(look.font(.headline))
          Text(detail).font(look.font(.subheadline)).foregroundStyle(look.muted)
        }
        Spacer()
        Image(systemName: "chevron.right").font(.footnote.weight(.semibold)).foregroundStyle(look.muted)
      }
    }
    .buttonStyle(CardRowStyle(place: .only))
  }

  private var title: String {
    if status.conflicts.isEmpty { return "\(status.held?.count ?? 0) deletes on hold" }
    return status.conflicts.count == 1 ? "1 note was changed in two places" : "\(status.conflicts.count) notes were changed in two places"
  }

  private var detail: String { status.conflicts.isEmpty ? "Delete them on every device?" : "Both versions are safe. Choose what to keep." }
}

private struct EmptyVault: View {
  @Environment(AppModel.self) private var app
  @Environment(\.look) private var look

  var body: some View {
    ContentUnavailableView {
      Label("No Notes", systemImage: "note.text")
    } description: {
      Text("Tap the compose button to write your first one.")
    }
    .foregroundStyle(look.muted)
    .allowsHitTesting(false)
  }
}
