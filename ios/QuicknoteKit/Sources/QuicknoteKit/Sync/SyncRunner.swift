import Foundation

/// How long to wait for what.
struct SyncTiming: Sendable {
  var afterChange: Duration = .seconds(1)
  /// Something couldn't be done yet (a note being typed in): tried again soon,
  /// less often while it stays that way.
  var deferred: Duration = .milliseconds(2500)
  var longestDeferred: Duration = .seconds(60)
  var afterErrors: Duration = .seconds(30)
  /// Changes made by other apps show up by looking.
  var look: Duration = .seconds(300)
  var ask: Duration = .seconds(15)
  var longPoll = 25
  var backoff: Duration = .seconds(2)
  var longestBackoff: Duration = .seconds(300)
}

/// Keeps one linked vault in step: syncs at the start, a moment after files
/// change here, when the server reports a change (a long-poll that's always
/// waiting), when asked to, and every few minutes regardless. While the server
/// can't be reached it waits longer each time.
@MainActor
final class SyncRunner {
  let vaultID: String
  let engine: SyncEngine
  private(set) var status = SyncStatus() {
    didSet { if status != oldValue { onStatus?(status) } }
  }

  var onStatus: ((SyncStatus) -> Void)?
  /// The open vault's store.
  var store: () -> VaultStore? = { nil }
  /// Whether it may hold a connection open, or asks now and then.
  var mayLongPoll: () -> Bool = { true }
  /// Saves what the editor and the store still hold.
  var flush: (() async -> Void)?

  private let client: SyncClient
  private let timing: SyncTiming
  private var loop: Task<Void, Never>?
  private var isPending = true
  private var failures = 0
  private var unsettled = 0
  private var retryAfter: Duration?
  /// The last failure is one no retry fixes: a wrong key, a vault that's gone.
  private var isStopped = false
  private var knowsServer = false
  private var syncedAt = ContinuousClock.now
  private var changeTimer: Task<Void, Never>?
  private var againTimer: Task<Void, Never>?
  private var waiting: Task<Void, Never>?
  private var isSyncing = false
  private var finishing: [CheckedContinuation<Void, Never>] = []

  init(vaultID: String, client: SyncClient, engine: SyncEngine, timing: SyncTiming = SyncTiming()) {
    self.vaultID = vaultID
    self.client = client
    self.engine = engine
    self.timing = timing
  }

  // MARK: From outside

  func start() {
    guard loop == nil else { return }
    loop = Task {
      status.conflicts = (try? await engine.conflicts) ?? []
      await run()
    }
  }

  /// Returns once nothing of it runs any more: only then may another runner
  /// take over the vault and its saved state.
  func stop() async {
    changeTimer?.cancel()
    againTimer?.cancel()
    loop?.cancel()
    waiting?.cancel()
    settled()
    await loop?.value
    loop = nil
  }

  /// Sync now, whatever it was waiting for.
  func request() {
    changeTimer?.cancel()
    changeTimer = nil
    isPending = true
    waiting?.cancel()
  }

  /// The same, forgetting earlier failures.
  func retry() {
    failures = 0
    request()
  }

  /// Something changed here: sync in a moment, together with what else changes
  /// by then. While the server can't be reached, no reason to try sooner.
  func changedHere() {
    guard changeTimer == nil else { return }
    changeTimer = Task {
      try? await Task.sleep(for: timing.afterChange)
      if Task.isCancelled { return }
      changeTimer = nil
      isPending = true
      if failures == 0 { waiting?.cancel() }
    }
  }

  /// The app is back: look, unless only a change of settings would help.
  func lookAgain() {
    if !isSyncing, !isStopped, retryAfter == nil { retry() }
  }

  /// Send what's not sent yet; returns when that's done or can't be now.
  func finish() async {
    guard loop != nil, failures == 0, changeTimer != nil || isPending || isSyncing else { return }
    if changeTimer != nil { request() }
    await withTaskCancellationHandler {
      await withCheckedContinuation { if Task.isCancelled { $0.resume() } else { finishing.append($0) } }
    } onCancel: {
      // Out of time in the background.
      Task { @MainActor in self.settled() }
    }
  }

  private func settled() {
    for continuation in finishing { continuation.resume() }
    finishing = []
  }

  func setProgress(_ progress: SyncEngine.Progress?) { status.progress = progress }

  func updateConflicts() async { status.conflicts = (try? await engine.conflicts) ?? status.conflicts }

  func clearHeld() { status.held = nil }

  // MARK: The loop

  private func run() async {
    while !Task.isCancelled {
      if isPending {
        isPending = false
        let isDone = await cycle()
        if !isDone || !isPending { settled() }
        if Task.isCancelled { return }
        if !isDone {
          await sleep(retryDelay)
          isPending = true
        }
        // Asked for again meanwhile: go again before waiting for others.
        if isPending { continue }
      }
      await waitForOthers()
    }
  }

  /// Until the server reports changes from another device.
  private func waitForOthers() async {
    let longPolls = mayLongPoll()
    if !longPolls {
      await sleep(timing.ask)
      if isPending || Task.isCancelled { return }
    }
    let engine = engine
    let seconds = longPolls ? timing.longPoll : 0
    var failure: SyncError?
    let poll = Task {
      do {
        if try await engine.waitForChanges(seconds: seconds) { isPending = true }
      } catch {
        if !Task.isCancelled { failure = error as? SyncError ?? .network(error.localizedDescription) }
      }
    }
    waiting = poll
    await withTaskCancellationHandler { await poll.value } onCancel: { poll.cancel() }
    waiting = nil
    if Task.isCancelled { return }
    if ContinuousClock.now - syncedAt > timing.look { isPending = true }
    if let failure {
      failed(failure)
      if !isPending { await sleep(retryDelay) }
      isPending = true
    }
  }

  private func sleep(_ duration: Duration) async {
    if isPending { return }
    let nap = Task { _ = try? await Task.sleep(for: duration) }
    waiting = nap
    await withTaskCancellationHandler { await nap.value } onCancel: { nap.cancel() }
    waiting = nil
  }

  private var retryDelay: Duration {
    if let retryAfter { return retryAfter }
    if isStopped { return timing.longestBackoff }
    let doubled = timing.backoff * (1 << min(10, max(0, failures - 1)))
    // So devices don't retry in step.
    return min(timing.longestBackoff, doubled) * Double.random(in: 0.85...1.15)
  }

  private func cycle() async -> Bool {
    isSyncing = true
    status.state = .syncing
    defer {
      isSyncing = false
      status.progress = nil
    }
    let store = store()
    do {
      if !knowsServer {
        if let limit = try await client.info().maxFileSize, limit > 0 { await engine.setMaxFileSize(limit) }
        knowsServer = true
      }
      await flush?()
      let report = try await engine.sync()
      syncedAt = .now
      failures = 0
      retryAfter = nil
      isStopped = false
      if !report.changed.isEmpty || report.deferred { await store?.refresh() }
      comeBack(report)
      var next = status
      next.conflicts = try await engine.conflicts
      next.held = report.held
      next.skipped = report.skipped
      next.errors = report.errors
      next.syncedAt = Date()
      next.state = .synced
      status = next
      return true
    } catch {
      // What did arrive shows, even so.
      if await !engine.changedPaths.isEmpty { await store?.refresh() }
      if !Task.isCancelled { failed(error) }
      return false
    }
  }

  /// Try again later what this cycle couldn't do.
  private func comeBack(_ report: SyncReport) {
    againTimer?.cancel()
    againTimer = nil
    guard report.deferred || !report.errors.isEmpty else {
      unsettled = 0
      return
    }
    let factor = 1 << min(10, unsettled)
    let delay = report.deferred ? min(timing.longestDeferred, timing.deferred * factor) : min(timing.longestBackoff, timing.afterErrors * factor)
    unsettled += 1
    againTimer = Task {
      try? await Task.sleep(for: delay)
      if !Task.isCancelled { request() }
    }
  }

  private func failed(_ error: any Error) {
    failures += 1
    retryAfter = nil
    isStopped = false
    guard let error = error as? SyncError else {
      status.state = .failed(error.localizedDescription)
      return
    }
    switch error {
    case .network: status.state = .offline
    case .auth:
      isStopped = true
      status.state = .failed(error.message)
    case .notFound:
      isStopped = true
      status.state = .failed("The vault is gone from the server")
    case .rateLimited(let seconds):
      retryAfter = .seconds(max(1, seconds))
      status.state = .failed(error.message)
    default: status.state = .failed(error.message)
    }
  }
}
