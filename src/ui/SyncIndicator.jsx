// The open vault's sync status, a small cloud in the files column's footer
// (only when the vault syncs). Its menu syncs now, opens the conflicts and
// the sync settings.
import React, { useEffect, useState } from 'react';
import { describeStatus } from '../lib/sync/statusText.js';
import { showMenu } from './Menu.jsx';
import { askHeldDeletes } from './heldDeletes.js';
import { useSync } from './useSync.js';
import { IconMerge, IconRefresh, IconSettings, IconSyncError, IconSynced, IconSyncing, IconSyncOffline } from './icons.js';

const TICK_MS = 30000;

function iconFor(status) {
  if (status.state === 'syncing') return IconSyncing;
  if (status.state === 'offline') return IconSyncOffline;
  if (status.state === 'error' || status.conflicts > 0 || status.held || status.errors?.length) return IconSyncError;
  return IconSynced;
}

export default function SyncIndicator({ show = 'icon', vaultId, onSettings, onResolve }) {
  const manager = useSync();
  const status = manager.status(vaultId);
  // "Synced · 2 min ago" stays true as time passes.
  const [, setTick] = useState(0);
  useEffect(() => {
    if (!status) return undefined;
    const timer = setInterval(() => setTick((n) => n + 1), TICK_MS);
    return () => clearInterval(timer);
  }, [Boolean(status)]);
  if (!status) return null;

  const { tone, label, detail } = describeStatus(status);
  const Icon = iconFor(status);
  const conflicts = status.conflicts || 0;
  const open = (event) => {
    showMenu(event.currentTarget.getBoundingClientRect(), [
      { heading: detail ? `${label} — ${detail}` : label },
      { label: 'Sync now', icon: IconRefresh, disabled: status.state === 'syncing', run: () => manager.syncNow(vaultId) },
      ...(conflicts ? [{ label: `Resolve ${conflicts === 1 ? 'conflict' : `${conflicts} conflicts`}…`, icon: IconMerge, run: onResolve }] : []),
      ...(status.held ? [{ label: `Review ${status.held.count} deletes…`, icon: IconSyncError, run: () => askHeldDeletes(vaultId, status.held) }] : []),
      'separator',
      { label: 'Sync settings…', icon: IconSettings, run: onSettings }
    ], { trigger: event.currentTarget, keyboard: event.detail === 0 });
  };

  return (
    <button
      type="button"
      className={`icon-button sync-indicator is-${tone}${status.state === 'syncing' ? ' is-syncing' : ''}${show === 'icon' ? '' : ' has-text'}`}
      aria-label={`Sync: ${label}${detail ? `, ${detail}` : ''}`}
      data-tip={label}
      onClick={open}
    >
      {show !== 'text' && <Icon />}
      {show !== 'icon' && <span>{label}</span>}
      {conflicts > 0 && <span className="sync-indicator-count" aria-hidden="true">{conflicts > 9 ? '9+' : conflicts}</span>}
    </button>
  );
}
