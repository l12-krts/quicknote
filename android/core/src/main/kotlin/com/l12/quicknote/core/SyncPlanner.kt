package com.l12.quicknote.core

// Deciding what a sync does, file by file. Pure: it only compares three views
// of the vault, all keyed by VaultPath.key:
//
//   base    what this device and the server last agreed on
//   remote  the server's records
//   local   the files on this device now
//
// A side "changed" when its content differs from the base. Then:
//
//   local only    push (upload, or delete on the server)
//   remote only   apply here (write, or move to the vault's trash)
//   both, equal   nothing to move, just agree
//   both, differ  delete vs edit: the edit wins. Edit vs edit: notes and text
//                 files are merged, other files are both kept.
//
// A rename is a file gone from one path and the same one new at another: the
// same content, or the same note id (`ids`). It's one step on the other side,
// so an edit made meanwhile follows the note to its new name.

internal sealed interface SyncAction {
  val key: String
  val path: String

  data class Upload(override val key: String, override val path: String, val base: Long, val hash: String) : SyncAction
  data class DeleteRemote(override val key: String, override val path: String, val base: Long) : SyncAction
  data class Download(override val key: String, override val path: String, val record: RemoteRecord, val expect: String?) : SyncAction
  data class DeleteLocal(override val key: String, override val path: String, val expect: String, val rev: Long) : SyncAction
  data class Adopt(override val key: String, override val path: String, val record: RemoteRecord) : SyncAction
  data class Merge(override val key: String, override val path: String, val record: RemoteRecord, val baseHash: String?, val localHash: String) :
    SyncAction
  data class KeepBoth(override val key: String, override val path: String, val record: RemoteRecord, val localHash: String) : SyncAction
  /** Renamed here. */
  data class MoveRemote(
    override val key: String, val to: String, override val path: String, val from: String, val fromRev: Long, val base: Long, val hash: String,
  ) : SyncAction
  /** Renamed there. */
  data class MoveLocal(
    override val key: String, val to: String, override val path: String, val record: RemoteRecord, val expect: String, val fromRev: Long,
  ) : SyncAction
  /** Renamed here, edited there. */
  data class RenameLocal(
    override val key: String, val to: String, override val path: String, val record: RemoteRecord, val baseHash: String?, val localHash: String,
    val toRev: Long,
  ) : SyncAction
  /** Renamed there, edited here. */
  data class RenameRemote(
    override val key: String, val to: String, override val path: String, val record: RemoteRecord, val baseHash: String?, val localHash: String,
    val fromRev: Long,
  ) : SyncAction
  /** Renamed on both sides, differently. */
  data class RenameBoth(
    override val key: String, val to: String, override val path: String, val record: RemoteRecord, val localHash: String, val bases: List<String>,
  ) : SyncAction
  /** The letter case of its name changed there. */
  data class RespellLocal(override val key: String, override val path: String, val record: RemoteRecord, val expect: String) : SyncAction
  data class ConflictUpdate(override val key: String, override val path: String, val record: RemoteRecord?) : SyncAction
  data class ConflictSettled(override val key: String, override val path: String, val record: RemoteRecord) : SyncAction

  val isDelete: Boolean get() = this is DeleteLocal || this is DeleteRemote
}

internal class PlanInput(
  val base: Map<String, BaseEntry> = emptyMap(),
  val remote: Map<String, RemoteRecord> = emptyMap(),
  val local: Map<String, LocalFile> = emptyMap(),
  val conflicts: Map<String, SyncConflict> = emptyMap(),
  val skip: Set<String> = emptySet(),
  var ids: IDs? = null,
) {
  /** Note ids by key, on each side. */
  class IDs(val local: Map<String, String>, val remote: Map<String, String>)

  class View(val base: BaseEntry?, val remote: RemoteRecord?, val local: LocalFile?, key: String) {
    val b = base?.hash
    val r = remote?.content
    val l = local?.hash
    val remoteRev = remote?.rev ?: 0
    val localChanged = l != b
    val remoteChanged = r != b
    val path = local?.path ?: remote?.path ?: base?.path ?: key
  }

  fun view(key: String) = View(base[key], remote[key], local[key], key)

  /** Every key, in a stable order. */
  fun keys(withConflicts: Boolean): List<String> = (base.keys + remote.keys + local.keys + if (withConflicts) conflicts.keys else emptySet()).sorted()

  /** The files gone from one path and new at another, by side. */
  class Movements {
    /** Agreed, deleted here, untouched there; and the reverse; and on both. */
    val goneHere = mutableListOf<String>()
    val goneThere = mutableListOf<String>()
    val goneBoth = mutableListOf<String>()
    /** Deleted here, edited there; and the reverse. */
    val crossedHere = mutableListOf<String>()
    val crossedThere = mutableListOf<String>()
    /** New on one side only. */
    val freshHere = mutableListOf<String>()
    val freshThere = mutableListOf<String>()
  }

  fun movements(keys: List<String>): Movements {
    val out = Movements()
    for (key in keys) {
      if (key in skip || key in conflicts) continue
      val v = view(key)
      if (v.b == null) {
        if (v.l != null && v.r == null) out.freshHere += key
        if (v.r != null && v.l == null) out.freshThere += key
      } else if (v.l == null) {
        (if (v.r == null) out.goneBoth else if (v.remoteChanged) out.crossedHere else out.goneHere) += key
      } else if (v.r == null) {
        (if (v.localChanged) out.crossedThere else out.goneThere) += key
      }
    }
    return out
  }

  class Moves(val here: List<Pair<String, String>>, val there: List<Pair<String, String>>)

  /** The renames that show by content alone. */
  fun plainMoves(moved: Movements): Moves {
    fun pairs(gone: List<String>, fresh: List<String>, hash: (String) -> String?): List<Pair<String, String>> {
      val byHash = HashMap<String, ArrayDeque<String>>()
      for (key in fresh) hash(key)?.let { byHash.getOrPut(it) { ArrayDeque() } += key }
      return gone.mapNotNull { key -> byHash[base[key]?.hash]?.removeFirstOrNull()?.let { key to it } }
    }
    return Moves(pairs(moved.goneHere, moved.freshHere) { local[it]?.hash }, pairs(moved.goneThere, moved.freshThere) { remote[it]?.hash })
  }

  class Needed(val local: Set<String>, val remote: Set<String>)

  /**
   * Which files' note ids the planner needs to pair the other renames: null
   * when there can't be any.
   */
  fun idsNeeded(): Needed? {
    val moved = movements(keys(withConflicts = false))
    val plain = plainMoves(moved)
    val settled = (plain.here + plain.there).flatMapTo(HashSet()) { it.toList() }
    fun notes(list: List<String>) = list.filter { it !in settled && VaultPath.isNote(view(it).path) }
    val freshHere = notes(moved.freshHere)
    val freshThere = notes(moved.freshThere)
    val local = HashSet<String>()
    val remote = HashSet<String>()
    val crossedHere = notes(moved.crossedHere) + notes(moved.goneHere)
    val crossedThere = notes(moved.crossedThere)
    if (freshHere.isNotEmpty() && crossedHere.isNotEmpty()) {
      remote += crossedHere
      local += freshHere
    }
    if (freshThere.isNotEmpty() && crossedThere.isNotEmpty()) {
      local += crossedThere
      remote += freshThere
    }
    if (notes(moved.goneBoth).isNotEmpty() && freshHere.isNotEmpty() && freshThere.isNotEmpty()) {
      local += freshHere
      remote += freshThere
    }
    return if (local.isEmpty()) null else Needed(local, remote)
  }
}

/** The actions for one pass, in a stable order. */
internal fun planSync(input: PlanInput): List<SyncAction> {
  val keys = input.keys(withConflicts = true)
  val actions = mutableListOf<SyncAction>()
  val paired = HashSet<String>()

  // Renames first: they speak for two paths at once.
  val moved = input.movements(keys)
  fun rev(key: String) = input.remote[key]?.rev ?: 0
  fun pair(key: String, to: String, action: SyncAction) {
    paired += key
    paired += to
    actions += action
  }
  fun moveRemote(key: String, to: String) {
    val file = input.local[to] ?: return
    val record = input.remote[key] ?: return
    pair(key, to, SyncAction.MoveRemote(key, to, file.path, record.path, record.rev, rev(to), file.hash))
  }
  val plain = input.plainMoves(moved)
  for ((key, to) in plain.here) moveRemote(key, to)
  for ((key, to) in plain.there) {
    val file = input.local[key] ?: continue
    val record = input.remote[to] ?: continue
    val agreed = input.base[key]?.hash ?: continue
    pair(key, to, SyncAction.MoveLocal(key, to, file.path, record, agreed, rev(key)))
  }
  input.ids?.let { ids ->
    fun match(id: String?, list: List<String>, side: Map<String, String>) = if (id == null) null else list.firstOrNull { it !in paired && side[it] == id }
    for (key in moved.crossedHere) {
      val to = match(ids.remote[key], moved.freshHere, ids.local) ?: continue
      val file = input.local[to] ?: continue
      val record = input.remote[key] ?: continue
      pair(key, to, SyncAction.RenameLocal(key, to, file.path, record, input.base[key]?.hash, file.hash, rev(to)))
    }
    for (key in moved.crossedThere) {
      val to = match(ids.local[key], moved.freshThere, ids.remote) ?: continue
      val file = input.local[key] ?: continue
      val record = input.remote[to] ?: continue
      pair(key, to, SyncAction.RenameRemote(key, to, file.path, record, input.base[key]?.hash, file.hash, rev(key)))
    }
    for (key in moved.goneHere) {
      if (key !in paired) match(ids.remote[key], moved.freshHere, ids.local)?.let { moveRemote(key, it) }
    }
    if (moved.goneBoth.isNotEmpty()) {
      for (from in moved.freshHere) {
        if (from in paired) continue
        val to = match(ids.local[from], moved.freshThere, ids.remote) ?: continue
        val file = input.local[from] ?: continue
        val record = input.remote[to] ?: continue
        pair(from, to, SyncAction.RenameBoth(from, to, file.path, record, file.hash, moved.goneBoth.mapNotNull { input.base[it]?.hash }))
      }
    }
  }

  for (key in keys) {
    if (key in paired || key in input.skip) continue
    val v = input.view(key)
    val base = v.base
    val record = v.remote
    val file = v.local
    val conflict = input.conflicts[key]
    if (conflict != null) {
      if (v.remoteRev != conflict.theirs.rev) actions += SyncAction.ConflictUpdate(key, v.path, record)
      else if (v.l != null && v.l == v.r && record != null) actions += SyncAction.ConflictSettled(key, v.path, record)
      continue
    }
    if (!v.localChanged && !v.remoteChanged) {
      // Same content, but a side may have changed the name's letter case.
      // Else the server may have a newer rev for it: remember it.
      if (record == null) continue
      if (base != null && file != null) {
        val theirs = SyncPath.respelled(base.path, record.path)
        if (theirs && SyncPath.respelled(file.path, record.path)) {
          actions += SyncAction.RespellLocal(key, file.path, record, file.hash)
          continue
        }
        if (!theirs && SyncPath.respelled(base.path, file.path)) {
          actions += SyncAction.Upload(key, file.path, record.rev, file.hash)
          continue
        }
        if (theirs) {
          actions += SyncAction.Adopt(key, v.path, record)
          continue
        }
      }
      if (record.rev != (base?.rev ?: 0L)) actions += SyncAction.Adopt(key, v.path, record)
    } else if (!v.remoteChanged) {
      actions += if (file != null) SyncAction.Upload(key, file.path, v.remoteRev, file.hash) else SyncAction.DeleteRemote(key, v.path, v.remoteRev)
    } else if (!v.localChanged) {
      if (record == null) {
        // Known to the base only: the server forgot it. Send it again.
        if (file != null) actions += SyncAction.Upload(key, file.path, 0, file.hash)
      } else if (record.content != null) {
        actions += SyncAction.Download(key, file?.path ?: record.path, record, v.l)
      } else if (file != null) {
        actions += SyncAction.DeleteLocal(key, file.path, file.hash, record.rev)
      }
    } else if (v.l == v.r) {
      if (record != null) actions += SyncAction.Adopt(key, v.path, record)
    } else if (file == null) {
      if (record != null) actions += SyncAction.Download(key, record.path, record, null)
    } else if (record?.content == null) {
      actions += SyncAction.Upload(key, file.path, v.remoteRev, file.hash)
    } else {
      actions += if (SyncPath.isMergeable(file.path)) SyncAction.Merge(key, file.path, record, v.b, file.hash) else SyncAction.KeepBoth(key, file.path, record, file.hash)
    }
  }
  return actions
}
