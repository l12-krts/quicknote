// The ":qn" mark, set in Allo Display Medium: its largest optical size (32)
// at weight 500 (the same as assets/logo.png and the app icon, which are
// renderings of it).
import React from 'react';

export default function Logo({ size = 72, className = '' }) {
  return (
    <span className={`app-logo ${className}`} style={{ '--logo-size': `${size}px` }} role="img" aria-label="Quicknote">
      <span className="app-logo-mark" aria-hidden="true">
        <span className="app-logo-colon">:</span>qn
      </span>
    </span>
  );
}
