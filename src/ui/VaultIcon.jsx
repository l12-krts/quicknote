// A vault's icon (see lib/vaultIcon.js): generated, a letter, or an image
// from the vault's root. Which one each vault uses lives in settings
// (`vaultIcons`); App passes it in with setVaultIconChoices, so every icon
// (sidebar, menus, palette, settings) follows a change at once.
import React, { useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { TONES, iconChoice, shapePath, vaultIconSpec, vaultLetter } from '../lib/vaultIcon.js';
import { backend } from '../lib/backend.js';

let choices = {};
const listeners = new Set();

export function setVaultIconChoices(next) {
  if (next === choices) return;
  choices = next || {};
  listeners.forEach((listener) => listener());
}

const subscribe = (listener) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

function Tile({ size, className, children }) {
  return (
    <svg className={`vault-icon ${className}`} width={size} height={size} viewBox="0 0 20 20" aria-hidden="true">
      <rect width="20" height="20" rx="5" fill="currentColor" opacity="0.1" />
      {children}
    </svg>
  );
}

function Generated({ seed, size, className }) {
  const spec = useMemo(() => vaultIconSpec(seed), [seed]);
  return (
    <Tile size={size} className={className}>
      {spec.shapes.map((item, index) => {
        const scale = item.size / 10;
        return (
          <path
            key={index}
            d={shapePath(item.shape)}
            fill="currentColor"
            fillRule="evenodd"
            opacity={TONES[item.tone]}
            transform={`translate(${item.x} ${item.y}) scale(${scale}) rotate(${item.turn * 90} 5 5)`}
          />
        );
      })}
    </Tile>
  );
}

function Letter({ name, size, className }) {
  return (
    <Tile size={size} className={className}>
      <text x="10" y="10" dy="0.36em" textAnchor="middle" fill="currentColor" fontSize="11" fontWeight="650" opacity="0.85">
        {vaultLetter(name)}
      </text>
    </Tile>
  );
}

function Custom({ vault, file, rev, size, className, onFail }) {
  const [url, setUrl] = useState('');
  useEffect(() => {
    let live = true;
    Promise.resolve(backend.assetUrl(vault.path, file))
      .then((value) => live && (value ? setUrl(rev && !value.startsWith('data:') ? `${value}?v=${rev}` : value) : onFail()))
      .catch(() => live && onFail());
    return () => {
      live = false;
    };
  }, [vault.path, file, rev]);
  if (!url) return <span className={`vault-icon is-custom ${className}`} style={{ width: size, height: size }} />;
  return (
    <img
      className={`vault-icon is-custom ${className}`}
      src={url}
      width={size}
      height={size}
      alt=""
      draggable="false"
      onError={onFail}
    />
  );
}

// `vault`: { id, name, path }. `choice` overrides the stored one (previews).
export default function VaultIcon({ vault, size = 22, className = '', choice: override = null }) {
  const stored = useSyncExternalStore(subscribe, () => choices);
  const choice = override || iconChoice(stored, vault?.id);
  const [failed, setFailed] = useState(null);
  const id = vault?.id || '';
  if (choice.kind === 'custom' && failed !== `${id}:${choice.file}` && vault?.path != null) {
    return <Custom vault={vault} file={choice.file} rev={choice.rev} size={size} className={className} onFail={() => setFailed(`${id}:${choice.file}`)} />;
  }
  if (choice.kind === 'letter') return <Letter name={vault?.name} size={size} className={className} />;
  return <Generated seed={id} size={size} className={className} />;
}

// For menus and the palette, which take an icon component.
export function vaultIconComponent(vault) {
  return function Icon() {
    return <VaultIcon vault={vault} size={16} />;
  };
}
