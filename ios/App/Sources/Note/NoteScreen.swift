import QuicknoteKit
import SwiftUI
import UIKit

/// One note, open for writing.
struct NoteScreen: View {
  let app: AppModel
  let store: VaultStore
  let noteID: String
  let isNew: Bool
  @State private var editor: EditorController?
  @State private var sheet: NoteSheet?
  @Environment(\.look) private var look
  @Environment(\.zoomSpace) private var zoom

  enum NoteSheet: String, Identifiable {
    case outline, mentions, info, format
    var id: String { rawValue }
  }

  var body: some View {
    ZStack {
      look.page.ignoresSafeArea()
      if let editor {
        EditorView(editor: editor, look: look)
          .modifier(NoteChrome(editor: editor, state: editor.state, sheet: $sheet, isGone: store.note(noteID) == nil && store.version > 0))
      }
    }
    .navigationBarTitleDisplayMode(.inline)
    .onAppear {
      guard editor == nil else { return }
      let editor = EditorController(app: app, store: store, noteID: noteID, look: look)
      self.editor = editor
    }
    // Not sooner: the keyboard coming up would stop the zoom halfway.
    .background { if isNew { DidAppear { editor?.startTitle() }.accessibilityHidden(true) } }
    .onChange(of: store.version) { editor?.storeChanged() }
    .onChange(of: app.preferences) { editor?.applyPreferences() }
    .onDisappear {
      // Also when another note opens on top of this one.
      guard let editor else { return }
      editor.flush()
      if !app.path.contains(where: { if case .note(noteID, _, _) = $0 { true } else { false } }) {
        Task {
          await editor.titleSaved()
          await store.settle(noteID)
        }
      }
    }
  }
}

/// Does something once, when its screen has finished opening and stands still.
/// `onAppear` comes when it starts to open, and `viewDidAppear` while the zoom
/// is still settling: the keyboard loading then freezes it just short of its end.
private struct DidAppear: UIViewControllerRepresentable {
  let action: () -> Void

  final class Controller: UIViewController {
    var action: (() -> Void)?
    private var waiting: Task<Void, Never>?

    override func viewDidAppear(_ animated: Bool) {
      super.viewDidAppear(animated)
      guard action != nil, waiting == nil else { return }
      waiting = Task { [weak self] in
        await self?.standStill()
        guard !Task.isCancelled, let self else { return }
        action?()
        action = nil
      }
    }

    override func viewWillDisappear(_ animated: Bool) {
      super.viewWillDisappear(animated)
      waiting?.cancel()
      waiting = nil
    }

    /// Returns once the screen has been in one place for a moment, or after a
    /// second and a half at the latest.
    private func standStill() async {
      let clock = ContinuousClock()
      let start = clock.now
      var place = placeOnScreen
      var since = start
      while clock.now - start < .seconds(1.5), clock.now - since < .seconds(0.25) {
        do { try await Task.sleep(for: .milliseconds(16)) } catch { return }
        let now = placeOnScreen
        if let now, let before = place, abs(now.minX - before.minX) < 0.1, abs(now.minY - before.minY) < 0.1, abs(now.width - before.width) < 0.1 { continue }
        place = now
        since = clock.now
      }
    }

    /// Where the view is drawn right now, halfway through an animation too.
    private var placeOnScreen: CGRect? {
      guard let layer = view.layer.presentation(), let window = view.window?.layer.presentation() else { return nil }
      return layer.convert(layer.bounds, to: window)
    }
  }

  func makeUIViewController(context: Context) -> Controller {
    let controller = Controller()
    controller.action = action
    controller.view.isUserInteractionEnabled = false
    return controller
  }

  func updateUIViewController(_ controller: Controller, context: Context) {}
}

/// The text view, under the bars and around the keyboard.
private struct EditorView: View {
  let editor: EditorController
  let look: Look

  var body: some View {
    GeometryReader { proxy in
      TextViewHost(editor: editor, look: look, insets: proxy.safeAreaInsets)
        .ignoresSafeArea()
    }
  }
}

private struct TextViewHost: UIViewRepresentable {
  let editor: EditorController
  let look: Look
  let insets: EdgeInsets

  func makeUIView(context: Context) -> NoteTextView { editor.textView }

  func updateUIView(_ view: NoteTextView, context: Context) {
    editor.apply(look)
    editor.setInsets(UIEdgeInsets(top: insets.top, left: 0, bottom: insets.bottom, right: 0))
  }
}

/// The bars, the sheets and the pickers of a note.
private struct NoteChrome: ViewModifier {
  let editor: EditorController
  @Bindable var state: EditorState
  @Binding var sheet: NoteScreen.NoteSheet?
  let isGone: Bool
  @Environment(AppModel.self) private var app
  @Environment(\.look) private var look
  @Environment(\.zoomSpace) private var zoom
  @Environment(\.dismiss) private var dismiss

  private var note: Note? { editor.note }
  private var preferences: Preferences { app.preferences }

  func body(content: Content) -> some View {
    content
      .navigationTitle(state.title.isEmpty ? "New note" : state.title)
      .toolbar {
        ToolbarItem(placement: .principal) {
          Text(state.title).font(look.font(.headline)).lineLimit(1).opacity(state.isTitleHidden ? 1 : 0)
        }
        if !preferences.noteTop.isEmpty {
          ToolbarItemGroup(placement: .topBarTrailing) { ForEach(preferences.noteTop) { barButton($0) } }
          ToolbarSpacer(.fixed, placement: .topBarTrailing)
        }
        ToolbarItem(placement: .topBarTrailing) {
          Menu {
            let main = preferences.noteMenu.filter { $0 != .delete }
            ForEach(main) { button($0) }
            if preferences.noteMenu.contains(.delete) {
              Divider()
              button(.delete)
            }
          } label: {
            Label("More", systemImage: "ellipsis")
          }
          .tint(look.text)
          .accessibilityIdentifier("note-menu")
        }
        if !state.isBusy {
          ToolbarItemGroup(placement: .bottomBar) { ForEach(preferences.noteBarLeading) { barButton($0) } }
          ToolbarSpacer(.flexible, placement: .bottomBar)
          ToolbarItemGroup(placement: .bottomBar) { ForEach(preferences.noteBarTrailing) { barButton($0) } }
        }
      }
      .animation(look.spring, value: state.isBusy)
      .sheet(item: $sheet) { sheet in
        Group {
          switch sheet {
          case .outline: OutlineSheet(editor: editor)
          case .mentions: MentionsSheet(noteID: editor.noteID, store: editor.store)
          case .info: InfoSheet(noteID: editor.noteID, store: editor.store)
          case .format: FormatSheet(editor: editor, state: state)
          }
        }
        .environment(\.look, look)
        .tint(look.accent)
        .foregroundStyle(look.text)
      }
      .sheet(item: $state.blockEdit) { edit in
        BlockEditor(edit: edit, note: note) { editor.save($0) }
          .environment(\.look, look)
          .tint(look.accent)
          .foregroundStyle(look.text)
      }
      .attachments(editor: editor, state: state)
      .onChange(of: isGone) { _, isGone in
        // Deleted on another device, or in the list.
        if isGone, !app.path.isEmpty { dismiss() }
      }
  }

  @ViewBuilder
  private func barButton(_ action: Preferences.NoteAction) -> some View {
    if action == .newNote {
      AccentButton(action.label, icon: action.icon) { run(action) }.accessibilityIdentifier("note-newNote")
    } else {
      button(action).tint(look.text)
    }
  }

  @ViewBuilder
  private func button(_ action: Preferences.NoteAction) -> some View {
    switch action {
    case .attach:
      Menu { AttachMenu(state: state) } label: { Label(action.label, systemImage: action.icon) }
        .accessibilityIdentifier("attach")
    case .markdown:
      let isSource = preferences.markdownDisplay == .source
      Button(isSource ? "Hide Markdown" : "Show Markdown", systemImage: action.icon) {
        app.preferences.markdownDisplay = isSource ? .nearCaret : .source
      }
    default:
      Button(note.map { action.title(for: $0) } ?? action.label, systemImage: note.map { action.symbol(for: $0) } ?? action.icon, role: action == .delete ? .destructive : nil) { run(action) }
        .disabled(isDisabled(action))
        .accessibilityIdentifier("note-\(action.rawValue)")
    }
  }

  private func isDisabled(_ action: Preferences.NoteAction) -> Bool {
    switch action {
    case .undo: !state.canUndo
    case .redo: !state.canRedo
    case .move, .duplicate, .pin, .graph, .mentions: note?.isDraft ?? true
    default: false
    }
  }

  private func run(_ action: Preferences.NoteAction) {
    guard let note else { return }
    switch action {
    case .checklist: editor.perform(.checklist)
    case .newNote: app.newNote()
    case .format: sheet = .format
    case .table: editor.insert(.table)
    case .noteLink: editor.perform(.noteLink)
    case .undo: editor.undo()
    case .redo: editor.redo()
    case .find: editor.textView.findInteraction?.presentFindNavigator(showingReplace: false)
    case .outline: sheet = .outline
    case .mentions: sheet = .mentions
    case .info: sheet = .info
    case .graph:
      editor.flush()
      app.go(.localGraph(noteID: note.id))
    case .dailyNote: app.openDailyNote()
    case .rename: editor.focusTitle()
    case .delete:
      if note.isDraft { dismiss() } else { app.delete(note) }
    case .pin, .move, .duplicate, .copy:
      editor.flush()
      app.perform(action, on: self.note ?? note) { _ in }
    case .attach, .markdown: break
    }
  }
}

// MARK: - Sheets

private struct SheetFrame<Content: View>: View {
  let title: String
  @ViewBuilder let content: Content
  @Environment(\.look) private var look
  @Environment(\.dismiss) private var dismiss

  var body: some View {
    NavigationStack {
      content
        .scrollContentBackground(.hidden)
        .navigationTitle(title)
        .navigationBarTitleDisplayMode(.inline)
        .toolbar { ToolbarItem(placement: .cancellationAction) { Button("Close", systemImage: "xmark", role: .close) { dismiss() } } }
    }
    .presentationDetents([.medium, .large])
  }
}

private struct OutlineSheet: View {
  let editor: EditorController
  @Environment(\.look) private var look
  @Environment(\.dismiss) private var dismiss

  var body: some View {
    let headings = editor.markdown.headings
    let top = headings.map(\.level).min() ?? 1
    SheetFrame(title: "Outline") {
      if headings.isEmpty {
        ContentUnavailableView("No Headings", systemImage: "list.bullet.indent", description: Text("Headings in the note show up here."))
      } else {
        List(headings) { heading in
          Button {
            dismiss()
            editor.scroll(to: heading.offset)
          } label: {
            Text(heading.title.isEmpty ? "Untitled" : heading.title)
              .font(look.font(.body, heading.level == top ? .semibold : .regular))
              .padding(.leading, CGFloat(heading.level - top) * 18)
              .frame(maxWidth: .infinity, alignment: .leading)
              .contentShape(.rect)
          }
          .listRowBackground(Color.clear)
        }
      }
    }
  }
}

/// Notes that link to this one, with the lines they do it in.
private struct MentionsSheet: View {
  let noteID: String
  let store: VaultStore
  @Environment(AppModel.self) private var app
  @Environment(\.look) private var look
  @Environment(\.dismiss) private var dismiss

  private func lines(in note: Note) -> [String] {
    note.content.split(whereSeparator: \.isNewline).filter { line in
      WikiLink.all(in: String(line)).contains { store.resolve($0.target)?.id == noteID }
    }.prefix(3).map { PlainText.inline(String($0)) }
  }

  var body: some View {
    let from = store.index.incoming[noteID].map { ids in store.list.filter { ids.contains($0.id) } } ?? []
    let to = store.index.outgoing[noteID].map { ids in store.list.filter { ids.contains($0.id) } } ?? []
    SheetFrame(title: "Links") {
      if from.isEmpty, to.isEmpty {
        ContentUnavailableView("No Links Yet", systemImage: "link", description: Text("Type [[ in a note to link it to another."))
      } else {
        List {
          section("Linked mentions", from, showsLines: true)
          section("Links from this note", to, showsLines: false)
        }
      }
    }
    .task { await store.updateIndex() }
  }

  @ViewBuilder
  private func section(_ title: String, _ notes: [Note], showsLines: Bool) -> some View {
    if !notes.isEmpty {
      Section(title) {
        ForEach(notes) { note in
          Button {
            dismiss()
            app.open(note.id)
          } label: {
            VStack(alignment: .leading, spacing: 4) {
              Text(note.title).font(look.font(.headline))
              if showsLines {
                ForEach(Array(lines(in: note).enumerated()), id: \.offset) { _, line in
                  Text(line).font(look.font(.subheadline)).foregroundStyle(look.muted).lineLimit(2)
                }
              }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .contentShape(.rect)
          }
          .listRowBackground(look.raised.opacity(0.5))
        }
      }
    }
  }
}

private struct InfoSheet: View {
  let noteID: String
  let store: VaultStore
  @Environment(\.look) private var look
  @State private var count: PlainText.Count?

  var body: some View {
    let note = store.note(noteID)
    SheetFrame(title: "Info") {
      List {
        if let note {
          Group {
            row("Edited", note.modified.formatted(date: .long, time: .shortened))
            row("Created", note.created.formatted(date: .long, time: .shortened))
            row("Folder", note.folder.isEmpty ? "None" : note.folder)
            if let count {
              row("Words", count.words.formatted())
              row("Characters", count.characters.formatted())
              row("Reading time", count.words < 200 ? "Under a minute" : "\(Int((Double(count.words) / 200).rounded(.up))) min")
            }
            row("File", note.path)
          }
          .listRowBackground(look.raised.opacity(0.5))
        }
      }
    }
    .task { if let note { count = PlainText.count(note.content) } }
  }

  private func row(_ name: String, _ value: String) -> some View {
    LabeledContent(name) { Text(value).textSelection(.enabled) }.font(look.font(.body))
  }
}

/// All the formatting at once, for when it's not in the bar.
private struct FormatSheet: View {
  let editor: EditorController
  let state: EditorState
  @Environment(\.look) private var look

  var body: some View {
    SheetFrame(title: "Format") {
      ScrollView {
        LazyVGrid(columns: [GridItem(.adaptive(minimum: 88), spacing: 12)], spacing: 12) {
          ForEach(Preferences.FormatAction.allCases.filter { ![.block, .hideKeyboard, .undo, .redo].contains($0) }) { action in
            Button { editor.perform(action) } label: {
              VStack(spacing: 8) {
                Image(systemName: action.icon).font(.title3)
                Text(action.label).font(look.font(.caption)).lineLimit(1).minimumScaleFactor(0.7)
              }
              .frame(maxWidth: .infinity)
              .padding(.vertical, 14)
              .background(look.raised.opacity(0.6), in: .rect(cornerRadius: look.corner(16), style: .continuous))
            }
            .buttonStyle(PressedStyle())
          }
        }
        .padding(20)
      }
    }
    .presentationBackgroundInteraction(.enabled(upThrough: .medium))
  }
}
