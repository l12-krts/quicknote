import Foundation

/// An open vault, for sync: every write goes through its store, one at a time
/// with the store's own saves, and shows at once. Under a note with unsaved
/// edits the new text is written if the two merge cleanly; if not (or to
/// delete it) the write is refused as `busy`: the edits are saved first, and
/// that save brings another sync.
struct OpenVaultSyncFiles: SyncFiles {
  let disk: VaultSyncFiles
  let store: @MainActor @Sendable () -> VaultStore?

  func list() async -> [VaultEntry] { await disk.list() }
  func read(_ path: String) async throws -> Data { try await disk.read(path) }
  func hashes(_ paths: [String]) async -> [String: String] { await disk.hashes(paths) }

  @MainActor
  private func guarded(
    _ path: String, absorbs: (VaultStore, Note) -> Bool = { _, _ in false }, _ operation: () async throws -> WriteOutcome,
    after: (VaultStore, _ mtime: Double) async -> Void = { _, _ in }
  ) async throws -> WriteOutcome {
    guard let store = store(), store.isLoaded else { return try await operation() }
    return try await store.exclusive {
      if let note = store.note(at: path), store.hasUnsaved(note.id), !absorbs(store, note) { return .busy }
      let outcome = try await operation()
      if case .done(let mtime) = outcome { await after(store, mtime) }
      return outcome
    }
  }

  @MainActor
  func write(_ path: String, _ data: Data, expect: String?) async throws -> WriteOutcome {
    let text = VaultPath.isNote(path) ? decodeUTF8(data) : nil
    return try await guarded(path, absorbs: { store, note in text.map { store.canAbsorb(note.id, $0) } ?? false }) {
      try await disk.write(path, data, expect: expect)
    } after: { store, mtime in
      if let text { await store.adoptDisk(path, text, mtime: mtime) }
    }
  }

  /// Without waiting for the store: nothing of its can be there.
  func create(_ path: String, _ data: Data) async throws -> WriteOutcome { try await disk.create(path, data) }

  @MainActor
  func remove(_ path: String, expect: String?) async throws -> WriteOutcome {
    try await guarded(path) { try await disk.remove(path, expect: expect) }
  }

  /// An open note stays open, unsaved edits included, under its new name.
  @MainActor
  func move(_ from: String, to: String, expect: String?) async throws -> WriteOutcome {
    try await guarded(from, absorbs: { _, _ in true }) {
      try await disk.move(from, to: to, expect: expect)
    } after: { store, _ in
      store.adoptMove(from, to: to)
    }
  }
}
