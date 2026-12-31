// Settings, a tab of the dock like a note: Appearance, Editor,
// Vaults, Sync, Backups, Agents, Keyboard shortcuts and About. Every change applies
// (and saves) at once.
//
// Kept fast: a change updates this tab first (a local draft), and the rest
// of the app (which re-renders on every settings change) catches up in a
// transition, so a switch flips in the frame it's clicked.
import React, { createContext, memo, startTransition, useCallback, useContext, useEffect, useId, useMemo, useRef, useState } from 'react';
import { ACCENTS, BUILTIN_THEMES, parseThemeFile, resolveTheme } from '../lib/themes.js';
import {
  BLOCK_TRIGGER_KEY,
  COMMANDS,
  DEFAULT_SHORTCUTS,
  FIXED_SHORTCUTS,
  SHORTCUT_GROUPS,
  bindingProblem,
  commandLabel,
  effectiveShortcuts,
  eventToSpec,
  findConflicts,
  keyLabel,
  normalizeSpec,
  setShortcutOverrides,
  SHORTCUTS,
  usesOf
} from '../lib/shortcuts.js';
import { MONO_FONTS, NOTE_FONTS, UI_FONTS } from '../lib/fonts.js';
import { backend, hosted } from '../lib/backend.js';
import logoUrl from '../assets/logo.png';
import { toast } from '../lib/toast.js';
import { writeClipboard } from '../lib/clipboard.js';
import VaultIcon from './VaultIcon.jsx';
import { showMenu } from './Menu.jsx';
import { Keys, Segmented, Select, Switch } from './controls.jsx';
import { iconChoice, isIconFile } from '../lib/vaultIcon.js';
import { confirmDialog, promptDialog } from './Dialog.jsx';
import { claudeCommand, jsonConfig, maskedKey } from '../lib/mcpConnect.js';
import {
  IconAgent,
  IconChevronRight,
  IconCopy,
  IconCustomize,
  IconEditor,
  IconExternal,
  IconEye,
  IconHide,
  IconRefresh,
  IconFolder,
  IconHistory,
  IconInfo,
  IconKeyboard,
  IconPalette,
  IconPlus,
  IconRename,
  IconSafe,
  IconSearch,
  IconTrash,
  IconLocate,
  IconImport,
  IconCheck,
  IconUndo,
  IconWarning,
  IconSync
} from './icons.js';
import SyncSettings from './SyncSettings.jsx';
import BackupSettings from './BackupSettings.jsx';
import { DeletedFiles, ServerSync } from './ServerSettings.jsx';
import { ShapeControls, ThemeColors } from './ThemeEditor.jsx';

// What the tab needs from the workspace (Workspace.jsx). A context, as the
// dock around it isn't rendered again when a setting changes.
export const SettingsContext = createContext(null);

const SECTIONS = [
  { id: 'appearance', label: 'Appearance', icon: IconPalette },
  { id: 'editor', label: 'Editor', icon: IconEditor },
  { id: 'vaults', label: 'Vaults', icon: IconSafe },
  { id: 'sync', label: 'Sync', icon: IconSync },
  { id: 'backups', label: 'Backups', icon: IconHistory },
  { id: 'agents', label: 'Agents', icon: IconAgent },
  { id: 'shortcuts', label: 'Keyboard shortcuts', icon: IconKeyboard },
  { id: 'about', label: 'About', icon: IconInfo }
].filter((item) => item.id !== 'backups' || backend.backups); // the web app's server keeps its own history

const VERSION = typeof __APP_VERSION__ !== 'undefined' ? __APP_VERSION__ : '4.0.0-pre';

// "4.0.0-pre-build.7" → "4.0 pre-release (build 7)"; anything else as it is.
function versionLabel(version) {
  const match = /^(\d+)\.(\d+)\.0-pre(?:-build\.(\d+))?$/.exec(version);
  if (!match) return version;
  return `${match[1]}.${match[2]} pre-release${match[3] ? ` (build ${match[3]})` : ''}`;
}

// A faint (i) after a label: its hint shows as a tooltip on hover or focus,
// and screen readers hear it as the button's description.
function InfoTip({ label, text }) {
  const id = useId();
  return (
    <>
      <button type="button" className="settings-info" aria-label={`About ${label}`} aria-describedby={id} data-tip={text} data-tip-focus="">
        <IconInfo aria-hidden="true" />
      </button>
      <span id={id} className="sr-only">{text}</span>
    </>
  );
}

// A setting: its label (with a short `info` hint when the label needs one)
// and its control.
export function Row({ label, info, children, stacked = false }) {
  return (
    <div className={`settings-row${stacked ? ' is-stacked' : ''}`}>
      <div className="settings-row-label">
        {label}
        {info && <InfoTip label={label} text={info} />}
      </div>
      <div className="settings-row-control">{children}</div>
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

const fontOptions = (list) => list.map((font) => ({ value: font.id, label: font.label, style: { fontFamily: font.family } }));
const UI_FONT_OPTIONS = fontOptions(UI_FONTS);
const NOTE_FONT_OPTIONS = fontOptions(NOTE_FONTS);
const MONO_FONT_OPTIONS = fontOptions(MONO_FONTS);

// The two forms of Allo's a, crossfading to the chosen one.
function GlyphPreview({ single }) {
  return (
    <span className="glyph-preview" aria-hidden="true">
      <span className={`glyph-preview-a is-double${single ? '' : ' is-on'}`}>a</span>
      <span className={`glyph-preview-a is-single${single ? ' is-on' : ''}`}>a</span>
    </span>
  );
}

// The way into Customize mode.
const CustomizeButton = memo(function CustomizeButton({ onCustomize }) {
  return (
    <button type="button" className="customize-button" onClick={onCustomize}>
      <span className="customize-button-icon"><IconCustomize aria-hidden="true" /></span>
      <span className="customize-button-text">
        <strong>Customize</strong>
        <span>Drag everything into place, build components and windows</span>
      </span>
      <Keys spec={SHORTCUTS.customize} />
    </button>
  );
});

const Appearance = memo(function Appearance({ settings, update, onCustomize }) {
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
    const { shape, ...colors } = theme;
    update({ customThemes: [...others, colors], theme: `custom:${theme.name}`, ...(shape ? { shape } : {}) });
    toast(`Added “${theme.name}”`);
  };
  const current = resolveTheme(settings.theme, settings.customThemes, true);
  const mono = settings.monospaceNotes;
  return (
    <>
      {onCustomize && <CustomizeButton onCustomize={onCustomize} />}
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
      <ThemeColors settings={settings} update={update} />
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

      <Row label="Accent color">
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
              <IconCheck className="check-draw" aria-hidden="true" />
            </button>
          ))}
        </div>
      </Row>

      <h3 className="settings-heading">Shape</h3>
      <ShapeControls settings={settings} update={update} Row={Row} />

      <h3 className="settings-heading">Text</h3>
      <Row label="Interface font">
        <Select label="Interface font" value={settings.uiFont} options={UI_FONT_OPTIONS} onChange={(value) => update({ uiFont: value })} />
      </Row>
      <Row label="Note font" info={mono ? 'Monospace fonts, as Monospace notes is on' : null}>
        <Select
          label="Note font"
          value={mono ? settings.monoFont : settings.editorFont}
          options={mono ? MONO_FONT_OPTIONS : NOTE_FONT_OPTIONS}
          onChange={(value) => update(mono ? { monoFont: value } : { editorFont: value })}
        />
      </Row>
      <Row label="Monospace notes">
        <Switch label="Monospace notes" checked={mono} onChange={(value) => update({ monospaceNotes: value })} />
      </Row>
      <Row label="Single-storey a" info="Allo’s round ɑ, no top curve">
        <div className="glyph-control">
          <GlyphPreview single={settings.aStyle !== 'double'} />
          <Switch label="Single-storey a" checked={settings.aStyle !== 'double'} onChange={(value) => update({ aStyle: value ? 'single' : 'double' })} />
        </div>
      </Row>
      <Row label="Text size">
        <div className="range-control">
          <input type="range" min="13" max="22" step="1" value={settings.fontSize} aria-label="Text size" onChange={(event) => update({ fontSize: Number(event.target.value) }, { dragging: true })} />
          <span className="range-value">{settings.fontSize}px</span>
        </div>
      </Row>
      <Row label="Line spacing">
        <Segmented
          label="Line spacing"
          value={settings.lineHeight}
          onChange={(value) => update({ lineHeight: value })}
          options={LINE_SPACING}
        />
      </Row>
      <Row label="Readable line width" info="Shorter lines on wide windows">
        <Switch label="Readable line width" checked={settings.readableWidth} onChange={(value) => update({ readableWidth: value })} />
      </Row>
      <Row label="Reduce motion" info="Also follows your system setting">
        <Switch label="Reduce motion" checked={settings.reducedMotion} onChange={(value) => update({ reducedMotion: value })} />
      </Row>
    </>
  );
});

const LINE_SPACING = [{ value: 1.5, label: 'Compact' }, { value: 1.7, label: 'Normal' }, { value: 1.9, label: 'Relaxed' }];
const NEW_NOTE_PLACES = [{ value: 'current', label: 'Current folder' }, { value: 'root', label: 'Vault root' }];
const BLOCK_KEYS = [{ value: ':', label: ': Colon' }, { value: '/', label: '/ Slash' }];

const EditorSettings = memo(function EditorSettings({ settings, update }) {
  return (
    <>
      <h3 className="settings-heading">Writing</h3>
      <Row label="Live preview" info="Hides Markdown away from the caret">
        <Switch label="Live preview" checked={settings.livePreview} onChange={(value) => update({ livePreview: value })} />
      </Row>
      <Row label="Close brackets and quotes">
        <Switch label="Close brackets" checked={settings.autoPair} onChange={(value) => update({ autoPair: value })} />
      </Row>
      <Row label="Spellcheck">
        <Switch label="Spellcheck" checked={settings.spellcheck} onChange={(value) => update({ spellcheck: value })} />
      </Row>
      <Row label="Paste web pages as Markdown">
        <Switch label="Paste as Markdown" checked={settings.convertPaste} onChange={(value) => update({ convertPaste: value })} />
      </Row>
      <h3 className="settings-heading">Notes</h3>
      <Row label="New notes go in">
        <Segmented label="New notes go in" value={settings.newNoteLocation} onChange={(value) => update({ newNoteLocation: value })} options={NEW_NOTE_PLACES} />
      </Row>
      <Row label="Daily notes go in" info="For the calendar and quick capture">
        <CommitInput
          className="settings-input"
          aria-label="Daily notes folder"
          value={settings.dailyFolder}
          placeholder="Vault root"
          onCommit={(value) => update({ dailyFolder: value.split(/[\\/]+/).map((part) => part.replace(/[:*?"<>|]+/g, ' ').trim()).filter((part) => part && !/^\.+$/.test(part)).join('/') })}
        />
      </Row>
      <h3 className="settings-heading">Keyboard</h3>
      <Row label="Block menu key" info={`Type ${settings.blockTrigger}table to insert a table`}>
        <Segmented label="Block menu key" value={settings.blockTrigger} onChange={(value) => update({ blockTrigger: value })} options={BLOCK_KEYS} />
      </Row>
      <Row label="Vim-style navigation" info="Move with j, k, h and l">
        <Switch label="Vim-style navigation" checked={settings.vimKeys} onChange={(value) => update({ vimKeys: value })} />
      </Row>
    </>
  );
});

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
        <h3 className="settings-heading">
          Vaults
          <InfoTip label="Vaults" text={hosted ? 'Notes kept apart: work, home, a project' : 'Folders of plain Markdown notes'} />
        </h3>
        <button type="button" className="button" onClick={actions.addVault}>
          <IconPlus /> Add vault
        </button>
      </div>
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
              {!hosted && <div className="vault-item-path" title={vault.path}>{vault.path}</div>}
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
              {vault.exists !== false && !hosted && (
                <button type="button" className="icon-button" aria-label="Show in folder" data-tip="Show in folder" onClick={() => actions.revealVault(vault.id)}>
                  <IconFolder />
                </button>
              )}
              {!hosted && (
                <button type="button" className="icon-button" aria-label="Remove from list" data-tip="Remove from list" disabled={vault.id === currentId} onClick={() => actions.removeVault(vault)}>
                  <IconTrash />
                </button>
              )}
            </div>
          </li>
        ))}
      </ul>
      {hosted && currentId && <DeletedFiles vault={vaults.find((vault) => vault.id === currentId)} />}
    </>
  );
}

// ---- Agents: the MCP server --------------------------------------------------------

const VAULT_SCOPES = [{ value: true, label: 'All vaults' }, { value: false, label: 'Chosen' }];
const SNIPPETS = [{ value: 'claude', label: 'Claude Code' }, { value: 'json', label: 'JSON' }];
const MCP_DOCS = 'https://github.com/l12-krts/quicknote/blob/HEAD/docs/mcp.md';
const COPIED_MS = 1600;

const errorText = (error) => String(error?.message || error);

// copy(id, text): to the clipboard, and `copied` is that id for a moment.
function useCopy() {
  const [copied, setCopied] = useState(null);
  const timer = useRef(null);
  useEffect(() => () => clearTimeout(timer.current), []);
  const copy = useCallback(async (id, text) => {
    if (!(await writeClipboard({ 'text/plain': text }))) {
      toast('Couldn’t copy', { tone: 'error' });
      return;
    }
    setCopied(id);
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setCopied(null), COPIED_MS);
  }, []);
  return [copied, copy];
}

// A secret: hidden until asked for, copied either way. `onNew` replaces it.
function KeyField({ value, label, onNew }) {
  const [revealed, setRevealed] = useState(false);
  const [copied, copy] = useCopy();
  return (
    <div className="mcp-key">
      <code className={`mcp-key-value${revealed ? ' is-revealed' : ''}`} aria-label={label}>{revealed ? value : maskedKey(value)}</code>
      <button type="button" className="icon-button" aria-label={revealed ? 'Hide key' : 'Show key'} data-tip={revealed ? 'Hide' : 'Show'} onClick={() => setRevealed(!revealed)}>
        {revealed ? <IconHide /> : <IconEye />}
      </button>
      <button type="button" className={`icon-button${copied ? ' is-copied' : ''}`} aria-label="Copy key" data-tip={copied ? 'Copied' : 'Copy'} onClick={() => copy('key', value)}>
        {copied ? <IconCheck /> : <IconCopy />}
      </button>
      {onNew && (
        <button type="button" className="icon-button" aria-label="New key" data-tip="New key" onClick={onNew}>
          <IconRefresh />
        </button>
      )}
    </div>
  );
}

function ServerStatus({ status, busy }) {
  if (busy) return <span className="badge">Starting…</span>;
  if (status.state === 'running') return <span className="badge is-ok"><span className="status-dot" aria-hidden="true" />Running</span>;
  if (status.state === 'error') return <span className="badge is-danger">{status.code === 'port-in-use' ? 'Port in use' : 'Error'}</span>;
  return <span className="badge">Off</span>;
}

// A text field that saves when it's left or Enter is pressed (Esc undoes).
function CommitInput({ value, onCommit, className = '', ...props }) {
  const [draft, setDraft] = useState(value);
  useEffect(() => setDraft(value), [value]);
  return (
    <input
      {...props}
      className={`input ${className}`}
      value={draft}
      spellCheck={false}
      onChange={(event) => setDraft(event.target.value)}
      onBlur={() => draft !== value && onCommit(draft, () => setDraft(value))}
      onKeyDown={(event) => {
        if (event.key === 'Enter') event.currentTarget.blur();
        if (event.key === 'Escape' && draft !== value) {
          event.stopPropagation();
          setDraft(value);
        }
      }}
    />
  );
}

function Agents({ vaults }) {
  const [info, setInfo] = useState(null);
  const [busy, setBusy] = useState(false);
  const [snippet, setSnippet] = useState('claude');
  const [copied, copy] = useCopy();

  useEffect(() => {
    let alive = true;
    backend.mcpGet().then((next) => alive && setInfo(next)).catch((error) => toast(`Couldn’t read the MCP settings: ${errorText(error)}`, { tone: 'error' }));
    return () => {
      alive = false;
    };
  }, []);

  // Shown at once, then whatever the server says (it restarts on every change).
  const save = async (patch) => {
    setInfo((current) => ({ ...current, config: { ...current.config, ...patch } }));
    setBusy(true);
    try {
      setInfo(await backend.mcpUpdate(patch));
    } catch (error) {
      toast(errorText(error), { tone: 'error' });
      setInfo(await backend.mcpGet().catch(() => null));
    } finally {
      setBusy(false);
    }
  };

  const regenerate = async () => {
    const ok = await confirmDialog({
      title: 'Make a new access key?',
      message: 'Agents using the current key lose access until you give them the new one.',
      confirm: 'New key',
      danger: true
    });
    if (!ok) return;
    try {
      setInfo(await backend.mcpRegenerateKey());
      toast('New access key made');
    } catch (error) {
      toast(errorText(error), { tone: 'error' });
    }
  };

  if (!info) return null;
  const { config, status } = info;
  const { key } = config;
  const snippetFor = (k) => (snippet === 'claude' ? claudeCommand(config, k) : jsonConfig(config, k));
  const chosen = new Set(config.vaults);
  const toggleVault = (id, on) => save({ vaults: on ? [...config.vaults, id] : config.vaults.filter((item) => item !== id) });

  return (
    <>
      <h3 className="settings-heading">Server</h3>
      <Row label="MCP server" info="Lets AI agents use your notes">
        <div className="mcp-server-control">
          <ServerStatus status={status} busy={busy && config.enabled && status.state !== 'running'} />
          <Switch label="MCP server" checked={config.enabled} onChange={(value) => save({ enabled: value })} />
        </div>
      </Row>
      {status.state === 'error' && (
        <div className="mcp-error" role="alert">
          <IconWarning aria-hidden="true" />
          <span>{status.message}{status.code === 'port-in-use' ? '. Choose another port.' : ''}</span>
        </div>
      )}
      {!hosted && (
        <Row label="Port" info="On 127.0.0.1, for your tunnel">
          <CommitInput
            className="mcp-port"
            inputMode="numeric"
            aria-label="Port"
            value={String(config.port)}
            onCommit={(text, undo) => {
              const port = Number(text);
              if (!Number.isInteger(port) || port < 1024 || port > 65535) {
                toast('Choose a port from 1024 to 65535', { tone: 'error' });
                undo();
                return;
              }
              save({ port });
            }}
          />
        </Row>
      )}
      <Row label="Access key" info="Agents send it with every request">
        <KeyField value={key} label="Access key" onNew={regenerate} />
      </Row>

      <h3 className="settings-heading">Access</h3>
      <Row label="Vaults" info="What agents can see">
        <Segmented label="Vaults" value={config.allVaults} options={VAULT_SCOPES} onChange={(value) => save({ allVaults: value })} />
      </Row>
      {!config.allVaults && (
        <ul className="mcp-vaults">
          {vaults.map((vault) => (
            <li key={vault.id}>
              <VaultIcon vault={vault} size={18} />
              <span className="mcp-vault-name">{vault.name}</span>
              <Switch label={`Share ${vault.name}`} checked={chosen.has(vault.id)} onChange={(on) => toggleVault(vault.id, on)} />
            </li>
          ))}
        </ul>
      )}
      <Row label="Read-only" info="Agents can read but not change">
        <Switch label="Read-only" checked={config.readOnly} onChange={(value) => save({ readOnly: value })} />
      </Row>
      <Row label="Key in URL" info="For clients without custom headers">
        <Switch label="Key in URL" checked={config.keyInPath} onChange={(value) => save({ keyInPath: value })} />
      </Row>

      <h3 className="settings-heading">Connect</h3>
      {!hosted && (
        <Row label="Public URL" info="Your tunnel’s HTTPS address">
          <CommitInput
            className="mcp-url"
            type="url"
            aria-label="Public URL"
            placeholder="https://name.tailnet.ts.net"
            value={config.publicUrl}
            onCommit={(text) => save({ publicUrl: text.trim() })}
          />
        </Row>
      )}
      <div className="mcp-snippet">
        <div className="mcp-snippet-bar">
          <Segmented label="Client" value={snippet} options={SNIPPETS} onChange={setSnippet} />
          <button type="button" className={`button button-ghost is-compact${copied === 'snippet' ? ' is-copied' : ''}`} onClick={() => copy('snippet', snippetFor(key))}>
            {copied === 'snippet' ? <IconCheck /> : <IconCopy />} {copied === 'snippet' ? 'Copied' : 'Copy'}
          </button>
        </div>
        <pre className="mcp-snippet-code">{snippetFor(maskedKey(key))}</pre>
      </div>
      <p className="settings-note mcp-note">
        {hosted ? 'Whoever has the key can use these notes.' : 'Share it only through an HTTPS tunnel, like Tailscale Funnel or cloudflared.'}{' '}
        <a href={MCP_DOCS} onClick={(event) => { event.preventDefault(); backend.openUrl(MCP_DOCS); }}>
          Setup guide <IconExternal aria-hidden="true" />
        </a>
      </p>
    </>
  );
}

// ---- Keyboard shortcuts ------------------------------------------------------------

const MODIFIER_KEYS = { Control: 'Mod', Meta: 'Mod', Alt: 'Alt', Shift: 'Shift' };

// The modifiers held while recording, as a spec prefix to show.
function heldSpec(event) {
  const parts = [];
  if (event.ctrlKey || event.metaKey) parts.push('Mod');
  if (event.altKey) parts.push('Alt');
  if (event.shiftKey) parts.push('Shift');
  return parts.length ? `${parts.join('-')}-…` : '';
}

function BindingButton({ spec, recording, held, onStart, unset }) {
  return (
    <button
      type="button"
      className={`shortcut-binding${recording ? ' is-recording' : ''}${unset ? ' is-unset' : ''}`}
      aria-label={recording ? 'Press the new shortcut' : `Change shortcut, now ${spec ? keyLabel(spec) : 'none'}`}
      onClick={onStart}
    >
      {recording ? (
        held ? <Keys spec={held.replace(/-…$/, '')} /> : <span className="shortcut-binding-prompt">Press keys…</span>
      ) : spec ? (
        <Keys spec={spec} />
      ) : (
        <span className="shortcut-binding-prompt">None</span>
      )}
    </button>
  );
}

function Shortcuts({ settings, update }) {
  const overrides = settings.shortcuts || {};
  const bindings = useMemo(() => effectiveShortcuts(overrides), [overrides]);
  const conflicts = useMemo(() => findConflicts(bindings), [bindings]);
  const [query, setQuery] = useState('');
  const [recording, setRecording] = useState(null); // command id
  const [held, setHeld] = useState('');
  const [problem, setProblem] = useState(null); // { id, text }
  const [pending, setPending] = useState(null); // { id, spec, others }

  const assign = useCallback((id, spec, clear = []) => {
    const next = { ...overrides };
    const put = (key, value) => {
      if (value === DEFAULT_SHORTCUTS[key] || (value && normalizeSpec(value) === normalizeSpec(DEFAULT_SHORTCUTS[key]))) delete next[key];
      else next[key] = value;
    };
    put(id, spec);
    for (const other of clear) put(other, null);
    update({ shortcuts: next });
  }, [overrides, update]);

  // While recording, every key goes to the recorder (Esc cancels, Backspace clears).
  useEffect(() => {
    if (!recording) return undefined;
    const stop = () => {
      setRecording(null);
      setHeld('');
    };
    const onKeyDown = (event) => {
      event.preventDefault();
      event.stopPropagation();
      event.stopImmediatePropagation();
      const bare = !event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey;
      if (event.key === 'Escape' && bare) {
        setProblem(null);
        stop();
        return;
      }
      if ((event.key === 'Backspace' || event.key === 'Delete') && bare) {
        setProblem(null);
        assign(recording, null);
        stop();
        return;
      }
      if (event.key in MODIFIER_KEYS) {
        setHeld(heldSpec(event));
        return;
      }
      const spec = eventToSpec(event);
      if (!spec) return;
      const why = bindingProblem(spec);
      if (why) {
        setProblem({ id: recording, text: why });
        setHeld('');
        return;
      }
      setProblem(null);
      const uses = usesOf(spec, bindings, recording);
      if (uses.commands.length) setPending({ id: recording, spec, others: uses.commands });
      else assign(recording, spec);
      stop();
    };
    const onKeyUp = (event) => {
      if (event.key in MODIFIER_KEYS) setHeld(heldSpec(event));
    };
    const onPointer = (event) => {
      if (!event.target.closest?.('.shortcut-binding.is-recording')) stop();
    };
    window.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('keyup', onKeyUp, true);
    window.addEventListener('pointerdown', onPointer, true);
    window.addEventListener('blur', stop);
    return () => {
      window.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('keyup', onKeyUp, true);
      window.removeEventListener('pointerdown', onPointer, true);
      window.removeEventListener('blur', stop);
    };
  }, [recording, bindings, assign]);

  const q = query.trim().toLowerCase();
  const visible = (label, spec) => !q || label.toLowerCase().includes(q) || (spec && keyLabel(spec).toLowerCase().includes(q));
  const changed = Object.keys(overrides).length > 0;

  return (
    <div className="shortcut-groups">
      <div className="shortcut-toolbar">
        <div className="shortcut-filter">
          <IconSearch aria-hidden="true" />
          <input className="input" placeholder="Find a shortcut" value={query} spellCheck={false} onChange={(event) => setQuery(event.target.value)} />
        </div>
        <button type="button" className="button button-ghost" disabled={!changed} onClick={() => { setPending(null); setProblem(null); update({ shortcuts: {} }); }}>
          <IconUndo /> Reset all
        </button>
      </div>
      {SHORTCUT_GROUPS.map((group) => {
        const commands = COMMANDS.filter((command) => command.group === group && visible(command.label, bindings[command.id]));
        const fixed = FIXED_SHORTCUTS.filter((item) => item.group === group && visible(item.label, item.key === BLOCK_TRIGGER_KEY ? null : item.key));
        if (!commands.length && !fixed.length) return null;
        const editorOnly = !commands.length && fixed.every((item) => item.editor);
        return (
          <section key={group}>
            <h3 className="settings-heading">
              {group}
              {editorOnly && <span className="settings-heading-note">Set by the editor</span>}
            </h3>
            <div className="shortcut-list">
              {commands.map((command) => {
                const spec = bindings[command.id];
                const isChanged = command.id in overrides;
                const clash = spec ? (conflicts.get(normalizeSpec(spec)) || []).filter((id) => id !== command.id) : [];
                const editorClash = spec ? usesOf(spec, {}, command.id).editor : [];
                const isPending = pending?.id === command.id;
                return (
                  <div key={command.id} className={`shortcut-row is-editable${isChanged ? ' is-changed' : ''}`}>
                    <div className="shortcut-row-main">
                      <span className="shortcut-row-label">{command.label}</span>
                      <div className="shortcut-row-keys">
                        {isChanged && (
                          <button type="button" className="icon-button is-small shortcut-reset" aria-label={`Reset to ${keyLabel(DEFAULT_SHORTCUTS[command.id])}`} data-tip={`Reset to ${keyLabel(DEFAULT_SHORTCUTS[command.id])}`} onClick={() => { setPending(null); assign(command.id, DEFAULT_SHORTCUTS[command.id]); }}>
                            <IconUndo />
                          </button>
                        )}
                        <BindingButton
                          spec={spec}
                          unset={!spec}
                          recording={recording === command.id}
                          held={recording === command.id ? held : ''}
                          onStart={() => {
                            setPending(null);
                            setProblem(null);
                            setRecording(recording === command.id ? null : command.id);
                          }}
                        />
                      </div>
                    </div>
                    {problem?.id === command.id && <div className="shortcut-row-note is-error">{problem.text}</div>}
                    {recording === command.id && problem?.id !== command.id && (
                      <div className="shortcut-row-note">
                        <span><Keys spec="Escape" small /> cancels, <Keys spec="Backspace" small /> clears</span>
                      </div>
                    )}
                    {isPending && (
                      <div className="shortcut-row-note is-warning">
                        <IconWarning aria-hidden="true" />
                        <span>
                          <Keys spec={pending.spec} small /> is used by {pending.others.map(commandLabel).join(', ')}.
                        </span>
                        <span className="shortcut-row-actions">
                          <button type="button" className="button button-ghost is-compact" onClick={() => setPending(null)}>Cancel</button>
                          <button type="button" className="button is-compact" onClick={() => { assign(pending.id, pending.spec, pending.others); setPending(null); }}>Use here</button>
                        </span>
                      </div>
                    )}
                    {!isPending && clash.length > 0 && (
                      <div className="shortcut-row-note is-warning">
                        <IconWarning aria-hidden="true" />
                        <span>Also used by {clash.map(commandLabel).join(', ')}; the first in this list wins.</span>
                      </div>
                    )}
                    {!isPending && !clash.length && editorClash.length > 0 && (
                      <div className="shortcut-row-note">
                        <IconWarning aria-hidden="true" />
                        <span>Replaces {editorClash.join(', ')} in notes.</span>
                      </div>
                    )}
                  </div>
                );
              })}
              {fixed.map((item) => (
                <div key={item.label} className="shortcut-row">
                  <div className="shortcut-row-main">
                    <span className="shortcut-row-label">{item.label}</span>
                    <div className="shortcut-row-keys">
                      <Keys spec={item.key === BLOCK_TRIGGER_KEY ? settings.blockTrigger : item.key} />
                    </div>
                  </div>
                </div>
              ))}
            </div>
          </section>
        );
      })}
    </div>
  );
}

function About() {
  return (
    <div className="about">
      <img className="about-logo" src={logoUrl} alt="" width="64" height="64" />
      <div className="about-name">Quicknote</div>
      <div className="about-version">Version {versionLabel(VERSION)}</div>
      <p className="about-text">{hosted ? 'Fast notes in Markdown, kept on your own server.' : 'Fast notes in plain Markdown files, in folders you choose.'}</p>
      <div className="about-links">
        <button type="button" className="button" onClick={() => backend.openUrl('https://github.com/l12-krts/quicknote')}>Source code</button>
        <button type="button" className="button" onClick={() => backend.openUrl('https://github.com/l12-krts/quicknote/releases')}>Releases</button>
      </div>
      <p className="about-made">
        Made by{' '}
        <a
          href="https://krts.dev"
          onClick={(event) => {
            event.preventDefault();
            backend.openUrl('https://krts.dev');
          }}
        >
          krts.dev
        </a>
      </p>
      <dl className="about-credits">
        <dt>Allo</dt>
        <dd>by Josh Puckett, SIL Open Font License</dd>
        <dt>Inter</dt>
        <dd>by Rasmus Andersson, SIL Open Font License</dd>
        <dt>Literata</dt>
        <dd>by TypeTogether, SIL Open Font License</dd>
        <dt>JetBrains Mono</dt>
        <dd>by JetBrains, SIL Open Font License</dd>
        <dt>IBM Plex Mono</dt>
        <dd>by IBM, SIL Open Font License</dd>
        <dt>Commit Mono</dt>
        <dd>by Eigil Nikolajsen, SIL Open Font License</dd>
        <dt>Icons</dt>
        <dd>Tabler Icons, MIT License</dd>
        <dt>Editor</dt>
        <dd>CodeMirror, MIT License</dd>
      </dl>
    </div>
  );
}

// What Settings → Sync builds its rows from.
const SYNC_PARTS = { Row, CommitInput, KeyField, useCopy };

// How long a dragged slider rests before the notes behind follow it.
const SETTLE_MS = 200;

// On a phone (`phone`) the sections are a list first, and each a screen of
// its own; what only a big window has is left out.
const PHONE_SECTIONS = SECTIONS.filter((item) => item.id !== 'shortcuts' && item.id !== 'backups');
export const sectionLabel = (id) => SECTIONS.find((item) => item.id === id)?.label;

const Nav = memo(function Nav({ section, setSection, vimKeys }) {
  const onNavKey = (event) => {
    const index = SECTIONS.findIndex((item) => item.id === section);
    let next = null;
    if (event.key === 'ArrowDown' || (vimKeys && event.key === 'j')) next = (index + 1) % SECTIONS.length;
    if (event.key === 'ArrowUp' || (vimKeys && event.key === 'k')) next = (index - 1 + SECTIONS.length) % SECTIONS.length;
    if (next != null) {
      event.preventDefault();
      setSection(SECTIONS[next].id);
      event.currentTarget.querySelectorAll('.settings-nav-item')[next]?.focus();
    }
  };
  return (
    <nav className="settings-nav" onKeyDown={onNavKey}>
      {SECTIONS.map((item) => {
        const Icon = item.icon;
        return (
          <button
            key={item.id}
            type="button"
            className="settings-nav-item"
            data-section={item.id}
            aria-label={item.label}
            aria-current={section === item.id ? 'page' : undefined}
            tabIndex={section === item.id ? 0 : -1}
            onClick={() => setSection(item.id)}
          >
            <Icon /> <span>{item.label}</span>
          </button>
        );
      })}
    </nav>
  );
});

// `section`: the one to show; `at` changes when it's asked for again.
export default function SettingsTab({ section: asked = 'appearance', at, phone = null }) {
  const { settings, update, vaults, currentVaultId, vaultActions, onResolveConflicts, onCustomize, notes } = useContext(SettingsContext);
  const [chosen, setSection] = useState(SECTIONS.some((item) => item.id === asked) ? asked : 'appearance');
  const section = phone ? phone.section : chosen;
  const [draft, setDraft] = useState(null);
  const panelRef = useRef(null);

  // What this tab shows: the app's settings with this tab's changes on top
  // until the app has caught up with them.
  // The same object while the values are, so catching up renders nothing.
  const shown = useRef(settings);
  const view = useMemo(() => {
    const next = draft ? { ...settings, ...draft } : settings;
    const same = Object.keys(next).every((key) => next[key] === shown.current[key]);
    if (!same) shown.current = next;
    return shown.current;
  }, [settings, draft]);
  useEffect(() => {
    setDraft((current) => (current && Object.keys(current).every((key) => settings[key] === current[key]) ? null : current));
  }, [settings]);

  const settling = useRef(null); // { patch, timer }: changes the app hasn't got yet
  const settle = useCallback(() => {
    const waiting = settling.current;
    if (!waiting) return;
    clearTimeout(waiting.timer);
    settling.current = null;
    startTransition(() => update(waiting.patch));
  }, [update]);
  useEffect(() => settle, [settle]);

  // `dragging`: more of the same is coming, so the app waits for a pause
  // (laying every open note out for each step would hold the slider up).
  const change = useCallback((patch, { dragging = false } = {}) => {
    // Hints elsewhere read the live bindings as they render.
    if ('shortcuts' in patch) setShortcutOverrides(patch.shortcuts);
    setDraft((current) => ({ ...current, ...patch }));
    clearTimeout(settling.current?.timer);
    settling.current = { patch: { ...settling.current?.patch, ...patch }, timer: setTimeout(settle, SETTLE_MS) };
    if (!dragging) settle();
  }, [settle]);

  const first = useRef(true);
  useEffect(() => {
    if (!first.current && SECTIONS.some((item) => item.id === asked)) setSection(asked);
    first.current = false;
    panelRef.current?.querySelector(`.settings-nav-item[data-section="${CSS.escape(asked)}"]`)?.focus({ preventScroll: true });
  }, [asked, at]);

  const customize = useCallback(() => {
    settle();
    onCustomize();
  }, [settle, onCustomize]);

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

  if (phone && !section) {
    return (
      <nav className="phone-settings" aria-label="Settings">
        {PHONE_SECTIONS.map(({ id, label, icon: Icon }) => (
          <button key={id} type="button" className="phone-row" onClick={() => phone.open(id)}>
            <Icon className="phone-row-icon" aria-hidden="true" />
            <span className="phone-row-title">{label}</span>
            <IconChevronRight className="phone-row-more" aria-hidden="true" />
          </button>
        ))}
      </nav>
    );
  }

  return (
    <div className="settings-tab" role="region" aria-label="Settings" ref={panelRef}>
      {!phone && <Nav section={section} setSection={setSection} vimKeys={view.vimKeys} />}
      <div className="settings-scroll" key={section}>
        <div className="settings-page">
          {!phone && <h2 className="settings-title">{sectionLabel(section)}</h2>}
          {section === 'appearance' && <Appearance settings={view} update={change} onCustomize={phone ? null : customize} />}
          {section === 'editor' && <EditorSettings settings={view} update={change} />}
          {section === 'vaults' && <Vaults vaults={vaults} currentId={currentVaultId} actions={actions} settings={view} update={change} />}
          {section === 'sync' && hosted && <ServerSync parts={SYNC_PARTS} />}
          {section === 'sync' && !hosted && (
            <SyncSettings vaults={vaults} currentId={currentVaultId} parts={SYNC_PARTS} onResolve={onResolveConflicts} vaultActions={vaultActions} />
          )}
          {section === 'backups' && notes && <BackupSettings vaults={vaults} currentId={currentVaultId} parts={SYNC_PARTS} {...notes} />}
          {section === 'agents' && <Agents vaults={vaults} />}
          {section === 'shortcuts' && <Shortcuts settings={view} update={change} />}
          {section === 'about' && <About />}
        </div>
      </div>
    </div>
  );
}
