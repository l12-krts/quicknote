import Foundation

public enum VaultError: Error, Equatable, LocalizedError {
  case taken(String)
  case folderInItself
  case missing(String)
  case invalidPath(String)

  public var errorDescription: String? {
    switch self {
    case .taken(let name): "“\(name)” already exists here"
    case .folderInItself: "A folder can’t go inside itself"
    case .missing(let name): "“\(name)” isn’t there anymore"
    case .invalidPath(let path): "“\(path)” isn’t a valid name"
    }
  }
}

/// A vault's folder on disk. Writes replace files atomically, deletes go to the
/// vault's `.trash`. Blocking: call it away from the main actor.
public struct VaultFolder: Sendable {
  public let root: URL

  public init(root: URL) {
    self.root = root
  }

  /// Held while a file is checked and written, so nothing lands in between.
  private static let lock = NSLock()

  /// The file at a path inside the vault.
  public func url(_ path: String) throws -> URL {
    let parts = path.split(separator: "/", omittingEmptySubsequences: false)
    if path.contains("\0") || parts.contains(where: { $0.isEmpty || $0 == "." || $0 == ".." }) { throw VaultError.invalidPath(path) }
    return parts.reduce(root) { $0.appendingPathComponent(String($1), isDirectory: false) }
  }

  // MARK: Reading

  private enum Kind { case file(size: Int, mtime: Double), folder, other, missing, unreadable }

  /// Links aren't followed: one could lead out of the vault.
  private func kind(_ url: URL) -> Kind {
    do {
      let attributes = try FileManager.default.attributesOfItem(atPath: url.path)
      switch attributes[.type] as? FileAttributeType {
      case .typeRegular?:
        let modified = (attributes[.modificationDate] as? Date)?.timeIntervalSince1970 ?? 0
        return .file(size: (attributes[.size] as? NSNumber)?.intValue ?? 0, mtime: (modified * 1000).rounded(.down))
      case .typeDirectory?: return .folder
      default: return .other
      }
    } catch let error as CocoaError where error.code == .fileReadNoSuchFile || error.code == .fileNoSuchFile {
      return .missing
    } catch {
      return .unreadable
    }
  }

  /// Every file and folder, hidden ones left out.
  public func scan() -> [VaultEntry] {
    var out: [VaultEntry] = []
    func walk(_ folder: URL, _ prefix: String, _ depth: Int) {
      if depth > 32 { return }
      guard let names = try? FileManager.default.contentsOfDirectory(atPath: folder.path) else {
        out.append(VaultEntry(path: prefix, isFolder: true, unreadable: true))
        return
      }
      for name in names.sorted() where !name.hasPrefix(".") && name != "node_modules" && !name.hasSuffix(".qn-tmp") {
        let path = prefix.isEmpty ? name : prefix + "/" + name
        let url = folder.appendingPathComponent(name)
        switch kind(url) {
        case .folder:
          out.append(VaultEntry(path: path, isFolder: true))
          walk(url, path, depth + 1)
        case .file(let size, let mtime): out.append(VaultEntry(path: path, size: size, mtime: mtime))
        case .unreadable: out.append(VaultEntry(path: path, unreadable: true))
        case .other, .missing: break
        }
      }
    }
    walk(root, "", 0)
    return out
  }

  public func read(_ path: String) throws -> Data {
    try Data(contentsOf: url(path))
  }

  /// A note's text; bytes that aren't UTF-8 are replaced.
  public func readText(_ path: String) throws -> String {
    String(decoding: try read(path), as: UTF8.self)
  }

  /// The hash of the file at `path`, nil when there is none.
  public func hash(_ path: String) throws -> String? {
    switch kind(try url(path)) {
    case .file: sha256Hex(try read(path))
    case .missing, .other: nil
    case .folder: throw VaultError.taken(VaultPath.name(path))
    case .unreadable: throw VaultError.missing(path)
    }
  }

  public func modified(_ path: String) -> Double {
    guard let url = try? url(path), case .file(_, let mtime) = kind(url) else { return 0 }
    return mtime
  }

  public func exists(_ path: String) -> Bool {
    guard let url = try? url(path) else { return false }
    if case .missing = kind(url) { return false }
    return true
  }

  // MARK: Writing

  private func locked<Value>(_ work: () throws -> Value) rethrows -> Value {
    Self.lock.lock()
    defer { Self.lock.unlock() }
    return try work()
  }

  enum SaveOutcome: Sendable {
    case saved(mtime: Double)
    /// Something else changed the file since it was read: its text now.
    case changed(String)
  }

  /// Write a note, unless its file no longer holds `known` (nil: there is none).
  func save(_ path: String, _ text: String, over known: String?) throws -> SaveOutcome {
    try locked {
      if let disk = try? readText(path), known.map({ !identical(disk.withUnixLineBreaks, $0) }) ?? true { return .changed(disk) }
      return .saved(mtime: try replace(path, Data(text.utf8)))
    }
  }

  /// Returns the file's new modification time.
  @discardableResult
  public func write(_ path: String, _ data: Data) throws -> Double {
    try locked { try replace(path, data) }
  }

  private func replace(_ path: String, _ data: Data) throws -> Double {
    let file = try url(path)
    try FileManager.default.createDirectory(at: file.deletingLastPathComponent(), withIntermediateDirectories: true)
    try Self.writeDurably(data, to: file)
    return modified(path)
  }

  /// The old file or the new one, whatever happens: the content is on disk
  /// before it takes the name.
  public static func writeDurably(_ data: Data, to file: URL) throws {
    let temporary = file.deletingLastPathComponent().appendingPathComponent(".\(UUID().uuidString).qn-tmp")
    do {
      try data.write(to: temporary)
      let handle = try FileHandle(forWritingTo: temporary)
      try handle.synchronize()
      try handle.close()
      guard rename(temporary.path, file.path) == 0 else { throw POSIXError(POSIXErrorCode(rawValue: errno) ?? .EIO) }
    } catch {
      try? FileManager.default.removeItem(at: temporary)
      throw error
    }
  }

  public func createFolder(_ path: String) throws {
    try FileManager.default.createDirectory(at: url(path), withIntermediateDirectories: true)
  }

  public func move(_ from: String, to: String) throws {
    try locked { try relocate(from, to: to) }
  }

  private func relocate(_ from: String, to: String) throws {
    let source = try url(from)
    let target = try url(to)
    if exists(to) {
      // Another letter case of the same file is no other file.
      guard VaultPath.key(from) == VaultPath.key(to), isSameFile(source, target) else { throw VaultError.taken(VaultPath.name(to)) }
    }
    try FileManager.default.createDirectory(at: target.deletingLastPathComponent(), withIntermediateDirectories: true)
    guard rename(source.path, target.path) == 0 else { throw POSIXError(POSIXErrorCode(rawValue: errno) ?? .EIO) }
  }

  private func isSameFile(_ a: URL, _ b: URL) -> Bool {
    let id = { (url: URL) in (try? FileManager.default.attributesOfItem(atPath: url.path))?[.systemFileNumber] as? NSNumber }
    guard let first = id(a), let second = id(b) else { return false }
    return first == second
  }

  /// To the vault's `.trash`. Returns where it went, for an undo.
  @discardableResult
  public func trash(_ path: String) throws -> String {
    try locked { try discard(path) }
  }

  private func discard(_ path: String) throws -> String {
    let stamp = Int(Date().timeIntervalSince1970 * 1000)
    var target = "\(VaultPath.trash)/\(stamp)/\(path)"
    var n = 1
    while exists(target) {
      target = "\(VaultPath.trash)/\(stamp)-\(n)/\(path)"
      n += 1
    }
    try relocate(path, to: target)
    return target
  }

  /// Remove the folders above `path` that hold nothing any more.
  private func pruneFolders(above path: String) {
    var folder = VaultPath.parent(path)
    while !folder.isEmpty {
      guard let url = try? url(folder), rmdir(url.path) == 0 else { return }
      folder = VaultPath.parent(folder)
    }
  }

  // MARK: Writing for sync
  // Every change names the content it expects to find (nil: nothing), and is
  // refused if the file holds something else.

  private func checkSynced(_ path: String) throws {
    if SyncPath.problem(path) != nil { throw VaultError.invalidPath(path) }
  }

  func write(_ path: String, _ data: Data, expect: String?) throws -> WriteOutcome {
    try checkSynced(path)
    return try locked {
      guard try hash(path) == expect else { return .refused }
      return .done(mtime: try replace(path, data))
    }
  }

  func remove(_ path: String, expect: String?) throws -> WriteOutcome {
    try checkSynced(path)
    return try locked {
      guard let current = try hash(path) else { return .done(mtime: 0) }
      guard current == expect else { return .refused }
      _ = try discard(path)
      pruneFolders(above: path)
      return .done(mtime: 0)
    }
  }

  func move(_ from: String, to: String, expect: String?) throws -> WriteOutcome {
    try checkSynced(from)
    try checkSynced(to)
    return try locked {
      guard try hash(from) == expect else { return .refused }
      do {
        try relocate(from, to: to)
      } catch VaultError.taken {
        return .refused
      }
      pruneFolders(above: from)
      return .done(mtime: modified(to))
    }
  }

  // MARK: Trash

  public struct TrashedFile: Identifiable, Hashable, Sendable {
    /// Where it is now, in the trash.
    public var id: String
    /// Where it was.
    public var path: String
    public var deleted: Date
    public var title: String { VaultPath.title(path) }
  }

  /// The notes in the trash, the latest first.
  public func trashedNotes() -> [TrashedFile] {
    let trash = root.appendingPathComponent(VaultPath.trash)
    var out: [TrashedFile] = []
    for stamp in (try? FileManager.default.contentsOfDirectory(atPath: trash.path)) ?? [] {
      guard let millis = Double(stamp.prefix { $0.isNumber }) else { continue }
      let files = FileManager.default.enumerator(atPath: trash.appendingPathComponent(stamp).path)
      while let path = files?.nextObject() as? String {
        guard VaultPath.isNote(path) else { continue }
        out.append(TrashedFile(id: "\(VaultPath.trash)/\(stamp)/\(path)", path: path, deleted: Date(timeIntervalSince1970: millis / 1000)))
      }
    }
    return out.sorted { $0.deleted > $1.deleted }
  }

  /// Throw away what has been in the trash since before `date`.
  public func emptyTrash(before date: Date) {
    let trash = root.appendingPathComponent(VaultPath.trash)
    for name in (try? FileManager.default.contentsOfDirectory(atPath: trash.path)) ?? [] {
      guard let millis = Double(name.prefix { $0.isNumber }), millis / 1000 < date.timeIntervalSince1970 else { continue }
      try? FileManager.default.removeItem(at: trash.appendingPathComponent(name))
    }
  }
}
