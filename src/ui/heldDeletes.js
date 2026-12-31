// Most of a synced vault is gone from this device: ask what was meant,
// before its other devices lose the files too (sync/engine.js, holdDeletes).
import { syncManager } from '../lib/sync/manager.js';
import { toast } from '../lib/toast.js';
import { confirmDialog } from './Dialog.jsx';

export async function askHeldDeletes(vaultId, { count, total }) {
  const answer = await confirmDialog({
    title: `Delete ${count} of ${total} files everywhere?`,
    message: 'They’re gone from this device’s vault folder, but still on your server and other devices. If you didn’t delete them, check that the folder’s drive is connected first.',
    cancel: 'Not now',
    alternative: 'Delete everywhere',
    confirm: 'Bring them back'
  });
  if (!answer) return;
  try {
    await syncManager.settleDeletes(vaultId, answer === 'alternative' ? 'delete' : 'restore');
  } catch (error) {
    toast(String(error?.message || error), { tone: 'error' });
  }
}
