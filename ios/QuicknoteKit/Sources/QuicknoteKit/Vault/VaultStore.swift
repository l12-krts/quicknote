import Foundation
import Observation

/// One open vault: its notes, all loaded, so search, links and the graph are
/// instant; its folders and attachments; and every change to them. Saves go one
/// at a time, a moment after typing stops; deletes go to the vault's trash. A
/// port of the desktop's vaultStore.js, with the same rules about whose text
/// wins when a file changes under an edit.
@MainActor
@Observable
public final class VaultStore {
  /// A text that couldn't be merged with this device's.
  public struct Collision: Sendable {
    public var path: String
    public var base: String
    public var theirs: String
  }

  /// What a delete took away, for an undo.
  public struct Deleted: Sendable {
    public var title: String
    var notes: [Note]
    var folders: Set<String>
    var folder: String?
    var trashed: String?
  }

  private static let saveDelay: Duration = .milliseconds(450)
  private static let longestSaveDelay: Duration = .seconds(2)
  private static let typingUpdates: Duration = .milliseconds(400)
  private nonisolated static let keepsTrashFor: TimeInterval = 30 * 24 * 3600

  public let id: String
  public nonisolated let folder: VaultFolder

  /// Goes up with every change the interface should show. While typing that's
  /// only now and then: `note(_:)` always has the latest text.
  public private(set) var version = 0
  public private(set) var isLoaded = false
  public private(set) var saveError: String?
  public private(set) var index = NoteIndex()

  @ObservationIgnored private var notes: [String: Note] = [:]
  @ObservationIgnored private var folderPaths: Set<String> = []
  @ObservationIgnored private var filePaths: [String: String] = [:]
  /// The text of each note's file as last read or written, by path key.
  @ObservationIgnored private var written: [String: String] = [:]
  @ObservationIgnored private var dirty: Set<String> = []
  @ObservationIgnored private var isClosed = false
  @ObservationIgnored private var saves: [String: (task: Task<Void, Never>, first: ContinuousClock.Instant)] = [:]
  /// Notes nobody gave a title yet: they get one from their first line.
  @ObservationIgnored private var untitled: Set<String> = []
  @ObservationIgnored private var update: Task<Void, Never>?
  @ObservationIgnored private var cache = Cache()
  @ObservationIgnored private let indexer = NoteIndexer()
  @ObservationIgnored private var indexedVersion = -1
  @ObservationIgnored public let searcher = NoteSearcher()

  /// Called after every change this store made to the vault's files.
  @ObservationIgnored public var onDiskChange: (() -> Void)?
  /// Takes a text that couldn't be merged; false when it can't. Without it, the
  /// other version is kept as a note of its own.
  @ObservationIgnored public var onCollision: ((Collision) async -> Bool)?

  private struct Cache {
    var list: [Note]?
    var resolver: LinkResolver?
    var paths: [String: String]?
  }

  public init(id: String, folder: VaultFolder) {
    self.id = id
    self.folder = folder
  }

  // MARK: Reading

  /// Every note, the one edited last first.
  public var list: [Note] {
    _ = version
    if let list = cache.list { return list }
    let list = notes.values.filter { !$0.isDraft }.sorted { ($0.modified, $1.path) > ($1.modified, $0.path) }
    cache.list = list
    return list
  }

  public func note(_ id: String) -> Note? { notes[id] }

  /// All folders, the ones only notes make up included; not the attachments'.
  public var folders: [String] {
    _ = version
    var all = folderPaths
    for note in list where !note.folder.isEmpty { all.formUnion(Self.chain(note.folder)) }
    let hidden = VaultPath.key(VaultPath.attachments)
    return all.filter { path in
      let key = VaultPath.key(path)
      return key != hidden && !VaultPath.isInside(path, folder: VaultPath.attachments)
    }.sorted { $0.localizedStandardCompare($1) == .orderedAscending }
  }

  public func subfolders(of parent: String) -> [String] { folders.filter { VaultPath.key(VaultPath.parent($0)) == VaultPath.key(parent) } }

  /// The notes right in a folder, or anywhere below it too.
  public func notes(in folder: String, deep: Bool = false) -> [Note] {
    let key = VaultPath.key(folder)
    return list.filter { VaultPath.key($0.folder) == key || (deep && VaultPath.isInside($0.path, folder: folder)) }
  }

  public func note(at path: String) -> Note? {
    if cache.paths == nil {
      cache.paths = Dictionary(notes.values.filter { !$0.isDraft }.map { (VaultPath.key($0.path), $0.id) }) { first, _ in first }
    }
    return cache.paths?[VaultPath.key(path)].flatMap { notes[$0] }
  }

  private var resolver: LinkResolver {
    if let resolver = cache.resolver { return resolver }
    let resolver = LinkResolver(list)
    cache.resolver = resolver
    return resolver
  }

  /// The note a `[[link]]` points to.
  public func resolve(_ target: String) -> Note? {
    _ = version
    return resolver.resolve(target).flatMap { notes[$0] }
  }

  /// The file an image or a link in a note points to, if the vault has it.
  /// Paths are from the vault's top; ones beside the note work too.
  public func file(_ destination: String, from note: Note? = nil) -> URL? {
    let path = destination.removingPercentEncoding ?? destination
    for candidate in [path, destination, note.map { VaultPath.join($0.folder, path) } ?? path] {
      if let found = filePaths[VaultPath.key(candidate)] { return try? folder.url(found) }
    }
    return nil
  }

  public func updateIndex() async {
    let wanted = version
    guard indexedVersion != wanted, let made = await indexer.index(list) else { return }
    indexedVersion = wanted
    index = made
  }

  // MARK: Telling the interface

  private func changed(keepingCache: Bool = false) {
    update?.cancel()
    update = nil
    if !keepingCache { cache = Cache() }
    version += 1
  }

  private func changedByTyping() {
    guard update == nil else { return }
    update = Task {
      try? await Task.sleep(for: Self.typingUpdates)
      if Task.isCancelled { return }
      changed(keepingCache: true)
    }
  }

  private func touchedDisk() {
    onDiskChange?()
  }

  /// `note` in place of the one with its id, where only its text or times
  /// changed: when it's the newest, as the one being typed in is, the sorted
  /// list and the links' lookup stay.
  private func replace(_ note: Note) {
    notes[note.id] = note
    if cache.list?.first?.id == note.id { cache.list?[0] = note } else { cache.list = nil }
  }

  // MARK: One change at a time

  @ObservationIgnored private var isBusy = false
  @ObservationIgnored private var waiting: [CheckedContinuation<Void, Never>] = []

  /// Runs `work` between two saves.
  func exclusive<Value>(_ work: () async throws -> Value) async rethrows -> Value {
    if isBusy { await withCheckedContinuation { waiting.append($0) } } else { isBusy = true }
    defer { if waiting.isEmpty { isBusy = false } else { waiting.removeFirst().resume() } }
    return try await work()
  }

  // MARK: Loading

  private struct Contents: Sendable {
    var folders: Set<String> = []
    var files: [String: String] = [:]
    var notes: [VaultEntry] = []
    var isWhole = true

    init(_ entries: [VaultEntry]) {
      func isAssets(_ path: String) -> Bool { path.lowercased().hasSuffix(".assets") }
      for entry in entries {
        if entry.unreadable { isWhole = false }
        if entry.isFolder {
          if !entry.path.isEmpty, !isAssets(entry.path) { folders.insert(entry.path) }
        } else if VaultPath.isNote(entry.path), !isAssets(VaultPath.parent(entry.path)) {
          notes.append(entry)
        } else {
          files[VaultPath.key(entry.path)] = entry.path
        }
      }
    }
  }

  private struct ReadNote: Sendable {
    var entry: VaultEntry
    var raw: String
    var file: NoteFile
  }

  @concurrent private nonisolated static func read(_ entries: [VaultEntry], in folder: VaultFolder) async -> [ReadNote] {
    entries.compactMap { entry in
      guard let raw = try? folder.readText(entry.path) else { return nil }
      return ReadNote(entry: entry, raw: raw.withUnixLineBreaks, file: NoteFile(parsing: raw))
    }
  }

  @concurrent private nonisolated static func inBackground<Value: Sendable>(_ work: @Sendable () throws -> Value) async rethrows -> Value {
    try work()
  }

  public func load() async {
    await exclusive {
      if isLoaded { return }
      let folder = folder
      let contents = await Self.inBackground {
        folder.emptyTrash(before: Date(timeIntervalSinceNow: -Self.keepsTrashFor))
        return Contents(folder.scan())
      }
      let read = await Self.read(contents.notes, in: folder)
      folderPaths = contents.folders
      filePaths = contents.files
      var seen: Set<String> = []
      for item in read { adopt(item, seen: &seen) }
      isLoaded = true
      changed()
    }
    for id in dirty { scheduleSave(id, after: .zero) }
  }

  /// A note as its file has it.
  @discardableResult
  private func adopt(_ item: ReadNote, seen: inout Set<String>) -> Note {
    let given = item.file.meta.id
    var id = given ?? "p:" + VaultPath.key(item.entry.path)
    // A copied file carries the original's id.
    if !seen.insert(id).inserted {
      id = NoteFile.newID()
      seen.insert(id)
    }
    let note = Note(id: id, path: item.entry.path, file: item.file, mtime: item.entry.mtime)
    notes[id] = note
    written[VaultPath.key(note.path)] = item.raw
    if given != nil, given != id { dirty.insert(id) }
    return note
  }

  /// Pick up what changed outside the app (Files, sync): files whose time
  /// changed are read again; under unsaved edits the change is merged in.
  public func refresh() async {
    guard isLoaded else { return }
    await exclusive { await readChanges() }
  }

  private func readChanges() async {
    let folder = folder
    let contents = await Self.inBackground { Contents(folder.scan()) }
    // A folder that can't be listed right now says nothing about its notes.
    guard contents.isWhole else { return }

    var byPath: [String: String] = [:]
    for note in notes.values where !note.isDraft { byPath[VaultPath.key(note.path)] = note.id }
    let stale = contents.notes.filter { entry in
      guard let id = byPath[VaultPath.key(entry.path)], let note = notes[id] else { return true }
      return note.mtime != entry.mtime
    }
    let read = await Self.read(stale, in: folder)
    let present = Set(contents.notes.map { VaultPath.key($0.path) })
    var isChanged = false

    // A note whose file is gone gives up its id: a file renamed or moved
    // outside the app comes back as the same note.
    func isGone(_ note: Note) -> Bool { !note.isDraft && !present.contains(VaultPath.key(note.path)) && !dirty.contains(note.id) }

    for item in read {
      let key = VaultPath.key(item.entry.path)
      let existing = byPath[key].flatMap { notes[$0] }
      if var existing {
        if let known = written[key], identical(known, item.raw) {
          existing.mtime = item.entry.mtime
          notes[existing.id] = existing
          continue
        }
        isChanged = true
        if dirty.contains(existing.id) {
          await merge(existing.id, with: item.raw, mtime: item.entry.mtime)
          continue
        }
      }
      isChanged = true
      var seen = Set(notes.values.filter { $0.id != existing?.id && !isGone($0) }.map(\.id))
      let note = adopt(item, seen: &seen)
      if let existing, existing.id != note.id { notes[existing.id] = nil }
    }
    for (key, id) in byPath where !present.contains(key) && !dirty.contains(id) {
      // Unless it was read again at its new path just now.
      if let note = notes[id], VaultPath.key(note.path) == key { notes[id] = nil }
      written[key] = nil
      isChanged = true
    }
    if contents.folders != folderPaths || contents.files != filePaths {
      folderPaths = contents.folders
      filePaths = contents.files
      isChanged = true
    }
    cache = Cache()
    if isChanged { changed() }
    for id in dirty where saves[id] == nil { scheduleSave(id, after: .zero) }
  }

  // MARK: Merging

  /// A file changed under a note with unsaved edits. Merged cleanly, the note
  /// shows both; otherwise it keeps this device's text and the other version
  /// goes to `onCollision`.
  private func merge(_ id: String, with raw: String, mtime: Double) async {
    guard var note = notes[id] else { return }
    let key = VaultPath.key(note.path)
    let base = written[key] ?? ""
    let result = mergeNoteText(base: base, ours: note.encoded, theirs: raw)
    written[key] = raw
    note.mtime = mtime
    if result.clean {
      let merged = NoteFile(parsing: result.text)
      note.content = merged.content
      note.isPinned = merged.meta.pinned
      if let updated = merged.meta.updatedAt {
        note.updatedAt = updated
        note.modified = Stamp.date(updated) ?? note.modified
      }
      replace(note)
    } else {
      replace(note)
      await keep(Collision(path: note.path, base: base, theirs: raw))
    }
    scheduleSave(id, after: .zero)
  }

  private func keep(_ collision: Collision) async {
    if let onCollision, await onCollision(collision) { return }
    let file = NoteFile(parsing: collision.theirs)
    create(folder: VaultPath.parent(collision.path), title: VaultPath.title(collision.path) + " (conflict)", content: file.content)
  }

  // MARK: For sync (inside `exclusive`)

  func hasUnsaved(_ id: String) -> Bool { dirty.contains(id) }

  /// Would this text, written to the note's file, merge with the edits not
  /// saved yet?
  func canAbsorb(_ id: String, _ raw: String) -> Bool {
    guard let note = notes[id] else { return false }
    return mergeNoteText(base: written[VaultPath.key(note.path)] ?? "", ours: note.encoded, theirs: raw.withUnixLineBreaks).clean
  }

  /// Sync wrote `raw` to a file: its note follows at once.
  func adoptDisk(_ path: String, _ raw: String, mtime: Double) async {
    guard let existing = note(at: path) else { return }
    let raw = raw.withUnixLineBreaks
    if hasUnsaved(existing.id) {
      await merge(existing.id, with: raw, mtime: mtime)
    } else {
      var seen = Set(notes.keys)
      seen.remove(existing.id)
      let note = adopt(ReadNote(entry: VaultEntry(path: existing.path, mtime: mtime), raw: raw, file: NoteFile(parsing: raw)), seen: &seen)
      if note.id != existing.id { notes[existing.id] = nil }
    }
    changed()
  }

  /// A file is somewhere else now: its note goes along, unsaved edits and all.
  func adoptMove(_ from: String, to: String) {
    let known = written.removeValue(forKey: VaultPath.key(from))
    guard var note = note(at: from) else { return }
    if let known { written[VaultPath.key(to)] = known }
    note.path = to
    notes[note.id] = note
    changed()
  }

  // MARK: Saving

  /// The vault's folder goes away or gets another name: nothing is written to
  /// where it was any more.
  public func close() {
    isClosed = true
    for id in Array(saves.keys) { cancelSave(id) }
    dirty = []
  }

  private func scheduleSave(_ id: String, after delay: Duration = saveDelay) {
    guard !isClosed, let note = notes[id], !note.isDraft else { return }
    dirty.insert(id)
    let now = ContinuousClock.now
    let first = saves[id]?.first ?? now
    saves[id]?.task.cancel()
    let wait = max(.zero, min(delay, Self.longestSaveDelay - (now - first)))
    let task = Task {
      try? await Task.sleep(for: wait)
      if Task.isCancelled { return }
      saves[id] = nil
      await exclusive { await save(id) }
    }
    saves[id] = (task, first)
  }

  private func save(_ id: String) async {
    guard let note = notes[id], !note.isDraft else {
      dirty.remove(id)
      return
    }
    let text = note.encoded
    let key = VaultPath.key(note.path)
    let known = written[key]
    if let known, identical(known, text) {
      dirty.remove(id)
      return
    }
    let folder = folder
    do {
      switch try await Self.inBackground({ try folder.save(note.path, text, over: known) }) {
      case .changed(let disk):
        await merge(id, with: disk.withUnixLineBreaks, mtime: note.mtime)
        changed()
      case .saved(let mtime):
        written[key] = text
        if var current = notes[id] {
          current.mtime = mtime
          replace(current)
          if identical(current.encoded, text) { dirty.remove(id) }
        } else {
          dirty.remove(id)
        }
        if saveError != nil { saveError = nil }
        touchedDisk()
      }
    } catch {
      saveError = error.localizedDescription
      // Again a little later; the edit stays in memory meanwhile.
      scheduleRetry(id)
    }
  }

  private func scheduleRetry(_ id: String) {
    let task = Task {
      try? await Task.sleep(for: .seconds(3))
      if Task.isCancelled { return }
      saves[id] = nil
      await exclusive { await save(id) }
    }
    saves[id] = (task, .now)
  }

  /// Save everything now.
  public func flush() async {
    // Again when a save found something to merge.
    for _ in 0..<3 {
      let pending = Array(saves.keys)
      for id in pending { cancelSave(id) }
      await exclusive { for id in pending { await save(id) } }
      if saves.isEmpty || saveError != nil { return }
    }
  }

  private func cancelSave(_ id: String) {
    saves.removeValue(forKey: id)?.task.cancel()
  }

  private func flush(_ id: String) async {
    guard saves[id] != nil || dirty.contains(id) else { return }
    cancelSave(id)
    await exclusive { await save(id) }
  }

  // MARK: Writing notes

  /// A new, empty note. It isn't in the list and has no file until something is
  /// written in it.
  public func draft(in folder: String = "") -> Note {
    let now = Stamp.text()
    let meta = NoteMeta(id: NoteFile.newID(), createdAt: now, updatedAt: now)
    var note = Note(id: meta.id!, path: VaultPath.note(folder: folder, title: ""), file: NoteFile(meta: meta, content: ""), mtime: 0)
    note.isDraft = true
    notes[note.id] = note
    untitled.insert(note.id)
    return note
  }

  /// Whether the note's title is only a stand-in.
  public func isUntitled(_ id: String) -> Bool { untitled.contains(id) }

  private func keepDraft(_ id: String, title: String) {
    guard var note = notes[id], note.isDraft else { return }
    note.path = freePath(folder: note.folder, title: title)
    note.isDraft = false
    notes[id] = note
    addFolders(note.folder)
    changed()
  }

  public func setContent(_ id: String, _ content: String) {
    guard let note = notes[id], !identical(note.content, content) else { return }
    if note.isDraft {
      if content.trimmed().isEmpty { return }
      keepDraft(id, title: "Untitled")
    }
    guard var kept = notes[id] else { return }
    kept.edit(content, at: Date())
    replace(kept)
    changedByTyping()
    scheduleSave(id)
  }

  /// An editor that started from `base` has `content` now. When the note was
  /// changed since (a sync, or the same note open twice), both changes stay: in
  /// one text, or as two notes where they can't be. Returns the note's text.
  @discardableResult
  public func edit(_ id: String, from base: String, to content: String) -> String {
    guard let note = notes[id] else { return content }
    if identical(note.content, base) || identical(note.content, content) || note.isDraft {
      setContent(id, content)
      return content
    }
    let merged = mergeText(base: base, ours: content, theirs: note.content)
    if merged.clean {
      setContent(id, merged.text)
      return merged.text
    }
    create(folder: note.folder, title: note.title + " (conflict)", content: note.content)
    setContent(id, content)
    return content
  }

  /// The note isn't open any more: one without a title gets it from its first
  /// line, an empty one goes.
  public func settle(_ id: String) async {
    guard let note = notes[id], untitled.contains(id) else { return }
    untitled.remove(id)
    if note.isDraft {
      notes[id] = nil
    } else if let title = PlainText.title(for: note.content) {
      let path = freePath(folder: note.folder, title: title, except: id)
      try? await relocate([id: path])
    } else {
      _ = try? await delete(id)
    }
  }

  public func setPinned(_ id: String, _ isPinned: Bool) {
    guard var note = notes[id], note.isPinned != isPinned else { return }
    note.isPinned = isPinned
    notes[id] = note
    changed()
    scheduleSave(id, after: .zero)
  }

  @discardableResult
  public func create(folder: String = "", title: String = "Untitled", content: String = "") -> Note {
    let path = freePath(folder: folder, title: title)
    let now = Stamp.text()
    let meta = NoteMeta(id: NoteFile.newID(), createdAt: now, updatedAt: now)
    let note = Note(id: meta.id!, path: path, file: NoteFile(meta: meta, content: content), mtime: Date().timeIntervalSince1970 * 1000)
    notes[note.id] = note
    addFolders(note.folder)
    changed()
    scheduleSave(note.id, after: .zero)
    return note
  }

  @discardableResult
  public func duplicate(_ id: String) -> Note? {
    notes[id].map { create(folder: $0.folder, title: $0.title + " copy", content: $0.content) }
  }

  private func takenPaths(except id: String? = nil) -> Set<String> {
    var taken = Set(notes.values.filter { !$0.isDraft && $0.id != id }.map { VaultPath.key($0.path) })
    taken.formUnion(folderPaths.map(VaultPath.key))
    taken.formUnion(filePaths.keys)
    return taken
  }

  /// "Title", "Title 1", … in a folder.
  private func freePath(folder: String, title: String, except id: String? = nil) -> String {
    let taken = takenPaths(except: id)
    let base = VaultPath.safeSegment(title)
    var candidate = VaultPath.note(folder: folder, title: base)
    var n = 1
    while taken.contains(VaultPath.key(candidate)) {
      candidate = VaultPath.note(folder: folder, title: "\(base) \(n)")
      n += 1
    }
    return candidate
  }

  private static func chain(_ folder: String) -> [String] {
    let parts = folder.split(separator: "/")
    return parts.indices.map { parts[...$0].joined(separator: "/") }
  }

  private func addFolders(_ folder: String) {
    folderPaths.formUnion(Self.chain(folder))
  }

  public func rename(_ id: String, to title: String) async throws {
    let clean = title.trimmed()
    guard let note = notes[id], !clean.isEmpty else { return }
    if note.isDraft {
      untitled.remove(id)
      keepDraft(id, title: clean)
      scheduleSave(id, after: .zero)
      return
    }
    guard clean != note.title else {
      untitled.remove(id)
      return
    }
    let path = VaultPath.note(folder: note.folder, title: clean)
    if takenPaths(except: id).contains(VaultPath.key(path)) { throw VaultError.taken(clean) }
    untitled.remove(id)
    try await relocate([id: path])
  }

  public func move(_ id: String, to folder: String) async throws {
    guard let note = notes[id], note.folder != folder else { return }
    if note.isDraft { return }
    let path = freePath(folder: folder, title: note.title, except: id)
    addFolders(folder)
    try await relocate([id: path])
  }

  /// Move notes, on disk and in the links to them.
  private func relocate(_ moves: [String: String]) async throws {
    let before = resolver
    defer { changed() }
    for (id, path) in moves {
      await flush(id)
      try await exclusive {
        guard let from = notes[id]?.path, from != path else { return }
        let folder = folder
        // One not saved yet has no file to move.
        if written[VaultPath.key(from)] != nil { try await Self.inBackground { try folder.move(from, to: path) } }
        adoptMoveOrPath(id, from, to: path)
        touchedDisk()
      }
    }
    cache = Cache()
    retargetLinks(to: Set(moves.keys), before: before)
  }

  private func adoptMoveOrPath(_ id: String, _ from: String, to: String) {
    if let known = written.removeValue(forKey: VaultPath.key(from)) { written[VaultPath.key(to)] = known }
    notes[id]?.path = to
    cache = Cache()
  }

  /// Links that pointed at a moved note and wouldn't find it any more get its
  /// new name.
  private func retargetLinks(to moved: Set<String>, before: LinkResolver) {
    let after = resolver
    let all = list
    for note in all {
      let content = WikiLink.retarget(note.content, among: before) { target in
        guard let old = before.resolve(target), moved.contains(old), after.resolve(target) != old, let now = notes[old] else { return nil }
        return NoteLinks.target(for: now, among: all)
      }
      if identical(content, note.content) { continue }
      notes[note.id]?.content = content
      scheduleSave(note.id, after: .zero)
    }
    cache = Cache()
  }

  // MARK: Deleting

  @discardableResult
  public func delete(_ id: String) async throws -> Deleted? {
    guard let note = notes[id] else { return nil }
    cancelSave(id)
    dirty.remove(id)
    notes[id] = nil
    untitled.remove(id)
    changed()
    if note.isDraft { return nil }
    let folder = folder
    let trashed = try await exclusive {
      // Edits not saved yet go to the trash with it.
      let key = VaultPath.key(note.path)
      let path = note.path
      let text = note.encoded
      let isSaved = written[key].map { identical($0, text) } ?? false
      written[key] = nil
      return try await Self.inBackground {
        if !isSaved { try folder.write(path, Data(text.utf8)) }
        return try folder.trash(path)
      }
    }
    touchedDisk()
    return Deleted(title: note.title, notes: [note], folders: [], folder: nil, trashed: trashed)
  }

  /// A folder and everything in it, to the trash.
  @discardableResult
  public func deleteFolder(_ path: String) async throws -> Deleted {
    let inside = notes(in: path, deep: true)
    for note in inside { await flush(note.id) }
    let folder = folder
    let trashed: String? = try await exclusive {
      guard folder.exists(path) else { return nil }
      return try await Self.inBackground { try folder.trash(path) }
    }
    for note in inside {
      cancelSave(note.id)
      dirty.remove(note.id)
      notes[note.id] = nil
      written[VaultPath.key(note.path)] = nil
    }
    let gone = folderPaths.filter { VaultPath.key($0) == VaultPath.key(path) || VaultPath.isInside($0, folder: path) }
    folderPaths.subtract(gone)
    filePaths = filePaths.filter { !VaultPath.isInside($0.value, folder: path) }
    changed()
    touchedDisk()
    return Deleted(title: VaultPath.name(path), notes: inside, folders: gone, folder: path, trashed: trashed)
  }

  public func restore(_ deleted: Deleted) async throws {
    guard let trashed = deleted.trashed else { return }
    let folder = folder
    let target = deleted.folder ?? deleted.notes.first.map { freePath(folder: $0.folder, title: $0.title) }
    guard let target else { return }
    try await exclusive { try await Self.inBackground { try folder.move(trashed, to: target) } }
    await refresh()
    touchedDisk()
  }

  /// The notes in the trash, the latest first.
  public func trashedNotes() async -> [VaultFolder.TrashedFile] {
    let folder = folder
    return await Self.inBackground { folder.trashedNotes() }
  }

  public func restore(_ file: VaultFolder.TrashedFile) async throws {
    let folder = folder
    let target = freePath(folder: VaultPath.parent(file.path), title: file.title)
    try await exclusive { try await Self.inBackground { try folder.move(file.id, to: target) } }
    await refresh()
    touchedDisk()
  }

  // MARK: Folders

  @discardableResult
  public func createFolder(_ name: String, in parent: String = "") async throws -> String {
    let taken = takenPaths()
    let base = VaultPath.safeSegment(name, fallback: "New folder")
    var path = VaultPath.join(parent, base)
    var n = 1
    while taken.contains(VaultPath.key(path)) {
      path = VaultPath.join(parent, "\(base) \(n)")
      n += 1
    }
    let folder = folder
    let made = path
    try await Self.inBackground { try folder.createFolder(made) }
    addFolders(path)
    changed()
    return path
  }

  @discardableResult
  public func renameFolder(_ path: String, to name: String) async throws -> String {
    try await moveFolder(path, to: VaultPath.join(VaultPath.parent(path), VaultPath.safeSegment(name, fallback: "Folder")))
  }

  /// `target`: its full new path.
  @discardableResult
  public func moveFolder(_ path: String, to target: String) async throws -> String {
    if path == target { return path }
    if VaultPath.isInside(target, folder: path) { throw VaultError.folderInItself }
    let isRespelled = VaultPath.key(path) == VaultPath.key(target)
    if !isRespelled, takenPaths().contains(VaultPath.key(target)) { throw VaultError.taken(VaultPath.name(target)) }
    let inside = notes(in: path, deep: true)
    for note in inside { await flush(note.id) }
    let before = resolver
    func rebased(_ inner: String) -> String { target + inner.dropFirst(path.count) }
    try await exclusive {
      let folder = folder
      try await Self.inBackground { try folder.exists(path) ? folder.move(path, to: target) : folder.createFolder(target) }
      for note in inside {
        if let from = notes[note.id]?.path { adoptMoveOrPath(note.id, from, to: rebased(from)) }
      }
      touchedDisk()
    }
    folderPaths = Set(folderPaths.map { VaultPath.key($0) == VaultPath.key(path) || VaultPath.isInside($0, folder: path) ? rebased($0) : $0 })
    addFolders(target)
    for (key, file) in filePaths where VaultPath.isInside(file, folder: path) {
      filePaths[key] = nil
      filePaths[VaultPath.key(rebased(file))] = rebased(file)
    }
    retargetLinks(to: Set(inside.map(\.id)), before: before)
    changed()
    return target
  }

  // MARK: Attachments

  /// Saves a file in the attachments folder, numbered if its name is taken.
  /// Returns its vault path.
  public func attach(_ data: Data, named name: String) async throws -> String {
    let path = VaultPath.unique(folder: VaultPath.attachments, name: VaultPath.safeSegment(name, fallback: "attachment"), taken: takenPaths())
    // Taken from here on, whoever attaches next.
    filePaths[VaultPath.key(path)] = path
    let folder = folder
    do {
      try await exclusive { _ = try await Self.inBackground { try folder.write(path, data) } }
    } catch {
      filePaths[VaultPath.key(path)] = nil
      throw error
    }
    addFolders(VaultPath.attachments)
    changed()
    touchedDisk()
    return path
  }
}
