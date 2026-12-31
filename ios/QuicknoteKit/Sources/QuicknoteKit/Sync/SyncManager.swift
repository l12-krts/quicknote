import Foundation
import Observation

/// Sync in the app: the settings, one runner per linked vault (open or not),
/// and what the interface shows of it.
@MainActor
@Observable
public final class SyncManager {
  public private(set) var settings: SyncSettings
  /// By vault id; only the ones that sync.
  public private(set) var statuses: [String: SyncStatus] = [:]
  /// Set when the settings or the key couldn't be read or saved.
  public private(set) var problem: String?

  @ObservationIgnored private var runners: [String: SyncRunner] = [:]
  @ObservationIgnored private weak var openStore: VaultStore?
  @ObservationIgnored private var flushEditor: (() -> Void)?
  @ObservationIgnored private let folder: URL
  @ObservationIgnored private let vaultFolder: (String) -> VaultFolder?
  @ObservationIgnored private let keys: any SyncKeyStore
  @ObservationIgnored private let timing: SyncTiming
  @ObservationIgnored private var restarting: Task<Void, Never>?

  private static let longPolls = 2

  /// `folder`: where settings and states are kept, outside every vault.
  /// `vaultFolder`: a vault's folder by its id.
  public convenience init(folder: URL, deviceName: String, keys: any SyncKeyStore, vaultFolder: @escaping (String) -> VaultFolder?) {
    self.init(folder: folder, deviceName: deviceName, keys: keys, timing: SyncTiming(), vaultFolder: vaultFolder)
  }

  init(folder: URL, deviceName: String, keys: any SyncKeyStore, timing: SyncTiming, vaultFolder: @escaping (String) -> VaultFolder?) {
    self.folder = folder
    self.keys = keys
    self.timing = timing
    self.vaultFolder = vaultFolder
    let saved = (try? Data(contentsOf: Self.settingsFile(folder))).flatMap { try? JSONDecoder().decode(SyncSettings.self, from: $0) }
    settings = saved ?? SyncSettings(device: SyncDevice(id: SyncDevice.newID(), name: deviceName))
    // The device's id must stay the same from the first start on.
    if saved == nil, !FileManager.default.fileExists(atPath: Self.settingsFile(folder).path) { save() }
  }

  private static func settingsFile(_ folder: URL) -> URL { folder.appendingPathComponent("sync.json") }

  private func stateFile(_ vault: String) -> SyncStateFile {
    SyncStateFile(file: folder.appendingPathComponent("vault-\(vault).json"))
  }

  private func save() {
    do {
      try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
      let encoder = JSONEncoder()
      encoder.outputFormatting = [.prettyPrinted, .sortedKeys]
      try VaultFolder.writeDurably(try encoder.encode(settings), to: Self.settingsFile(folder))
      problem = nil
    } catch {
      problem = "Couldn’t save the sync settings: \(error.localizedDescription)"
    }
  }

  // MARK: Running

  public func start() async { await restart() }

  /// One after the other, and only when the runners before have ended: two on
  /// one vault would overwrite each other's state.
  private func restart() async {
    let before = restarting
    let task = Task {
      await before?.value
      await startRunners()
    }
    restarting = task
    await task.value
  }

  /// Runs `work` while nothing syncs: for moving a vault's folder.
  public func pausing(_ work: () throws -> Void) async throws {
    await restarting?.value
    for vault in Array(runners.keys) { await drop(vault) }
    let result = Result { try work() }
    await restart()
    try result.get()
  }

  private func startRunners() async {
    for vault in Array(runners.keys) { await drop(vault) }
    guard settings.isEnabled, !settings.url.isEmpty else { return }
    let key: String
    do {
      guard let saved = try keys.key(), !saved.isEmpty else { return }
      key = saved
      problem = nil
    } catch {
      problem = "Couldn’t read the access key: \(error.localizedDescription)"
      return
    }
    for (vault, remote) in settings.links { run(vault, remote, key: key) }
  }

  private func run(_ vault: String, _ remote: RemoteVault, key: String) {
    guard let folder = vaultFolder(vault), let client = try? SyncClient(url: settings.url, key: key) else { return }
    let store: @MainActor @Sendable () -> VaultStore? = { [weak self] in
      guard let open = self?.openStore, open.id == vault else { return nil }
      return open
    }
    let files = OpenVaultSyncFiles(disk: VaultSyncFiles(folder: folder), store: store)
    let engine = SyncEngine(client: client, vault: remote.id, device: settings.device, files: files, store: stateFile(vault),
      onProgress: { [weak self] progress in
        Task { @MainActor in self?.runners[vault]?.setProgress(progress) }
      })
    let runner = SyncRunner(vaultID: vault, client: client, engine: engine, timing: timing)
    runner.store = store
    runner.onStatus = { [weak self] status in self?.statuses[vault] = status }
    runner.mayLongPoll = { [weak self] in self?.mayLongPoll(vault) ?? false }
    runner.flush = { [weak self] in
      guard let store = store() else { return }
      self?.flushEditor?()
      await store.flush()
    }
    runners[vault] = runner
    statuses[vault] = runner.status
    runner.start()
  }

  private func drop(_ vault: String) async {
    await runners[vault]?.stop()
    runners[vault] = nil
    statuses[vault] = nil
  }

  /// The open vault comes first.
  private func mayLongPoll(_ vault: String) -> Bool {
    let order = runners.keys.sorted { a, b in
      let (isOpenA, isOpenB) = (a == openStore?.id, b == openStore?.id)
      return isOpenA == isOpenB ? a < b : isOpenA
    }
    return order.prefix(Self.longPolls).contains(vault)
  }

  public func syncNow(_ vault: String? = nil) {
    for (id, runner) in runners where vault == nil || id == vault { runner.retry() }
  }

  /// The app is in front again, or the network is back.
  public func lookAgain() {
    for runner in runners.values { runner.lookAgain() }
  }

  /// Before the app goes to the background: send what's not sent yet.
  public func finish() async {
    // Woken in the background, it may only just have started.
    await restarting?.value
    for runner in runners.values { await runner.finish() }
  }

  // MARK: The open vault

  /// `flushEditor` hands the store what an editor still holds.
  public func attach(_ store: VaultStore, flushEditor: @escaping () -> Void = {}) {
    detach()
    openStore = store
    self.flushEditor = flushEditor
    let vault = store.id
    store.onDiskChange = { [weak self] in self?.runners[vault]?.changedHere() }
    store.onCollision = { [weak self] collision in
      guard let runner = self?.runners[vault] else { return false }
      do {
        try await runner.engine.registerConflict(path: collision.path, base: collision.base, theirs: collision.theirs)
      } catch {
        return false
      }
      await runner.updateConflicts()
      return true
    }
    // A sync that ran before the store was here wrote around it.
    if let runner = runners[vault] {
      Task {
        await store.refresh()
        runner.request()
      }
    }
  }

  public func detach() {
    guard let store = openStore else { return }
    store.onCollision = nil
    let vault = store.id
    // Saves on its way out still count.
    store.onDiskChange = { [weak self] in self?.runners[vault]?.changedHere() }
    openStore = nil
    flushEditor = nil
  }

  // MARK: The server

  /// Is there a sync server at `url`, and does `key` open it? Its vaults, if so.
  public func test(url: String, key: String) async throws -> [RemoteVault] {
    let client = try SyncClient(url: try ServerAddress.normalize(url), key: key)
    try await client.checkHealth()
    return try await client.vaults()
  }

  private func client() throws -> SyncClient { try SyncClient(url: settings.url, key: try keys.key() ?? "") }

  public func remoteVaults() async throws -> [RemoteVault] { try await client().vaults() }

  public func createRemoteVault(named name: String) async throws -> RemoteVault { try await client().createVault(name: name) }

  public var hasKey: Bool { (try? keys.key())?.isEmpty == false }

  /// Use this server. Links to vaults of another server are dropped with it.
  public func connect(url: String, key: String) async throws {
    let url = try ServerAddress.normalize(url)
    try keys.setKey(key)
    if url != settings.url { for vault in settings.links.keys { stateFile(vault).remove() } }
    if url != settings.url { settings.links = [:] }
    settings.url = url
    settings.isEnabled = true
    save()
    await restart()
  }

  public func setEnabled(_ isEnabled: Bool) async {
    settings.isEnabled = isEnabled
    save()
    await restart()
  }

  public func setDeviceName(_ name: String) async {
    guard !name.trimmed().isEmpty, name != settings.device.name else { return }
    settings.device.name = name.trimmed()
    save()
    await restart()
  }

  /// Link a vault of this device to a server vault. Starts from nothing agreed:
  /// the first sync is a union of both, and deletes nothing.
  public func link(_ vault: String, to remote: RemoteVault) async {
    await restarting?.value
    await drop(vault)
    stateFile(vault).remove()
    settings.links[vault] = remote
    save()
    await restart()
  }

  /// The notes stay on this device and on the server.
  public func unlink(_ vault: String) async {
    await restarting?.value
    await drop(vault)
    settings.links[vault] = nil
    save()
    stateFile(vault).remove()
  }

  // MARK: The user's decisions

  public func resolve(_ conflict: SyncConflict, in vault: String, _ choice: SyncEngine.Choice) async throws {
    guard let runner = runners[vault] else { return }
    await runner.flush?()
    try await runner.engine.resolve(conflict.key, choice, seen: conflict.theirs.hash)
    if let store = openStore, store.id == vault { await store.refresh() }
    await runner.updateConflicts()
    runner.request()
  }

  /// The deletes on hold: go through with them on every device, or bring the
  /// files back here.
  public func settleDeletes(in vault: String, _ choice: SyncEngine.HeldChoice) async throws {
    guard let runner = runners[vault] else { return }
    try await runner.engine.settleDeletes(choice)
    runner.clearHeld()
    runner.request()
  }
}
