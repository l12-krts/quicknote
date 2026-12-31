import Foundation
import QuicknoteKit

/// Notes under the headings of the list.
struct NoteGroup: Identifiable, Equatable {
  var title: String
  var notes: [Note]
  var id: String { title }
}

enum NoteGroups {
  static func sorted(_ notes: [Note], by list: Preferences.List) -> [Note] {
    var sorted = notes
    switch list.sort {
    case .modified: break  // how the store keeps them
    case .created: sorted.sort { ($0.created, $1.path) > ($1.created, $0.path) }
    case .title: sorted.sort { $0.title.localizedStandardCompare($1.title) == .orderedAscending }
    }
    return list.isReversed ? sorted.reversed() : sorted
  }

  static func groups(_ notes: [Note], by list: Preferences.List, now: Date = Date(), calendar: Calendar = .current) -> [NoteGroup] {
    let notes = sorted(notes, by: list)
    if notes.isEmpty { return [] }
    let isByDate = list.grouping == .date && list.sort != .title
    guard isByDate || list.grouping == .folder else { return [NoteGroup(title: "Notes", notes: notes)] }
    var order: [String] = []
    var groups: [String: [Note]] = [:]
    let buckets = DateBuckets(now: now, calendar: calendar)
    for note in notes {
      let title = isByDate ? buckets.title(for: list.sort == .created ? note.created : note.modified) : note.folder.isEmpty ? "Notes" : note.folder
      if groups[title] == nil { order.append(title) }
      groups[title, default: []].append(note)
    }
    if !isByDate {
      order.sort { a, b in a == "Notes" ? b != "Notes" : b == "Notes" ? false : a.localizedStandardCompare(b) == .orderedAscending }
    }
    return order.map { NoteGroup(title: $0, notes: groups[$0] ?? []) }
  }
}

private struct DateBuckets {
  let calendar: Calendar
  let today: Date
  let yesterday: Date
  let week: Date
  let month: Date
  let year: Int
  let months: DateFormatter

  init(now: Date, calendar: Calendar) {
    self.calendar = calendar
    let today = calendar.startOfDay(for: now)
    func back(_ days: Int) -> Date { calendar.date(byAdding: .day, value: -days, to: today) ?? today }
    self.today = today
    yesterday = back(1)
    week = back(7)
    month = back(30)
    year = calendar.component(.year, from: now)
    months = DateFormatter()
    months.setLocalizedDateFormatFromTemplate("LLLL")
  }

  func title(for date: Date) -> String {
    if date >= today { return "Today" }
    if date >= yesterday { return "Yesterday" }
    if date >= week { return "Previous 7 Days" }
    if date >= month { return "Previous 30 Days" }
    let year = calendar.component(.year, from: date)
    return year == self.year ? months.string(from: date).capitalized : String(year)
  }
}
