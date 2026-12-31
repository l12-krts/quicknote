import QuicknoteKit
import SwiftUI

/// Notes in groups, as rows of a list or cards of a gallery.
struct NoteRows: View {
  let notes: [Note]
  /// Which part of the screen this is: a note can be in several.
  let scope: String
  var showsHeadings = true
  @Environment(AppModel.self) private var app

  var body: some View {
    let list = app.preferences.list
    let groups = NoteGroups.groups(notes, by: list)
    ForEach(groups) { group in
      if showsHeadings { SectionTitle(group.title).id("\(scope)/title/\(group.title)") }
      if list.layout == .gallery {
        GalleryRows(notes: group.notes, scope: scope)
      } else {
        PlainRows(notes: group.notes, scope: scope)
      }
    }
  }
}

struct PlainRows: View {
  let notes: [Note]
  let scope: String

  var body: some View {
    ForEach(Array(notes.enumerated()), id: \.element.id) { index, note in
      NoteRow(note: note, place: RowPlace(index, of: notes.count), source: "\(scope)/\(note.id)")
    }
  }
}

private struct GalleryRows: View {
  let notes: [Note]
  let scope: String

  private struct Pair: Identifiable {
    var first: Note
    var second: Note?
    var id: String { first.id }
  }

  var body: some View {
    let pairs = stride(from: 0, to: notes.count, by: 2).map { Pair(first: notes[$0], second: $0 + 1 < notes.count ? notes[$0 + 1] : nil) }
    ForEach(pairs) { pair in
      HStack(alignment: .top, spacing: 14) {
        NoteCard(note: pair.first, source: "\(scope)/\(pair.first.id)")
        if let second = pair.second { NoteCard(note: second, source: "\(scope)/\(second.id)") } else { Color.clear.frame(maxWidth: .infinity, maxHeight: 1) }
      }
      .bareRow(bottom: 16)
    }
  }
}

struct NoteRow: View {
  let note: Note
  let place: RowPlace
  let source: String
  @Environment(AppModel.self) private var app
  @Environment(\.look) private var look
  @Environment(\.zoomSpace) private var zoom

  var body: some View {
    let list = app.preferences.list
    Button {
      app.open(note.id, from: source)
    } label: {
      NoteRowLabel(note: note, list: list)
    }
    .buttonStyle(CardRowStyle(place: place))
    .zoomSource(source, in: zoom, corner: look.cardCorner, color: look.surface)
    .contextMenu {
      NoteMenu(note: note)
    } preview: {
      NotePreview(note: note).environment(app).environment(\.look, look)
    }
    .swipeActions(edge: .leading, allowsFullSwipe: true) { SwipeButtons(note: note, actions: list.leadingSwipe) }
    .swipeActions(edge: .trailing, allowsFullSwipe: true) { SwipeButtons(note: note, actions: list.trailingSwipe) }
    .bareRow()
    .accessibilityIdentifier("note-\(note.title)")
  }
}

private struct NoteRowLabel: View {
  let note: Note
  let list: Preferences.List
  @Environment(AppModel.self) private var app
  @Environment(\.look) private var look

  private var date: String { rowDate(list.sort == .created ? note.created : note.modified) }

  var body: some View {
    let texts = app.rows.row(for: note)
    if list.layout == .compact {
      HStack(spacing: 10) {
        Text(note.title).font(look.font(.body, .medium)).lineLimit(1)
        Spacer(minLength: 8)
        if list.showsDate { Text(date).font(look.font(.subheadline)).foregroundStyle(look.muted).lineLimit(1) }
      }
    } else {
      HStack(spacing: 12) {
        VStack(alignment: .leading, spacing: 3) {
          HStack(spacing: 5) {
            if note.isPinned { Image(systemName: "pin.fill").font(.caption2).foregroundStyle(look.accent).accessibilityLabel("Pinned") }
            Text(note.title).font(look.font(.headline)).lineLimit(1)
          }
          if list.showsDate || list.previewLines > 0 {
            detail(texts.preview)
              .font(look.font(.subheadline))
              .lineLimit(max(1, list.previewLines))
          }
          if list.showsFolder || texts.tasks.all > 0 {
            HStack(spacing: 12) {
              if list.showsFolder { Label(note.folder.isEmpty ? "Notes" : VaultPath.name(note.folder), systemImage: "folder") }
              if texts.tasks.all > 0 { Label("\(texts.tasks.done)/\(texts.tasks.all)", systemImage: "checklist") }
            }
            .labelStyle(TightLabelStyle())
            .font(look.font(.footnote))
            .foregroundStyle(look.muted)
          }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        if list.showsThumbnail, let image = texts.image, let url = app.store?.file(image, from: note) {
          Thumbnail(url: url, size: 48)
            .frame(width: 48, height: 48)
            .clipShape(.rect(cornerRadius: look.corner(10), style: .continuous))
        }
      }
    }
  }

  private func detail(_ preview: String) -> Text {
    let shown = list.previewLines == 0 ? "" : preview.isEmpty ? "No additional text" : preview
    let text = Text(shown).foregroundStyle(look.muted)
    guard list.showsDate else { return text }
    return Text("\(Text(date).foregroundStyle(look.textSoft))  \(text)")
  }
}

struct TightLabelStyle: LabelStyle {
  func makeBody(configuration: Configuration) -> some View {
    HStack(spacing: 4) {
      configuration.icon
      configuration.title.lineLimit(1)
    }
  }
}

/// A note as a small page, with its title under it.
struct NoteCard: View {
  let note: Note
  let source: String
  @Environment(AppModel.self) private var app
  @Environment(\.look) private var look
  @Environment(\.zoomSpace) private var zoom

  var body: some View {
    let list = app.preferences.list
    let texts = app.rows.row(for: note)
    Button {
      app.open(note.id, from: source)
    } label: {
      VStack(spacing: 8) {
        ZStack(alignment: .topLeading) {
          look.surface
          if list.showsThumbnail, let image = texts.image, let url = app.store?.file(image, from: note) {
            Color.clear.overlay { Thumbnail(url: url, size: 180) }
          } else {
            Text(texts.preview.isEmpty ? " " : texts.preview)
              .font(look.font(.caption))
              .foregroundStyle(look.textSoft)
              .multilineTextAlignment(.leading)
              .padding(12)
          }
        }
        .frame(height: 148)
        .clipShape(.rect(cornerRadius: look.corner(18), style: .continuous))
        .overlay { RoundedRectangle(cornerRadius: look.corner(18), style: .continuous).strokeBorder(look.line, lineWidth: look.lineWidth) }
        .zoomSource(source, in: zoom, corner: look.corner(18), color: look.surface)
        VStack(spacing: 2) {
          HStack(spacing: 4) {
            if note.isPinned { Image(systemName: "pin.fill").font(.caption2).foregroundStyle(look.accent) }
            Text(note.title).font(look.font(.subheadline, .semibold)).lineLimit(1)
          }
          if list.showsDate { Text(rowDate(note.modified)).font(look.font(.caption)).foregroundStyle(look.muted) }
          if list.showsFolder, !note.folder.isEmpty {
            Label(VaultPath.name(note.folder), systemImage: "folder").labelStyle(TightLabelStyle()).font(look.font(.caption)).foregroundStyle(look.muted)
          }
        }
      }
      .frame(maxWidth: .infinity)
    }
    .buttonStyle(PressedStyle())
    .contextMenu { NoteMenu(note: note) }
    .accessibilityIdentifier("note-\(note.title)")
  }
}

/// Gives a little under the finger.
struct PressedStyle: ButtonStyle {
  @Environment(\.look) private var look

  func makeBody(configuration: Configuration) -> some View {
    configuration.label
      .scaleEffect(configuration.isPressed && !look.reducesMotion ? 0.97 : 1)
      .opacity(configuration.isPressed ? 0.85 : 1)
      .animation(.snappy(duration: 0.2), value: configuration.isPressed)
  }
}

private struct SwipeButtons: View {
  let note: Note
  let actions: [Preferences.NoteAction]
  @Environment(AppModel.self) private var app

  var body: some View {
    ForEach(actions) { action in
      Button(role: action == .delete ? .destructive : nil) {
        app.perform(action, on: note) { app.prompt = .renameNote($0) }
      } label: {
        Label(action.title(for: note), systemImage: action.symbol(for: note))
      }
      .tint(action.tint)
    }
  }
}

/// The menu on a long press.
struct NoteMenu: View {
  let note: Note
  @Environment(AppModel.self) private var app

  var body: some View {
    ForEach(Preferences.NoteAction.forRows.filter { $0 != .delete }) { button($0) }
    Divider()
    button(.delete)
  }

  private func button(_ action: Preferences.NoteAction) -> some View {
    Button(action.title(for: note), systemImage: action.symbol(for: note), role: action == .delete ? .destructive : nil) {
      app.perform(action, on: note) { app.prompt = .renameNote($0) }
    }
  }
}

/// The top of a note, while its row is held.
private struct NotePreview: View {
  let note: Note
  @Environment(\.look) private var look

  var body: some View {
    VStack(alignment: .leading, spacing: 10) {
      Text(note.title).font(look.font(.title2, .bold))
      MarkdownView(text: String(note.content.prefix(1500)), note: note)
      Spacer(minLength: 0)
    }
    .padding(22)
    .frame(width: 330, height: 420, alignment: .topLeading)
    .background(look.page)
  }
}
