import Foundation

/// A vault nobody has open, straight on disk.
public struct VaultSyncFiles: SyncFiles {
  let folder: VaultFolder

  public init(folder: VaultFolder) {
    self.folder = folder
  }

  @concurrent public func list() async -> [VaultEntry] {
    folder.scan()
  }

  @concurrent public func read(_ path: String) async throws -> Data {
    if SyncPath.problem(path) != nil { throw VaultError.invalidPath(path) }
    return try folder.read(path)
  }

  @concurrent public func hashes(_ paths: [String]) async -> [String: String] {
    var out: [String: String] = [:]
    for path in paths where !Task.isCancelled { out[path] = try? folder.hash(path) }
    return out
  }

  @concurrent public func write(_ path: String, _ data: Data, expect: String?) async throws -> WriteOutcome {
    try folder.write(path, data, expect: expect)
  }

  @concurrent public func create(_ path: String, _ data: Data) async throws -> WriteOutcome {
    try folder.write(path, data, expect: nil)
  }

  @concurrent public func remove(_ path: String, expect: String?) async throws -> WriteOutcome {
    try folder.remove(path, expect: expect)
  }

  @concurrent public func move(_ from: String, to: String, expect: String?) async throws -> WriteOutcome {
    try folder.move(from, to: to, expect: expect)
  }
}

/// An engine's state as a JSON file, outside the vault.
public struct SyncStateFile: SyncStateStore {
  let file: URL

  public init(file: URL) {
    self.file = file
  }

  @concurrent public func load() async throws -> SyncState? {
    let data: Data
    do {
      data = try Data(contentsOf: file)
    } catch let error as CocoaError where error.code == .fileReadNoSuchFile || error.code == .fileNoSuchFile {
      return nil
    }
    // State that isn't readable as such is worth nothing: start from a union.
    return try? JSONDecoder().decode(SyncState.self, from: data)
  }

  @concurrent public func save(_ state: SyncState) async throws {
    let data = try JSONEncoder().encode(state)
    try FileManager.default.createDirectory(at: file.deletingLastPathComponent(), withIntermediateDirectories: true)
    try VaultFolder.writeDurably(data, to: file)
  }

  public func remove() {
    try? FileManager.default.removeItem(at: file)
  }
}
