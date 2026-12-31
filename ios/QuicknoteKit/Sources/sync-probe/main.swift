import Foundation
import QuicknoteKit

// A device for the sync tests in tests/sync (see swiftDevice.mjs): one JSON
// command per line on stdin, one JSON answer per line on stdout. So the
// scenarios written for the desktop's engine run against this one too, and the
// two sync with each other.

struct Entry: Decodable {
  var path: String
  var dir: Bool?
  var size: Int?
  var mtime: Double?
  var unreadable: Bool?
}

struct Command: Decodable {
  var `do`: String
  var key: String?
  var choice: String?
  var text: String?
  var seconds: Int?
  /// What the vault looks like, in place of what's on disk.
  var entries: [Entry]?
}

struct Skipped: Encodable {
  var path: String
  var message: String
}

struct Answer: Encodable {
  var ok = true
  var kind: String?
  var error: String?
  var news = false
  var changed: [String] = []
  var conflicts: [SyncConflict] = []
  var skipped: [Skipped] = []
  var errors: [Skipped] = []
  var held: [String: Int]?
  var deferred = false
}

/// The vault on disk, with a listing the test may replace.
actor TestFiles: SyncFiles {
  let disk: VaultSyncFiles
  var entries: [VaultEntry]?

  init(_ folder: VaultFolder) { disk = VaultSyncFiles(folder: folder) }

  func show(_ entries: [VaultEntry]?) { self.entries = entries }
  func list() async -> [VaultEntry] {
    if let entries { return entries }
    return await disk.list()
  }
  func read(_ path: String) async throws -> Data { try await disk.read(path) }
  func hashes(_ paths: [String]) async -> [String: String] { await disk.hashes(paths) }
  func write(_ path: String, _ data: Data, expect: String?) async throws -> WriteOutcome { try await disk.write(path, data, expect: expect) }
  func create(_ path: String, _ data: Data) async throws -> WriteOutcome { try await disk.create(path, data) }
  func remove(_ path: String, expect: String?) async throws -> WriteOutcome { try await disk.remove(path, expect: expect) }
  func move(_ from: String, to: String, expect: String?) async throws -> WriteOutcome { try await disk.move(from, to: to, expect: expect) }
}

func kind(_ error: SyncError) -> String {
  switch error {
  case .network: "network"
  case .auth: "auth"
  case .rateLimited: "rate_limited"
  case .conflict: "conflict"
  case .notFound: "not_found"
  case .tooLarge: "too_large"
  case .badRequest: "bad_request"
  case .server: "server"
  case .protocolMismatch: "protocol"
  }
}

let arguments = CommandLine.arguments
guard arguments.count == 8 else {
  FileHandle.standardError.write(Data("Usage: sync-probe <url> <key> <vault> <device id> <device name> <folder> <state file>\n".utf8))
  exit(2)
}

let files = TestFiles(VaultFolder(root: URL(fileURLWithPath: arguments[6], isDirectory: true)))
let engine = SyncEngine(
  client: try SyncClient(url: arguments[1], key: arguments[2]),
  vault: arguments[3],
  device: SyncDevice(id: arguments[4], name: arguments[5]),
  files: files,
  store: SyncStateFile(file: URL(fileURLWithPath: arguments[7]))
)

while let line = readLine() {
  var answer = Answer()
  do {
    let command = try JSONDecoder().decode(Command.self, from: Data(line.utf8))
    switch command.do {
    case "resolve":
      let choice: SyncEngine.Choice =
        switch command.choice {
        case "theirs": .theirs
        case "both": .both
        case "text": .text(command.text ?? "")
        default: .ours
        }
      try await engine.resolve(command.key ?? "", choice)
    case "settle":
      try await engine.settleDeletes(command.choice == "delete" ? .delete : .restore)
    case "wait":
      answer.news = try await engine.waitForChanges(seconds: command.seconds ?? 0)
    default:
      await files.show(
        command.entries?.map {
          VaultEntry(path: $0.path, isFolder: $0.dir ?? false, size: $0.size ?? 0, mtime: $0.mtime ?? 0, unreadable: $0.unreadable ?? false)
        })
      let report = try await engine.sync()
      answer.changed = report.changed.sorted()
      answer.skipped = report.skipped.map { Skipped(path: $0.path, message: $0.reason) }
      answer.errors = report.errors.map { Skipped(path: $0.path, message: $0.reason) }
      answer.held = report.held.map { ["count": $0.count, "total": $0.total] }
      answer.deferred = report.deferred
    }
  } catch {
    answer.ok = false
    answer.kind = (error as? SyncError).map(kind)
    answer.error = (error as? SyncError)?.message ?? "\(error)"
  }
  answer.conflicts = (try? await engine.conflicts) ?? []
  FileHandle.standardOutput.write(try JSONEncoder().encode(answer) + Data("\n".utf8))
}
