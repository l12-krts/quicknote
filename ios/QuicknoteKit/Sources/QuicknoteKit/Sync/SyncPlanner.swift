import Foundation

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

enum SyncAction: Equatable, Sendable {
  case upload(key: String, path: String, base: Int, hash: String)
  case deleteRemote(key: String, path: String, base: Int)
  case download(key: String, path: String, record: RemoteRecord, expect: String?)
  case deleteLocal(key: String, path: String, expect: String, rev: Int)
  case adopt(key: String, path: String, record: RemoteRecord)
  case merge(key: String, path: String, record: RemoteRecord, baseHash: String?, localHash: String)
  case keepBoth(key: String, path: String, record: RemoteRecord, localHash: String, distinct: Bool)
  /// Renamed here.
  case moveRemote(key: String, to: String, path: String, from: String, fromRev: Int, base: Int, hash: String)
  /// Renamed there.
  case moveLocal(key: String, to: String, path: String, record: RemoteRecord, expect: String, fromRev: Int)
  /// Renamed here, edited there.
  case renameLocal(key: String, to: String, path: String, record: RemoteRecord, baseHash: String?, localHash: String, toRev: Int)
  /// Renamed there, edited here.
  case renameRemote(key: String, to: String, path: String, record: RemoteRecord, baseHash: String?, localHash: String, fromRev: Int)
  /// Renamed on both sides, differently.
  case renameBoth(key: String, to: String, path: String, record: RemoteRecord, localHash: String, bases: [String])
  /// The letter case of its name changed there.
  case respellLocal(key: String, path: String, record: RemoteRecord, expect: String)
  case conflictUpdate(key: String, path: String, record: RemoteRecord?)
  case conflictSettled(key: String, path: String, record: RemoteRecord)

  var path: String {
    switch self {
    case .upload(_, let path, _, _), .deleteRemote(_, let path, _), .download(_, let path, _, _), .deleteLocal(_, let path, _, _),
      .adopt(_, let path, _), .merge(_, let path, _, _, _), .keepBoth(_, let path, _, _, _), .moveRemote(_, _, let path, _, _, _, _),
      .moveLocal(_, _, let path, _, _, _), .renameLocal(_, _, let path, _, _, _, _), .renameRemote(_, _, let path, _, _, _, _),
      .renameBoth(_, _, let path, _, _, _), .respellLocal(_, let path, _, _), .conflictUpdate(_, let path, _),
      .conflictSettled(_, let path, _):
      path
    }
  }

  var isDelete: Bool {
    switch self {
    case .deleteLocal, .deleteRemote: true
    default: false
    }
  }
}

struct PlanInput {
  struct IDs {
    var local: [String: String] = [:]
    var remote: [String: String] = [:]
  }

  var base: [String: BaseEntry] = [:]
  var remote: [String: RemoteRecord] = [:]
  var local: [String: LocalFile] = [:]
  var conflicts: [String: SyncConflict] = [:]
  var skip: Set<String> = []
  var ids: IDs?

  struct View {
    var base: BaseEntry?
    var remote: RemoteRecord?
    var local: LocalFile?
    var key: String

    var b: String? { base?.hash }
    var r: String? { remote?.content }
    var l: String? { local?.hash }
    var remoteRev: Int { remote?.rev ?? 0 }
    var localChanged: Bool { l != b }
    var remoteChanged: Bool { r != b }
    var path: String { local?.path ?? remote?.path ?? base?.path ?? key }
  }

  func view(_ key: String) -> View {
    View(base: base[key], remote: remote[key], local: local[key], key: key)
  }

  /// Every key, in a stable order.
  func keys(withConflicts: Bool) -> [String] {
    var keys = Set(base.keys).union(remote.keys).union(local.keys)
    if withConflicts { keys.formUnion(conflicts.keys) }
    return keys.sorted { $0.utf8.lexicographicallyPrecedes($1.utf8) }
  }

  /// The files gone from one path and new at another, by side.
  struct Movements {
    /// Agreed, deleted here, untouched there; and the reverse; and on both.
    var goneHere: [String] = []
    var goneThere: [String] = []
    var goneBoth: [String] = []
    /// Deleted here, edited there; and the reverse.
    var crossedHere: [String] = []
    var crossedThere: [String] = []
    /// New on one side only.
    var freshHere: [String] = []
    var freshThere: [String] = []
  }

  func movements(_ keys: [String]) -> Movements {
    var out = Movements()
    for key in keys where !skip.contains(key) && conflicts[key] == nil {
      let v = view(key)
      if v.b == nil {
        if v.l != nil, v.r == nil { out.freshHere.append(key) }
        if v.r != nil, v.l == nil { out.freshThere.append(key) }
      } else if v.l == nil {
        if v.r == nil {
          out.goneBoth.append(key)
        } else if v.remoteChanged {
          out.crossedHere.append(key)
        } else {
          out.goneHere.append(key)
        }
      } else if v.r == nil {
        if v.localChanged { out.crossedThere.append(key) } else { out.goneThere.append(key) }
      }
    }
    return out
  }

  /// The renames that show by content alone.
  func plainMoves(_ moved: Movements) -> (here: [(String, String)], there: [(String, String)]) {
    func pairs(_ gone: [String], _ fresh: [String], _ hash: (String) -> String?) -> [(String, String)] {
      var byHash: [String: [String]] = [:]
      for key in fresh { if let hash = hash(key) { byHash[hash, default: []].append(key) } }
      return gone.compactMap { key in
        guard let agreed = base[key]?.hash, let to = byHash[agreed]?.first else { return nil }
        byHash[agreed]?.removeFirst()
        return (key, to)
      }
    }
    return (pairs(moved.goneHere, moved.freshHere) { local[$0]?.hash }, pairs(moved.goneThere, moved.freshThere) { remote[$0]?.hash })
  }

  /// Which files' note ids the planner needs to pair the other renames: nil
  /// when there can't be any.
  func idsNeeded() -> (local: Set<String>, remote: Set<String>)? {
    let moved = movements(keys(withConflicts: false))
    let plain = plainMoves(moved)
    let settled = Set((plain.here + plain.there).flatMap { [$0.0, $0.1] })
    let notes = { (list: [String]) in list.filter { !settled.contains($0) && VaultPath.isNote(view($0).path) } }
    let freshHere = notes(moved.freshHere)
    let freshThere = notes(moved.freshThere)
    var local = Set<String>()
    var remote = Set<String>()
    let crossedHere = notes(moved.crossedHere)
    let crossedThere = notes(moved.crossedThere)
    let goneHere = notes(moved.goneHere)
    if !freshHere.isEmpty, !(crossedHere.isEmpty && goneHere.isEmpty) {
      remote.formUnion(crossedHere + goneHere)
      local.formUnion(freshHere)
    }
    if !freshThere.isEmpty, !crossedThere.isEmpty {
      local.formUnion(crossedThere)
      remote.formUnion(freshThere)
    }
    if !notes(moved.goneBoth).isEmpty, !freshHere.isEmpty, !freshThere.isEmpty {
      local.formUnion(freshHere)
      remote.formUnion(freshThere)
    }
    return local.isEmpty ? nil : (local, remote)
  }
}

/// The actions for one pass, in a stable order.
func planSync(_ input: PlanInput) -> [SyncAction] {
  let keys = input.keys(withConflicts: true)
  var actions: [SyncAction] = []
  var paired = Set<String>()

  // Renames first: they speak for two paths at once.
  let moved = input.movements(keys)
  let rev = { (key: String) in input.remote[key]?.rev ?? 0 }
  func moveRemote(_ key: String, _ to: String) {
    guard let file = input.local[to], let record = input.remote[key] else { return }
    paired.formUnion([key, to])
    actions.append(.moveRemote(key: key, to: to, path: file.path, from: record.path, fromRev: record.rev, base: rev(to), hash: file.hash))
  }
  let plain = input.plainMoves(moved)
  for (key, to) in plain.here { moveRemote(key, to) }
  for (key, to) in plain.there {
    guard let file = input.local[key], let record = input.remote[to], let agreed = input.base[key]?.hash else { continue }
    paired.formUnion([key, to])
    actions.append(.moveLocal(key: key, to: to, path: file.path, record: record, expect: agreed, fromRev: rev(key)))
  }
  if let ids = input.ids {
    let match = { (id: String?, list: [String], side: [String: String]) -> String? in
      guard let id else { return nil }
      return list.first { !paired.contains($0) && side[$0] == id }
    }
    for key in moved.crossedHere {
      guard let to = match(ids.remote[key], moved.freshHere, ids.local), let file = input.local[to], let record = input.remote[key] else { continue }
      paired.formUnion([key, to])
      actions.append(
        .renameLocal(key: key, to: to, path: file.path, record: record, baseHash: input.base[key]?.hash, localHash: file.hash, toRev: rev(to)))
    }
    for key in moved.crossedThere {
      guard let to = match(ids.local[key], moved.freshThere, ids.remote), let file = input.local[key], let record = input.remote[to] else { continue }
      paired.formUnion([key, to])
      actions.append(
        .renameRemote(key: key, to: to, path: file.path, record: record, baseHash: input.base[key]?.hash, localHash: file.hash, fromRev: rev(key)))
    }
    for key in moved.goneHere where !paired.contains(key) {
      if let to = match(ids.remote[key], moved.freshHere, ids.local) { moveRemote(key, to) }
    }
    if !moved.goneBoth.isEmpty {
      for from in moved.freshHere where !paired.contains(from) {
        guard let to = match(ids.local[from], moved.freshThere, ids.remote), let file = input.local[from], let record = input.remote[to] else { continue }
        paired.formUnion([from, to])
        let bases = moved.goneBoth.compactMap { input.base[$0]?.hash }
        actions.append(.renameBoth(key: from, to: to, path: file.path, record: record, localHash: file.hash, bases: bases))
      }
    }
  }

  for key in keys where !paired.contains(key) && !input.skip.contains(key) {
    let v = input.view(key)
    if let conflict = input.conflicts[key] {
      if v.remoteRev != conflict.theirs.rev {
        actions.append(.conflictUpdate(key: key, path: v.path, record: v.remote))
      } else if v.l != nil, v.l == v.r, let record = v.remote {
        actions.append(.conflictSettled(key: key, path: v.path, record: record))
      }
      continue
    }
    switch (v.localChanged, v.remoteChanged) {
    case (false, false):
      // Same content, but a side may have changed the name's letter case.
      // Else the server may have a newer rev for it: remember it.
      if let base = v.base, let record = v.remote, let file = v.local {
        let theirs = SyncPath.respelled(base.path, record.path)
        if theirs, SyncPath.respelled(file.path, record.path) {
          actions.append(.respellLocal(key: key, path: file.path, record: record, expect: file.hash))
          continue
        }
        if !theirs, SyncPath.respelled(base.path, file.path) {
          actions.append(.upload(key: key, path: file.path, base: record.rev, hash: file.hash))
          continue
        }
        if theirs {
          actions.append(.adopt(key: key, path: v.path, record: record))
          continue
        }
      }
      if let record = v.remote, record.rev != (v.base?.rev ?? 0) { actions.append(.adopt(key: key, path: v.path, record: record)) }
    case (true, false):
      if let file = v.local {
        actions.append(.upload(key: key, path: file.path, base: v.remoteRev, hash: file.hash))
      } else {
        actions.append(.deleteRemote(key: key, path: v.path, base: v.remoteRev))
      }
    case (false, true):
      guard let record = v.remote else {
        // Known to the base only: the server forgot it. Send it again.
        if let file = v.local { actions.append(.upload(key: key, path: file.path, base: 0, hash: file.hash)) }
        continue
      }
      if record.content != nil {
        actions.append(.download(key: key, path: v.local?.path ?? record.path, record: record, expect: v.l))
      } else if let file = v.local {
        actions.append(.deleteLocal(key: key, path: file.path, expect: file.hash, rev: record.rev))
      }
    case (true, true):
      if v.l == v.r {
        if let record = v.remote { actions.append(.adopt(key: key, path: v.path, record: record)) }
      } else if let file = v.local {
        if let record = v.remote, record.content != nil {
          if SyncPath.isMergeable(file.path) {
            actions.append(.merge(key: key, path: file.path, record: record, baseHash: v.b, localHash: file.hash))
          } else {
            actions.append(.keepBoth(key: key, path: file.path, record: record, localHash: file.hash, distinct: false))
          }
        } else {
          actions.append(.upload(key: key, path: file.path, base: v.remoteRev, hash: file.hash))
        }
      } else if let record = v.remote {
        actions.append(.download(key: key, path: record.path, record: record, expect: nil))
      }
    }
  }
  return actions
}
