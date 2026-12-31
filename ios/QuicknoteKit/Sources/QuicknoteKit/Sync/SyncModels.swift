import Foundation

/// A file as the server records it.
public struct RemoteRecord: Codable, Equatable, Sendable {
  public var path: String
  public var hash: String?
  public var rev: Int
  public var deleted: Bool
  public var size: Int?
  public var device: String?
  public var deviceName: String?
  /// Milliseconds since 1970.
  public var updated: Double?

  public init(path: String, hash: String?, rev: Int, deleted: Bool = false) {
    self.path = path
    self.hash = hash
    self.rev = rev
    self.deleted = deleted
  }

  public init(from decoder: any Decoder) throws {
    let values = try decoder.container(keyedBy: CodingKeys.self)
    path = try values.decode(String.self, forKey: .path)
    hash = try values.decodeIfPresent(String.self, forKey: .hash)
    rev = try values.decode(Int.self, forKey: .rev)
    deleted = try values.decodeIfPresent(Bool.self, forKey: .deleted) ?? false
    size = try values.decodeIfPresent(Int.self, forKey: .size)
    device = try values.decodeIfPresent(String.self, forKey: .device)
    deviceName = try values.decodeIfPresent(String.self, forKey: .deviceName)
    updated = try values.decodeIfPresent(Double.self, forKey: .updated)
  }

  /// What the file holds there: nil when it's deleted.
  var content: String? { deleted ? nil : hash }
}

/// What this device and the server last agreed a file holds (`hash` nil:
/// agreed it's deleted).
struct BaseEntry: Codable, Equatable, Sendable {
  var path: String
  var hash: String?
  var rev: Int
}

/// A file on this device now.
struct LocalFile: Equatable, Sendable {
  var path: String
  var hash: String
  var size: Int = 0
  /// Milliseconds since 1970.
  var mtime: Double = 0
}

struct CachedHash: Codable, Equatable, Sendable {
  var path: String
  var size: Int
  var mtime: Double
  var hash: String
}

/// Two edits that couldn't be merged. This device's text stays in the file;
/// the other one is kept here until the user chooses.
public struct SyncConflict: Codable, Equatable, Sendable, Identifiable {
  public struct Base: Codable, Equatable, Sendable {
    public var hash: String?
    public var text: String
  }

  public struct Theirs: Codable, Equatable, Sendable {
    public var hash: String
    public var rev: Int
    public var text: String
    public var device: String?
    public var deviceName: String?
    public var updated: Double?
    /// It never was on the server: another app wrote it on this device.
    public var local = false
  }

  public var key: String
  public var path: String
  public var at: String
  public var base: Base
  public var theirs: Theirs
  /// A copy of `theirs` was already saved beside the file.
  var copied = false

  public var id: String { key }
  public var title: String { VaultPath.title(path) }
}

/// What an engine remembers between runs, one file per vault, never in the
/// vault itself.
public struct SyncState: Codable, Equatable, Sendable {
  struct PastEpoch: Codable, Equatable, Sendable {
    var epoch: String
    var cursor: Int
  }

  static let currentVersion = 1

  var version = SyncState.currentVersion
  /// The server vault this was agreed with.
  var vault: String?
  /// How much of the server's history this device has seen, and under which epoch.
  var cursor = 0
  var epoch: String?
  var epochs: [PastEpoch] = []
  var remote: [String: RemoteRecord] = [:]
  var base: [String: BaseEntry] = [:]
  var cache: [String: CachedHash] = [:]
  var conflicts: [String: SyncConflict] = [:]
  /// Per file, the hashes of the latest uploads whose answer isn't known.
  var sent: [String: [String]] = [:]

  init(vault: String? = nil) {
    self.vault = vault
  }
}

/// A file or folder of a vault, as a scan finds it.
public struct VaultEntry: Equatable, Sendable {
  public var path: String
  public var isFolder: Bool
  public var size: Int
  public var mtime: Double
  /// It's there, but can't be read now: never taken for deleted.
  public var unreadable: Bool

  public init(path: String, isFolder: Bool = false, size: Int = 0, mtime: Double = 0, unreadable: Bool = false) {
    self.path = path
    self.isFolder = isFolder
    self.size = size
    self.mtime = mtime
    self.unreadable = unreadable
  }
}

public enum WriteOutcome: Equatable, Sendable {
  case done(mtime: Double)
  /// The file no longer holds what the caller expected.
  case refused
  /// The note has edits not saved yet; saving them brings another sync.
  case busy
}

public struct SkippedFile: Equatable, Sendable, Identifiable {
  public var path: String
  public var reason: String
  public var id: String { path }
}

public struct HeldDeletes: Equatable, Sendable {
  public var count: Int
  public var total: Int
  var keys: [String]
}

public struct SyncReport: Equatable, Sendable {
  /// Paths written, moved or deleted on this device.
  public var changed: Set<String> = []
  /// Files that can't sync at all.
  public var skipped: [SkippedFile] = []
  /// Files that couldn't be synced this time.
  public var errors: [SkippedFile] = []
  /// Something was left for later.
  public var deferred = false
  public var held: HeldDeletes?
}
