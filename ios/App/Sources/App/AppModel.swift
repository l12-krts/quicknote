import Network
import OSLog
import Observation
import QuicknoteKit
import SwiftUI
import UIKit

let log = Logger(subsystem: "com.l12.quicknote", category: "app")

/// Where the app can go from the list.
enum Route: Hashable {
  /// `source`: the row it was opened from, for the zoom.
  case note(id: String, source: String?, isNew: Bool = false)
  case folder(String)
  case tag(String)
  case tasks
  case trash
  case graph
  case localGraph(noteID: String)
}

enum AppSheet: Identifiable, Hashable {
  case settings(SettingsPage?)
  case move(noteID: String)
  case moveFolder(String)
  case conflicts
  case heldDeletes

  var id: Self { self }
}

/// Everything that's open: the vaults, the notes of one of them, sync, and how
/// it all looks.
@Observable
final class AppModel {
  let vaults: VaultList
  let sync: SyncManager
  private(set) var store: VaultStore?
  var path: [Route] = []
  var sheet: AppSheet?
  var prompt: Prompt?
  var quickLook: URL?
  private(set) var toast: Toast?

  var preferences: Preferences {
    didSet { if preferences != oldValue { savePreferences() } }
  }

  @ObservationIgnored private let preferencesFile: URL
  @ObservationIgnored private var savingPreferences: Task<Void, Never>?
  @ObservationIgnored private var starting: Task<Void, Never>?
  @ObservationIgnored private var toastTask: Task<Void, Never>?
  @ObservationIgnored private let network = NWPathMonitor()
  @ObservationIgnored private var editors: [WeakEditor] = []
  @ObservationIgnored let rows = RowTexts()
  @ObservationIgnored let navigator = Navigator()
  let isDemo: Bool

  private struct WeakEditor {
    weak var editor: EditorController?
  }

  static func start() -> AppModel {
    let arguments = ProcessInfo.processInfo.arguments
    let manager = FileManager.default
    var documents = manager.urls(for: .documentDirectory, in: .userDomainMask)[0]
    var support = manager.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0].appendingPathComponent("Quicknote", isDirectory: true)
    let isDemo = arguments.contains("-demo")
    if isDemo {
      // The screenshots and interface tests start from the same notes each time.
      let folder = manager.temporaryDirectory.appendingPathComponent("demo", isDirectory: true)
      try? manager.removeItem(at: folder)
      documents = folder.appendingPathComponent("vaults", isDirectory: true)
      support = folder.appendingPathComponent("support", isDirectory: true)
      DemoVault.write(to: documents, hasBlocks: arguments.contains("-blocks"))
    }
    return AppModel(vaults: documents, support: support, isDemo: isDemo)
  }

  init(vaults root: URL, support: URL, isDemo: Bool = false) {
    self.isDemo = isDemo
    try? FileManager.default.createDirectory(at: support, withIntermediateDirectories: true)
    let vaults = VaultList(root: root, file: support.appendingPathComponent("vaults.json"))
    self.vaults = vaults
    preferencesFile = support.appendingPathComponent("preferences.json")
    preferences = (try? Data(contentsOf: preferencesFile)).flatMap { try? JSONDecoder().decode(Preferences.self, from: $0) } ?? Preferences()
    sync = SyncManager(
      folder: support.appendingPathComponent("sync", isDirectory: true), deviceName: UIDevice.current.name,
      keys: isDemo ? MemoryKeyStore() : KeychainKeyStore(folder: support),
      vaultFolder: { vaults.folder($0) })
    navigator.back = { [weak self] in
      if let self, !path.isEmpty { path.removeLast() }
    }
    openStore()
    starting = Task { await sync.start() }
    network.pathUpdateHandler = { [weak self] path in
      guard path.status == .satisfied else { return }
      Task { @MainActor in self?.sync.lookAgain() }
    }
    network.start(queue: .main)
  }

  // MARK: Vaults

  private func openStore() {
    sync.detach()
    rows.clear()
    guard let id = vaults.openID, let folder = vaults.folder(id) else {
      store = nil
      return
    }
    let store = VaultStore(id: id, folder: folder)
    self.store = store
    sync.attach(store) { [weak self] in self?.flushEditors() }
    Task {
      await store.load()
      await store.updateIndex()
    }
  }

  func openVault(_ id: String) {
    guard id != vaults.openID else { return }
    leaveStore()
    vaults.open(id)
    openStore()
  }

  /// What's not saved yet goes to disk, and the interface back to the list.
  private func leaveStore() {
    flushEditors()
    path = []
    if let store { Task { await store.flush() } }
  }

  @discardableResult
  func createVault(named name: String) -> VaultList.Vault? {
    do {
      let vault = try vaults.create(name)
      openVault(vault.id)
      if store?.id != vault.id { openStore() }
      return vault
    } catch {
      show(error)
      return nil
    }
  }

  func renameVault(_ id: String, to name: String) async {
    let isOpen = store?.id == id
    if isOpen {
      leaveStore()
      await store?.flush()
      store?.close()
    }
    do {
      try await sync.pausing { try vaults.rename(id, to: name) }
    } catch {
      show(error)
    }
    if isOpen { openStore() }
  }

  func deleteVault(_ id: String) async {
    let isOpen = store?.id == id
    if isOpen {
      path = []
      sync.detach()
      store?.close()
      store = nil
    }
    await sync.unlink(id)
    do {
      try vaults.delete(id)
    } catch {
      show(error)
    }
    if isOpen { openStore() }
  }

  /// A vault of the server, new on this phone.
  func download(_ remote: RemoteVault) async {
    guard let vault = createVault(named: remote.name) else { return }
    await sync.link(vault.id, to: remote)
  }

  var vaultName: String { vaults.vaults.first { $0.id == vaults.openID }?.name ?? "Notes" }
  var status: SyncStatus? { store.flatMap { sync.statuses[$0.id] } }

  // MARK: Editors

  func register(_ editor: EditorController) {
    editors.removeAll { $0.editor == nil }
    editors.append(WeakEditor(editor: editor))
  }

  func flushEditors() {
    for item in editors { item.editor?.flush() }
  }

  // MARK: In front and in the back

  func cameToFront() {
    vaults.look()
    if store == nil || store?.id != vaults.openID { openStore() }
    Task { await store?.refresh() }
    sync.lookAgain()
  }

  func wentToBackground() {
    flushEditors()
    savePreferencesNow()
    let application = UIApplication.shared
    var task = UIBackgroundTaskIdentifier.invalid
    task = application.beginBackgroundTask {
      application.endBackgroundTask(task)
      task = .invalid
    }
    Task {
      await store?.flush()
      await sync.finish()
      application.endBackgroundTask(task)
      task = .invalid
    }
  }

  func syncInBackground() async {
    await starting?.value
    sync.lookAgain()
    await sync.finish()
  }

  // MARK: Preferences

  private func savePreferences() {
    savingPreferences?.cancel()
    savingPreferences = Task {
      try? await Task.sleep(for: .milliseconds(400))
      if !Task.isCancelled { savePreferencesNow() }
    }
  }

  private func savePreferencesNow() {
    let encoder = JSONEncoder()
    encoder.outputFormatting = [.prettyPrinted, .sortedKeys]
    do {
      try VaultFolder.writeDurably(try encoder.encode(preferences), to: preferencesFile)
    } catch {
      log.error("Couldn’t save the preferences: \(error.localizedDescription, privacy: .public)")
    }
  }

  // MARK: Messages

  struct Toast: Identifiable, Equatable {
    let id = UUID()
    var text: String
    var icon: String
    var action: String?
    var run: (() -> Void)?

    static func == (a: Toast, b: Toast) -> Bool { a.id == b.id }
  }

  func show(_ text: String, icon: String = "info.circle", action: String? = nil, run: (() -> Void)? = nil) {
    withAnimation(.snappy(duration: 0.35)) { toast = Toast(text: text, icon: icon, action: action, run: run) }
    toastTask?.cancel()
    toastTask = Task {
      try? await Task.sleep(for: .seconds(action == nil ? 3 : 6))
      if !Task.isCancelled { hideToast() }
    }
  }

  func show(_ error: any Error) {
    show(error.localizedDescription, icon: "exclamationmark.triangle")
  }

  func hideToast() {
    withAnimation(.snappy(duration: 0.3)) { toast = nil }
  }

  /// Runs what can fail, and says so when it does.
  func attempt(_ work: @escaping () async throws -> Void) {
    Task {
      do { try await work() } catch { show(error) }
    }
  }
}

/// The previews and thumbnails of the rows: worked out once per text.
final class RowTexts {
  struct Row {
    var updated: Date
    var mtime: Double
    var preview: String
    var image: String?
    var tasks: (done: Int, all: Int)
  }

  private var rows: [String: Row] = [:]

  func clear() { rows = [:] }

  func row(for note: Note) -> Row {
    if let row = rows[note.id], row.updated == note.modified, row.mtime == note.mtime { return row }
    let head = MarkdownText(String(note.content.prefix(4000)))
    var image: String?
    var tasks = (done: 0, all: 0)
    for block in head.blocks {
      if case .file(let destination, _, _) = block.kind, FileKind(destination) == .image {
        image = destination
        break
      }
    }
    for line in head.lines {
      if case .task(let isDone) = line.kind { tasks = (tasks.done + (isDone ? 1 : 0), tasks.all + 1) }
    }
    let row = Row(updated: note.modified, mtime: note.mtime, preview: PlainText.preview(note.content, limit: 220), image: image, tasks: tasks)
    rows[note.id] = row
    return row
  }
}
