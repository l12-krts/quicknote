import Foundation
import Testing

@testable import QuicknoteKit

/// The real sync server (server/), when its binary is given:
///
///     QN_SYNC_SERVER_BIN=…/quicknote-sync-server swift test
private enum Server {
  static let binary = ProcessInfo.processInfo.environment["QN_SYNC_SERVER_BIN"]
}

private final class RunningServer {
  let url: String
  static let key = "test-key-test-key-test-key-0123456789"
  private let process = Process()
  private let data = Scratch()
  private let port: Int

  init() async throws {
    port = Int.random(in: 20000...50000)
    url = "http://127.0.0.1:\(port)"
    try start()
    try await wait()
  }

  private func start() throws {
    process.executableURL = URL(fileURLWithPath: try #require(Server.binary))
    var environment = ProcessInfo.processInfo.environment
    environment["QUICKNOTE_SYNC_KEY"] = Self.key
    process.environment = environment
    process.arguments = ["--data", data.url.path, "--port", String(port)]
    process.standardOutput = FileHandle.nullDevice
    process.standardError = FileHandle.nullDevice
    try process.run()
  }

  private func wait() async throws {
    let client = try SyncClient(url: url, key: Self.key)
    for _ in 0..<100 {
      if (try? await client.checkHealth()) != nil { return }
      try await Task.sleep(for: .milliseconds(50))
    }
    throw SyncError.network("The server didn’t start")
  }

  /// Gone at once, as when the power goes.
  func stop() { kill(process.processIdentifier, SIGKILL) }
  /// Not `terminate()`: on Linux the server starts with that signal blocked, and
  /// would go on running after the tests.
  deinit { if process.isRunning { stop() } }
}

@MainActor
private final class Keys: SyncKeyStore {
  var saved: String?
  func key() throws -> String? { saved }
  func setKey(_ key: String?) throws { saved = key }
}

/// The app without its screens: vaults on disk, one open, sync running.
@MainActor
private final class Phone {
  let scratch = Scratch()
  let vaults: VaultList
  let sync: SyncManager
  var store: VaultStore

  init(_ name: String) async throws {
    let folder = scratch.url
    let vaults = VaultList(root: folder.appendingPathComponent("Vaults"), file: folder.appendingPathComponent("vaults.json"))
    let vault = try vaults.create("Notes")
    self.vaults = vaults
    var timing = SyncTiming()
    timing.afterChange = .milliseconds(100)
    timing.deferred = .milliseconds(200)
    timing.backoff = .milliseconds(200)
    sync = SyncManager(folder: folder.appendingPathComponent("Sync"), deviceName: name, keys: Keys(), timing: timing) { vaults.folder($0) }
    store = VaultStore(id: vault.id, folder: vaults.folder(vault.id)!)
    await store.load()
    sync.attach(store)
  }

  func join(_ server: RunningServer, creating: Bool) async throws {
    let found = try await sync.test(url: server.url, key: RunningServer.key)
    try await sync.connect(url: server.url, key: RunningServer.key)
    let remote = creating ? try await sync.createRemoteVault(named: "Notes") : try #require(found.first)
    await sync.link(store.id, to: remote)
  }

  var status: SyncStatus? { sync.statuses[store.id] }
}

@MainActor
private func eventually(_ what: Comment, _ condition: () -> Bool) async throws {
  for _ in 0..<400 {
    if condition() { return }
    try await Task.sleep(for: .milliseconds(25))
  }
  Issue.record("Didn’t happen: \(what)")
  throw CancellationError()
}

@MainActor
@Suite(.enabled(if: Server.binary != nil), .timeLimit(.minutes(1)))
struct AppSyncTests {
  @Test func twoPhonesStayInStep() async throws {
    let server = try await RunningServer()
    let (a, b) = (try await Phone("A"), try await Phone("B"))
    let plan = a.store.create(folder: "Work", title: "Plan", content: "one\ntwo\nthree")
    try await a.join(server, creating: true)
    try await b.join(server, creating: false)
    try await eventually("the note arrives") { b.store.note(at: "Work/Plan.md")?.content == "one\ntwo\nthree" }
    #expect(b.store.note(at: "Work/Plan.md")?.id == plan.id)

    // Both write at once, in different lines: both stay, on both.
    a.store.setContent(plan.id, "ONE\ntwo\nthree")
    b.store.setContent(plan.id, "one\ntwo\nTHREE")
    try await eventually("the edits merge") {
      a.store.note(plan.id)?.content == "ONE\ntwo\nTHREE" && b.store.note(plan.id)?.content == "ONE\ntwo\nTHREE"
    }

    // A rename here shows there, the same note.
    try await a.store.rename(plan.id, to: "Big plan")
    try await eventually("the rename arrives") { b.store.note(plan.id)?.path == "Work/Big plan.md" }

    // Attachments and deletes too.
    let picture = try await b.store.attach(Data([1, 2, 3]), named: "pic.png")
    try await eventually("the picture arrives") { a.store.file(picture) != nil }
    try await b.store.delete(plan.id)
    try await eventually("the delete arrives") { a.store.note(plan.id) == nil }
    #expect(a.status?.conflicts.isEmpty == true)
    server.stop()
    try await eventually("it notices") { a.status?.state == .offline }
  }

  @Test func conflictsWaitForTheUser() async throws {
    let server = try await RunningServer()
    let (a, b) = (try await Phone("A"), try await Phone("B"))
    let note = a.store.create(title: "Note", content: "The meeting is on Monday")
    try await a.join(server, creating: true)
    try await b.join(server, creating: false)
    try await eventually("the note arrives") { b.store.note(note.id) != nil }

    await b.sync.setEnabled(false)
    a.store.setContent(note.id, "The meeting is on Tuesday")
    try await eventually("A sends it") { a.status?.state == .synced && a.scratch.folder.scan().count > 0 }
    try await Task.sleep(for: .milliseconds(1200))
    b.store.setContent(note.id, "The meeting is on Friday")
    await b.store.flush()
    await b.sync.setEnabled(true)
    try await eventually("the conflict shows") { b.status?.conflicts.count == 1 }
    #expect(b.store.note(note.id)?.content == "The meeting is on Friday")
    let conflict = try #require(b.status?.conflicts.first)
    #expect(conflict.theirs.deviceName == "A" && conflict.title == "Note")

    // A writes on while B looks at the two versions: what B chose by is old.
    a.store.setContent(note.id, "The meeting is on Wednesday")
    try await eventually("the newer version shows") { b.status?.conflicts.first.map { $0.theirs.hash != conflict.theirs.hash } == true }
    await #expect(throws: SyncEngine.ResolveError.changed) { try await b.sync.resolve(conflict, in: b.store.id, .text("The meeting is on Thursday")) }
    #expect(b.store.note(note.id)?.content == "The meeting is on Friday")

    try await b.sync.resolve(#require(b.status?.conflicts.first), in: b.store.id, .theirs)
    #expect(b.store.note(note.id)?.content == "The meeting is on Wednesday")
    #expect(b.status?.conflicts.isEmpty == true)
  }

  @Test func typingWhileChangesArrive() async throws {
    let server = try await RunningServer()
    let (a, b) = (try await Phone("A"), try await Phone("B"))
    let lines = (1...12).map { "line \($0)" }
    let note = a.store.create(title: "Shared", content: lines.joined(separator: "\n"))
    try await a.join(server, creating: true)
    try await b.join(server, creating: false)
    try await eventually("the note arrives") { b.store.note(note.id) != nil }

    // Both keep typing in their own line for a while.
    for step in 1...25 {
      for (phone, line) in [(a, 1), (b, 10)] {
        var now = try #require(phone.store.note(note.id)).content.components(separatedBy: "\n")
        now[line] += " \(step)"
        phone.store.setContent(note.id, now.joined(separator: "\n"))
      }
      try await Task.sleep(for: .milliseconds(60))
    }
    var wanted = lines
    let typed = (1...25).map { " \($0)" }.joined()
    wanted[1] += typed
    wanted[10] += typed
    let text = wanted.joined(separator: "\n")
    try await eventually("both have both") { a.store.note(note.id)?.content == text && b.store.note(note.id)?.content == text }
    #expect(a.store.list.count == 1 && b.store.list.count == 1)
    #expect(a.status?.conflicts.isEmpty == true && b.status?.conflicts.isEmpty == true)
  }

  @Test func aWrongKeyIsSaid() async throws {
    let server = try await RunningServer()
    let phone = try await Phone("A")
    await #expect(throws: SyncError.auth) { try await phone.sync.test(url: server.url, key: "wrong-key-wrong-key-wrong-key-000000") }
    #expect(phone.sync.settings.isEnabled == false)
    // The settings survive a restart, and the device keeps its id.
    try await phone.join(server, creating: true)
    let again = SyncManager(folder: phone.scratch.url.appendingPathComponent("Sync"), deviceName: "Other", keys: Keys()) { _ in nil }
    #expect(again.settings == phone.sync.settings)
  }

  /// The screens show errors by their `localizedDescription`.
  @Test(arguments: [
    (URLError.Code.timedOut, "The server took too long to answer"),
    (.notConnectedToInternet, "This device is offline"),
    (.cannotConnectToHost, "Can’t reach the server"),
  ])
  func noAnswerIsSaid(code: URLError.Code, message: String) async throws {
    let client = try SyncClient(url: "http://100.64.0.1:8787", key: "k") { _ in throw URLError(code) }
    let error = await #expect(throws: SyncError.self) { try await client.checkHealth() }
    #expect(error?.localizedDescription == message)
    #expect(SyncError.auth.localizedDescription == "Wrong access key")
  }
}
