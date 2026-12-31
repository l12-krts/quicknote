import QuicknoteKit
import SwiftUI

struct HomeSectionView: View {
  let section: Preferences.HomeSection
  let store: VaultStore
  @Environment(AppModel.self) private var app

  var body: some View {
    switch section {
    case .capture: CaptureRow()
    case .pinned:
      let pinned = store.list.filter(\.isPinned)
      if !pinned.isEmpty {
        SectionTitle("Pinned").id("title/pinned")
        PlainRowsOrCards(notes: pinned, scope: "pinned")
      }
    case .folders: FoldersSection(parent: "", store: store)
    case .tasks: TasksSection(store: store)
    case .calendar: CalendarSection()
    case .recent: RecentSection(store: store)
    case .tags: TagsSection(store: store)
    case .notes:
      let showsPinned = app.preferences.home.contains(.pinned)
      NoteRows(notes: showsPinned ? store.list.filter { !$0.isPinned } : store.list, scope: "notes")
    }
  }
}

/// Pinned notes in the list's layout, without groups.
private struct PlainRowsOrCards: View {
  let notes: [Note]
  let scope: String
  @Environment(AppModel.self) private var app

  var body: some View {
    if app.preferences.list.layout == .gallery {
      ScrollView(.horizontal) {
        HStack(alignment: .top, spacing: 14) {
          // As wide as the cards of the list below, which stand in two columns.
          ForEach(NoteGroups.sorted(notes, by: app.preferences.list)) { note in
            NoteCard(note: note, source: "\(scope)/\(note.id)").containerRelativeFrame(.horizontal) { width, _ in max(0, (width - 46) / 2) }
          }
        }
        .padding(.horizontal, 16)
      }
      .scrollIndicators(.hidden)
      .scrollClipDisabled()
      .listRowInsets(EdgeInsets())
      .listRowSeparator(.hidden)
      .listRowBackground(Color.clear)
    } else {
      PlainRows(notes: NoteGroups.sorted(notes, by: app.preferences.list), scope: scope)
    }
  }
}

// MARK: - Quick capture

private struct CaptureRow: View {
  @Environment(AppModel.self) private var app
  @Environment(\.look) private var look
  @State private var text = ""
  @State private var isTask = false
  @FocusState private var isFocused: Bool

  private var isEmpty: Bool { text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }

  var body: some View {
    HStack(alignment: .bottom, spacing: 12) {
      Button {
        withAnimation(look.spring) { isTask.toggle() }
      } label: {
        Image(systemName: isTask ? "circle" : "bolt.fill")
          .font(.title3)
          .foregroundStyle(look.text)
          .contentTransition(.symbolEffect(.replace))
          .frame(width: 26, height: 26)
      }
      .buttonStyle(.plain)
      .accessibilityLabel(isTask ? "Add as text" : "Add as a task")
      TextField(isTask ? "Add a task for today" : "Write something down", text: $text, axis: .vertical)
        .font(look.font(.body))
        .lineLimit(1...6)
        .focused($isFocused)
        .padding(.vertical, 2)
      if !isEmpty {
        Button {
          app.capture(text, asTask: isTask)
          text = ""
          isFocused = false
        } label: {
          Image(systemName: "arrow.up.circle.fill").font(.title2).foregroundStyle(look.text)
        }
        .buttonStyle(.plain)
        .accessibilityLabel("Add to today’s note")
        .transition(.scale.combined(with: .opacity))
      }
    }
    .animation(look.spring, value: isEmpty)
    .cardRow(.only)
    .bareRow(top: look.space(18))
  }
}

// MARK: - Folders

struct FoldersSection: View {
  let parent: String
  let store: VaultStore
  @Environment(AppModel.self) private var app
  @Environment(\.look) private var look

  var body: some View {
    let folders = store.subfolders(of: parent)
    if !folders.isEmpty || parent.isEmpty {
      SectionTitle(text: "Folders") {
        Button("New folder", systemImage: "folder.badge.plus") { app.prompt = .newFolder(parent: parent) }
          .labelStyle(.iconOnly)
          .foregroundStyle(look.text)
          .buttonStyle(.plain)
          .accessibilityIdentifier("new-folder")
      }
      .id("title/folders")
      let rows = folders.count + (parent.isEmpty ? 1 : 0)
      ForEach(Array(folders.enumerated()), id: \.element) { index, folder in
        FolderRow(folder: folder, count: store.notes(in: folder, deep: true).count, place: RowPlace(index, of: rows))
      }
      if parent.isEmpty {
        Button { app.go(.trash) } label: { FolderLabel(name: "Recently Deleted", icon: "trash", count: nil) }
          .buttonStyle(CardRowStyle(place: RowPlace(rows - 1, of: rows), lineInset: 52))
          .bareRow()
      }
    }
  }
}

private struct FolderLabel: View {
  let name: String
  let icon: String
  let count: Int?
  @Environment(\.look) private var look

  var body: some View {
    HStack(spacing: 12) {
      Image(systemName: icon).font(.title3).foregroundStyle(look.accent).frame(width: 28)
      Text(name).font(look.font(.body)).lineLimit(1)
      Spacer(minLength: 8)
      if let count { Text("\(count)").font(look.font(.body)).foregroundStyle(look.muted).contentTransition(.numericText()) }
      Image(systemName: "chevron.right").font(.footnote.weight(.semibold)).foregroundStyle(look.muted.opacity(0.7))
    }
  }
}

private struct FolderRow: View {
  let folder: String
  let count: Int
  let place: RowPlace
  @Environment(AppModel.self) private var app

  var body: some View {
    Button {
      app.go(.folder(folder))
    } label: {
      FolderLabel(name: VaultPath.name(folder), icon: "folder", count: count)
    }
    .buttonStyle(CardRowStyle(place: place, lineInset: 52))
    .contextMenu { FolderMenu(folder: folder) }
    .swipeActions(edge: .trailing, allowsFullSwipe: false) {
      Button("Delete", systemImage: "trash", role: .destructive) { app.deleteFolder(folder) }
      Button("Rename", systemImage: "pencil") { app.prompt = .renameFolder(folder) }.tint(.teal)
    }
    .bareRow()
    .accessibilityIdentifier("folder-\(folder)")
  }
}

struct FolderMenu: View {
  let folder: String
  @Environment(AppModel.self) private var app

  var body: some View {
    Button("New folder inside", systemImage: "folder.badge.plus") { app.prompt = .newFolder(parent: folder) }
    Button("Rename", systemImage: "pencil") { app.prompt = .renameFolder(folder) }
    Button("Move", systemImage: "folder") { app.sheet = .moveFolder(folder) }
    Divider()
    Button("Delete", systemImage: "trash", role: .destructive) { app.deleteFolder(folder) }
  }
}

// MARK: - Tasks

struct TaskRow: View {
  let entry: NoteIndex.TaskEntry
  let place: RowPlace
  let source: String
  @Environment(AppModel.self) private var app
  @Environment(\.look) private var look
  @State private var isDone = false

  var body: some View {
    HStack(alignment: .firstTextBaseline, spacing: 12) {
      Button {
        withAnimation(look.spring) { isDone = true }
        Task {
          // The tick is seen before the row goes.
          try? await Task.sleep(for: .milliseconds(450))
          app.setTask(entry, done: true)
          // Still here: the note says something else by now.
          try? await Task.sleep(for: .seconds(2))
          isDone = false
        }
      } label: {
        Image(systemName: isDone ? "checkmark.circle.fill" : "circle")
          .font(.title3)
          .foregroundStyle(isDone ? look.accent : look.muted)
          .contentTransition(.symbolEffect(.replace))
      }
      .buttonStyle(.plain)
      .disabled(isDone)
      .accessibilityLabel("Done: \(entry.task.label)")
      Button {
        app.open(entry.noteID)
      } label: {
        VStack(alignment: .leading, spacing: 2) {
          Text(entry.task.label)
            .font(look.font(.body))
            .strikethrough(isDone)
            .foregroundStyle(isDone ? look.muted : look.text)
            .lineLimit(2)
          if let note = app.store?.note(entry.noteID) { Text(note.title).font(look.font(.footnote)).foregroundStyle(look.muted).lineLimit(1) }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .contentShape(.rect)
      }
      .buttonStyle(.plain)
    }
    .cardRow(place, lineInset: 50)
    .bareRow()
    .sensoryFeedback(.success, trigger: isDone) { _, done in app.preferences.haptics && done }
  }
}

private struct TasksSection: View {
  let store: VaultStore
  @Environment(AppModel.self) private var app
  @Environment(\.look) private var look

  var body: some View {
    let tasks = store.index.openTasks
    if !tasks.isEmpty {
      SectionTitle(text: "Tasks") {
        Button { app.go(.tasks) } label: { Text("All \(tasks.count)").font(look.font(.subheadline, .medium)) }
          .buttonStyle(.plain)
          .foregroundStyle(look.accent)
      }
      .id("title/tasks")
      let shown = Array(tasks.prefix(app.preferences.sectionRows))
      ForEach(Array(shown.enumerated()), id: \.element.id) { index, entry in
        TaskRow(entry: entry, place: RowPlace(index, of: shown.count), source: "tasks/\(entry.id)")
      }
    }
  }
}

// MARK: - Calendar

private struct CalendarSection: View {
  @Environment(AppModel.self) private var app
  @Environment(\.look) private var look
  @State private var month = Date()

  private var calendar: Calendar { .current }

  private var days: [Date?] {
    guard let interval = calendar.dateInterval(of: .month, for: month), let count = calendar.range(of: .day, in: .month, for: month)?.count else { return [] }
    let lead = (calendar.component(.weekday, from: interval.start) - calendar.firstWeekday + 7) % 7
    return Array(repeating: nil, count: lead) + (0..<count).map { calendar.date(byAdding: .day, value: $0, to: interval.start) }
  }

  private var weekdays: [String] {
    let symbols = calendar.veryShortStandaloneWeekdaySymbols
    let first = calendar.firstWeekday - 1
    return Array(symbols[first...] + symbols[..<first])
  }

  var body: some View {
    VStack(spacing: 10) {
      HStack {
        Text(month.formatted(.dateTime.month(.wide).year())).font(look.font(.headline)).contentTransition(.opacity)
        Spacer()
        Group {
          Button("Previous month", systemImage: "chevron.left") { turn(-1) }
          Button("Next month", systemImage: "chevron.right") { turn(1) }
        }
        .labelStyle(.iconOnly)
        .buttonStyle(.plain)
        .foregroundStyle(look.text)
        .frame(width: 34, height: 30)
      }
      LazyVGrid(columns: Array(repeating: GridItem(.flexible(), spacing: 0), count: 7), spacing: 4) {
        ForEach(Array(weekdays.enumerated()), id: \.offset) { _, name in
          Text(name).font(look.font(.caption2, .semibold)).foregroundStyle(look.muted)
        }
        ForEach(Array(days.enumerated()), id: \.offset) { _, day in
          if let day { cell(day) } else { Color.clear.frame(height: 36) }
        }
      }
    }
    .cardRow(.only)
    .bareRow(top: look.space(22))
  }

  private func turn(_ months: Int) {
    withAnimation(look.spring) { month = calendar.date(byAdding: .month, value: months, to: month) ?? month }
  }

  private func cell(_ day: Date) -> some View {
    let isToday = calendar.isDateInToday(day)
    let hasNote = app.dailyNote(on: day) != nil
    return Button {
      app.openDailyNote(on: day)
    } label: {
      VStack(spacing: 2) {
        Text("\(calendar.component(.day, from: day))")
          .font(look.font(.callout, isToday ? .bold : .regular))
          .foregroundStyle(isToday ? look.onAccent : look.text)
          .frame(width: 30, height: 30)
          .background { if isToday { Circle().fill(look.accent) } }
        Circle().fill(hasNote ? look.accent : .clear).frame(width: 4, height: 4)
      }
      .frame(maxWidth: .infinity)
      .contentShape(.rect)
    }
    .buttonStyle(.plain)
    .accessibilityLabel(day.formatted(date: .long, time: .omitted) + (hasNote ? ", has a note" : ""))
  }
}

// MARK: - Recent and tags

private struct RecentSection: View {
  let store: VaultStore
  @Environment(AppModel.self) private var app

  var body: some View {
    let recent = Array(store.list.prefix(app.preferences.sectionRows))
    if !recent.isEmpty {
      SectionTitle("Recent").id("title/recent")
      ScrollView(.horizontal) {
        HStack(alignment: .top, spacing: 14) {
          ForEach(recent) { NoteCard(note: $0, source: "recent/\($0.id)").frame(width: 150) }
        }
        .padding(.horizontal, 16)
      }
      .scrollIndicators(.hidden)
      .listRowInsets(EdgeInsets())
      .listRowSeparator(.hidden)
      .listRowBackground(Color.clear)
    }
  }
}

private struct TagsSection: View {
  let store: VaultStore
  @Environment(AppModel.self) private var app
  @Environment(\.look) private var look

  var body: some View {
    let tags = store.index.tags
    if !tags.isEmpty {
      SectionTitle("Tags").id("title/tags")
      FlowLayout(spacing: 8) {
        ForEach(tags) { tag in
          Button { app.go(.tag(tag.name)) } label: {
            HStack(spacing: 5) {
              Text("#\(tag.name)").font(look.font(.subheadline, .medium))
              Text("\(tag.notes.count)").font(look.font(.footnote)).foregroundStyle(look.muted)
            }
            .padding(.horizontal, 13)
            .padding(.vertical, 8)
            .background(look.surface, in: .rect(cornerRadius: look.corner(16), style: .continuous))
          }
          .buttonStyle(PressedStyle())
        }
      }
      .bareRow()
    }
  }
}

/// Views side by side, in as many lines as they need.
nonisolated struct FlowLayout: Layout {
  var spacing: CGFloat

  private func place(_ subviews: Subviews, width: CGFloat) -> (frames: [CGRect], height: CGFloat) {
    var frames: [CGRect] = []
    var at = CGPoint.zero
    var lineHeight: CGFloat = 0
    for view in subviews {
      let size = view.sizeThatFits(ProposedViewSize(width: width, height: nil))
      if at.x > 0, at.x + size.width > width {
        at = CGPoint(x: 0, y: at.y + lineHeight + spacing)
        lineHeight = 0
      }
      frames.append(CGRect(origin: at, size: size))
      at.x += size.width + spacing
      lineHeight = max(lineHeight, size.height)
    }
    return (frames, at.y + lineHeight)
  }

  func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
    let width = proposal.width ?? 320
    return CGSize(width: width, height: place(subviews, width: width).height)
  }

  func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
    for (view, frame) in zip(subviews, place(subviews, width: bounds.width).frames) {
      view.place(at: CGPoint(x: bounds.minX + frame.minX, y: bounds.minY + frame.minY), proposal: ProposedViewSize(frame.size))
    }
  }
}
