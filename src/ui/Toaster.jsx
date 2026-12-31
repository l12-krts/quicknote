// Toasts: bottom right, newest at the bottom. They pause while hovered and
// while the window is hidden, and leave the way they came.
import React, { useEffect, useRef, useState } from 'react';

const EXIT_MS = 180;

function ToastItem({ toast, onDone }) {
  const [leaving, setLeaving] = useState(false);
  const remaining = useRef(toast.duration);
  const started = useRef(Date.now());
  const timer = useRef(null);

  const leave = () => {
    setLeaving(true);
    setTimeout(() => onDone(toast.id), EXIT_MS);
  };
  const start = () => {
    started.current = Date.now();
    clearTimeout(timer.current);
    // Some stay until what they say is over.
    if (Number.isFinite(remaining.current)) timer.current = setTimeout(leave, remaining.current);
  };
  const pause = () => {
    clearTimeout(timer.current);
    remaining.current = Math.max(800, remaining.current - (Date.now() - started.current));
  };

  useEffect(() => {
    start();
    const onVisibility = () => (document.hidden ? pause() : start());
    const onDismiss = (event) => event.detail.id === toast.id && leave();
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('quicknote:toast-dismiss', onDismiss);
    return () => {
      clearTimeout(timer.current);
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('quicknote:toast-dismiss', onDismiss);
    };
  }, []);

  return (
    <div
      className={`toast ${toast.tone === 'error' ? 'is-error' : ''} ${leaving ? 'is-leaving' : ''}`}
      role={toast.tone === 'error' ? 'alert' : 'status'}
      onPointerEnter={pause}
      onPointerLeave={start}
    >
      <span className="toast-message">{toast.message}</span>
      {toast.action && (
        <button
          type="button"
          className="toast-action"
          onClick={() => {
            toast.action.run();
            leave();
          }}
        >
          {toast.action.label}
        </button>
      )}
    </div>
  );
}

export default function Toaster() {
  const [toasts, setToasts] = useState([]);
  useEffect(() => {
    const onToast = (event) => setToasts((list) => [...list.slice(-3), event.detail]);
    window.addEventListener('quicknote:toast', onToast);
    return () => window.removeEventListener('quicknote:toast', onToast);
  }, []);
  return (
    <div className="toaster" aria-live="polite">
      {toasts.map((item) => (
        <ToastItem key={item.id} toast={item} onDone={(id) => setToasts((list) => list.filter((t) => t.id !== id))} />
      ))}
    </div>
  );
}
