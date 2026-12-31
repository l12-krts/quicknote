import Foundation

/// A note in an open vault. A value: an edit makes a new one.
public struct Note: Identifiable, Equatable, Sendable {
  public let id: String
  /// Where its file is in the vault; the file's name is the title.
  public internal(set) var path: String {
    didSet { (title, folder) = (VaultPath.title(path), VaultPath.parent(path)) }
  }
  public private(set) var title: String
  public private(set) var folder: String
  public internal(set) var content: String
  public internal(set) var createdAt: String?
  public internal(set) var updatedAt: String?
  public internal(set) var isPinned: Bool
  /// The file's time, in milliseconds since 1970.
  public internal(set) var mtime: Double
  /// New and still empty: it has no file until something is written.
  public internal(set) var isDraft = false

  public init(id: String, path: String, file: NoteFile, mtime: Double) {
    self.id = id
    self.path = path
    title = VaultPath.title(path)
    folder = VaultPath.parent(path)
    content = file.content
    createdAt = file.meta.createdAt
    updatedAt = file.meta.updatedAt
    isPinned = file.meta.pinned
    self.mtime = mtime
    modified = Self.date(updatedAt, or: createdAt, mtime)
    created = Stamp.date(createdAt) ?? modified
  }

  /// When it was last edited: what the notes are sorted by.
  public internal(set) var modified: Date
  public private(set) var created: Date

  static func date(_ first: String?, or second: String?, _ mtime: Double) -> Date {
    Stamp.date(first) ?? Stamp.date(second) ?? Date(timeIntervalSince1970: mtime / 1000)
  }

  mutating func edit(_ content: String, at date: Date) {
    self.content = content
    updatedAt = Stamp.text(date)
    modified = date
  }

  /// Its file's text.
  var encoded: String {
    NoteFile(meta: NoteMeta(id: id, createdAt: createdAt, updatedAt: updatedAt, pinned: isPinned), content: content).encoded()
  }
}
