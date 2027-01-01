import QuicknoteKit
import SwiftUI
import UIKit

/// What rows, swipes and menus do with a note.
extension AppModel {
  func open(_ id: String, from source: String? = nil, isAnimated: Bool = true) {
    go(.note(id: id, source: source), isAnimated: isAnimated)
  }

  func go(_ route: Route, isAnimated: Bool = true) {
    navigator.whenStill { [self] in push(route, isAnimated: isAnimated) }
  }

  private func push(_ route: Route, isAnimated: Bool = true) {
    if !isAnimated || preferences.reducesMotion || UIAccessibility.isReduceMotionEnabled {
      var transaction = Transaction()
      transaction.disablesAnimations = true
      withTransaction(transaction) { path.append(route) }
    } else {
      path.append(route)
    }
  }

  /// Where a new note goes from the screen that's open.
  private var newNoteFolder: String {
    guard preferences.newNotesInFolder, let store else { return "" }
    for route in path.reversed() {
      switch route {
      case .folder(let folder): return folder
      case .note(let id, _, _): if let note = store.note(id) { return note.folder }
      default: break
      }
    }
    return ""
  }

  func newNote(from source: String? = nil) {
    navigator.whenStill { [self] in
      guard let store else { return }
      let note = store.draft(in: newNoteFolder)
      push(.note(id: note.id, source: source, isNew: true))
    }
  }

  /// Closes a note that isn't there any more, wherever it is among the open
  /// screens. Its own screen may be on its way out, with another one opening.
  func leave(_ id: String) {
    let left = path.filter { if case .note(id, _, _) = $0 { false } else { true } }
    if left.count != path.count { path = left }
  }

  static func day(_ date: Date = Date()) -> String {
    let parts = Calendar(identifier: .gregorian).dateComponents([.year, .month, .day], from: date)
    return String(format: "%04d-%02d-%02d", parts.year ?? 0, parts.month ?? 0, parts.day ?? 0)
  }

  private var dailyFolder: String { VaultPath.safeFolder(preferences.dailyFolder) }

  func dailyNote(on date: Date = Date()) -> Note? {
    store?.note(at: VaultPath.note(folder: dailyFolder, title: Self.day(date)))
  }

  func makeDailyNote(on date: Date = Date()) -> Note? {
    dailyNote(on: date) ?? store?.create(folder: dailyFolder, title: Self.day(date))
  }

  func openDailyNote(on date: Date = Date(), from source: String? = nil) {
    if let note = makeDailyNote(on: date) { open(note.id, from: source) }
  }

  /// Text to the end of today's note.
  func capture(_ text: String, asTask: Bool = false) {
    let text = text.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !text.isEmpty, let store, let note = makeDailyNote() else { return }
    store.setContent(note.id, NoteTask.append(asTask ? "- [ ] \(text)" : text, to: note.content))
    show(asTask ? "Task added to today’s note" : "Added to today’s note", icon: "checkmark.circle.fill", action: "Open") { [weak self] in self?.open(note.id) }
  }

  func delete(_ note: Note) {
    guard let store else { return }
    leave(note.id)
    attempt { [self] in
      guard let deleted = try await store.delete(note.id) else { return }
      show("“\(deleted.title)” deleted", icon: "trash", action: "Undo") { [weak self] in
        self?.attempt { try await store.restore(deleted) }
      }
    }
  }

  func deleteFolder(_ folder: String) {
    guard let store else { return }
    attempt { [self] in
      let deleted = try await store.deleteFolder(folder)
      path.removeAll { if case .folder(let open) = $0 { open == folder || VaultPath.isInside(open, folder: folder) } else { false } }
      show("“\(deleted.title)” deleted", icon: "trash", action: "Undo") { [weak self] in
        self?.attempt { try await store.restore(deleted) }
      }
    }
  }

  func setTask(_ entry: NoteIndex.TaskEntry, done: Bool) {
    guard let store, let note = store.note(entry.noteID), let content = entry.task.setting(done: done, in: note.content) else { return }
    store.setContent(note.id, content)
  }

  func copy(_ note: Note) {
    UIPasteboard.general.string = note.content
    show("Markdown copied", icon: "doc.on.doc")
  }

  /// An action on a row; the ones that need the open note aren't here.
  func perform(_ action: Preferences.NoteAction, on note: Note, rename: (Note) -> Void) {
    switch action {
    case .pin: store?.setPinned(note.id, !note.isPinned)
    case .move: sheet = .move(noteID: note.id)
    case .rename: rename(note)
    case .duplicate: store?.duplicate(note.id)
    case .copy: copy(note)
    case .delete: delete(note)
    default: break
    }
  }
}

extension Preferences.NoteAction {
  func title(for note: Note) -> String { self == .pin && note.isPinned ? "Unpin" : label }
  func symbol(for note: Note) -> String { self == .pin && note.isPinned ? "pin.slash" : icon }
}

/// How dates read in the list: a time today, a weekday this week, then the date.
func rowDate(_ date: Date, now: Date = Date()) -> String {
  let calendar = Calendar.current
  if calendar.isDateInToday(date) { return date.formatted(date: .omitted, time: .shortened) }
  if calendar.isDateInYesterday(date) { return "Yesterday" }
  if let week = calendar.date(byAdding: .day, value: -6, to: calendar.startOfDay(for: now)), date >= week, date <= now {
    return date.formatted(.dateTime.weekday(.wide))
  }
  return date.formatted(date: .numeric, time: .omitted)
}
