// The sync manager as React state: components re-render when any status or
// setting changes.
import { useCallback, useSyncExternalStore } from 'react';
import { syncManager } from '../lib/sync/manager.js';

export function useSync() {
  const subscribe = useCallback((listener) => syncManager.subscribe(listener), []);
  useSyncExternalStore(subscribe, () => syncManager.version);
  return syncManager;
}
