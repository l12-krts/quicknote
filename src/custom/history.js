// Undo and redo for Customize mode: whole snapshots (the documents never
// change in place, so one costs next to nothing). Pure, so Node can test it.

const LIMIT = 200;
const MERGE_MS = 900; // typing, dragging a slider: one step

export function createHistory(now = Date.now) {
  let past = [];
  let future = [];
  let last = null; // { key, at }
  return {
    get canUndo() {
      return past.length > 0;
    },
    get canRedo() {
      return future.length > 0;
    },
    // Before a change: what it was. Changes with the same `key`, one right
    // after the other, are one step.
    push(snapshot, key = null) {
      const at = now();
      const merge = key !== null && last?.key === key && at - last.at < MERGE_MS;
      last = { key, at };
      future = [];
      if (!merge) past = [...past.slice(-LIMIT + 1), snapshot];
    },
    undo(current) {
      if (!past.length) return null;
      const snapshot = past[past.length - 1];
      past = past.slice(0, -1);
      future = [...future, current];
      last = null;
      return snapshot;
    },
    redo(current) {
      if (!future.length) return null;
      const snapshot = future[future.length - 1];
      future = future.slice(0, -1);
      past = [...past, current];
      last = null;
      return snapshot;
    }
  };
}
