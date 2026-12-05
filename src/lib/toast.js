// Fire-and-forget notifications, rendered by <Toaster />.
// toast('Moved to trash', { action: { label: 'Undo', run } })
let toastCounter = 0;

export function toast(message, { tone = 'info', duration = 4000, action = null } = {}) {
  toastCounter += 1;
  const id = `toast-${Date.now()}-${toastCounter}`;
  window.dispatchEvent(new CustomEvent('quicknote:toast', {
    detail: { id, message: String(message), tone: tone === 'error' ? 'error' : 'info', duration, action }
  }));
  return id;
}

export function dismissToast(id) {
  window.dispatchEvent(new CustomEvent('quicknote:toast-dismiss', { detail: { id } }));
}
