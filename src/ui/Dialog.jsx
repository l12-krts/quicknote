// Modal dialogs: confirm and prompt, promise based.
//   if (await confirmDialog({ title, message, confirm: 'Delete', danger: true })) …
//   `alternative` adds a second (dangerous) choice, answered as 'alternative'.
//   const name = await promptDialog({ title, value, placeholder })
import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

let setDialog = null;

export function confirmDialog(options) {
  return new Promise((resolve) => setDialog?.({ kind: 'confirm', ...options, resolve }));
}

export function promptDialog(options) {
  return new Promise((resolve) => setDialog?.({ kind: 'prompt', ...options, resolve }));
}

const EXIT_MS = 150;

function DialogSurface({ dialog, onClose }) {
  const [value, setValue] = useState(dialog.value ?? '');
  const [leaving, setLeaving] = useState(false);
  const inputRef = useRef(null);
  const confirmRef = useRef(null);
  const restore = useRef(document.activeElement);

  useEffect(() => {
    if (dialog.kind === 'prompt') {
      inputRef.current?.focus();
      inputRef.current?.select();
    } else {
      confirmRef.current?.focus();
    }
  }, []);

  const finish = (result) => {
    if (leaving) return;
    setLeaving(true);
    dialog.resolve(result);
    setTimeout(() => {
      onClose();
      if (restore.current?.isConnected) restore.current.focus?.({ preventScroll: true });
    }, EXIT_MS);
  };

  const onKeyDown = (event) => {
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      finish(dialog.kind === 'prompt' ? null : false);
    } else if (event.key === 'Enter' && dialog.kind === 'prompt' && !event.nativeEvent?.isComposing) {
      event.preventDefault();
      if (value.trim()) finish(value.trim());
    } else if (event.key === 'Tab') {
      const focusables = [...event.currentTarget.querySelectorAll('input, button')];
      const index = focusables.indexOf(document.activeElement);
      event.preventDefault();
      focusables[(index + (event.shiftKey ? -1 : 1) + focusables.length) % focusables.length]?.focus();
    } else if ((event.key === 'ArrowLeft' || event.key === 'ArrowRight') && document.activeElement?.tagName === 'BUTTON') {
      const buttons = [...event.currentTarget.querySelectorAll('.dialog-actions button')];
      const index = buttons.indexOf(document.activeElement);
      buttons[(index + (event.key === 'ArrowLeft' ? -1 : 1) + buttons.length) % buttons.length]?.focus();
    }
  };

  return (
    <div className={`dialog-backdrop ${leaving ? 'is-leaving' : ''}`} onPointerDown={(event) => event.target === event.currentTarget && finish(dialog.kind === 'prompt' ? null : false)}>
      <div className="dialog" role="dialog" aria-modal="true" aria-labelledby="dialog-title" onKeyDown={onKeyDown}>
        <h2 id="dialog-title" className="dialog-title">{dialog.title}</h2>
        {dialog.message && <p className="dialog-message">{dialog.message}</p>}
        {dialog.kind === 'prompt' && (
          <input
            ref={inputRef}
            className="input dialog-input"
            value={value}
            placeholder={dialog.placeholder}
            onChange={(event) => setValue(event.target.value)}
            spellCheck={false}
          />
        )}
        <div className="dialog-actions">
          <button type="button" className="button" onClick={() => finish(dialog.kind === 'prompt' ? null : false)}>
            {dialog.cancel || 'Cancel'}
          </button>
          {dialog.alternative && (
            <button type="button" className="button button-danger" onClick={() => finish('alternative')}>
              {dialog.alternative}
            </button>
          )}
          <button
            ref={confirmRef}
            type="button"
            className={`button ${dialog.danger ? 'button-danger' : 'button-primary'}`}
            disabled={dialog.kind === 'prompt' && !value.trim()}
            onClick={() => finish(dialog.kind === 'prompt' ? value.trim() : true)}
          >
            {dialog.confirm || 'OK'}
          </button>
        </div>
      </div>
    </div>
  );
}

export function DialogHost() {
  const [dialog, set] = useState(null);
  useEffect(() => {
    setDialog = set;
    return () => {
      setDialog = null;
    };
  }, []);
  if (!dialog) return null;
  return createPortal(<DialogSurface key={dialog.title} dialog={dialog} onClose={() => set(null)} />, document.body);
}
