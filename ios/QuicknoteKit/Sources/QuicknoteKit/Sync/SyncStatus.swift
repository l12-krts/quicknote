import Foundation

/// How a vault's sync is doing, and that in words.
public struct SyncStatus: Equatable, Sendable {
  public enum State: Equatable, Sendable {
    case waiting, syncing, synced, offline
    case failed(String)
  }

  public enum Tone: Sendable { case ok, busy, muted, warning, error }

  public internal(set) var state = State.waiting
  public internal(set) var syncedAt: Date?
  public internal(set) var conflicts: [SyncConflict] = []
  public internal(set) var held: HeldDeletes?
  public internal(set) var progress: SyncEngine.Progress?
  /// Files that can't sync at all, and ones that will be tried again.
  public internal(set) var skipped: [SkippedFile] = []
  public internal(set) var errors: [SkippedFile] = []

  public init() {}

  /// Something the user has to decide.
  public var needsAttention: Bool { !conflicts.isEmpty || held != nil }

  private static func count(_ count: Int, _ one: String, _ many: String) -> String { "\(count) \(count == 1 ? one : many)" }

  public func summary(now: Date = Date()) -> (tone: Tone, label: String, detail: String) {
    let conflictText = conflicts.isEmpty ? "" : Self.count(conflicts.count, "conflict", "conflicts")
    switch state {
    case .syncing:
      return (.busy, progress.map { "Syncing \($0.done) of \($0.total)…" } ?? "Syncing…", conflictText)
    case .offline:
      return (.muted, "Offline", conflictText.isEmpty ? "Changes sync when the server is back" : conflictText)
    case .failed(let message): return (.error, "Sync error", message)
    case .synced:
      let ago = Self.ago(syncedAt, now: now)
      if let held { return (.warning, "\(Self.count(held.count, "delete", "deletes")) on hold", "Delete them on every device?") }
      if !conflicts.isEmpty { return (.warning, conflictText, "Synced \(ago)") }
      if !errors.isEmpty { return (.warning, "\(Self.count(errors.count, "file", "files")) not synced", "Trying again soon") }
      return (.ok, "Synced \(ago)", skipped.isEmpty ? "" : "\(Self.count(skipped.count, "file", "files")) can’t sync")
    case .waiting: return conflicts.isEmpty ? (.muted, "Waiting to sync", "") : (.warning, conflictText, "")
    }
  }

  static func ago(_ date: Date?, now: Date) -> String {
    guard let date else { return "" }
    let seconds = max(0, now.timeIntervalSince(date).rounded())
    if seconds < 45 { return "just now" }
    let minutes = Int((seconds / 60).rounded())
    if minutes < 60 { return "\(minutes) min ago" }
    let hours = Int((Double(minutes) / 60).rounded())
    if hours < 24 { return "\(hours) h ago" }
    return date.formatted(.dateTime.month(.abbreviated).day())
  }
}
