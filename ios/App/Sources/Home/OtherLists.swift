import QuicknoteKit
import SwiftUI

/// What the search field found, the best first.
struct SearchResults: View {
  let query: String
  let notes: [Note]
  @Environment(AppModel.self) private var app
  @Environment(\.look) private var look
  @State private var results: [NoteSearch.Result]?

  var body: some View {
    Group {
      if let results {
        if results.isEmpty {
          ContentUnavailableView.search(text: query).bareRow(top: 40)
        } else {
          SectionTitle("\(results.count) \(results.count == 1 ? "result" : "results")")
          ForEach(Array(results.enumerated()), id: \.element.id) { index, result in
            if let note = app.store?.note(result.id) {
              ResultRow(note: note, result: result, place: RowPlace(index, of: results.count))
            }
          }
        }
      }
    }
    .task(id: SearchKey(query: query, version: app.store?.version ?? 0)) {
      guard let searcher = app.store?.searcher else { return }
      let found = await searcher.search(notes, for: query)
      if !Task.isCancelled { withAnimation(look.soft) { results = found } }
    }
  }

  private struct SearchKey: Equatable {
    var query: String
    var version: Int
  }
}

private struct ResultRow: View {
  let note: Note
  let result: NoteSearch.Result
  let place: RowPlace
  @Environment(AppModel.self) private var app
  @Environment(\.look) private var look
  @Environment(\.zoomSpace) private var zoom

  var body: some View {
    let source = "search/\(note.id)"
    Button {
      app.open(note.id, from: source)
    } label: {
      VStack(alignment: .leading, spacing: 3) {
        Text(highlighted(note.title, result.titleOffsets.map { $0..<$0 + 1 })).font(look.font(.headline)).lineLimit(1)
        if let excerpt = result.excerpt {
          Text(highlighted(excerpt.text, excerpt.ranges)).font(look.font(.subheadline)).foregroundStyle(look.muted).lineLimit(2)
        }
        Label(note.folder.isEmpty ? "Notes" : note.folder, systemImage: "folder")
          .labelStyle(TightLabelStyle())
          .font(look.font(.footnote))
          .foregroundStyle(look.muted)
      }
      .frame(maxWidth: .infinity, alignment: .leading)
    }
    .buttonStyle(CardRowStyle(place: place))
    .zoomSource(source, in: zoom, corner: look.cardCorner, color: look.surface)
    .contextMenu { NoteMenu(note: note) }
    .bareRow()
  }

  /// `ranges` in UTF-16.
  private func highlighted(_ text: String, _ ranges: [Range<Int>]) -> AttributedString {
    var out = AttributedString(text)
    let count = text.utf16.count
    for range in ranges where range.lowerBound >= 0 && range.upperBound <= count {
      let from = String.Index(utf16Offset: range.lowerBound, in: text)
      let to = String.Index(utf16Offset: range.upperBound, in: text)
      guard let start = AttributedString.Index(from, within: out), let end = AttributedString.Index(to, within: out), start < end else { continue }
      out[start..<end].foregroundColor = look.accent
    }
    return out
  }
}

/// A screen with a big title, a list and the bottom bar, for the lists below the
/// first one.
private struct ListScreen<Content: View, Menu: View>: View {
  let title: String
  let subtitle: String
  var showsCompose = true
  @ViewBuilder var content: Content
  @ViewBuilder var menu: Menu
  @Environment(AppModel.self) private var app
  @Environment(\.look) private var look
  @Environment(\.zoomSpace) private var zoom
  @State private var isTitleHidden = false

  var body: some View {
    List {
      VStack(alignment: .leading, spacing: 2) {
        Text(title).font(look.font(.largeTitle, .bold)).accessibilityAddTraits(.isHeader)
        if !subtitle.isEmpty { Text(subtitle).font(look.font(.subheadline, .medium)).foregroundStyle(look.muted).contentTransition(.numericText()) }
      }
      .padding(.horizontal, 4)
      .bareRow(top: 2)
      content
      Color.clear.frame(height: 24).bareRow()
    }
    .cardList(look)
    .animation(look.spring, value: app.store?.version)
    .onScrollGeometryChange(for: Bool.self) { $0.contentOffset.y + $0.contentInsets.top > 40 } action: { _, isPast in
      withAnimation(.easeOut(duration: 0.2)) { isTitleHidden = isPast }
    }
    .navigationTitle(title)
    .navigationBarTitleDisplayMode(.inline)
    .toolbar {
      ToolbarItem(placement: .principal) { Text(title).font(look.font(.headline)).opacity(isTitleHidden ? 1 : 0) }
      ToolbarItem(placement: .topBarTrailing) { menu }
      if showsCompose, let zoom {
        ToolbarSpacer(.flexible, placement: .bottomBar)
        ToolbarItem(placement: .bottomBar) {
          Button("New note", systemImage: "square.and.pencil") { app.newNote(from: "compose/\(title)") }
        }
        .matchedTransitionSource(id: "compose/\(title)", in: zoom)
      }
    }
  }
}

private func noteCount(_ count: Int) -> String { "\(count) \(count == 1 ? "Note" : "Notes")" }

struct FolderView: View {
  let folder: String
  @Environment(AppModel.self) private var app

  var body: some View {
    if let store = app.store {
      let notes = store.notes(in: folder)
      ListScreen(title: VaultPath.name(folder), subtitle: noteCount(notes.count)) {
        FoldersSection(parent: folder, store: store)
        NoteRows(notes: notes, scope: "folder/\(folder)")
      } menu: {
        Menu {
          ViewOptionsMenu()
          Divider()
          FolderMenu(folder: folder)
        } label: {
          Label("More", systemImage: "ellipsis")
        }
      }
    }
  }
}

struct TagView: View {
  let tag: String
  @Environment(AppModel.self) private var app

  var body: some View {
    if let store = app.store {
      let ids = store.index.tags.first { $0.name.lowercased() == tag.lowercased() }?.notes ?? []
      let notes = store.list.filter { ids.contains($0.id) }
      ListScreen(title: "#\(tag)", subtitle: noteCount(notes.count), showsCompose: false) {
        NoteRows(notes: notes, scope: "tag/\(tag)")
      } menu: {
        Menu { ViewOptionsMenu() } label: { Label("View options", systemImage: "ellipsis") }
      }
    }
  }
}

/// Every open task, by the note it's in.
struct TasksView: View {
  @Environment(AppModel.self) private var app
  @Environment(\.look) private var look

  private struct Group: Identifiable {
    var id: String
    var title: String
    var tasks: [NoteIndex.TaskEntry]
  }

  var body: some View {
    if let store = app.store {
      let all = store.index.openTasks
      let groups = Dictionary(grouping: all, by: \.noteID)
        .compactMap { id, tasks in store.note(id).map { (note: $0, tasks: tasks) } }
        .sorted { $0.note.modified > $1.note.modified }
        .map { Group(id: $0.note.id, title: $0.note.title, tasks: $0.tasks) }
      ListScreen(title: "Tasks", subtitle: "\(all.count) open", showsCompose: false) {
        ForEach(groups) { group in
          SectionTitle(group.title)
          ForEach(Array(group.tasks.enumerated()), id: \.element.id) { index, entry in
            TaskRow(entry: entry, place: RowPlace(index, of: group.tasks.count), source: "all-tasks/\(entry.id)")
          }
        }
        if all.isEmpty { ContentUnavailableView("Nothing to Do", systemImage: "checklist", description: Text("Tasks from your notes show up here.")).bareRow(top: 60) }
      } menu: {
        Button("New task", systemImage: "plus") { app.prompt = .newTask }
      }
    }
  }
}

/// Deleted notes, kept in the vault's trash for a while.
struct TrashView: View {
  @Environment(AppModel.self) private var app
  @Environment(\.look) private var look
  @State private var files: [VaultFolder.TrashedFile]?

  var body: some View {
    ListScreen(title: "Recently Deleted", subtitle: "Notes are kept for 30 days", showsCompose: false) {
      if let files {
        if files.isEmpty {
          ContentUnavailableView("Nothing Here", systemImage: "trash").bareRow(top: 60)
        } else {
          Color.clear.frame(height: 14).bareRow()
          ForEach(Array(files.enumerated()), id: \.element.id) { index, file in
            HStack(spacing: 12) {
              VStack(alignment: .leading, spacing: 2) {
                Text(file.title).font(look.font(.headline)).lineLimit(1)
                Text("Deleted \(rowDate(file.deleted))").font(look.font(.subheadline)).foregroundStyle(look.muted)
              }
              Spacer()
              Button("Restore") {
                app.attempt {
                  try await app.store?.restore(file)
                  await load()
                }
              }
              .buttonStyle(.bordered)
              .buttonBorderShape(.capsule)
            }
            .cardRow(RowPlace(index, of: files.count))
            .bareRow()
          }
        }
      }
    } menu: {
      EmptyView()
    }
    .task(id: app.store?.version) { await load() }
  }

  private func load() async {
    let found = await app.store?.trashedNotes() ?? []
    withAnimation(look.spring) { files = found }
  }
}

/// Where to move a note or a folder.
struct FolderPicker: View {
  enum Item: Hashable {
    case note(String), folder(String)
  }

  let moving: Item
  @Environment(AppModel.self) private var app
  @Environment(\.look) private var look
  @Environment(\.dismiss) private var dismiss
  @State private var newName = ""
  @State private var isNaming = false

  private var current: String {
    switch moving {
    case .note(let id): app.store?.note(id)?.folder ?? ""
    case .folder(let path): VaultPath.parent(path)
    }
  }

  private var folders: [String] {
    let all = app.store?.folders ?? []
    guard case .folder(let path) = moving else { return all }
    // Not into itself.
    return all.filter { $0 != path && !VaultPath.isInside($0, folder: path) }
  }

  var body: some View {
    NavigationStack {
      List {
        row("", name: app.vaultName, icon: "tray.full", depth: 0)
        ForEach(folders, id: \.self) { folder in
          row(folder, name: VaultPath.name(folder), icon: "folder", depth: folder.filter { $0 == "/" }.count + 1)
        }
      }
      .scrollContentBackground(.hidden)
      .background(look.background)
      .navigationTitle(title)
      .navigationBarTitleDisplayMode(.inline)
      .toolbar {
        ToolbarItem(placement: .cancellationAction) { Button("Cancel", systemImage: "xmark", role: .cancel) { dismiss() } }
        ToolbarItem(placement: .topBarTrailing) { Button("New folder", systemImage: "folder.badge.plus") { isNaming = true } }
      }
      .alert("New Folder", isPresented: $isNaming) {
        TextField("Name", text: $newName)
        Button("Cancel", role: .cancel) {}
        Button("Create and Move") {
          let name = newName
          app.attempt {
            guard let folder = try await app.store?.createFolder(name) else { return }
            move(to: folder)
          }
        }
      }
    }
    .presentationDetents([.medium, .large])
  }

  private var title: String {
    switch moving {
    case .note(let id): "Move “\(app.store?.note(id)?.title ?? "")”"
    case .folder(let path): "Move “\(VaultPath.name(path))”"
    }
  }

  private func row(_ folder: String, name: String, icon: String, depth: Int) -> some View {
    Button {
      move(to: folder)
    } label: {
      HStack {
        Label(name, systemImage: icon)
        Spacer()
        if folder == current { Image(systemName: "checkmark").foregroundStyle(look.accent) }
      }
      .padding(.leading, CGFloat(depth) * 18)
    }
    .foregroundStyle(look.text)
    .disabled(folder == current)
    .listRowBackground(look.surface)
  }

  private func move(to folder: String) {
    app.attempt {
      switch moving {
      case .note(let id): try await app.store?.move(id, to: folder)
      case .folder(let path):
        guard let new = try await app.store?.moveFolder(path, to: VaultPath.join(folder, VaultPath.name(path))) else { return }
        app.path = app.path.map { if case .folder(let open) = $0, open == path { .folder(new) } else { $0 } }
      }
    }
    dismiss()
  }
}
