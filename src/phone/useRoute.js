// The phone's screens in the browser's history, so its back button and swipe
// go back a screen. A route: { view: 'notes' | 'tasks' | 'settings' | 'note',
// folder?, section?, id? }.
import { useCallback, useEffect, useRef, useState } from 'react';

const HOME = { view: 'notes' };

export function useRoute(vaultId) {
  const read = (state) => (state?.quicknote?.vault === vaultId ? state.quicknote : { route: HOME, depth: 0 });
  const now = useRef(null);
  now.current ||= read(window.history.state);
  const [{ route, depth }, setEntry] = useState(now.current);
  const show = (entry) => {
    now.current = entry;
    setEntry(entry);
  };

  useEffect(() => {
    const onPop = (event) => show(read(event.state));
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, [vaultId]);

  const go = useCallback((next, { replace = false } = {}) => {
    const entry = { vault: vaultId, route: next, depth: now.current.depth + (replace ? 0 : 1) };
    window.history[replace ? 'replaceState' : 'pushState']({ quicknote: entry }, '');
    show(entry);
  }, [vaultId]);

  // Back a screen; to the notes when this one was the first.
  const back = useCallback(() => {
    if (now.current.depth > 0) window.history.back();
    else go(HOME, { replace: true });
  }, [go]);

  return { route, depth, go, back };
}
