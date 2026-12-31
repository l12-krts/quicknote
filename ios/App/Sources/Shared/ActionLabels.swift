import QuicknoteKit
import SwiftUI

/// Names and icons of what the bars and menus can hold.
protocol ActionLabel: RawRepresentable, CaseIterable, Identifiable, Hashable, Sendable where RawValue == String {
  var label: String { get }
  var icon: String { get }
}

extension Preferences.NoteAction: ActionLabel {
  var label: String {
    switch self {
    case .checklist: "Checklist"
    case .attach: "Attach"
    case .newNote: "New note"
    case .format: "Format"
    case .table: "Table"
    case .noteLink: "Link to a note"
    case .undo: "Undo"
    case .redo: "Redo"
    case .find: "Find in note"
    case .pin: "Pin"
    case .move: "Move"
    case .rename: "Rename"
    case .duplicate: "Duplicate"
    case .outline: "Outline"
    case .mentions: "Linked mentions"
    case .graph: "Graph"
    case .markdown: "Show Markdown"
    case .copy: "Copy Markdown"
    case .info: "Info"
    case .dailyNote: "Today’s note"
    case .delete: "Delete"
    }
  }

  var icon: String {
    switch self {
    case .checklist: "checklist"
    case .attach: "paperclip"
    case .newNote: "square.and.pencil"
    case .format: "textformat"
    case .table: "tablecells"
    case .noteLink: "link"
    case .undo: "arrow.uturn.backward"
    case .redo: "arrow.uturn.forward"
    case .find: "magnifyingglass"
    case .pin: "pin"
    case .move: "folder"
    case .rename: "pencil"
    case .duplicate: "plus.square.on.square"
    case .outline: "list.bullet.indent"
    case .mentions: "arrow.turn.up.left"
    case .graph: "point.3.connected.trianglepath.dotted"
    case .markdown: "chevron.left.forwardslash.chevron.right"
    case .copy: "doc.on.doc"
    case .info: "info.circle"
    case .dailyNote: "calendar"
    case .delete: "trash"
    }
  }

  var tint: Color? {
    switch self {
    case .pin: .orange
    case .move: .indigo
    case .rename: .teal
    case .duplicate: .blue
    case .copy: .gray
    case .delete: .red
    default: nil
    }
  }
}

extension Preferences.HomeAction: ActionLabel {
  var label: String {
    switch self {
    case .newNote: "New note"
    case .dailyNote: "Today’s note"
    case .newTask: "New task"
    case .newFolder: "New folder"
    case .graph: "Graph"
    case .viewOptions: "View options"
    case .syncNow: "Sync now"
    }
  }

  var icon: String {
    switch self {
    case .newNote: "square.and.pencil"
    case .dailyNote: "calendar"
    case .newTask: "checklist"
    case .newFolder: "folder.badge.plus"
    case .graph: "point.3.connected.trianglepath.dotted"
    case .viewOptions: "rectangle.grid.1x2"
    case .syncNow: "arrow.triangle.2.circlepath"
    }
  }
}

extension Preferences.FormatAction: ActionLabel {
  var label: String {
    switch self {
    case .block: "Add block"
    case .heading: "Heading"
    case .bold: "Bold"
    case .italic: "Italic"
    case .strikethrough: "Strikethrough"
    case .highlight: "Highlight"
    case .code: "Code"
    case .checklist: "Checklist"
    case .bullets: "Bulleted list"
    case .numbers: "Numbered list"
    case .quote: "Quote"
    case .outdent: "Outdent"
    case .indent: "Indent"
    case .noteLink: "Link to a note"
    case .link: "Link"
    case .attach: "Attach"
    case .table: "Table"
    case .math: "Math"
    case .date: "Today’s date"
    case .undo: "Undo"
    case .redo: "Redo"
    case .hideKeyboard: "Hide keyboard"
    }
  }

  var icon: String {
    switch self {
    case .block: "plus"
    case .heading: "textformat.size"
    case .bold: "bold"
    case .italic: "italic"
    case .strikethrough: "strikethrough"
    case .highlight: "highlighter"
    case .code: "chevron.left.forwardslash.chevron.right"
    case .checklist: "checklist"
    case .bullets: "list.bullet"
    case .numbers: "list.number"
    case .quote: "text.quote"
    case .outdent: "decrease.indent"
    case .indent: "increase.indent"
    case .noteLink: "doc.text"
    case .link: "link"
    case .attach: "paperclip"
    case .table: "tablecells"
    case .math: "function"
    case .date: "calendar"
    case .undo: "arrow.uturn.backward"
    case .redo: "arrow.uturn.forward"
    case .hideKeyboard: "keyboard.chevron.compact.down"
    }
  }
}

extension Preferences.HomeSection: ActionLabel {
  var label: String {
    switch self {
    case .capture: "Quick capture"
    case .pinned: "Pinned"
    case .folders: "Folders"
    case .tasks: "Tasks"
    case .calendar: "Calendar"
    case .recent: "Recent"
    case .tags: "Tags"
    case .notes: "All notes"
    }
  }

  var icon: String {
    switch self {
    case .capture: "bolt"
    case .pinned: "pin"
    case .folders: "folder"
    case .tasks: "checklist"
    case .calendar: "calendar"
    case .recent: "clock"
    case .tags: "number"
    case .notes: "note.text"
    }
  }
}
