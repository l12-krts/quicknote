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
  const held = status.held?.count || 0;
  const progress = status.progress;
  switch (status.state) {
    case 'syncing':
      return { tone: 'busy', label: progress ? `Syncing ${progress.done} of ${progress.total}…` : 'Syncing…', detail: conflictText };
    case 'offline':
      return { tone: 'muted', label: 'Offline', detail: conflictText || 'Changes sync when the server is back' };
    case 'error':
      return { tone: 'error', label: 'Error', detail: status.error || 'Sync failed' };
    case 'synced': {
      if (held) return { tone: 'warn', label: `${held} deletes on hold`, detail: 'Delete them on every device?' };
      if (conflicts) return { tone: 'warn', label: conflictText, detail: `Synced ${timeAgo(status.at, now)}` };
      const failed = status.errors?.length || 0;
      if (failed) return { tone: 'warn', label: `${failed} ${failed === 1 ? 'file' : 'files'} not synced`, detail: 'Trying again soon' };
      const skipped = status.skipped?.length || 0;
      return { tone: 'ok', label: `Synced · ${timeAgo(status.at, now)}`, detail: skipped ? `${skipped} ${skipped === 1 ? 'file' : 'files'} can’t sync` : '' };
    }
    default:
      return { tone: conflicts ? 'warn' : 'muted', label: conflicts ? conflictText : 'Waiting to sync', detail: '' };
  }
}
