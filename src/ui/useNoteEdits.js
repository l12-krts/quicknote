// What a workspace does for its open notes, on a computer and on a phone:
// hands what is typed to the store, and picks up changes made elsewhere.
import { useCallback, useEffect, useRef } from 'react';
import { backend } from '../lib/backend.js';
import { createNoteEdits } from '../lib/noteEdits.js';
import { commitOpenCells } from '../editor/table.js';

// `onDocChange` goes to the editors; `flushPending()` hands over the last of
// what was typed at once, before anything else is done to the notes.
export function useNoteEdits(store) {
  const edits = useRef(null);
  if (edits.current?.store !== store) edits.current = { store, ...createNoteEdits((id, text) => store.updateContent(id, text)) };
  const { flush, change } = edits.current;
  const flushPending = useCallback(() => {
    // A table cell being written isn't in its note yet.
    commitOpenCells();
    flush();
  }, [flush]);
  return { flushPending, onDocChange: change };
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
