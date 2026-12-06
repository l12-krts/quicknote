// A vault's sync status in words, for the status indicator and Settings.
// Pure.

export function timeAgo(at, now = Date.now()) {
  if (!at) return '';
  const seconds = Math.max(0, Math.round((now - at) / 1000));
  if (seconds < 45) return 'just now';
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours} h ago`;
  return new Date(at).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

// { tone: 'ok' | 'busy' | 'muted' | 'warn' | 'error', label, detail }
export function describeStatus(status, now = Date.now()) {
  if (!status) return { tone: 'muted', label: 'Not synced', detail: '' };
  const conflicts = status.conflicts || 0;
  const conflictText = conflicts ? `${conflicts} ${conflicts === 1 ? 'conflict' : 'conflicts'}` : '';
  switch (status.state) {
    case 'syncing':
      return { tone: 'busy', label: 'Syncing…', detail: conflictText };
    case 'offline':
      return { tone: 'muted', label: 'Offline', detail: conflictText || 'Changes sync when the server is back' };
    case 'error':
      return { tone: 'error', label: 'Error', detail: status.error || 'Sync failed' };
    case 'synced': {
      if (conflicts) return { tone: 'warn', label: conflictText, detail: `Synced ${timeAgo(status.at, now)}` };
      const skipped = status.skipped?.length || 0;
      return { tone: 'ok', label: `Synced · ${timeAgo(status.at, now)}`, detail: skipped ? `${skipped} ${skipped === 1 ? 'file' : 'files'} can’t sync` : '' };
    }
    default:
      return { tone: conflicts ? 'warn' : 'muted', label: conflicts ? conflictText : 'Waiting to sync', detail: '' };
  }
}
