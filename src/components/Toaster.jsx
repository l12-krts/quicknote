import { useEffect, useState } from 'react';

const MAX_TOASTS = 3;
const EXIT_MS = 200; // matches the .qn-toast exit transition

// App renders a <Toaster /> inside each view, so the visible stack lives at
// module scope and survives a view switch (unmount + remount).
let visibleToasts = [];

export default function Toaster() {
  const [toasts, setToasts] = useState(() => visibleToasts);

  useEffect(() => {
    visibleToasts = toasts;
  }, [toasts]);

  useEffect(() => {
    const handleToast = (event) => {
      const { id, message, tone, duration } = event.detail || {};
      if (!message) return;
      const expiresAt = Date.now() + (Number(duration) || 3200);
      // Newest last (closest to the bottom edge); the oldest drops off past the cap.
      setToasts((prev) => [...prev, { id, message, tone, expiresAt, leaving: false }].slice(-MAX_TOASTS));
    };

    window.addEventListener('quicknote:toast', handleToast);
    return () => window.removeEventListener('quicknote:toast', handleToast);
  }, []);

  // One timer for the nearest deadline: an expired toast starts its exit
  // transition, and is removed once that transition has finished.
  useEffect(() => {
    if (toasts.length === 0) return undefined;
    const nextDeadline = Math.min(...toasts.map((item) => (item.leaving ? item.removeAt : item.expiresAt)));
    const timer = window.setTimeout(() => {
      const now = Date.now();
      setToasts((prev) => prev
        .filter((item) => !(item.leaving && item.removeAt <= now))
        .map((item) => (!item.leaving && item.expiresAt <= now
          ? { ...item, leaving: true, removeAt: now + EXIT_MS }
          : item)));
    }, Math.max(0, nextDeadline - Date.now()));
    return () => window.clearTimeout(timer);
  }, [toasts]);

  return (
    <div className="qn-toast-stack">
      {toasts.map((item) => (
        <div
          key={item.id}
          role="status"
          aria-live="polite"
          data-leaving={item.leaving ? 'true' : undefined}
          className={`qn-toast ${item.tone === 'error' ? 'qn-toast-error' : ''}`}
        >
          {item.message}
        </div>
      ))}
    </div>
  );
}
