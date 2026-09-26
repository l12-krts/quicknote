// Fire-and-forget notifications, rendered by <Toaster />. tone: 'info' | 'error'.
let toastCounter = 0;

export function toast(message, { tone = 'info', duration = 3200 } = {}) {
  toastCounter += 1;
  const id = `toast-${Date.now()}-${toastCounter}`;
  window.dispatchEvent(new CustomEvent('quicknote:toast', {
    detail: { id, message: String(message), tone: tone === 'error' ? 'error' : 'info', duration }
  }));
  return id;
}
