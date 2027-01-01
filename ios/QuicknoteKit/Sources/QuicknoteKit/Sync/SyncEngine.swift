import Foundation

/// The vault as the engine sees it. Every change names the content it expects
/// to replace (its hash; nil for "nothing there") and is refused otherwise.
public protocol SyncFiles: Sendable {
  func list() async -> [VaultEntry]
  func read(_ path: String) async throws -> Data
  /// Hashes by path; a file that can't be read is left out.
  func hashes(_ paths: [String]) async -> [String: String]
  func write(_ path: String, _ data: Data, expect: String?) async throws -> WriteOutcome
  /// A new file, without waiting for whoever has the vault open.
  func create(_ path: String, _ data: Data) async throws -> WriteOutcome
  func remove(_ path: String, expect: String?) async throws -> WriteOutcome
  func move(_ from: String, to: String, expect: String?) async throws -> WriteOutcome
}

/// Where an engine keeps its state.
public protocol SyncStateStore: Sendable {
  /// nil when nothing usable is saved. Throws when it can't be read right now:
  /// that must not make sync start over.
  func load() async throws -> SyncState?
  func save(_ state: SyncState) async throws
}

/// One vault kept in step with its copy on a sync server. A cycle pulls what
/// changed on the server, looks at the files on this device, asks the planner
/// what to do and does it; then again while that turned up more.
///
/// A port of the desktop's engine.js. The safety rules both keep:
///
/// - A write to the server names the rev it replaces; a 409 means pull and
///   think again.
/// - Files are only deleted (moved to the vault's trash) when the other side
///   deleted them and this side didn't change them: an edit beats a delete.
/// - Two edits that can't be merged become a conflict: this device's text stays
///   in the file, the other one is kept until the user chooses, and the file
///   isn't pushed meanwhile.
/// - What was sent is remembered until the server's answer is known. When the
///   answer got lost, the version found there later is recognized as this
///   device's own.
/// - Most of the vault gone at once is more likely a folder that isn't there
///   than a wish: those deletes are held until the user confirms them.
public actor SyncEngine {
  private static let maxRounds = 5
  private static let parallel = 4
  private static let heldDeletes = 5
  /// A file changed this recently is hashed again next time: another change
  /// could still leave it with the same time and size.
  private static let racyMillis: Double = 2000
  private static let progressFrom = 20
  private static let maxSent = 8
  private static let maxEpochs = 20

  public struct Progress: Equatable, Sendable {
    public var done: Int
    public var total: Int
  }

  public enum Choice: Equatable, Sendable {
    /// Keep this device's version.
    case ours
    case theirs
    /// Theirs is saved beside it as "Title (conflict).md".
    case both
    /// An edited merge.
    case text(String)
  }

  public enum HeldChoice: Sendable { case delete, restore }

  private let api: SyncClient.VaultAPI
  private let files: any SyncFiles
  private let store: any SyncStateStore
  private let device: SyncDevice
  private let vault: String
  private let now: @Sendable () -> Date
  private let onProgress: @Sendable (Progress?) -> Void
  private var maxFileSize = 100 * 1024 * 1024

  private var state = SyncState()
  private var isLoaded = false
  private var isDirty = false
  private var running: Task<SyncReport, any Error>?
  private var goAgain = false
  private var approved = Set<String>()
  private var held: HeldDeletes?

  // What one cycle knows.
  private var report = SyncReport()
  private var blobs: [String: Data]?
  private var local: [String: LocalFile] = [:]
  private var stored = Set<String>()
  private var folders: [String: String] = [:]
  private var retry = false

  public init(
    client: SyncClient, vault: String, device: SyncDevice, files: any SyncFiles, store: any SyncStateStore,
    now: @escaping @Sendable () -> Date = { Date() }, onProgress: @escaping @Sendable (Progress?) -> Void = { _ in }
  ) {
    api = client.vault(vault, device: device)
    self.vault = vault
    self.device = device
    self.files = files
    self.store = store
    self.now = now
    self.onProgress = onProgress
  }

  public func setMaxFileSize(_ bytes: Int) {
    maxFileSize = bytes
  }

  // MARK: - State

  /// State agreed with another server vault is worth nothing: start from a union.
  private func load() async throws {
    if isLoaded { return }
    let saved = try await store.load()
    // Someone else may have loaded it during the wait.
    if isLoaded { return }
    if let saved, saved.version == SyncState.currentVersion, saved.vault == nil || saved.vault == vault { state = saved }
    state.vault = vault
    isLoaded = true
  }

  private func saveState() async throws {
    isDirty = false
    try await store.save(state)
  }

  public var conflicts: [SyncConflict] {
    get async throws {
      try await load()
      return state.conflicts.values.sorted { $0.at < $1.at }
    }
  }

  // Cycles and the user's decisions change the state one at a time.
  private var isBusy = false
  private var waiting: [CheckedContinuation<Void, Never>] = []

  private func serially<Value>(_ work: () async throws -> Value) async rethrows -> Value {
    if isBusy { await withCheckedContinuation { waiting.append($0) } } else { isBusy = true }
    defer { if waiting.isEmpty { isBusy = false } else { waiting.removeFirst().resume() } }
    return try await work()
  }

  // MARK: - Cycles

  /// Sync now; a request while a cycle runs makes it go once more after.
  public func sync() async throws -> SyncReport {
    if let running {
      goAgain = true
      return try await running.value
    }
    let task = Task { try await self.cycles() }
    running = task
    return try await withTaskCancellationHandler { try await task.value } onCancel: { task.cancel() }
  }

  private func cycles() async throws -> SyncReport {
    // In the same step as the last look at `goAgain`: a request that comes later starts anew.
    defer { running = nil }
    var total = SyncReport()
    repeat {
      goAgain = false
      let result = try await serially { try await cycle() }
      let changed = total.changed.union(result.changed)
      total = result
      total.changed = changed
    } while goAgain
    return total
  }

  /// What the running or last cycle changed on this device, failed or not.
  public var changedPaths: Set<String> { report.changed }

  /// True once the server has changes this device didn't make or hasn't seen,
  /// false when the wait ran out.
  public func waitForChanges(seconds: Int) async throws -> Bool {
    try await load()
    let cursor = state.cursor
    let page = try await api.changes(since: cursor, epoch: state.epoch, wait: seconds)
    if page.reset || page.more { return true }
    let news = page.changes.contains { syncs($0) && state.remote[VaultPath.key($0.path)]?.rev != $0.rev }
    // Only this device's own writes coming back: nothing to do for them.
    if !news, state.cursor == cursor { see(page) }
    return news
  }

  private func see(_ page: ChangesPage) {
    if state.cursor == page.seq, state.epoch == page.epoch { return }
    if let epoch = state.epoch, epoch != page.epoch {
      state.epochs = (state.epochs + [.init(epoch: epoch, cursor: state.cursor)]).suffix(Self.maxEpochs)
    }
    state.cursor = page.seq
    state.epoch = page.epoch
    isDirty = true
  }

  private func cycle() async throws -> SyncReport {
    try await load()
    report = SyncReport()
    blobs = [:]
    held = nil
    do {
      try await rounds()
    } catch {
      finishCycle()
      if isDirty { try? await saveState() }
      throw error
    }
    finishCycle()
    if isDirty { try await saveState() }
    report.held = held
    return report
  }

  private func finishCycle() {
    blobs = nil
    onProgress(nil)
  }

  private func rounds() async throws {
    for round in 0..<Self.maxRounds {
      report.skipped = []
      report.errors = []
      try Task.checkCancellation()
      try await pull()
      var input = await scan()
      if let need = input.idsNeeded() { input.ids = try await gatherIDs(local: need.local, remote: need.remote) }
      let actions = holdDeletes(planSync(input))
      if actions.isEmpty { return }
      retry = false
      stored = Set(state.remote.values.compactMap(\.content))
      try await announce(actions)
      try await perform(actions)
      if !retry { return }
      // Still not settled: soon again, rather than calling it synced.
      if round == Self.maxRounds - 1 { report.deferred = true }
    }
  }

  /// Remember what's about to be uploaded, on disk: should the app be closed
  /// or the connection drop before the answer, it's known next time.
  private func announce(_ actions: [SyncAction]) async throws {
    var any = false
    for action in actions {
      switch action {
      case .upload(let key, _, _, let hash), .moveRemote(_, let key, _, _, _, _, let hash):
        remember(key, hash)
        any = true
      default: break
      }
    }
    isDirty = true
    if any { try await saveState() }
  }

  private func remember(_ key: String, _ hash: String) {
    state.sent[key] = ((state.sent[key] ?? []).filter { $0 != hash } + [hash]).suffix(Self.maxSent)
    isDirty = true
  }

  /// Deletes go last: when the connection drops halfway, a file may be there
  /// twice for a while, never not at all.
  private func perform(_ actions: [SyncAction]) async throws {
    let total = actions.count
    var done = 0
    if total >= Self.progressFrom { onProgress(Progress(done: 0, total: total)) }
    for phase in [actions.filter { !$0.isDelete }, actions.filter(\.isDelete)] {
      try await each(phase, { engine, action in try await engine.run(action) }) { _, _ in
        done += 1
        if total >= Self.progressFrom { onProgress(Progress(done: done, total: total)) }
      }
    }
  }

  /// Run `work` over `items`, a few at a time. The first failure stops new work
  /// from starting; it's thrown once the work under way has finished, so an
  /// upload isn't cut off because another failed.
  private func each<Item: Sendable, Output: Sendable>(
    _ items: [Item], _ work: @escaping @Sendable (isolated SyncEngine, Item) async throws -> Output, finished: (Item, Output) -> Void
  ) async throws {
    let failure = await withTaskGroup(of: (Item, Result<Output, any Error>).self) { group -> (any Error)? in
      var failure: (any Error)?
      var next = 0
      var underWay = 0
      while true {
        while failure == nil, next < items.count, underWay < Self.parallel {
          let item = items[next]
          next += 1
          underWay += 1
          group.addTask {
            do { return (item, .success(try await work(self, item))) } catch { return (item, .failure(error)) }
          }
        }
        guard let (item, result) = await group.next() else { return failure }
        underWay -= 1
        switch result {
        case .success(let output): finished(item, output)
        case .failure(let error): failure = failure ?? error
        }
      }
    }
    if let failure { throw failure }
  }

  /// Leave out the deletes to hold. With no file left here at all, nothing is
  /// done meanwhile: the folder may not be the vault.
  private func holdDeletes(_ actions: [SyncAction]) -> [SyncAction] {
    held = nil
    let keys = actions.compactMap { action -> String? in
      if case .deleteRemote(let key, _, _) = action, !approved.contains(key) { return key }
      return nil
    }
    let total = state.base.values.count { $0.hash != nil }
    let isEmpty = local.isEmpty
    guard isEmpty ? keys.count > 1 : keys.count >= Self.heldDeletes && keys.count * 2 > total else { return actions }
    held = HeldDeletes(count: keys.count, total: total, keys: keys)
    if isEmpty { return [] }
    let holding = Set(keys)
    return actions.filter { action in
      if case .deleteRemote(let key, _, _) = action { return !holding.contains(key) }
      return true
    }
  }

  /// The user's answer about the deletes held: delete them on every device, or
  /// bring the files back here. Takes effect with the next sync.
  public func settleDeletes(_ choice: HeldChoice) async throws {
    try await serially {
      try await load()
      let keys = held?.keys ?? []
      held = nil
      switch choice {
      case .delete: approved.formUnion(keys)
      case .restore:
        // Nothing agreed about them: files only the server has.
        for key in keys { state.base[key] = nil }
        try await saveState()
      }
    }
  }

  // MARK: - Pull

  /// Is this a record of a file this device may hold?
  private func syncs(_ record: RemoteRecord) -> Bool {
    if SyncPath.problem(record.path) != nil || SyncPath.isExcluded(record.path) { return false }
    guard !record.deleted else { return true }
    guard let hash = record.hash, hash.utf8.count == 64 else { return false }
    return hash.utf8.allSatisfy { (0x30...0x39).contains($0) || (0x61...0x66).contains($0) }
  }

  private func pull() async throws {
    // After a reset the records are gathered aside, and take over once all are
    // here: stopped halfway, the next pull is told to reset again.
    var fresh: [String: RemoteRecord]?
    var common = 0
    var cursor = state.cursor
    var epoch = state.epoch
    while true {
      let page = try await api.changes(since: cursor, epoch: epoch)
      if page.reset {
        fresh = [:]
        if let shared = page.common, shared > 0 { common = shared } else { common = try await commonHistory() }
      }
      for record in page.changes where syncs(record) {
        let key = VaultPath.key(record.path)
        if fresh != nil { fresh?[key] = record } else { learn(key, record) }
      }
      cursor = page.seq
      epoch = page.epoch
      if fresh == nil { see(page) }
      if !page.more { break }
    }
    guard let fresh else { return }
    rebase(fresh, common)
    state.epochs.removeAll { $0.cursor > common }
    state.cursor = cursor
    state.epoch = epoch
    isDirty = true
  }

  /// The server doesn't know the epoch this device was in (it began after the
  /// backup was made): an earlier one may still tell what both share.
  private func commonHistory() async throws -> Int {
    for past in state.epochs.reversed() {
      let page = try await api.changes(since: past.cursor, epoch: past.epoch)
      if !page.reset { return past.cursor }
      if let common = page.common, common > 0 { return common }
    }
    return 0
  }

  private func learn(_ key: String, _ record: RemoteRecord) {
    state.remote[key] = record
    isDirty = true
    // An upload that did arrive, though its answer never came back.
    if let hash = record.content, state.sent[key]?.contains(hash) == true, state.conflicts[key] == nil {
      agree(key, record.path, hash, record.rev)
    }
  }

  /// The server went back in time (restored from a backup, or wiped): its
  /// history and the one this device knows agree up to `common`. What was
  /// agreed since is this device's news now, to be sent again; where another
  /// device wrote something else meanwhile, nothing is agreed.
  private func rebase(_ records: [String: RemoteRecord], _ common: Int) {
    state.remote = records
    for (key, base) in state.base where base.rev > common {
      if let record = records[key], record.rev <= common || record.content == base.hash {
        state.base[key] = BaseEntry(path: base.path, hash: record.content, rev: record.rev)
      } else {
        state.base[key] = nil
      }
    }
  }

  // MARK: - This device's files

  private func scan() async -> PlanInput {
    let entries = await files.list()
    var found: [String: LocalFile] = [:]
    var skip = Set<String>()
    var toHash: [VaultEntry] = []
    var seen = Set<String>()
    var unreadable: [String] = []
    folders = [:]
    for entry in entries {
      let key = VaultPath.key(entry.path)
      if entry.unreadable, entry.path.isEmpty || !SyncPath.isExcluded(entry.path) {
        // Not to be taken for deleted.
        report.skipped.append(SkippedFile(path: entry.path, reason: "can’t be read"))
        if entry.isFolder { unreadable.append(key.isEmpty ? "" : key + "/") } else { skip.insert(key) }
        continue
      }
      if entry.isFolder {
        if folders[key] == nil { folders[key] = entry.path }
        continue
      }
      if SyncPath.isExcluded(entry.path) { continue }
      let problem =
        SyncPath.problem(entry.path)
        ?? (seen.contains(key) ? "another file differs only in letter case" : nil)
        ?? (entry.size > maxFileSize ? "too large for the server" : nil)
      seen.insert(key)
      if let problem {
        report.skipped.append(SkippedFile(path: entry.path, reason: problem))
        // The first of two spellings still syncs.
        if found[key] == nil, !toHash.contains(where: { VaultPath.key($0.path) == key }) { skip.insert(key) }
        continue
      }
      if let cached = state.cache[key], identical(cached.path, entry.path), cached.size == entry.size, cached.mtime == entry.mtime {
        found[key] = LocalFile(path: entry.path, hash: cached.hash, size: entry.size, mtime: entry.mtime)
      } else {
        toHash.append(entry)
      }
    }
    for key in Set(state.base.keys).union(state.remote.keys) where unreadable.contains(where: { key.hasPrefix($0) }) { skip.insert(key) }
    let started = Date().timeIntervalSince1970 * 1000
    if !toHash.isEmpty {
      let hashes = await files.hashes(toHash.map(\.path))
      for entry in toHash {
        let key = VaultPath.key(entry.path)
        guard let hash = hashes[entry.path] else {
          // Unreadable right now: leave it for later rather than take it for deleted.
          skip.insert(key)
          report.deferred = true
          continue
        }
        found[key] = LocalFile(path: entry.path, hash: hash, size: entry.size, mtime: entry.mtime)
      }
      isDirty = true
    }
    state.cache = found.filter { abs(started - $0.value.mtime) > Self.racyMillis }
      .mapValues { CachedHash(path: $0.path, size: $0.size, mtime: $0.mtime, hash: $0.hash) }
    local = found
    return PlanInput(base: state.base, remote: state.remote, local: found, conflicts: state.conflicts, skip: skip)
  }

  /// A path from another device, in this device's spelling of its folders:
  /// "projects" there goes into "Projects" here, not into a second folder.
  private func localPath(_ path: String) -> String {
    let parts = path.split(separator: "/").map(String.init)
    for n in stride(from: parts.count - 1, to: 0, by: -1) {
      if let folder = folders[VaultPath.key(parts[..<n].joined(separator: "/"))] { return ([folder] + parts[n...]).joined(separator: "/") }
    }
    return path
  }

  private struct Contents {
    var data: Data
    var hash: String
    var text: String? { decodeUTF8(data) }
  }

  private func readLocal(_ path: String, expect: String? = nil) async -> Contents? {
    guard let data = try? await files.read(path) else { return nil }
    let hash = sha256Hex(data)
    if let expect, hash != expect { return nil }
    return Contents(data: data, hash: hash)
  }

  private func blob(_ hash: String) async throws -> Data {
    if let known = blobs?[hash] { return known }
    let data = try await api.blob(hash)
    if data.count < 4 * 1024 * 1024 { blobs?[hash] = data }
    return data
  }

  private func blob(of record: RemoteRecord) async throws -> Data {
    guard let hash = record.content else { throw SyncError.protocolMismatch("The server sent a file without content") }
    return try await blob(hash)
  }

  /// A merge base: gone from the server (collected after its retention) is the
  /// same as having none.
  private func baseText(_ hash: String?) async throws -> String {
    guard let hash else { return "" }
    do {
      return decodeUTF8(try await blob(hash)) ?? ""
    } catch SyncError.notFound {
      return ""
    }
  }

  private func gatherIDs(local need: Set<String>, remote: Set<String>) async throws -> PlanInput.IDs {
    var ids = PlanInput.IDs()
    try await each(need.sorted(), { engine, key in
      guard let path = engine.local[key]?.path else { return nil }
      return await engine.readLocal(path)?.text.flatMap(NoteFile.id)
    }) { ids.local[$0] = $1 }
    try await each(remote.sorted(), { engine, key in
      guard let hash = engine.state.remote[key]?.content else { return nil }
      return decodeUTF8(try await engine.blob(hash)).flatMap(NoteFile.id)
    }) { ids.remote[$0] = $1 }
    return ids
  }

  // MARK: - Actions

  private func run(_ action: SyncAction) async throws {
    do {
      try await perform(action)
    } catch SyncError.conflict(let current) {
      // Someone else wrote first: take their record and think again.
      if let current, syncs(current) { learn(VaultPath.key(current.path), current) }
      retry = true
    } catch let error as SyncError where error.stopsSync {
      throw error
    } catch let error as CancellationError {
      throw error
    } catch {
      report.errors.append(SkippedFile(path: action.path, reason: (error as? SyncError)?.message ?? error.localizedDescription))
    }
  }

  private func perform(_ action: SyncAction) async throws {
    switch action {
    case .upload(let key, let path, let base, _):
      try await upload(key, path, base: base)
    case .moveRemote(let key, let to, let path, let from, let fromRev, let base, _):
      guard let file = await readLocal(path) else { return retry = true }
      try await push(to, path, file.data, file.hash, base: base, from: (key, from, fromRev))
    case .moveLocal(let key, let to, let path, let record, let expect, let fromRev):
      let target = localPath(record.path)
      guard try await move(path, to: target, expect: expect) else { return }
      agree(key, path, nil, fromRev)
      agree(to, target, record.content, record.rev)
    case .respellLocal(let key, let path, let record, let expect):
      let target = VaultPath.join(VaultPath.parent(path), VaultPath.name(record.path))
      guard try await move(path, to: target, expect: expect) else { return }
      agree(key, target, record.content, record.rev)
    case .deleteRemote(let key, let path, let base):
      try await deleteRemote(key, path, base: base)
    case .download(let key, let path, let record, let expect):
      try await download(key, path, record, expect: expect)
    case .deleteLocal(let key, let path, let expect, let rev):
      if refused(try await files.remove(path, expect: expect)) { return }
      report.changed.insert(path)
      agree(key, path, nil, rev)
    case .adopt(let key, _, let record):
      agree(key, local[key]?.path ?? record.path, record.content, record.rev)
    case .merge(let key, let path, let record, let baseHash, let localHash):
      try await merge(key, path, record, baseHash: baseHash, localHash: localHash)
    case .keepBoth(let key, let path, let record, let localHash, let distinct):
      try await keepBoth(key, path, record, localHash: localHash, distinct: distinct)
    case .renameLocal(let key, let to, let path, let record, let baseHash, let localHash, let toRev):
      try await renameLocal(key, to, path, record, baseHash: baseHash, localHash: localHash, toRev: toRev)
    case .renameRemote(let key, let to, let path, let record, let baseHash, let localHash, let fromRev):
      try await renameRemote(key, to, path, record, baseHash: baseHash, localHash: localHash, fromRev: fromRev)
    case .renameBoth(let key, let to, let path, let record, let localHash, let bases):
      try await renameBoth(key, to, path, record, localHash: localHash, bases: bases)
    case .conflictUpdate(let key, _, let record):
      try await updateConflict(key, record)
    case .conflictSettled(let key, let path, let record):
      state.conflicts[key] = nil
      agree(key, path, record.content, record.rev)
    }
  }

  private func agree(_ key: String, _ path: String, _ hash: String?, _ rev: Int) {
    state.base[key] = BaseEntry(path: path, hash: hash, rev: rev)
    state.sent[key] = nil
    isDirty = true
  }

  /// A local change was refused: the file changed under us (look again next
  /// round), or it has edits not saved yet (the save will bring another sync).
  private func refused(_ outcome: WriteOutcome) -> Bool {
    switch outcome {
    case .done: return false
    case .refused: retry = true
    case .busy: report.deferred = true
    }
    return true
  }

  private func writeLocal(_ path: String, _ data: Data, expect: String?) async throws -> Bool {
    if refused(try await files.write(path, data, expect: expect)) { return false }
    report.changed.insert(path)
    return true
  }

  private func move(_ path: String, to target: String, expect: String) async throws -> Bool {
    if refused(try await files.move(path, to: target, expect: expect)) { return false }
    report.changed.formUnion([path, target])
    return true
  }

  /// Write a file on the server over its rev `base`. With `from` it's a rename:
  /// that file goes in the same step.
  private func push(
    _ key: String, _ path: String, _ data: Data, _ hash: String, base: Int, from: (key: String, path: String, rev: Int)? = nil
  ) async throws {
    if data.count > maxFileSize {
      report.skipped.append(SkippedFile(path: path, reason: "too large for the server"))
      return
    }
    remember(key, hash)
    let origin = from.map { (path: $0.path, rev: $0.rev) }
    let known = stored.contains(hash)
    var result: PutResult
    do {
      result = try await api.put(path, base: base, data: data, hash: hash, reuse: known, from: origin)
    } catch SyncError.notFound where known {
      result = try await api.put(path, base: base, data: data, hash: hash, reuse: false, from: origin)
    }
    state.remote[key] = result.record
    stored.insert(hash)
    agree(key, path, hash, result.record.rev)
    guard let from else { return }
    if let moved = result.moved {
      state.remote[from.key] = moved
      agree(from.key, from.path, nil, moved.rev)
    } else {
      // A server that doesn't know renames.
      try await deleteRemote(from.key, from.path, base: from.rev)
    }
  }

  private func upload(_ key: String, _ path: String, base: Int) async throws {
    guard let file = await readLocal(path) else { return retry = true }
    try await push(key, path, file.data, file.hash, base: base)
  }

  private func deleteRemote(_ key: String, _ path: String, base: Int) async throws {
    let record = try await api.delete(path, base: base)
    approved.remove(key)
    state.remote[key] = record
    agree(key, record.path, nil, record.rev)
  }

  private func download(_ key: String, _ path: String, _ record: RemoteRecord, expect: String?) async throws {
    let data = try await blob(of: record)
    // A new file goes where this device spells the folder.
    let target = expect == nil ? localPath(path) : path
    guard try await writeLocal(target, data, expect: expect) else { return }
    // Agreed under the name it has here; a respelled one follows next round.
    let previous = state.base[key]?.path
    agree(key, target, record.content, record.rev)
    if previous != nil, SyncPath.respelled(target, record.path) { retry = true }
  }

  /// What both versions of a file grew from: the content last agreed on, or a
  /// later upload of this device whose answer got lost, when the server's
  /// version came after it.
  private func ancestor(_ key: String, _ path: String, _ baseHash: String?) async throws -> String? {
    guard let sent = state.sent[key], !sent.isEmpty else { return baseHash }
    do {
      let versions = try await api.versions(path, since: state.base[key]?.rev ?? 0)
      return versions.last { $0.hash.map(sent.contains) ?? false }?.hash ?? baseHash
    } catch let error as SyncError {
      // A server from before it kept versions.
      switch error {
      case .notFound, .protocolMismatch: return baseHash
      default: throw error
      }
    }
  }

  private static func merged(_ path: String, base: String, ours: String, theirs: String) -> MergeResult {
    VaultPath.isNote(path) ? mergeNoteText(base: base, ours: ours, theirs: theirs) : mergeText(base: base, ours: ours, theirs: theirs)
  }

  /// Both sides edited a text file: merge, or keep both when they are two
  /// different notes that happen to share a name.
  private func merge(_ key: String, _ path: String, _ record: RemoteRecord, baseHash: String?, localHash: String) async throws {
    guard let mine = await readLocal(path, expect: localHash) else { return retry = true }
    let theirData = try await blob(of: record)
    guard let ours = mine.text, let theirs = decodeUTF8(theirData) else {
      return try await keepBoth(key, path, record, localHash: localHash, distinct: false)
    }
    if baseHash == nil, VaultPath.isNote(path), let a = NoteFile.id(of: ours), let b = NoteFile.id(of: theirs), a != b {
      return try await keepBoth(key, path, record, localHash: localHash, distinct: true)
    }
    let common = try await ancestor(key, path, baseHash)
    let base = try await baseText(common)
    let result = Self.merged(path, base: base, ours: ours, theirs: theirs)
    if result.clean {
      _ = try await applyMerged(key, path, result.text, ours: ours, oursHash: mine.hash, theirs: theirs, record)
    } else {
      state.sent[key] = nil
      isDirty = true
      state.conflicts[key] = SyncConflict(
        key: key, path: path, at: Stamp.text(now()), base: .init(hash: common, text: base), theirs: Self.theirs(record, theirs))
    }
  }

  private static func theirs(_ record: RemoteRecord, _ text: String) -> SyncConflict.Theirs {
    SyncConflict.Theirs(
      hash: record.content ?? "", rev: record.rev, text: text, device: record.device, deviceName: record.deviceName, updated: record.updated)
  }

  /// Write a clean merge here and on the server, as needed.
  private func applyMerged(
    _ key: String, _ path: String, _ merged: String, ours: String, oursHash: String, theirs: String, _ record: RemoteRecord
  ) async throws -> Bool {
    let data = Data(merged.utf8)
    if !identical(merged, ours), try await !writeLocal(path, data, expect: oursHash) { return false }
    if identical(merged, theirs) {
      agree(key, path, record.content, record.rev)
    } else {
      try await push(key, path, data, sha256Hex(data), base: record.rev)
    }
    return true
  }

  /// Both kept: this device's file moves aside, the other one takes its place.
  private func keepBoth(_ key: String, _ path: String, _ record: RemoteRecord, localHash: String, distinct: Bool) async throws {
    let taken = Set(local.keys).union(state.remote.filter { $0.value.content != nil }.keys)
    let target =
      distinct ? SyncPath.freeName(path, taken: taken) : SyncPath.conflictName(path, device: device.name, date: now(), taken: taken)
    if refused(try await files.move(path, to: target, expect: localHash)) { return }
    report.changed.insert(target)
    // Nothing is at the path now; the moved file is pushed next round.
    local[key] = nil
    local[VaultPath.key(target)] = LocalFile(path: target, hash: localHash)
    retry = true
    if try await writeLocal(path, blob(of: record), expect: nil) { agree(key, path, record.content, record.rev) }
  }

  /// Renamed here (key → to), edited on the other device: the edit follows the
  /// note to its new name, and the old name is deleted on the server.
  private func renameLocal(
    _ key: String, _ to: String, _ path: String, _ record: RemoteRecord, baseHash: String?, localHash: String, toRev: Int
  ) async throws {
    guard let mine = await readLocal(path, expect: localHash) else { return retry = true }
    let theirData = try await blob(of: record)
    if let ours = mine.text, let theirs = decodeUTF8(theirData) {
      let result = mergeNoteText(base: try await baseText(baseHash), ours: ours, theirs: theirs)
      if result.clean {
        let data = Data(result.text.utf8)
        if !identical(result.text, ours), try await !writeLocal(path, data, expect: mine.hash) { return }
        try await push(to, path, data, sha256Hex(data), base: toRev, from: (key, record.path, record.rev))
        return
      }
    }
    // Can't be merged: both versions stay, the other one at the old name.
    try await download(key, record.path, record, expect: nil)
    try await upload(to, path, base: toRev)
  }

  /// Renamed on the other device (key → to), edited here: this device's edit
  /// moves to the new name, the old file goes.
  private func renameRemote(
    _ key: String, _ to: String, _ path: String, _ record: RemoteRecord, baseHash: String?, localHash: String, fromRev: Int
  ) async throws {
    guard let mine = await readLocal(path, expect: localHash) else { return retry = true }
    let theirData = try await blob(of: record)
    if let ours = mine.text, let theirs = decodeUTF8(theirData) {
      let result = mergeNoteText(base: try await baseText(baseHash), ours: ours, theirs: theirs)
      if result.clean {
        let target = localPath(record.path)
        guard try await move(path, to: target, expect: mine.hash) else { return }
        agree(key, path, nil, fromRev)
        // Agreed so far: what the edit was made on, now at its new name. Should
        // the rest fail, the next round merges the two again.
        agree(to, target, baseHash, fromRev)
        _ = try await applyMerged(to, target, result.text, ours: ours, oursHash: mine.hash, theirs: theirs, record)
        return
      }
    }
    // Both stay: this device's edit at the old name, theirs at the new one.
    try await upload(key, path, base: fromRev)
    try await download(to, record.path, record, expect: nil)
  }

  /// Renamed on both devices, to different names: it's one note, so it takes
  /// the name the server has, with the edits of both.
  private func renameBoth(_ key: String, _ to: String, _ path: String, _ record: RemoteRecord, localHash: String, bases: [String]) async throws {
    guard let mine = await readLocal(path, expect: localHash) else { return retry = true }
    let theirData = try await blob(of: record)
    if let ours = mine.text, let theirs = decodeUTF8(theirData) {
      var merged = identical(ours, theirs) ? ours : nil
      var common: String?
      if merged == nil {
        // The version both grew from: the one with their id.
        let id = NoteFile.id(of: ours)
        for hash in bases {
          let base = try await baseText(hash)
          guard NoteFile.id(of: base) == id else { continue }
          let result = mergeNoteText(base: base, ours: ours, theirs: theirs)
          if result.clean { merged = result.text }
          common = hash
          break
        }
      }
      if let merged {
        let target = localPath(record.path)
        guard try await move(path, to: target, expect: mine.hash) else { return }
        // As in renameRemote.
        if let common { agree(to, target, common, 0) }
        _ = try await applyMerged(to, target, merged, ours: ours, oursHash: mine.hash, theirs: theirs, record)
        return
      }
    }
    // Can't be merged: both stay.
    try await download(to, record.path, record, expect: nil)
    try await upload(key, path, base: state.remote[key]?.rev ?? 0)
  }

  // MARK: - Conflicts

  /// The other device changed a conflicted file again: try the merge anew.
  private func updateConflict(_ key: String, _ record: RemoteRecord?) async throws {
    guard var conflict = state.conflicts[key] else { return }
    // The other version came from another app on this device, never from the
    // server (or the server lost it): it's kept as a copy before the conflict
    // goes or the server's version takes its place.
    if conflict.theirs.local || record == nil, conflict.theirs.hash != record?.content, !conflict.copied {
      _ = try await keepCopy(conflict.path, conflict.theirs.text)
      conflict.copied = true
      state.conflicts[key] = conflict
      isDirty = true
    }
    guard let record, record.content != nil else {
      // Deleted there: this device's version wins (an edit beats a delete).
      state.conflicts[key] = nil
      retry = true
      return
    }
    let theirs = decodeUTF8(try await blob(of: record))
    let mine = await readLocal(conflict.path)
    if let theirs, let mine, let ours = mine.text {
      let result = Self.merged(conflict.path, base: conflict.base.text, ours: ours, theirs: theirs)
      if result.clean {
        if try await applyMerged(key, conflict.path, result.text, ours: ours, oursHash: mine.hash, theirs: theirs, record) {
          state.conflicts[key] = nil
        }
        return
      }
    }
    conflict.copied = false
    conflict.theirs = Self.theirs(record, theirs ?? "")
    state.conflicts[key] = conflict
  }

  /// `text` saved beside `path` as "Name (conflict).ext" (numbered when taken).
  /// A note copy gets an id of its own, so the two don't collide.
  private func keepCopy(_ path: String, _ text: String) async throws -> String {
    let taken = Set(await files.list().map { VaultPath.key($0.path) })
    let (stem, ext) = VaultPath.splitExtension(VaultPath.name(path))
    let target = SyncPath.firstFree(taken) { n in VaultPath.join(VaultPath.parent(path), "\(stem) (conflict\(n > 1 ? " \(n)" : ""))\(ext)") }
    var copy = text
    if VaultPath.isNote(path) {
      var note = NoteFile(parsing: text)
      if note.hasHeader {
        note.meta.id = NoteFile.newID()
        copy = note.encoded()
      }
    }
    guard case .done = try await files.create(target, Data(copy.utf8)) else { throw VaultError.taken(VaultPath.name(target)) }
    report.changed.insert(target)
    return target
  }

  /// Two versions met outside a sync (unsaved edits here, the file changed on
  /// disk): the file keeps this device's, the other waits in a conflict.
  public func registerConflict(path: String, base: String, theirs: String) async throws {
    try await load()
    let key = VaultPath.key(path)
    let remote = state.remote[key]
    let hash = sha256Hex(Data(theirs.utf8))
    let fromServer = remote?.content == hash
    let previous = state.conflicts[key]
    if let previous, previous.theirs.local, previous.theirs.hash != hash { _ = try await keepCopy(path, previous.theirs.text) }
    var other = SyncConflict.Theirs(hash: hash, rev: remote?.rev ?? 0, text: theirs, updated: now().timeIntervalSince1970 * 1000, local: !fromServer)
    if fromServer, let remote { other = Self.theirs(remote, theirs) }
    state.conflicts[key] = SyncConflict(
      key: key, path: path, at: Stamp.text(now()), base: previous?.base ?? .init(hash: nil, text: base), theirs: other)
    try await saveState()
  }

  /// Settle a conflict. The chosen text is written here and pushed over the
  /// other device's version by the next sync.
  /// With the hash of the other version that was `seen`, a newer one is refused.
  public func resolve(_ key: String, _ choice: Choice, seen: String? = nil) async throws {
    try await serially {
      try await load()
      guard let conflict = state.conflicts[key] else { return }
      if let seen, seen != conflict.theirs.hash { throw ResolveError.changed }
      let path = conflict.path
      let theirs = conflict.theirs
      var chosen: String?
      switch choice {
      case .ours: break
      case .theirs: chosen = theirs.text
      case .text(let text): chosen = text
      case .both: _ = try await keepCopy(path, theirs.text)
      }
      if let chosen {
        let current = await readLocal(path)?.hash
        switch try await files.write(path, Data(chosen.utf8), expect: current) {
        case .done: report.changed.insert(path)
        case .busy: throw ResolveError.unsaved
        case .refused: throw ResolveError.changed
        }
      }
      // Agreed with the other device's version (or, when that never was on the
      // server, with the server's): whatever the file holds now is a change
      // over it.
      let remote = state.remote[key]
      if !theirs.local {
        state.base[key] = BaseEntry(path: path, hash: theirs.hash, rev: theirs.rev)
      } else if let remote {
        state.base[key] = BaseEntry(path: path, hash: remote.content, rev: remote.rev)
      } else {
        state.base[key] = nil
      }
      state.conflicts[key] = nil
      state.sent[key] = nil
      try await saveState()
    }
  }

  public enum ResolveError: Error, LocalizedError {
    case unsaved, changed

    public var errorDescription: String? {
      switch self {
      case .unsaved: "The note has unsaved edits. Try again in a moment."
      case .changed: "The note changed meanwhile. Try again."
      }
    }
  }
}
