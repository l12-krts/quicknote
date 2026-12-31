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
//                 files are merged, down to words (a conflict if that can’t be
//                 done cleanly), other files are both kept.
//
// A rename is a file gone from one path and the same one new at another: the
// same content, or (a note keeps its id when it's renamed) the same note id
// (`ids`). It's done as one step on the other side, so a note is never at
// two paths there, and an edit made meanwhile follows the note to its new
// name instead of bringing back the old one.
import { isMergeable, isNote, respelled } from './paths.js';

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

// The files gone from one path and new at another, by side.
//   gone.here    agreed, deleted here, untouched there
//   gone.there   agreed, deleted there, untouched here
//   gone.both    agreed, deleted on both sides
//   crossed.here deleted here, edited there; crossed.there the reverse
//   fresh.here   new here only; fresh.there new there only
function movements(input, keys) {
  const gone = { here: [], there: [], both: [] };
  const crossed = { here: [], there: [] };
  const fresh = { here: [], there: [] };
  for (const key of keys) {
    if (skipped(input, key)) continue;
    const v = view(input, key);
    if (v.b === null) {
      if (v.l !== null && v.r === null) fresh.here.push(key);
      if (v.r !== null && v.l === null) fresh.there.push(key);
    } else if (v.l === null) {
      if (v.r === null) gone.both.push(key);
      else (v.remoteChanged ? crossed : gone).here.push(key);
    } else if (v.r === null) (v.localChanged ? crossed : gone).there.push(key);
  }
  return { gone, crossed, fresh };
}

// Pairs of [gone, fresh] keys holding the same content.
function sameContent(goneKeys, hashOfGone, freshKeys, hashOfFresh) {
  const byHash = new Map();
  for (const key of freshKeys) {
    const hash = hashOfFresh(key);
    if (!byHash.has(hash)) byHash.set(hash, []);
    byHash.get(hash).push(key);
  }
  const pairs = [];
  for (const key of goneKeys) {
    const to = byHash.get(hashOfGone(key))?.shift();
    if (to) pairs.push([key, to]);
  }
  return pairs;
}

// The renames that show by content alone.
function plainMoves(input, { gone, fresh }) {
  const agreed = (key) => input.base[key].hash;
  return {
    here: sameContent(gone.here, agreed, fresh.here, (key) => input.local[key].hash),
    there: sameContent(gone.there, agreed, fresh.there, (key) => input.remote[key].hash)
  };
}

// Which note ids the planner needs to pair the other renames: null when
// nothing could be one, else { local: [keys], remote: [keys] } whose files'
// ids go in `ids.local` / `ids.remote`.
export function idsNeeded(input) {
  const keys = keysOf(input.base, input.remote, input.local);
  const { gone, crossed, fresh } = movements(input, keys);
  const plain = plainMoves(input, { gone, fresh });
  const settled = new Set([...plain.here, ...plain.there].flat());
  const notes = (list) => list.filter((key) => !settled.has(key) && isNote(view(input, key).path));
  const local = new Set();
  const remote = new Set();
  const freshHere = notes(fresh.here);
  const freshThere = notes(fresh.there);
  const need = (from, side, to, list) => {
    if (!from.length || !list.length) return;
    from.forEach((key) => side.add(key));
    list.forEach((key) => to.add(key));
  };
  need(notes(crossed.here), remote, local, freshHere);
  need(notes(crossed.there), local, remote, freshThere);
  need(notes(gone.here), remote, local, freshHere);
  if (notes(gone.both).length) need(freshHere, local, remote, freshThere);
  if (!local.size) return null;
  return { local: [...local], remote: [...remote] };
}

// The actions for one pass, in a stable order. Each is
//   { type, key, path, … } with type one of:
//   upload, delete-remote, download, delete-local, adopt, merge, keep-both,
//   move-remote (renamed here), move-local (renamed there),
//   rename-local (renamed here, edited there), rename-remote (renamed
//   there, edited here), rename-both (renamed on both, differently),
//   respell-local (letter case changed there),
//   conflict-update, conflict-settled.
export function planSync(input) {
  const keys = keysOf(input.base, input.remote, input.local, input.conflicts);
  const actions = [];
  const paired = new Set();

  // Renames first: they speak for two paths at once.
  const moved = movements(input, keys);
  const { gone, crossed, fresh } = moved;
  const toRev = (to) => input.remote[to]?.rev ?? 0;
  const moveRemote = (key, to) => {
    paired.add(key).add(to);
    actions.push({ type: 'move-remote', key, to, path: input.local[to].path, from: input.remote[key].path, fromRev: input.remote[key].rev, base: toRev(to), hash: input.local[to].hash });
  };
  const plain = plainMoves(input, moved);
  for (const [key, to] of plain.here) moveRemote(key, to);
  for (const [key, to] of plain.there) {
    paired.add(key).add(to);
    actions.push({ type: 'move-local', key, to, path: input.local[key].path, record: input.remote[to], expect: input.base[key].hash, fromRev: input.remote[key].rev });
  }
  if (input.ids) {
    const ids = { local: input.ids.local || {}, remote: input.ids.remote || {} };
    const match = (id, list, side) => id && list.find((other) => !paired.has(other) && ids[side][other] === id);
    for (const key of crossed.here) {
      const to = match(ids.remote[key], fresh.here, 'local');
      if (!to) continue;
      paired.add(key).add(to);
      actions.push({ type: 'rename-local', key, to, path: input.local[to].path, record: input.remote[key], baseHash: input.base[key].hash, localHash: hashOf(input.local[to]), toRev: toRev(to) });
    }
    for (const key of crossed.there) {
      const to = match(ids.local[key], fresh.there, 'remote');
      if (!to) continue;
      paired.add(key).add(to);
      actions.push({ type: 'rename-remote', key, to, path: input.local[key].path, record: input.remote[to], baseHash: input.base[key].hash, localHash: hashOf(input.local[key]), fromRev: input.remote[key].rev });
    }
    for (const key of gone.here) {
      const to = !paired.has(key) && match(ids.remote[key], fresh.here, 'local');
      if (to) moveRemote(key, to);
    }
    if (gone.both.length) {
      for (const from of fresh.here) {
        const to = !paired.has(from) && match(ids.local[from], fresh.there, 'remote');
        if (!to) continue;
        paired.add(from).add(to);
        actions.push({ type: 'rename-both', key: from, to, path: input.local[from].path, record: input.remote[to], localHash: hashOf(input.local[from]), bases: gone.both.map((key) => input.base[key].hash) });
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
      // Same content, but a side may have changed the name's letter case.
      // Else the server may have a newer rev for it (a re-upload): remember it.
      const live = v.base && v.remote && v.l !== null;
      const theirs = live && respelled(v.base.path, v.remote.path);
      if (theirs && respelled(v.local.path, v.remote.path)) actions.push({ type: 'respell-local', key, path: v.local.path, record: v.remote, expect: v.l });
      else if (live && !theirs && respelled(v.base.path, v.local.path)) actions.push({ type: 'upload', key, path: v.local.path, base: v.remoteRev, hash: v.l });
      else if (theirs || (v.remote && v.remoteRev !== (v.base?.rev ?? 0))) actions.push({ type: 'adopt', key, path: v.path, record: v.remote });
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
