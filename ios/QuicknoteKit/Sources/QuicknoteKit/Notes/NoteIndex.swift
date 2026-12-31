import Foundation

/// What all the notes of a vault hold together: tasks, tags and who links to
/// whom.
public struct NoteIndex: Sendable {
  public struct TaskEntry: Identifiable, Hashable, Sendable {
    public var noteID: String
    public var task: NoteTask
    public var id: String { "\(noteID)/\(task.line)/\(task.text)" }
  }

  public struct Tag: Identifiable, Hashable, Sendable {
    /// With its `#`.
    public var name: String
    public var notes: Set<String>
    public var id: String { name.lowercased() }
  }

  /// Open ones, from the notes edited last.
  public var openTasks: [TaskEntry] = []
  /// The most used first.
  public var tags: [Tag] = []
  public var outgoing: [String: Set<String>] = [:]
  public var incoming: [String: Set<String>] = [:]
  /// Links to notes that don't exist, by how often.
  public var missing: [String: Int] = [:]

  public init() {}
}

/// Reads the notes for the index, each only when its text changed.
public actor NoteIndexer {
  private struct Facts {
    var content: String
    var links: [String]
    var tasks: [NoteTask]
    var tags: Set<String>
  }

  private var facts: [String: Facts] = [:]

  public init() {}

  public func index(_ notes: [Note]) async -> NoteIndex? {
    let resolver = LinkResolver(notes)
    var index = NoteIndex()
    var tags: [String: NoteIndex.Tag] = [:]
    for (count, note) in notes.enumerated() {
      if count.isMultiple(of: 50) {
        await Task.yield()
        if Task.isCancelled { return nil }
      }
      let facts = facts(note)
      index.openTasks += facts.tasks.filter { !$0.isDone }.map { .init(noteID: note.id, task: $0) }
      for tag in facts.tags { tags[tag.lowercased(), default: .init(name: tag, notes: [])].notes.insert(note.id) }
      for target in facts.links {
        let link = resolver.split(target)
        guard let found = link.id else {
          if !link.target.isEmpty { index.missing[link.target, default: 0] += 1 }
          continue
        }
        guard found != note.id else { continue }
        index.outgoing[note.id, default: []].insert(found)
        index.incoming[found, default: []].insert(note.id)
      }
    }
    index.tags = tags.values.sorted { ($1.notes.count, $0.name.lowercased()) < ($0.notes.count, $1.name.lowercased()) }
    return index
  }

  private func facts(_ note: Note) -> Facts {
    if let known = facts[note.id], identical(known.content, note.content) { return known }
    let made = Facts(
      content: note.content, links: WikiLink.all(in: note.content).map(\.reference),
      tasks: NoteTask.all(in: note.content), tags: Self.tags(note.content))
    facts[note.id] = made
    return made
  }

  static func tags(_ content: String) -> Set<String> {
    guard content.utf8.contains(0x23) else { return [] }
    let note = MarkdownText(content)
    var tags: Set<String> = []
    for line in note.lines where note.units[line.content].contains(Unit.hash) {
      for span in note.spans(in: line) where span.kind == .tag { tags.insert(note[span.range]) }
    }
    return tags
  }
}
