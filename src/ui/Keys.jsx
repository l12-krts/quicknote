// Key caps for a shortcut hint: a spec ('Mod-Shift-p') or a ready-made label
// ('Ctrl+P'). Every hint in the app uses this, so they all look alike.
import React from 'react';
import { shortcutParts } from '../lib/shortcuts.js';

export default function Keys({ spec, className = '', small = false }) {
  const parts = shortcutParts(spec);
  if (!parts.length) return null;
  return (
    <span className={`keys${small ? ' is-small' : ''}${className ? ` ${className}` : ''}`}>
      {parts.map((part, index) => <kbd key={index}>{part}</kbd>)}
    </span>
  );
}
