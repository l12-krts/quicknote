// Deciding what a sync does, file by file. Pure: it only compares three
// views of the vault, all keyed by syncKey(path):
//
//   base    what this device and the server last agreed on: { path, hash, rev }
//           (hash null: agreed it's deleted)
//   remote  the server's records: { path, hash, rev, deleted, … }
//   local   the files on disk now: { path, hash }
//
// A side "changed" when its content differs from the base. Then:
//
//   local only    push (upload, or delete on the server)
//   remote only   apply here (write, or move to the vault's trash)
//   both, equal   nothing to move, just agree
//   both, differ  delete vs edit: the edit wins. Edit vs edit: notes and text
//                 files are merged line by line (a conflict if that can't be
//                 done cleanly), other files are both kept.
//
// A note keeps its id when it's renamed, so a rename on one device and an
// edit on the other are paired by id (`ids`) and the edit follows the note
// to its new name instead of bringing back the old one.
import { isMergeable, isNote } from './paths.js';

export const contentOf = (record) => (record && !record.deleted ? record.hash ?? null : null);
const hashOf = (entry) => entry?.hash ?? null;

function keysOf(...maps) {
  const keys = new Set();
  for (const map of maps) for (const key of Object.keys(map || {})) keys.add(key);
  return [...keys].sort();
}

function view(input, key) {
  const base = input.base[key] || null;
  const remote = input.remote[key] || null;
  const local = input.local[key] || null;
  const b = hashOf(base);
  const r = contentOf(remote);
  const l = hashOf(local);
  return {
    base,
    remote,
    local,
    b,
    r,
    l,
    remoteRev: remote?.rev ?? 0,
    localChanged: l !== b,
    remoteChanged: r !== b,
    path: local?.path || remote?.path || base?.path || key
  };
}

const skipped = (input, key) => Boolean(input.skip?.has(key) || input.conflicts?.[key]);

// Which note ids the planner needs to pair renames with edits: null when
// nothing could be a rename, else { local: [keys], remote: [keys] } whose
// files' ids go in `ids.local` / `ids.remote`.
export function idsNeeded(input) {
  const keys = keysOf(input.base, input.remote, input.local);
  const local = new Set();
  const remote = new Set();
  const newLocal = [];
  const newRemote = [];
  let renamedHere = false;
  let renamedThere = false;
  for (const key of keys) {
    if (skipped(input, key)) continue;
    const v = view(input, key);
    if (!isNote(v.path)) continue;
    if (v.localChanged && v.remoteChanged && v.b !== null) {
      if (v.l === null && v.r !== null) {
        remote.add(key);
        renamedHere = true;
      } else if (v.r === null && v.l !== null) {
        local.add(key);
        renamedThere = true;
      }
    }
    if (v.b === null && v.l !== null && v.r === null) newLocal.push(key);
    if (v.b === null && v.r !== null && v.l === null) newRemote.push(key);
  }
  if (!renamedHere && !renamedThere) return null;
  if (renamedHere) newLocal.forEach((key) => local.add(key));
  if (renamedThere) newRemote.forEach((key) => remote.add(key));
  return { local: [...local], remote: [...remote] };
}

// The actions for one pass, in a stable order. Each is
//   { type, key, path, … } with type one of:
//   upload, delete-remote, download, delete-local, adopt, merge, keep-both,
//   rename-local (renamed here, edited there), rename-remote (renamed
//   there, edited here), conflict-update, conflict-settled.
export function planSync(input) {
  const keys = keysOf(input.base, input.remote, input.local, input.conflicts);
  const ids = input.ids || { local: {}, remote: {} };
  const actions = [];
  const paired = new Set();

  // Renames first: they speak for two paths at once.
  if (input.ids) {
    for (const key of keys) {
      if (skipped(input, key) || paired.has(key)) continue;
      const v = view(input, key);
      if (!isNote(v.path) || !v.localChanged || !v.remoteChanged || v.b === null) continue;
      if (v.l === null && v.r !== null) {
        const id = ids.remote[key];
        const to = id && keys.find((other) => {
          if (other === key || paired.has(other) || skipped(input, other)) return false;
          const o = view(input, other);
          return o.b === null && o.l !== null && o.r === null && ids.local[other] === id;
        });
        if (to) {
          paired.add(key).add(to);
          actions.push({ type: 'rename-local', key, to, path: input.local[to].path, record: v.remote, baseHash: v.b, localHash: hashOf(input.local[to]), toRev: input.remote[to]?.rev ?? 0 });
        }
      } else if (v.r === null && v.l !== null) {
        const id = ids.local[key];
        const to = id && keys.find((other) => {
          if (other === key || paired.has(other) || skipped(input, other)) return false;
          const o = view(input, other);
          return o.b === null && o.r !== null && o.l === null && ids.remote[other] === id;
        });
        if (to) {
          paired.add(key).add(to);
          actions.push({ type: 'rename-remote', key, to, path: v.local.path, record: input.remote[to], baseHash: v.b, localHash: v.l, fromRev: v.remoteRev });
        }
      }
    }
  }

  for (const key of keys) {
    if (paired.has(key) || input.skip?.has(key)) continue;
    const v = view(input, key);
    const conflict = input.conflicts?.[key];
    if (conflict) {
      if (v.remoteRev !== conflict.theirs?.rev) actions.push({ type: 'conflict-update', key, path: v.path, record: v.remote });
      else if (v.l !== null && v.l === v.r) actions.push({ type: 'conflict-settled', key, path: v.path, record: v.remote });
      continue;
    }
    if (!v.localChanged && !v.remoteChanged) {
      // Same content; the server may have a newer rev for it (a rename of
      // letter case, a re-upload): remember that rev.
      if (v.remote && v.remoteRev !== (v.base?.rev ?? 0)) actions.push({ type: 'adopt', key, path: v.path, record: v.remote });
      continue;
    }
    if (v.localChanged && !v.remoteChanged) {
      if (v.l === null) actions.push({ type: 'delete-remote', key, path: v.remote?.path || v.base.path, base: v.remoteRev });
      else actions.push({ type: 'upload', key, path: v.local.path, base: v.remoteRev, hash: v.l });
      continue;
    }
    if (!v.localChanged && v.remoteChanged) {
      if (v.r === null) actions.push({ type: 'delete-local', key, path: v.local.path, expect: v.l, record: v.remote });
      else actions.push({ type: 'download', key, path: v.local?.path || v.remote.path, record: v.remote, expect: v.l });
      continue;
    }
    // Both changed.
    if (v.l === v.r) actions.push({ type: 'adopt', key, path: v.path, record: v.remote });
    else if (v.l === null) actions.push({ type: 'download', key, path: v.remote.path, record: v.remote, expect: null });
    else if (v.r === null) actions.push({ type: 'upload', key, path: v.local.path, base: v.remoteRev, hash: v.l });
    else if (isMergeable(v.local.path)) actions.push({ type: 'merge', key, path: v.local.path, record: v.remote, baseHash: v.b, localHash: v.l });
    else actions.push({ type: 'keep-both', key, path: v.local.path, record: v.remote, localHash: v.l });
  }
  return actions;
}
