package com.l12.quicknote.core

import kotlin.random.Random
import kotlin.time.Duration
import kotlin.time.Duration.Companion.milliseconds
import kotlin.time.Duration.Companion.seconds
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.delay
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.isActive
import kotlinx.coroutines.job
import kotlinx.coroutines.launch

/** How long to wait for what. */
internal data class SyncTiming(
  val afterChange: Duration = 1.seconds,
  /**
   * Something couldn't be done yet (a note being typed in): tried again soon,
   * less often while it stays that way.
   */
  val deferred: Duration = 2500.milliseconds,
  val longestDeferred: Duration = 60.seconds,
  val afterErrors: Duration = 30.seconds,
  /** Changes made by other apps show up by looking. */
  val look: Duration = 300.seconds,
  val ask: Duration = 15.seconds,
  val longPollSeconds: Int = 25,
  val backoff: Duration = 2.seconds,
  val longestBackoff: Duration = 300.seconds,
)

/**
 * Keeps one linked vault in step: syncs at the start, a moment after files
 * change here, when the server reports a change (a long-poll that's always
 * waiting), when asked to, and every few minutes regardless. While the server
 * can't be reached it waits longer each time. Used on the main thread.
 */
internal class SyncRunner(private val scope: CoroutineScope, private val client: SyncClient, val engine: SyncEngine, private val timing: SyncTiming) {
  var status = SyncStatus()
    private set(value) {
      if (value == field) return
      field = value
      onStatus(value)
    }

  var onStatus: (SyncStatus) -> Unit = {}
  /** The open vault's store. */
  var store: () -> VaultStore? = { null }
  /** Whether it may hold a connection open, or asks now and then. */
  var mayLongPoll: () -> Boolean = { true }
  /** Saves what the editor and the store still hold. */
  var flush: suspend () -> Unit = {}

  private var loop: Job? = null
  private var isPending = true
  private var failures = 0
  private var unsettled = 0
  private var retryAfter: Duration? = null
  /** The last failure is one no retry fixes: a wrong key, a vault that's gone. */
  private var isStopped = false
  private var knowsServer = false
  private var syncedAt = System.nanoTime()
  private var changeTimer: Job? = null
  private var againTimer: Job? = null
  /** What the loop waits for now: ended early, the loop goes on. */
  private var waiting: Job? = null
  private var isSyncing = false
  private val finishing = mutableListOf<CompletableDeferred<Unit>>()

  // From outside

  fun start() {
    if (loop != null) return
    loop = scope.launch {
      updateConflicts()
      run()
    }
  }

  /**
   * Returns once nothing of it runs any more: only then may another runner
   * take over the vault and its saved state.
   */
  suspend fun stop() {
    changeTimer?.cancel()
    againTimer?.cancel()
    loop?.cancel()
    settled()
    loop?.join()
    loop = null
  }

  /** Sync now, whatever it was waiting for. */
  fun request() {
    changeTimer?.cancel()
    changeTimer = null
    isPending = true
    waiting?.cancel()
  }

  /** The same, forgetting earlier failures. */
  fun retry() {
    failures = 0
    request()
  }

  /**
   * Something changed here: sync in a moment, together with what else changes
   * by then. While the server can't be reached, no reason to try sooner.
   */
  fun changedHere() {
    if (changeTimer != null) return
    changeTimer = scope.launch {
      delay(timing.afterChange)
      changeTimer = null
      isPending = true
      if (failures == 0) waiting?.cancel()
    }
  }

  /** The app is back: look, unless only a change of settings would help. */
  fun lookAgain() {
    if (!isSyncing && !isStopped && retryAfter == null) retry()
  }

  /** Send what's not sent yet; returns when that's done or can't be now. */
  suspend fun finish() {
    if (loop == null || failures > 0 || (changeTimer == null && !isPending && !isSyncing)) return
    if (changeTimer != null) request()
    CompletableDeferred<Unit>().also { finishing += it }.await()
  }

  private fun settled() {
    finishing.forEach { it.complete(Unit) }
    finishing.clear()
  }

  fun setProgress(progress: SyncEngine.Progress?) {
    status = status.copy(progress = progress)
  }

  suspend fun updateConflicts() {
    val conflicts = try {
      engine.conflicts()
    } catch (error: CancellationException) {
      throw error
    } catch (_: Exception) {
      return
    }
    status = status.copy(conflicts = conflicts)
  }

  fun clearHeld() {
    status = status.copy(held = null)
  }

  // The loop

  private suspend fun run() {
    while (currentCoroutineContext().isActive) {
      if (isPending) {
        isPending = false
        val isDone = cycle()
        if (!isDone || !isPending) settled()
        currentCoroutineContext().ensureActive()
        if (!isDone) {
          sleep(retryDelay())
          isPending = true
        }
        // Asked for again meanwhile: go again before waiting for others.
        if (isPending) continue
      }
      waitForOthers()
    }
  }

  /** `work` as something `request` can end early. */
  private suspend fun interruptibly(work: suspend () -> Unit) = coroutineScope {
    val job = launch { work() }
    waiting = job
    job.join()
    waiting = null
  }

  private suspend fun sleep(duration: Duration) {
    if (!isPending) interruptibly { delay(duration) }
  }

  /** Until the server reports changes from another device. */
  private suspend fun waitForOthers() {
    val longPolls = mayLongPoll()
    if (!longPolls) {
      sleep(timing.ask)
      if (isPending) return
    }
    var failure: Exception? = null
    interruptibly {
      try {
        if (engine.waitForChanges(if (longPolls) timing.longPollSeconds else 0)) isPending = true
      } catch (error: CancellationException) {
        throw error
      } catch (error: Exception) {
        failure = error
      }
    }
    if ((System.nanoTime() - syncedAt) / 1_000_000 > timing.look.inWholeMilliseconds) isPending = true
    failure?.let {
      failed(it)
      if (!isPending) sleep(retryDelay())
      isPending = true
    }
  }

  private fun retryDelay(): Duration {
    retryAfter?.let { return it }
    if (isStopped) return timing.longestBackoff
    // So devices don't retry in step.
    return minOf(timing.longestBackoff, timing.backoff * (1 shl (failures - 1).coerceIn(0, 10))) * Random.nextDouble(0.85, 1.15)
  }

  private suspend fun cycle(): Boolean {
    isSyncing = true
    status = status.copy(state = SyncStatus.State.Syncing)
    try {
      if (!knowsServer) {
        client.maxFileSize()?.let { engine.setMaxFileSize(it) }
        knowsServer = true
      }
      flush()
      val report = engine.sync()
      syncedAt = System.nanoTime()
      failures = 0
      retryAfter = null
      isStopped = false
      if (report.changed.isNotEmpty() || report.isDeferred) store()?.refresh()
      comeBack(report)
      status = SyncStatus(
        SyncStatus.State.Synced, System.currentTimeMillis(), engine.conflicts(), report.held, null, report.skipped, report.errors)
      return true
    } catch (error: CancellationException) {
      currentCoroutineContext().ensureActive()
      failed(error)
      return false
    } catch (error: Exception) {
      // What did arrive shows, even so.
      if (engine.changedPaths().isNotEmpty()) store()?.refresh()
      failed(error)
      return false
    } finally {
      isSyncing = false
      if (currentCoroutineContext().job.isActive) status = status.copy(progress = null)
    }
  }

  /** Try again later what this cycle couldn't do. */
  private fun comeBack(report: SyncReport) {
    againTimer?.cancel()
    againTimer = null
    if (!report.isDeferred && report.errors.isEmpty()) {
      unsettled = 0
      return
    }
    val factor = 1 shl minOf(10, unsettled++)
    val wait = if (report.isDeferred) minOf(timing.longestDeferred, timing.deferred * factor) else minOf(timing.longestBackoff, timing.afterErrors * factor)
    againTimer = scope.launch {
      delay(wait)
      request()
    }
  }

  private fun failed(error: Exception) {
    failures++
    retryAfter = null
    isStopped = false
    val state = when (error) {
      is SyncError.Network -> SyncStatus.State.Offline
      is SyncError.Auth -> {
        isStopped = true
        SyncStatus.State.Failed(error.message)
      }
      is SyncError.NotFound -> {
        isStopped = true
        SyncStatus.State.Failed("The vault is gone from the server")
      }
      is SyncError.RateLimited -> {
        retryAfter = maxOf(1.0, error.seconds).seconds
        SyncStatus.State.Failed(error.message)
      }
      else -> SyncStatus.State.Failed(error.message ?: error.toString())
    }
    status = status.copy(state = state)
  }
}
