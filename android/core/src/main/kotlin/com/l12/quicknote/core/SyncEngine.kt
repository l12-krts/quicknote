package com.l12.quicknote.core

import java.io.IOException
import kotlin.math.abs
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Deferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.async
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext

/**
 * One vault kept in step with its copy on a sync server. A cycle pulls what
 * changed on the server, looks at the files on this device, asks the planner
 * what to do and does it; then again while that turned up more.
 *
 * A port of the desktop's engine.js. The safety rules both keep:
 *
 * - A write to the server names the rev it replaces; a 409 means pull and think
 *   again.
 * - Files are only deleted (moved to the vault's trash) when the other side
 *   deleted them and this side didn't change them: an edit beats a delete.
 * - Two edits that can't be merged become a conflict: this device's text stays
 *   in the file, the other one is kept until the user chooses, and the file
 *   isn't pushed meanwhile.
 * - What was sent is remembered until the server's answer is known. When the
 *   answer got lost, the version found there later is recognized as this
 *   device's own.
 * - Most of the vault gone at once is more likely a folder that isn't there
 *   than a wish: those deletes are held until the user confirms them.
 *
 * Everything runs on `alone`, one step at a time, like an actor: between two
 * awaits nothing else touches the state.
 */
class SyncEngine(
  client: SyncClient, private val vault: String, private val device: SyncDevice, private val files: SyncFiles, private val store: SyncStateStore,
  private val now: () -> Long = System::currentTimeMillis, private val onProgress: (Progress?) -> Unit = {},
) {
  data class Progress(val done: Int, val total: Int)

  sealed interface Choice {
    /** Keep this device's version. */
    data object Ours : Choice
    data object Theirs : Choice
    /** Theirs is saved beside it as "Title (conflict).md". */
    data object Both : Choice
    /** An edited merge. */
    data class Text(val text: String) : Choice
  }

  enum class HeldChoice { DELETE, RESTORE }

  class ResolveError(message: String) : Exception(message)

  private val alone = Dispatchers.Default.limitedParallelism(1)
  private val scope = CoroutineScope(SupervisorJob() + alone)
  private val api = client.VaultAPI(vault, device)
  private var maxFileSize = 100L * 1024 * 1024

  private var state = SyncState()
  private var isLoaded = false
  private var isDirty = false
  private var running: Deferred<SyncReport>? = null
  private var goAgain = false
  private val approved = HashSet<String>()
  private var held: HeldDeletes? = null

  // What one cycle knows.
  private val changed = LinkedHashSet<String>()
  private val skipped = mutableListOf<SkippedFile>()
  private val errors = mutableListOf<SkippedFile>()
  private var isDeferred = false
  private var blobs = HashMap<String, ByteArray>()
  private var local = HashMap<String, LocalFile>()
  private val stored = HashSet<String>()
  private val folders = HashMap<String, String>()
  private var retry = false

  suspend fun setMaxFileSize(bytes: Long) = withContext(alone) { maxFileSize = bytes }

  // State

  /** State agreed with another server vault is worth nothing: start from a union. */
  private suspend fun load() {
    if (isLoaded) return
    val saved = store.load()
    // Someone else may have loaded it during the wait.
    if (isLoaded) return
    if (saved != null && saved.version == SyncState.CURRENT && (saved.vault == null || saved.vault == vault)) state = saved
    state.vault = vault
    isLoaded = true
  }

  private suspend fun saveState() {
    isDirty = false
    store.save(state)
  }

  suspend fun conflicts(): List<SyncConflict> = withContext(alone) {
    load()
    state.conflicts.values.sortedBy { it.at }
  }

  /** Cycles and the user's decisions change the state one at a time. */
  private val turn = Mutex()

  // Cycles

  /** Sync now; a request while a cycle runs makes it go once more after. */
  suspend fun sync(): SyncReport = withContext(alone) {
    running?.let {
      goAgain = true
      return@withContext it.await()
    }
    val task = scope.async { cycles() }
    running = task
    try {
      task.await()
    } finally {
      // Cancelled: to its end first, so nothing of it is still under way.
      withContext(NonCancellable) {
        task.cancel()
        task.join()
      }
      running = null
    }
  }

  private suspend fun cycles(): SyncReport {
    val all = LinkedHashSet<String>()
    while (true) {
      goAgain = false
      val report = turn.withLock { cycle() }
      all += report.changed
      if (!goAgain) return report.copy(changed = all)
    }
  }

  /** What the running or last cycle changed on this device, failed or not. */
  suspend fun changedPaths(): Set<String> = withContext(alone) { changed.toSet() }

  /**
   * True once the server has changes this device didn't make or hasn't seen,
   * false when the wait ran out.
   */
  suspend fun waitForChanges(seconds: Int): Boolean = withContext(alone) {
    load()
    val cursor = state.cursor
    val page = api.changes(cursor, state.epoch, seconds)
    if (page.reset || page.more) return@withContext true
    val news = page.changes.any { syncs(it) && state.remote[VaultPath.key(it.path)]?.rev != it.rev }
    // Only this device's own writes coming back: nothing to do for them.
    if (!news && state.cursor == cursor) see(page)
    news
  }

  private fun see(page: ChangesPage) {
    if (state.cursor == page.seq && state.epoch == page.epoch) return
    state.epoch?.let { if (it != page.epoch) state.epochs = (state.epochs + SyncState.PastEpoch(it, state.cursor)).takeLast(MAX_EPOCHS) }
    state.cursor = page.seq
    state.epoch = page.epoch
    isDirty = true
  }

  private suspend fun cycle(): SyncReport {
    load()
    changed.clear()
    skipped.clear()
    errors.clear()
    isDeferred = false
    held = null
    try {
      rounds()
    } catch (error: Throwable) {
      withContext(NonCancellable) { if (isDirty) runCatching { saveState() } }
      throw error
    } finally {
      blobs = HashMap()
      onProgress(null)
    }
    if (isDirty) saveState()
    return SyncReport(changed.toSet(), skipped.toList(), errors.toList(), isDeferred, held)
  }

  private suspend fun rounds() {
    for (round in 1..MAX_ROUNDS) {
      skipped.clear()
      errors.clear()
      currentCoroutineContext().ensureActive()
      pull()
      val input = scan()
      input.idsNeeded()?.let { input.ids = gatherIDs(it) }
      val actions = holdDeletes(planSync(input))
      if (actions.isEmpty()) return
      retry = false
      stored.clear()
      state.remote.values.mapNotNullTo(stored) { it.content }
      announce(actions)
      perform(actions)
      if (!retry) return
      // Still not settled: soon again, rather than calling it synced.
      if (round == MAX_ROUNDS) isDeferred = true
    }
  }

  /**
   * Remember what's about to be uploaded, on disk: should the app be closed or
   * the connection drop before the answer, it's known next time.
   */
  private suspend fun announce(actions: List<SyncAction>) {
    var any = false
    for (action in actions) {
      if (action is SyncAction.Upload) remember(action.key, action.hash) else if (action is SyncAction.MoveRemote) remember(action.to, action.hash) else continue
      any = true
    }
    isDirty = true
    if (any) saveState()
  }

  private fun remember(key: String, hash: String) {
    state.sent[key] = ((state.sent[key] ?: emptyList()) - hash + hash).takeLast(MAX_SENT)
    isDirty = true
  }

  /**
   * Deletes go last: when the connection drops halfway, a file may be there
   * twice for a while, never not at all.
   */
  private suspend fun perform(actions: List<SyncAction>) {
    val total = actions.size
    var done = 0
    if (total >= PROGRESS_FROM) onProgress(Progress(0, total))
    val (deletes, others) = actions.partition { it.isDelete }
    for (phase in listOf(others, deletes)) {
      each(phase) { action ->
        run(action)
        done++
        if (total >= PROGRESS_FROM) onProgress(Progress(done, total))
      }
    }
  }

  /**
   * Run `work` over `items`, a few at a time. The first failure stops new work
   * from starting; it's thrown once the work under way has finished, so an
   * upload isn't cut off because another failed.
   */
  private suspend fun <Item> each(items: List<Item>, work: suspend (Item) -> Unit) {
    var failure: Throwable? = null
    var next = 0
    coroutineScope {
      repeat(minOf(PARALLEL, items.size)) {
        launch {
          while (failure == null && next < items.size) {
            try {
              work(items[next++])
            } catch (error: Throwable) {
              failure = failure ?: error
            }
          }
        }
      }
    }
    failure?.let { throw it }
  }

  /**
   * Leave out the deletes to hold. With no file left here at all, nothing is
   * done meanwhile: the folder may not be the vault.
   */
  private fun holdDeletes(actions: List<SyncAction>): List<SyncAction> {
    held = null
    val keys = actions.filter { it is SyncAction.DeleteRemote && it.key !in approved }.map { it.key }
    val total = state.base.values.count { it.hash != null }
    val isHeld = if (local.isEmpty()) keys.size > 1 else keys.size >= HELD_DELETES && keys.size * 2 > total
    if (!isHeld) return actions
    held = HeldDeletes(keys.size, total, keys)
    if (local.isEmpty()) return emptyList()
    val holding = keys.toHashSet()
    return actions.filter { it !is SyncAction.DeleteRemote || it.key !in holding }
  }

  /**
   * The user's answer about the deletes held: delete them on every device, or
   * bring the files back here. Takes effect with the next sync.
   */
  suspend fun settleDeletes(choice: HeldChoice): Unit = withContext(alone) {
    turn.withLock {
      load()
      val keys = held?.keys ?: emptyList()
      held = null
      if (choice == HeldChoice.DELETE) approved += keys
      else {
        // Nothing agreed about them: files only the server has.
        state.base -= keys.toSet()
        saveState()
      }
    }
  }

  // Pull

  /** Is this a record of a file this device may hold? */
  private fun syncs(record: RemoteRecord): Boolean {
    if (SyncPath.problem(record.path) != null || SyncPath.isExcluded(record.path)) return false
    if (record.deleted) return true
    val hash = record.hash ?: return false
    return hash.length == 64 && hash.all { it in '0'..'9' || it in 'a'..'f' }
  }

  private suspend fun pull() {
    // After a reset the records are gathered aside, and take over once all are
    // here: stopped halfway, the next pull is told to reset again.
    var fresh: HashMap<String, RemoteRecord>? = null
    var common = 0L
    var cursor = state.cursor
    var epoch = state.epoch
    while (true) {
      val page = api.changes(cursor, epoch)
      if (page.reset) {
        fresh = HashMap()
        common = page.common?.takeIf { it > 0 } ?: commonHistory()
      }
      for (record in page.changes) {
        if (!syncs(record)) continue
        val key = VaultPath.key(record.path)
        if (fresh != null) fresh[key] = record else learn(key, record)
      }
      cursor = page.seq
      epoch = page.epoch
      if (fresh == null) see(page)
      if (!page.more) break
    }
    if (fresh == null) return
    rebase(fresh, common)
    state.epochs = state.epochs.filter { it.cursor <= common }
    state.cursor = cursor
    state.epoch = epoch
    isDirty = true
  }

  /**
   * The server doesn't know the epoch this device was in (it began after the
   * backup was made): an earlier one may still tell what both share.
   */
  private suspend fun commonHistory(): Long {
    for (past in state.epochs.reversed()) {
      val page = api.changes(past.cursor, past.epoch)
      if (!page.reset) return past.cursor
      page.common?.let { if (it > 0) return it }
    }
    return 0
  }

  private fun learn(key: String, record: RemoteRecord) {
    state.remote[key] = record
    isDirty = true
    // An upload that did arrive, though its answer never came back.
    val hash = record.content
    if (hash != null && state.sent[key]?.contains(hash) == true && key !in state.conflicts) agree(key, record.path, hash, record.rev)
  }

  /**
   * The server went back in time (restored from a backup, or wiped): its
   * history and the one this device knows agree up to `common`. What was agreed
   * since is this device's news now, to be sent again; where another device
   * wrote something else meanwhile, nothing is agreed.
   */
  private fun rebase(records: HashMap<String, RemoteRecord>, common: Long) {
    state.remote = records
    for ((key, base) in state.base.toMap()) {
      if (base.rev <= common) continue
      val record = records[key]
      if (record != null && (record.rev <= common || record.content == base.hash)) state.base[key] = BaseEntry(base.path, record.content, record.rev)
      else state.base -= key
    }
  }

  // This device's files

  private suspend fun scan(): PlanInput {
    val found = HashMap<String, LocalFile>()
    val skip = HashSet<String>()
    val toHash = LinkedHashMap<String, VaultEntry>()
    val seen = HashSet<String>()
    val unreadable = mutableListOf<String>()
    folders.clear()
    for (entry in files.list()) {
      val key = VaultPath.key(entry.path)
      if (entry.isUnreadable && (entry.path.isEmpty() || !SyncPath.isExcluded(entry.path))) {
        // Not to be taken for deleted.
        skipped += SkippedFile(entry.path, "can’t be read")
        if (entry.isFolder) unreadable += if (key.isEmpty()) "" else "$key/" else skip += key
        continue
      }
      if (entry.isFolder) {
        folders.putIfAbsent(key, entry.path)
        continue
      }
      if (SyncPath.isExcluded(entry.path)) continue
      val problem = SyncPath.problem(entry.path)
        ?: if (key in seen) "another file differs only in letter case" else if (entry.size > maxFileSize) "too large for the server" else null
      seen += key
      if (problem != null) {
        skipped += SkippedFile(entry.path, problem)
        // The first of two spellings still syncs.
        if (key !in found && key !in toHash) skip += key
        continue
      }
      val cached = state.cache[key]
      if (cached != null && cached.path == entry.path && cached.size == entry.size && cached.mtime == entry.mtime) {
        found[key] = LocalFile(entry.path, cached.hash, entry.size, entry.mtime)
      } else toHash[key] = entry
    }
    if (unreadable.isNotEmpty()) (state.base.keys + state.remote.keys).filterTo(skip) { key -> unreadable.any(key::startsWith) }
    val started = System.currentTimeMillis()
    if (toHash.isNotEmpty()) {
      val hashes = files.hashes(toHash.values.map { it.path })
      for ((key, entry) in toHash) {
        val hash = hashes[entry.path]
        if (hash == null) {
          // Unreadable right now: leave it for later rather than take it for deleted.
          skip += key
          isDeferred = true
        } else found[key] = LocalFile(entry.path, hash, entry.size, entry.mtime)
      }
      isDirty = true
    }
    state.cache = found.filterValues { abs(started - it.mtime) > RACY_MILLIS }.mapValues { (_, file) -> CachedHash(file.path, file.size, file.mtime, file.hash) }
    local = found
    return PlanInput(state.base.toMap(), state.remote.toMap(), found.toMap(), state.conflicts.toMap(), skip)
  }

  /**
   * A path from another device, in this device's spelling of its folders:
   * "projects" there goes into "Projects" here, not into a second folder.
   */
  private fun localPath(path: String): String {
    val parts = path.split('/')
    for (n in parts.size - 1 downTo 1) {
      folders[VaultPath.key(parts.take(n).joinToString("/"))]?.let { return (listOf(it) + parts.drop(n)).joinToString("/") }
    }
    return path
  }

  private class Contents(val data: ByteArray, val hash: String) {
    val text by lazy { decodeUTF8(data) }
  }

  private suspend fun readLocal(path: String, expect: String? = null): Contents? {
    val data = try {
      files.read(path)
    } catch (_: IOException) {
      return null
    } catch (_: VaultError) {
      return null
    }
    return Contents(data, sha256Hex(data)).takeIf { expect == null || it.hash == expect }
  }

  private suspend fun blob(hash: String): ByteArray =
    blobs[hash] ?: api.blob(hash).also { if (it.size < 4 * 1024 * 1024) blobs[hash] = it }

  private suspend fun blob(record: RemoteRecord): ByteArray =
    blob(record.content ?: throw SyncError.Protocol("The server sent a file without content"))

  /**
   * A merge base: gone from the server (collected after its retention) is the
   * same as having none.
   */
  private suspend fun baseText(hash: String?): String {
    if (hash == null) return ""
    return try {
      decodeUTF8(blob(hash)) ?: ""
    } catch (_: SyncError.NotFound) {
      ""
    }
  }

  private suspend fun gatherIDs(needed: PlanInput.Needed): PlanInput.IDs {
    val here = HashMap<String, String>()
    val there = HashMap<String, String>()
    each(needed.local.sorted()) { key -> local[key]?.let { readLocal(it.path) }?.text?.let(NoteFile::id)?.let { here[key] = it } }
    each(needed.remote.sorted()) { key -> state.remote[key]?.content?.let { decodeUTF8(blob(it)) }?.let(NoteFile::id)?.let { there[key] = it } }
    return PlanInput.IDs(here, there)
  }

  // Actions

  private suspend fun run(action: SyncAction) {
    try {
      perform(action)
    } catch (error: SyncError.Conflict) {
      // Someone else wrote first: take their record and think again.
      error.current?.let { if (syncs(it)) learn(VaultPath.key(it.path), it) }
      retry = true
    } catch (error: CancellationException) {
      throw error
    } catch (error: Exception) {
      if (error is SyncError && error.stopsSync) throw error
      errors += SkippedFile(action.path, error.message ?: error.toString())
    }
  }

  private suspend fun perform(action: SyncAction) {
    when (action) {
      is SyncAction.Upload -> upload(action.key, action.path, action.base)
      is SyncAction.MoveRemote -> {
        val file = readLocal(action.path) ?: return again()
        push(action.to, action.path, file.data, file.hash, action.base, Origin(action.key, action.from, action.fromRev))
      }
      is SyncAction.MoveLocal -> {
        val target = localPath(action.record.path)
        if (!move(action.path, target, action.expect)) return
        agree(action.key, action.path, null, action.fromRev)
        agree(action.to, target, action.record.content, action.record.rev)
      }
      is SyncAction.RespellLocal -> {
        val target = VaultPath.join(VaultPath.parent(action.path), VaultPath.name(action.record.path))
        if (move(action.path, target, action.expect)) agree(action.key, target, action.record.content, action.record.rev)
      }
      is SyncAction.DeleteRemote -> deleteRemote(action.key, action.path, action.base)
      is SyncAction.Download -> download(action.key, action.path, action.record, action.expect)
      is SyncAction.DeleteLocal -> {
        if (isRefused(files.remove(action.path, action.expect))) return
        changed += action.path
        agree(action.key, action.path, null, action.rev)
      }
      is SyncAction.Adopt -> agree(action.key, local[action.key]?.path ?: action.record.path, action.record.content, action.record.rev)
      is SyncAction.Merge -> merge(action)
      is SyncAction.KeepBoth -> keepBoth(action.key, action.path, action.record, action.localHash, isDistinct = false)
      is SyncAction.RenameLocal -> renameLocal(action)
      is SyncAction.RenameRemote -> renameRemote(action)
      is SyncAction.RenameBoth -> renameBoth(action)
      is SyncAction.ConflictUpdate -> updateConflict(action.key, action.record)
      is SyncAction.ConflictSettled -> {
        state.conflicts -= action.key
        agree(action.key, action.path, action.record.content, action.record.rev)
      }
    }
  }

  private fun again() {
    retry = true
  }

  private fun agree(key: String, path: String, hash: String?, rev: Long) {
    state.base[key] = BaseEntry(path, hash, rev)
    state.sent -= key
    isDirty = true
  }

  /**
   * A local change was refused: the file changed under us (look again next
   * round), or it has edits not saved yet (the save will bring another sync).
   */
  private fun isRefused(outcome: WriteOutcome): Boolean {
    when (outcome) {
      is WriteOutcome.Done -> return false
      WriteOutcome.Refused -> retry = true
      WriteOutcome.Busy -> isDeferred = true
    }
    return true
  }

  private suspend fun writeLocal(path: String, data: ByteArray, expect: String?): Boolean {
    if (isRefused(files.write(path, data, expect))) return false
    changed += path
    return true
  }

  private suspend fun move(path: String, target: String, expect: String): Boolean {
    if (isRefused(files.move(path, target, expect))) return false
    changed += path
    changed += target
    return true
  }

  private class Origin(val key: String, val path: String, val rev: Long)

  /**
   * Write a file on the server over its rev `base`. With `from` it's a rename:
   * that file goes in the same step.
   */
  private suspend fun push(key: String, path: String, data: ByteArray, hash: String, base: Long, from: Origin? = null) {
    if (data.size > maxFileSize) {
      skipped += SkippedFile(path, "too large for the server")
      return
    }
    remember(key, hash)
    val origin = from?.let { it.path to it.rev }
    val isKnown = hash in stored
    val result = try {
      api.put(path, base, data, hash, isKnown, origin)
    } catch (error: SyncError.NotFound) {
      if (!isKnown) throw error
      api.put(path, base, data, hash, false, origin)
    }
    state.remote[key] = result.record
    stored += hash
    agree(key, path, hash, result.record.rev)
    if (from == null) return
    if (result.moved != null) {
      state.remote[from.key] = result.moved
      agree(from.key, from.path, null, result.moved.rev)
    } else {
      // A server that doesn't know renames.
      deleteRemote(from.key, from.path, from.rev)
    }
  }

  private suspend fun upload(key: String, path: String, base: Long) {
    val file = readLocal(path) ?: return again()
    push(key, path, file.data, file.hash, base)
  }

  private suspend fun deleteRemote(key: String, path: String, base: Long) {
    val record = api.delete(path, base)
    approved -= key
    state.remote[key] = record
    agree(key, record.path, null, record.rev)
  }

  private suspend fun download(key: String, path: String, record: RemoteRecord, expect: String?) {
    val data = blob(record)
    // A new file goes where this device spells the folder.
    val target = if (expect == null) localPath(path) else path
    if (!writeLocal(target, data, expect)) return
    // Agreed under the name it has here; a respelled one follows next round.
    val isKnown = key in state.base
    agree(key, target, record.content, record.rev)
    if (isKnown && SyncPath.respelled(target, record.path)) retry = true
  }

  /**
   * What both versions of a file grew from: the content last agreed on, or a
   * later upload of this device whose answer got lost, when the server's
   * version came after it.
   */
  private suspend fun ancestor(key: String, path: String, baseHash: String?): String? {
    val sent = state.sent[key]
    if (sent.isNullOrEmpty()) return baseHash
    return try {
      api.versions(path, state.base[key]?.rev ?: 0).lastOrNull { it.hash in sent }?.hash ?: baseHash
    } catch (error: SyncError) {
      // A server from before it kept versions.
      if (error is SyncError.NotFound || error is SyncError.Protocol) baseHash else throw error
    }
  }

  private fun merged(path: String, base: String, ours: String, theirs: String) =
    if (VaultPath.isNote(path)) mergeNoteText(base, ours, theirs) else mergeText(base, ours, theirs)

  /**
   * Both sides edited a text file: merge, or keep both when they are two
   * different notes that happen to share a name.
   */
  private suspend fun merge(action: SyncAction.Merge) {
    val key = action.key
    val path = action.path
    val record = action.record
    val mine = readLocal(path, action.localHash) ?: return again()
    val ours = mine.text
    val theirs = decodeUTF8(blob(record))
    if (ours == null || theirs == null) return keepBoth(key, path, record, action.localHash, isDistinct = false)
    if (action.baseHash == null && VaultPath.isNote(path)) {
      val a = NoteFile.id(ours)
      val b = NoteFile.id(theirs)
      if (a != null && b != null && a != b) return keepBoth(key, path, record, action.localHash, isDistinct = true)
    }
    val common = ancestor(key, path, action.baseHash)
    val base = baseText(common)
    val result = merged(path, base, ours, theirs)
    if (result.clean) {
      applyMerged(key, path, result.text, ours, mine.hash, theirs, record)
    } else {
      state.sent -= key
      state.conflicts[key] = SyncConflict(key, path, Stamp.text(now()), SyncConflict.Base(common, base), theirs(record, theirs))
      isDirty = true
    }
  }

  private fun theirs(record: RemoteRecord, text: String) =
    SyncConflict.Theirs(record.content ?: "", record.rev, text, record.device, record.deviceName, record.updated)

  /** Write a clean merge here and on the server, as needed. */
  private suspend fun applyMerged(
    key: String, path: String, merged: String, ours: String, oursHash: String, theirs: String, record: RemoteRecord,
  ): Boolean {
    val data = merged.toByteArray()
    if (merged != ours && !writeLocal(path, data, oursHash)) return false
    if (merged == theirs) agree(key, path, record.content, record.rev) else push(key, path, data, sha256Hex(data), record.rev)
    return true
  }

  /** Both kept: this device's file moves aside, the other one takes its place. */
  private suspend fun keepBoth(key: String, path: String, record: RemoteRecord, localHash: String, isDistinct: Boolean) {
    val taken = local.keys + state.remote.filterValues { it.content != null }.keys
    val target = if (isDistinct) SyncPath.freeName(path, taken) else SyncPath.conflictName(path, device.name, now(), taken)
    if (isRefused(files.move(path, target, localHash))) return
    changed += target
    // Nothing is at the path now; the moved file is pushed next round.
    local.remove(key)
    local[VaultPath.key(target)] = LocalFile(target, localHash)
    retry = true
    if (writeLocal(path, blob(record), null)) agree(key, path, record.content, record.rev)
  }

  /**
   * Renamed here (key → to), edited on the other device: the edit follows the
   * note to its new name, and the old name is deleted on the server.
   */
  private suspend fun renameLocal(action: SyncAction.RenameLocal) {
    val record = action.record
    val mine = readLocal(action.path, action.localHash) ?: return again()
    val ours = mine.text
    val theirs = decodeUTF8(blob(record))
    if (ours != null && theirs != null) {
      val result = mergeNoteText(baseText(action.baseHash), ours, theirs)
      if (result.clean) {
        val data = result.text.toByteArray()
        if (result.text != ours && !writeLocal(action.path, data, mine.hash)) return
        return push(action.to, action.path, data, sha256Hex(data), action.toRev, Origin(action.key, record.path, record.rev))
      }
    }
    // Can't be merged: both versions stay, the other one at the old name.
    download(action.key, record.path, record, null)
    upload(action.to, action.path, action.toRev)
  }

  /**
   * Renamed on the other device (key → to), edited here: this device's edit
   * moves to the new name, the old file goes.
   */
  private suspend fun renameRemote(action: SyncAction.RenameRemote) {
    val record = action.record
    val mine = readLocal(action.path, action.localHash) ?: return again()
    val ours = mine.text
    val theirs = decodeUTF8(blob(record))
    if (ours != null && theirs != null) {
      val result = mergeNoteText(baseText(action.baseHash), ours, theirs)
      if (result.clean) {
        val target = localPath(record.path)
        if (!move(action.path, target, mine.hash)) return
        agree(action.key, action.path, null, action.fromRev)
        // Agreed so far: what the edit was made on, now at its new name. Should
        // the rest fail, the next round merges the two again.
        agree(action.to, target, action.baseHash, action.fromRev)
        applyMerged(action.to, target, result.text, ours, mine.hash, theirs, record)
        return
      }
    }
    // Both stay: this device's edit at the old name, theirs at the new one.
    upload(action.key, action.path, action.fromRev)
    download(action.to, record.path, record, null)
  }

  /**
   * Renamed on both devices, to different names: it's one note, so it takes the
   * name the server has, with the edits of both.
   */
  private suspend fun renameBoth(action: SyncAction.RenameBoth) {
    val record = action.record
    val mine = readLocal(action.path, action.localHash) ?: return again()
    val ours = mine.text
    val theirs = decodeUTF8(blob(record))
    if (ours != null && theirs != null) {
      var merged = ours.takeIf { it == theirs }
      var common: String? = null
      if (merged == null) {
        // The version both grew from: the one with their id.
        val id = NoteFile.id(ours)
        for (hash in action.bases) {
          val base = baseText(hash)
          if (NoteFile.id(base) != id) continue
          mergeNoteText(base, ours, theirs).let { if (it.clean) merged = it.text }
          common = hash
          break
        }
      }
      merged?.let { text ->
        val target = localPath(record.path)
        if (!move(action.path, target, mine.hash)) return
        // As in renameRemote.
        common?.let { agree(action.to, target, it, 0) }
        applyMerged(action.to, target, text, ours, mine.hash, theirs, record)
        return
      }
    }
    // Can't be merged: both stay.
    download(action.to, record.path, record, null)
    upload(action.key, action.path, state.remote[action.key]?.rev ?: 0)
  }

  // Conflicts

  /** The other device changed a conflicted file again: try the merge anew. */
  private suspend fun updateConflict(key: String, record: RemoteRecord?) {
    var conflict = state.conflicts[key] ?: return
    // The other version came from another app on this device, never from the
    // server (or the server lost it): it's kept as a copy before the conflict
    // goes or the server's version takes its place.
    if ((conflict.theirs.local || record == null) && conflict.theirs.hash != record?.content && !conflict.copied) {
      keepCopy(conflict.path, conflict.theirs.text)
      conflict = conflict.copy(copied = true)
      state.conflicts[key] = conflict
      isDirty = true
    }
    if (record?.content == null) {
      // Deleted there: this device's version wins (an edit beats a delete).
      state.conflicts -= key
      retry = true
      return
    }
    val theirs = decodeUTF8(blob(record))
    val mine = readLocal(conflict.path)
    val ours = mine?.text
    if (theirs != null && ours != null) {
      val result = merged(conflict.path, conflict.base.text, ours, theirs)
      if (result.clean) {
        if (applyMerged(key, conflict.path, result.text, ours, mine.hash, theirs, record)) state.conflicts -= key
        return
      }
    }
    state.conflicts[key] = conflict.copy(copied = false, theirs = theirs(record, theirs ?: ""))
  }

  /**
   * `text` saved beside `path` as "Name (conflict).ext" (numbered when taken).
   * A note copy gets an id of its own, so the two don't collide.
   */
  private suspend fun keepCopy(path: String, text: String) {
    val taken = files.list().mapTo(HashSet()) { VaultPath.key(it.path) }
    val (stem, ext) = VaultPath.splitExtension(VaultPath.name(path))
    val target = SyncPath.firstFree(taken) { n -> VaultPath.join(VaultPath.parent(path), "$stem (conflict${if (n > 1) " $n" else ""})$ext") }
    val note = if (VaultPath.isNote(path)) NoteFile.parse(text) else null
    val copy = if (note?.hasHeader == true) note.copy(meta = note.meta.copy(id = NoteFile.newID())).encoded() else text
    if (files.create(target, copy.toByteArray()) !is WriteOutcome.Done) throw VaultError.Taken(VaultPath.name(target))
    changed += target
  }

  /**
   * Two versions met outside a sync (unsaved edits here, the file changed on
   * disk): the file keeps this device's, the other waits in a conflict.
   */
  suspend fun registerConflict(path: String, base: String, theirs: String): Unit = withContext(alone) {
    load()
    val key = VaultPath.key(path)
    val remote = state.remote[key]
    val hash = sha256Hex(theirs.toByteArray())
    val previous = state.conflicts[key]
    if (previous != null && previous.theirs.local && previous.theirs.hash != hash) keepCopy(path, previous.theirs.text)
    val other = if (remote != null && remote.content == hash) theirs(remote, theirs)
    else SyncConflict.Theirs(hash, remote?.rev ?: 0, theirs, updated = now().toDouble(), local = true)
    state.conflicts[key] = SyncConflict(key, path, Stamp.text(now()), previous?.base ?: SyncConflict.Base(null, base), other)
    saveState()
  }

  /**
   * Settle a conflict. The chosen text is written here and pushed over the
   * other device's version by the next sync.
   */
  /** With the hash of the other version that was `seen`, a newer one is refused. */
  suspend fun resolve(key: String, choice: Choice, seen: String? = null): Unit = withContext(alone) {
    turn.withLock {
      load()
      val conflict = state.conflicts[key] ?: return@withLock
      if (seen != null && seen != conflict.theirs.hash) throw ResolveError("The note changed meanwhile. Try again.")
      val path = conflict.path
      val theirs = conflict.theirs
      val chosen = when (choice) {
        Choice.Ours -> null
        Choice.Theirs -> theirs.text
        is Choice.Text -> choice.text
        Choice.Both -> {
          keepCopy(path, theirs.text)
          null
        }
      }
      if (chosen != null) {
        when (files.write(path, chosen.toByteArray(), readLocal(path)?.hash)) {
          is WriteOutcome.Done -> changed += path
          WriteOutcome.Busy -> throw ResolveError("The note has unsaved edits. Try again in a moment.")
          WriteOutcome.Refused -> throw ResolveError("The note changed meanwhile. Try again.")
        }
      }
      // Agreed with the other device's version (or, when that never was on the
      // server, with the server's): whatever the file holds now is a change
      // over it.
      val remote = state.remote[key]
      if (!theirs.local) state.base[key] = BaseEntry(path, theirs.hash, theirs.rev)
      else if (remote != null) state.base[key] = BaseEntry(path, remote.content, remote.rev)
      else state.base -= key
      state.conflicts -= key
      state.sent -= key
      saveState()
    }
  }

  private companion object {
    const val MAX_ROUNDS = 5
    const val PARALLEL = 4
    const val HELD_DELETES = 5
    /**
     * A file changed this recently is hashed again next time: another change
     * could still leave it with the same time and size.
     */
    const val RACY_MILLIS = 2000.0
    const val PROGRESS_FROM = 20
    const val MAX_SENT = 8
    const val MAX_EPOCHS = 20
  }
}
