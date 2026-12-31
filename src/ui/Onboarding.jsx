// First run: where notes live (a vault), a theme, moving notes from
// Quicknote 3.0 if there are any, and a word about sync (off unless set up). Also shown when no vault can be opened
// (every vault's folder is gone), to locate one or start another.
import React, { useEffect, useState } from 'react';
import { backend, hosted } from '../lib/backend.js';
import { legacyNoteCount, migrateLegacyNotes } from '../lib/migrate.js';
import { BUILTIN_THEMES } from '../lib/themes.js';
import { toast } from '../lib/toast.js';
import VaultIcon from './VaultIcon.jsx';
import { WindowControls } from './TitleBar.jsx';
import Logo from './Logo.jsx';
import { IconCheck, IconDisk, IconFolderOpen, IconLocate, IconMerge, IconMonitor, IconMoon, IconServer, IconSun, IconSync, IconSyncOffline } from './icons.js';

function Steps({ count, at }) {
  return (
    <div className="onboarding-steps" aria-hidden="true">
      {Array.from({ length: count }, (_, index) => (
        <span key={index} className={`onboarding-step${index === at ? ' is-current' : ''}${index < at ? ' is-done' : ''}`} />
      ))}
    </div>
  );
}

function Welcome({ onNext }) {
  return (
    <div className="onboarding-panel is-centered">
      <Logo className="onboarding-logo" size={72} />
      <h1 className="onboarding-title">Welcome to Quicknote</h1>
      <p className="onboarding-lead">{hosted ? 'Fast notes in Markdown, kept on your own server.' : 'Fast notes in plain Markdown files, kept in a folder you choose.'}</p>
      <button type="button" className="button button-primary button-large" onClick={onNext} autoFocus>
        Get started
      </button>
    </div>
  );
}

function Location({ defaultPath, onCreated, existing }) {
  const [choice, setChoice] = useState('default');
  const [picked, setPicked] = useState(null);
  const [name, setName] = useState('Notes');
  const [busy, setBusy] = useState(false);

  const pick = async () => {
    try {
      const path = await backend.pickFolder();
      if (path) {
        setPicked(path);
        setChoice('custom');
        const folder = path.split(/[\\/]/).filter(Boolean).pop();
        if (folder) setName(folder);
      }
    } catch (error) {
      toast(`Couldn’t choose that folder: ${error?.message || error}`, { tone: 'error' });
    }
  };

  const create = async () => {
    setBusy(true);
    try {
      const vault = await backend.addVault(name.trim() || 'Notes', choice === 'default');
      onCreated(vault);
    } catch (error) {
      toast(`Couldn’t create the vault: ${error?.message || error}`, { tone: 'error' });
      setBusy(false);
    }
  };

  return (
    <div className="onboarding-panel">
      <h1 className="onboarding-title">Where should your notes live?</h1>
      <p className="onboarding-lead">Each note is a Markdown file in this folder (your vault). You can add more vaults later.</p>
      <div className="choice-list" role="radiogroup" aria-label="Vault location">
        <button type="button" role="radio" aria-checked={choice === 'default'} className="choice" onClick={() => setChoice('default')}>
          <span className="choice-icon"><IconDisk /></span>
          <span className="choice-text">
            <span className="choice-title">Documents folder</span>
            <span className="choice-detail">{defaultPath}</span>
          </span>
          <span className="choice-check"><IconCheck /></span>
        </button>
        <button type="button" role="radio" aria-checked={choice === 'custom'} className="choice" onClick={picked ? () => setChoice('custom') : pick}>
          <span className="choice-icon"><IconFolderOpen /></span>
          <span className="choice-text">
            <span className="choice-title">{picked ? 'Your folder' : 'Choose a folder…'}</span>
            <span className="choice-detail">{picked || 'An existing folder of Markdown notes works too'}</span>
          </span>
          {picked ? (
            <span className="choice-actions">
              <span className="button button-ghost" role="presentation" onClick={(event) => { event.stopPropagation(); pick(); }}>Change</span>
              <span className="choice-check"><IconCheck /></span>
            </span>
          ) : null}
        </button>
      </div>
      <label className="field">
        <span className="field-label">Vault name</span>
        <input className="input" value={name} onChange={(event) => setName(event.target.value)} spellCheck={false} />
      </label>
      <div className="onboarding-actions">
        {existing}
        <button type="button" className="button button-primary button-large" disabled={busy || (choice === 'custom' && !picked)} onClick={create}>
          {busy ? 'Creating…' : 'Continue'}
        </button>
      </div>
    </div>
  );
}

// In the web app a vault is on the server: all it needs is a name.
function NameVault({ onCreated, existing }) {
  const [name, setName] = useState('Notes');
  const [busy, setBusy] = useState(false);
  const create = async (event) => {
    event.preventDefault();
    setBusy(true);
    try {
      onCreated(await backend.addVault(name));
    } catch (error) {
      toast(`Couldn’t create the vault: ${error?.message || error}`, { tone: 'error' });
      setBusy(false);
    }
  };
  return (
    <form className="onboarding-panel" onSubmit={create}>
      <h1 className="onboarding-title">Name your vault</h1>
      <p className="onboarding-lead">A vault holds your notes on this server, for everyone who can sign in here. You can add more later.</p>
      <label className="field">
        <span className="field-label">Vault name</span>
        <input className="input" value={name} onChange={(event) => setName(event.target.value)} spellCheck={false} enterKeyHint="done" />
      </label>
      <div className="onboarding-actions">
        {existing}
        <button type="submit" className="button button-primary button-large" disabled={busy || !name.trim()}>
          {busy ? 'Creating…' : 'Continue'}
        </button>
      </div>
    </form>
  );
}

function ThemeStep({ settings, update, onNext }) {
  const options = [
    { id: 'dark', label: 'Dark', icon: IconMoon, theme: BUILTIN_THEMES.dark },
    { id: 'light', label: 'Light', icon: IconSun, theme: BUILTIN_THEMES.light },
    { id: 'system', label: 'System', icon: IconMonitor, theme: null }
  ];
  return (
    <div className="onboarding-panel">
      <h1 className="onboarding-title">Pick a look</h1>
      <p className="onboarding-lead">More themes, accent colors and fonts are in Settings.</p>
      <div className="onboarding-themes" role="radiogroup" aria-label="Theme">
        {options.map((option) => {
          const Icon = option.icon;
          const t = option.theme;
          return (
            <button
              key={option.id}
              type="button"
              role="radio"
              aria-checked={settings.theme === option.id}
              className="onboarding-theme"
              onClick={() => update({ theme: option.id })}
            >
              <span
                className={`onboarding-theme-preview${t ? '' : ' is-system'}`}
                style={t ? { '--p-bg': t.bg, '--p-surface': t.surface, '--p-text': t.text, '--p-muted': t.muted, '--p-accent': t.accent, '--p-border': t.border } : undefined}
              >
                <span className="theme-preview-side" />
                <span className="theme-preview-main">
                  <span className="theme-preview-line is-title" />
                  <span className="theme-preview-line" />
                  <span className="theme-preview-line is-short" />
                </span>
              </span>
              <span className="onboarding-theme-name"><Icon /> {option.label}</span>
            </button>
          );
        })}
      </div>
      <div className="onboarding-actions">
        <button type="button" className="button button-primary button-large" onClick={onNext} autoFocus>
          Continue
        </button>
      </div>
    </div>
  );
}

function Migrate({ vault, count, onDone }) {
  const [progress, setProgress] = useState(0);
  const [state, setState] = useState('idle'); // idle | running | done | error
  const [error, setError] = useState('');

  const run = async () => {
    setState('running');
    try {
      await migrateLegacyNotes(vault.id, (done) => setProgress(done));
      setState('done');
    } catch (err) {
      setError(String(err?.message || err));
      setState('error');
    }
  };

  useEffect(() => {
    run();
  }, []);

  const percent = count ? Math.round((progress / count) * 100) : 100;
  return (
    <div className="onboarding-panel">
      <h1 className="onboarding-title">{state === 'done' ? 'Your notes are here' : 'Moving your notes'}</h1>
      <p className="onboarding-lead">
        {state === 'done'
          ? `${progress} ${progress === 1 ? 'note' : 'notes'} from Quicknote 3.0 moved to “${vault.name}”. The old folder was kept as a backup.`
          : `Quicknote 3.0 kept ${count} ${count === 1 ? 'note' : 'notes'} in its own folder. They’re moving to “${vault.name}”, as Markdown.`}
      </p>
      <div className="progress" role="progressbar" aria-valuenow={percent} aria-valuemin={0} aria-valuemax={100}>
        <span className="progress-bar" style={{ transform: `scaleX(${percent / 100})` }} />
      </div>
      <div className="progress-label">{progress} of {count}</div>
      {state === 'error' && <p className="onboarding-error">Something went wrong: {error}. Nothing was deleted; you can try again.</p>}
      <div className="onboarding-actions">
        {state === 'error' && <button type="button" className="button button-large" onClick={run}>Try again</button>}
        <button type="button" className="button button-primary button-large" disabled={state === 'running'} onClick={onDone}>
          {state === 'error' ? 'Skip' : 'Open my notes'}
        </button>
      </div>
    </div>
  );
}

// Sync is recommended, never turned on here: "Set up sync" opens its
// settings once the vault is open.
function SyncStep({ onSetUp, onSkip }) {
  const points = [
    { icon: IconServer, text: 'No account, no third party' },
    { icon: IconSyncOffline, text: 'Works offline, catches up later' },
    { icon: IconMerge, text: 'Edits from two devices merge' }
  ];
  return (
    <div className="onboarding-panel">
      <div className="onboarding-sync-art" aria-hidden="true">
        <span className="onboarding-sync-device"><IconMonitor /></span>
        <span className="onboarding-sync-line" />
        <span className="onboarding-sync-hub"><IconSync /></span>
        <span className="onboarding-sync-line" />
        <span className="onboarding-sync-device"><IconMonitor /></span>
      </div>
      <h1 className="onboarding-title">Sync your notes across devices</h1>
      <p className="onboarding-lead">Self-hosted: notes go only to a server you run. Off until you set it up.</p>
      <ul className="onboarding-points">
        {points.map(({ icon: Icon, text }) => (
          <li key={text}><Icon aria-hidden="true" /> {text}</li>
        ))}
      </ul>
      <div className="onboarding-actions">
        <button type="button" className="button button-large" onClick={onSkip}>Not now</button>
        <button type="button" className="button button-primary button-large" onClick={onSetUp} autoFocus>
          Set up sync
        </button>
      </div>
    </div>
  );
}

// When vaults exist but none can be opened.
function PickVault({ vaults, onOpen, onNew }) {
  const [list, setList] = useState(vaults);
  const locate = async (vault) => {
    try {
      const path = await backend.pickFolder();
      if (!path) return;
      const moved = await backend.relocateVault(vault.id);
      setList((items) => items.map((item) => (item.id === vault.id ? { ...item, ...moved, exists: true } : item)));
    } catch (error) {
      toast(String(error?.message || error), { tone: 'error' });
    }
  };
  return (
    <div className="onboarding-panel">
      <h1 className="onboarding-title">Open a vault</h1>
      <p className="onboarding-lead">The folder of your last vault couldn’t be found. Was it moved or renamed?</p>
      <ul className="vault-list">
        {list.map((vault) => (
          <li key={vault.id} className={`vault-item${vault.exists === false ? ' is-missing' : ''}`}>
            <VaultIcon vault={vault} size={32} className="vault-mark" />
            <div className="vault-item-text">
              <div className="vault-item-name">
                {vault.name}
                {vault.exists === false && <span className="badge is-danger">Folder not found</span>}
              </div>
              <div className="vault-item-path">{vault.path}</div>
            </div>
            <div className="vault-item-actions">
              {vault.exists === false ? (
                <button type="button" className="button" onClick={() => locate(vault)}><IconLocate /> Locate…</button>
              ) : (
                <button type="button" className="button button-primary" onClick={() => onOpen(vault)}>Open</button>
              )}
            </div>
          </li>
        ))}
      </ul>
      <div className="onboarding-actions">
        <button type="button" className="button button-large" onClick={onNew}>New vault…</button>
      </div>
    </div>
  );
}

export default function Onboarding({ mode, vaultInfo, settings, update, onFinish }) {
  const firstRun = mode === 'first';
  const [step, setStep] = useState(firstRun ? 'welcome' : mode === 'pick' ? 'pick' : 'location');
  const [vault, setVault] = useState(null);
  const [legacy, setLegacy] = useState(0);

  useEffect(() => {
    legacyNoteCount().then(setLegacy);
  }, []);

  const steps = firstRun ? ['welcome', 'location', 'theme', ...(legacy ? ['migrate'] : []), ...(hosted ? [] : ['sync'])] : [];
  const finish = (target, then) => {
    update({ onboarded: true });
    onFinish(target, then);
  };

  const afterVault = (created) => {
    setVault(created);
    if (firstRun) setStep('theme');
    else if (legacy) setStep('migrate');
    else finish(created);
  };

  return (
    <div className="onboarding">
      <div className="onboarding-titlebar" data-tauri-drag-region>
        <WindowControls side="left" />
        <div className="titlebar-spacer" data-tauri-drag-region />
        <WindowControls side="right" />
      </div>
      <div className="onboarding-body">
        <div className="onboarding-card" key={step}>
          {step === 'welcome' && <Welcome onNext={() => setStep('location')} />}
          {step === 'location' && hosted && (
            <NameVault onCreated={afterVault} existing={mode === 'new' ? <button type="button" className="button button-large" onClick={() => onFinish(null)}>Cancel</button> : null} />
          )}
          {step === 'location' && !hosted && (
            <Location
              defaultPath={vaultInfo.default_path}
              onCreated={afterVault}
              existing={mode === 'new' ? <button type="button" className="button button-large" onClick={() => onFinish(null)}>Cancel</button> : null}
            />
          )}
          {step === 'theme' && <ThemeStep settings={settings} update={update} onNext={() => (hosted ? finish(vault) : setStep(legacy ? 'migrate' : 'sync'))} />}
          {step === 'migrate' && vault && <Migrate vault={vault} count={legacy} onDone={() => (firstRun ? setStep('sync') : finish(vault))} />}
          {step === 'sync' && <SyncStep onSetUp={() => finish(vault, 'sync')} onSkip={() => finish(vault)} />}
          {step === 'pick' && <PickVault vaults={vaultInfo.vaults} onOpen={finish} onNew={() => setStep('location')} />}
        </div>
        {steps.length > 1 && <Steps count={steps.length} at={Math.max(0, steps.indexOf(step))} />}
      </div>
    </div>
  );
}
