// A vault's generated icon (see lib/vaultIcon.js).
import React, { useMemo } from 'react';
import { shapePath, vaultIconSpec } from '../lib/vaultIcon.js';

export default function VaultIcon({ seed, size = 22, className = '' }) {
  const spec = useMemo(() => vaultIconSpec(seed), [seed]);
  const id = useMemo(() => `vi-${Math.abs([...String(seed)].reduce((h, c) => (h * 31 + c.charCodeAt(0)) | 0, 7)).toString(36)}`, [seed]);
  return (
    <svg className={`vault-icon ${className}`} width={size} height={size} viewBox="0 0 20 20" aria-hidden="true">
      <defs>
        <clipPath id={id}>
          <rect width="20" height="20" rx="5.5" />
        </clipPath>
      </defs>
      <g clipPath={`url(#${id})`}>
        {spec.tiles.map((tile, index) => (
          <g key={index} transform={`translate(${tile.x * 10} ${tile.y * 10}) rotate(${tile.turn * 90} 5 5)`}>
            <rect width="10" height="10" fill={spec.colors[tile.bg]} />
            <path d={shapePath(tile.shape)} fill={spec.colors[tile.fg]} />
          </g>
        ))}
      </g>
    </svg>
  );
}

// For menus and the palette, which take an icon component.
export function vaultIconComponent(seed) {
  return function Icon() {
    return <VaultIcon seed={seed} size={16} />;
  };
}
