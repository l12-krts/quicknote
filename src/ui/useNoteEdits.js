// What a workspace does for its open notes, on a computer and on a phone:
// hands what is typed to the store, and picks up changes made elsewhere.
import { useCallback, useEffect, useRef } from 'react';
import { backend } from '../lib/backend.js';

const DOC_SYNC_MS = 120;

// `onDocChange(id, view)` goes to the editors; `flushPending()` hands over
// the last of it at once, before anything else is done to the notes.
export function useNoteEdits(store) {
  const pending = useRef(null); // { id, view, timer }
  const flushPending = useCallback(() => {
    const item = pending.current;
    if (!item) return;
    clearTimeout(item.timer);
    pending.current = null;
    item.view.qnPendingChange = false;
    store.updateContent(item.id, item.view.state.doc.toString());
  }, [store]);

  const onDocChange = useCallback((id, view) => {
    if (!id) return;
    if (pending.current && (pending.current.id !== id || pending.current.view !== view)) flushPending();
    view.qnPendingChange = true;
    const item = pending.current || { id, view };
    clearTimeout(item.timer);
    item.timer = setTimeout(flushPending, DOC_SYNC_MS);
    pending.current = item;
  }, [flushPending]);

  return { flushPending, onDocChange };
}

export function useOutsideChanges(store, flushPending) {
  // Changes made outside Quicknote, picked up when the window comes back.
  useEffect(() => {
    const onFocus = () => {
      flushPending();
      store.refresh().catch(() => {});
    };
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
  }, [store]);

  // Changes an agent made through the MCP server (Settings → Agents), or, in
  // the web app, any other device: shown at once. A burst of them is one
  // refresh at a time, plus one after.
  useEffect(() => {
    let alive = true;
    let unlisten = null;
    let running = false;
    let again = false;
    const refresh = async () => {
      if (running) {
        again = true;
        return;
      }
      running = true;
      flushPending();
      await store.refresh().catch(() => {});
      running = false;
      if (again && alive) {
        again = false;
        refresh();
      }
    };
    backend.onVaultChanged?.((change) => {
      if (change?.vault === store.vault.id) refresh();
    })?.then?.((fn) => {
      if (alive) unlisten = fn;
      else fn?.();
    });
    return () => {
      alive = false;
      unlisten?.();
    };
  }, [store]);
}
