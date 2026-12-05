// Settings: Appearance, Editor, Vaults, Keyboard shortcuts and About. Every
// change applies (and saves) at once.
import React, { useEffect, useRef, useState } from 'react';
import { ACCENTS, BUILTIN_THEMES, parseThemeFile, resolveTheme } from '../lib/themes.js';
import { BLOCK_TRIGGER_KEY, SHORTCUT_REFERENCE, keyParts } from '../lib/shortcuts.js';
import { backend } from '../lib/backend.js';
import logoUrl from '../assets/logo.png';
import { toast } from '../lib/toast.js';
import VaultIcon from './VaultIcon.jsx';
import { showMenu } from './Menu.jsx';
import { iconChoice, isIconFile } from '../lib/vaultIcon.js';
import { confirmDialog, promptDialog } from './Dialog.jsx';
import {
  IconClose,
  IconEye,
  IconFolder,
  IconInfo,
  IconKeyboard,
  IconPalette,
  IconPlus,
  IconRename,
  IconTrash,
  IconVault,
  IconLocate,
  IconImport,
  IconCheck
} from './icons.js';

const SECTIONS = [
  { id: 'appearance', label: 'Appearance', icon: IconPalette },
  { id: 'editor', label: 'Editor', icon: IconEye },
  { id: 'vaults', label: 'Vaults', icon: IconVault },
  { id: 'shortcuts', label: 'Keyboard shortcuts', icon: IconKeyboard },
  { id: 'about', label: 'About', icon: IconInfo }
];

const VERSION = typeof __APP_VERSION__ !== 'undefined' ? __APP_VERSION__ : '3.1.0';

function Row({ label, description, children, stacked = false }) {
  return (
    <div className={`settings-row${stacked ? ' is-stacked' : ''}`}>
      <div className="settings-row-text">
        <div className="settings-row-label">{label}</div>
        {description && <div className="settings-row-description">{description}</div>}
      </div>
      <div className="settings-row-control">{children}</div>
    </div>
  );
}

function Switch({ checked, onChange, label }) {
  return <button type="button" role="switch" aria-label={label} aria-checked={checked} className="switch" onClick={() => onChange(!checked)} />;
}

function Segmented({ value, options, onChange, label }) {
  return (
    <div className="segmented" role="group" aria-label={label}>
      {options.map((option) => (
        <button key={String(option.value)} type="button" aria-pressed={value === option.value} onClick={() => onChange(option.value)}>
          {option.label}
        </button>
      ))}
    </div>
  );
}

function ThemeCard({ id, theme, active, onPick, systemPair }) {
  const swatch = (t, half) => (
    <span className={`theme-preview${half ? ` is-${half}` : ''}`} style={{ '--p-bg': t.bg, '--p-surface': t.surface, '--p-text': t.text, '--p-muted': t.muted, '--p-accent': t.accent, '--p-border': t.border }}>
      <span className="theme-preview-side" />
      <span className="theme-preview-main">
        <span className="theme-preview-line is-title" />
        <span className="theme-preview-line" />
        <span className="theme-preview-line is-short" />
        <span className="theme-preview-dot" />
      </span>
    </span>
  );
  return (
    <button type="button" className={`theme-card${active ? ' is-active' : ''}`} aria-pressed={active} onClick={() => onPick(id)}>
      <span className="theme-card-preview">
        {systemPair ? (
          <>
            {swatch(systemPair[0], 'left')}
            {swatch(systemPair[1], 'right')}
          </>
        ) : swatch(theme)}
      </span>
      <span className="theme-card-name">{theme.name}</span>
    </button>
  );
}

function Appearance({ settings, update }) {
  const fileRef = useRef(null);
  const themes = [
    ['system', { name: 'System' }],
    ...Object.entries(BUILTIN_THEMES),
    ...settings.customThemes.map((theme) => [`custom:${theme.name}`, theme])
  ];
  const importTheme = async (file) => {
    if (!file) return;
    const theme = parseThemeFile(await file.text(), file.name);
    if (!theme) {
      toast('That file has no theme in it (see docs/custom-themes.md)', { tone: 'error' });
      return;
    }
    const others = settings.customThemes.filter((item) => item.name !== theme.name);
    update({ customThemes: [...others, theme], theme: `custom:${theme.name}` });
    toast(`Added “${theme.name}”`);
  };
  const current = resolveTheme(settings.theme, settings.customThemes, true);
  return (
    <>
      <h3 className="settings-heading">Theme</h3>
      <div className="theme-grid">
        {themes.map(([id, theme]) => (
          <ThemeCard
            key={id}
            id={id}
            theme={theme}
            active={settings.theme === id}
            onPick={(value) => update({ theme: value })}
            systemPair={id === 'system' ? [BUILTIN_THEMES.light, BUILTIN_THEMES.dark] : null}
          />
        ))}
        <button type="button" className="theme-card is-add" onClick={() => fileRef.current?.click()}>
          <span className="theme-card-preview"><IconImport /></span>
          <span className="theme-card-name">Import…</span>
        </button>
        <input ref={fileRef} type="file" accept=".json,.md,application/json,text/markdown" hidden onChange={(event) => { importTheme(event.target.files?.[0]); event.target.value = ''; }} />
      </div>
      {settings.theme.startsWith('custom:') && (
        <button
          type="button"
          className="button button-ghost settings-inline-action"
          onClick={() => {
            const name = settings.theme.slice(7);
            update({ customThemes: settings.customThemes.filter((theme) => theme.name !== name), theme: 'dark' });
          }}
        >
          <IconTrash /> Remove “{settings.theme.slice(7)}”
        </button>
      )}

      <Row label="Accent color" description="Links, the caret, selection and highlights.">
        <div className="accent-list" role="radiogroup" aria-label="Accent color">
          {ACCENTS.map((accent) => (
            <button
              key={accent.label}
              type="button"
              role="radio"
              aria-checked={settings.accent === accent.id}
              aria-label={accent.label}
              data-tip={accent.label}
              className="accent-swatch"
              style={{ '--swatch': accent.id || current.accent }}
              onClick={() => update({ accent: accent.id })}
            >
              {settings.accent === accent.id && <IconCheck />}
            </button>
          ))}
        </div>
      </Row>

      <h3 className="settings-heading">Text</h3>
      <Row label="Note font" description="Leave empty for Allo. Any font installed on this computer works.">
        <input className="input settings-input" placeholder="Allo" value={settings.editorFont} disabled={settings.monospaceNotes} onChange={(event) => update({ editorFont: event.target.value })} />
      </Row>
      <Row label="Monospace notes" description="Write notes in JetBrains Mono.">
        <Switch label="Monospace notes" checked={settings.monospaceNotes} onChange={(value) => update({ monospaceNotes: value })} />
      </Row>
      <Row label="Interface font" description="Leave empty for Allo.">
        <input className="input settings-input" placeholder="Allo" value={settings.uiFont} onChange={(event) => update({ uiFont: event.target.value })} />
      </Row>
      <Row label="Text size">
        <div className="range-control">
          <input type="range" min="13" max="22" step="1" value={settings.fontSize} aria-label="Text size" onChange={(event) => update({ fontSize: Number(event.target.value) })} />
          <span className="range-value">{settings.fontSize}px</span>
        </div>
      </Row>
      <Row label="Line spacing">
        <Segmented
          label="Line spacing"
          value={settings.lineHeight}
          onChange={(value) => update({ lineHeight: value })}
          options={[{ value: 1.5, label: 'Compact' }, { value: 1.7, label: 'Normal' }, { value: 1.9, label: 'Relaxed' }]}
        />
      </Row>
      <Row label="Readable line width" description="Keep lines to a comfortable length on wide windows.">
        <Switch label="Readable line width" checked={settings.readableWidth} onChange={(value) => update({ readableWidth: value })} />
      </Row>
      <Row label="Reduce motion" description="Turn off animations. Also follows your system setting.">
        <Switch label="Reduce motion" checked={settings.reducedMotion} onChange={(value) => update({ reducedMotion: value })} />
      </Row>
    </>
  );
}

function EditorSettings({ settings, update }) {
  return (
    <>
      <h3 className="settings-heading">Writing</h3>
      <Row label="Live preview" description="Hide Markdown syntax away from the caret, and show tables, images and math in place.">
        <Switch label="Live preview" checked={settings.livePreview} onChange={(value) => update({ livePreview: value })} />
      </Row>
      <Row label="Close brackets and quotes" description="Typing ( [ { or a quote adds its pair.">
        <Switch label="Close brackets" checked={settings.autoPair} onChange={(value) => update({ autoPair: value })} />
      </Row>
      <Row label="Spellcheck">
        <Switch label="Spellcheck" checked={settings.spellcheck} onChange={(value) => update({ spellcheck: value })} />
      </Row>
      <Row label="Paste web pages as Markdown" description="Formatted text pasted from a browser keeps its headings, lists and links.">
        <Switch label="Paste as Markdown" checked={settings.convertPaste} onChange={(value) => update({ convertPaste: value })} />
      </Row>
      <h3 className="settings-heading">Notes</h3>
      <Row label="New notes go in">
        <Segmented
          label="New notes go in"
          value={settings.newNoteLocation}
          onChange={(value) => update({ newNoteLocation: value })}
          options={[{ value: 'current', label: 'Current folder' }, { value: 'root', label: 'Vault root' }]}
        />
      </Row>
      <h3 className="settings-heading">Keyboard</h3>
      <Row label="Block menu key" description={`Type it at the start of a line or after a space to insert a block, like ${settings.blockTrigger}table.`}>
        <Segmented
          label="Block menu key"
          value={settings.blockTrigger}
          onChange={(value) => update({ blockTrigger: value })}
          options={[{ value: ':', label: ': Colon' }, { value: '/', label: '/ Slash' }]}
        />
      </Row>
      <Row label="Vim-style navigation" description="j and k move through the sidebar, menus and lists; h and l close and open folders; Ctrl+J/K in the command palette.">
        <Switch label="Vim-style navigation" checked={settings.vimKeys} onChange={(value) => update({ vimKeys: value })} />
      </Row>
    </>
  );
}

// The icon menu of a vault: generated, letter, an image in its root folder,
// or a new image (copied into the root as vault-icon.<ext>).
async function openIconMenu(anchor, vault, settings, update) {
  const current = iconChoice(settings.vaultIcons, vault.id);
  const set = (choice) => update({ vaultIcons: { ...settings.vaultIcons, [vault.id]: choice } });
  const preview = (choice) => function Preview() {
    return <VaultIcon vault={vault} size={16} choice={choice} />;
  };
  let images = [];
  if (vault.exists !== false) {
    try {
      images = (await backend.scan(vault.id)).filter((entry) => !entry.dir && isIconFile(entry.path)).map((entry) => entry.path).sort();
    } catch {
      images = [];
    }
  }
  const items = [
    { heading: 'Icon' },
    { label: 'Generated', icon: preview({ kind: 'generated' }), checked: current.kind === 'generated', run: () => set({ kind: 'generated' }) },
    { label: 'Letter', icon: preview({ kind: 'letter' }), checked: current.kind === 'letter', run: () => set({ kind: 'letter' }) },
    'separator',
    ...images.map((file) => ({
      label: file,
      icon: preview({ kind: 'custom', file }),
      checked: current.kind === 'custom' && current.file === file,
      run: () => set({ kind: 'custom', file, rev: Date.now() })
    })),
    {
      label: 'Choose image…',
      icon: IconImport,
      disabled: vault.exists === false,
      run: async () => {
        try {
          const file = await backend.pickVaultIcon(vault.id);
          if (file) set({ kind: 'custom', file, rev: Date.now() });
        } catch (error) {
          toast(`Couldn’t use that image: ${error?.message || error}`, { tone: 'error' });
        }
      }
    }
  ];
  showMenu(anchor, items);
}

function Vaults({ vaults, currentId, actions, settings, update }) {
  return (
    <>
      <div className="settings-heading-row">
        <h3 className="settings-heading">Vaults</h3>
        <button type="button" className="button" onClick={actions.addVault}>
          <IconPlus /> Add vault
        </button>
      </div>
      <p className="settings-note">A vault is a folder of Markdown notes. Notes are plain .md files, so you can open, sync or back them up with anything.</p>
      <ul className="vault-list">
        {vaults.map((vault) => (
          <li key={vault.id} className={`vault-item${vault.id === currentId ? ' is-current' : ''}${vault.exists === false ? ' is-missing' : ''}`}>
            <button
              type="button"
              className="vault-icon-button"
              aria-label={`Icon of ${vault.name}`}
              data-tip="Change icon"
              onClick={(event) => openIconMenu(event.currentTarget.getBoundingClientRect(), vault, settings, update)}
            >
              <VaultIcon vault={vault} size={32} className="vault-mark" />
            </button>
            <div className="vault-item-text">
              <div className="vault-item-name">
                {vault.name}
                {vault.id === currentId && <span className="badge">Open</span>}
                {vault.exists === false && <span className="badge is-danger">Folder not found</span>}
              </div>
              <div className="vault-item-path" title={vault.path}>{vault.path}</div>
            </div>
            <div className="vault-item-actions">
              {vault.id !== currentId && vault.exists !== false && (
                <button type="button" className="button button-ghost" onClick={() => actions.switchVault(vault.id)}>Open</button>
              )}
              {vault.exists === false && (
                <button type="button" className="button button-ghost" onClick={() => actions.relocateVault(vault.id)}>
                  <IconLocate /> Locate…
                </button>
              )}
              <button type="button" className="icon-button" aria-label="Rename" data-tip="Rename" onClick={() => actions.renameVault(vault)}>
                <IconRename />
              </button>
              {vault.exists !== false && (
                <button type="button" className="icon-button" aria-label="Show in folder" data-tip="Show in folder" onClick={() => actions.revealVault(vault.id)}>
                  <IconFolder />
                </button>
              )}
              <button type="button" className="icon-button" aria-label="Remove from list" data-tip="Remove from list" disabled={vault.id === currentId} onClick={() => actions.removeVault(vault)}>
                <IconTrash />
              </button>
            </div>
          </li>
        ))}
      </ul>
    </>
  );
}

function Shortcuts({ settings }) {
  return (
    <div className="shortcut-groups">
      {SHORTCUT_REFERENCE.map((group) => (
        <section key={group.group}>
          <h3 className="settings-heading">{group.group}</h3>
          <dl className="shortcut-list">
            {group.items.map(([label, key]) => [label, key === BLOCK_TRIGGER_KEY ? settings.blockTrigger : key]).map(([label, spec]) => (
              <div key={label} className="shortcut-row">
                <dt>{label}</dt>
                <dd className="keys">{keyParts(spec).map((part, index) => <kbd key={index}>{part}</kbd>)}</dd>
              </div>
            ))}
          </dl>
        </section>
      ))}
    </div>
  );
}

function About() {
  return (
    <div className="about">
      <img className="about-logo" src={logoUrl} alt="" width="64" height="64" />
      <div className="about-name">QuickNote</div>
      <div className="about-version">Version {VERSION}</div>
      <p className="about-text">Fast notes in plain Markdown files, in folders you choose.</p>
      <div className="about-links">
        <button type="button" className="button" onClick={() => backend.openUrl('https://github.com/l12-krts/quicknote')}>Source code</button>
        <button type="button" className="button" onClick={() => backend.openUrl('https://github.com/l12-krts/quicknote/releases')}>Releases</button>
      </div>
      <dl className="about-credits">
        <dt>Allo</dt>
        <dd>by Josh Puckett, SIL Open Font License</dd>
        <dt>JetBrains Mono</dt>
        <dd>by JetBrains, SIL Open Font License</dd>
        <dt>Icons</dt>
        <dd>Tabler Icons, MIT License</dd>
        <dt>Editor</dt>
        <dd>CodeMirror, MIT License</dd>
      </dl>
    </div>
  );
}

const EXIT_MS = 150;

export default function Settings({ initialSection = 'appearance', settings, update, vaults, currentVaultId, vaultActions, onClose }) {
  const [section, setSection] = useState(initialSection);
  const [leaving, setLeaving] = useState(false);
  const panelRef = useRef(null);
  const restore = useRef(document.activeElement);

  const close = () => {
    if (leaving) return;
    setLeaving(true);
    setTimeout(() => {
      onClose();
      if (restore.current?.isConnected) restore.current.focus?.({ preventScroll: true });
    }, EXIT_MS);
  };

  useEffect(() => {
    panelRef.current?.querySelector('.settings-nav-item[aria-current="page"]')?.focus();
  }, []);

  useEffect(() => {
    const onKey = (event) => {
      if (event.key === 'Escape' && !document.querySelector('.dialog, .menu')) {
        event.preventDefault();
        event.stopPropagation();
        close();
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  });

  const actions = {
    ...vaultActions,
    async renameVault(vault) {
      const name = await promptDialog({ title: 'Rename vault', value: vault.name, confirm: 'Rename' });
      if (name) vaultActions.renameVault(vault.id, name);
    },
    async removeVault(vault) {
      const ok = await confirmDialog({
        title: `Remove “${vault.name}”?`,
        message: 'It leaves the list of vaults. Its folder and notes stay where they are.',
        confirm: 'Remove',
        danger: true
      });
      if (ok) vaultActions.removeVault(vault.id);
    }
  };

  const onNavKey = (event) => {
    const index = SECTIONS.findIndex((item) => item.id === section);
    const vim = settings.vimKeys;
    let next = null;
    if (event.key === 'ArrowDown' || (vim && event.key === 'j')) next = (index + 1) % SECTIONS.length;
    if (event.key === 'ArrowUp' || (vim && event.key === 'k')) next = (index - 1 + SECTIONS.length) % SECTIONS.length;
    if (next != null) {
      event.preventDefault();
      setSection(SECTIONS[next].id);
      event.currentTarget.querySelectorAll('.settings-nav-item')[next]?.focus();
    }
  };

  return (
    <div className={`modal-backdrop${leaving ? ' is-leaving' : ''}`} onPointerDown={(event) => event.target === event.currentTarget && close()}>
      <div className="settings" role="dialog" aria-modal="true" aria-label="Settings" ref={panelRef}>
        <nav className="settings-nav" onKeyDown={onNavKey}>
          <div className="settings-nav-title">Settings</div>
          {SECTIONS.map((item) => {
            const Icon = item.icon;
            return (
              <button
                key={item.id}
                type="button"
                className="settings-nav-item"
                aria-current={section === item.id ? 'page' : undefined}
                tabIndex={section === item.id ? 0 : -1}
                onClick={() => setSection(item.id)}
              >
                <Icon /> {item.label}
              </button>
            );
          })}
        </nav>
        <div className="settings-content">
          <header className="settings-header">
            <h2>{SECTIONS.find((item) => item.id === section)?.label}</h2>
            <button type="button" className="icon-button" aria-label="Close settings" data-tip="Close" data-tip-key="Esc" onClick={close}>
              <IconClose />
            </button>
          </header>
          <div className="settings-scroll">
            {section === 'appearance' && <Appearance settings={settings} update={update} />}
            {section === 'editor' && <EditorSettings settings={settings} update={update} />}
            {section === 'vaults' && <Vaults vaults={vaults} currentId={currentVaultId} actions={actions} settings={settings} update={update} />}
            {section === 'shortcuts' && <Shortcuts settings={settings} />}
            {section === 'about' && <About />}
          </div>
        </div>
      </div>
    </div>
  );
}
