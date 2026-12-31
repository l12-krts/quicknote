// Settings → Backups (the desktop app): the folder they're kept in, the daily
// ones, one made now, and putting notes of the open vault back from one of
// them. The archives are made and read by src-tauri/src/backup.rs.
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { backend } from '../lib/backend.js';
import { compareBackup } from '../lib/backups.js';
import { timeAgo } from '../lib/sync/statusText.js';
import { toast } from '../lib/toast.js';
import { Select, Switch } from './controls.jsx';
import { confirmDialog } from './Dialog.jsx';
import { IconEye, IconFolder, IconHide, IconSearch, IconUndo, IconWarning } from './icons.js';

const FEW = 50;
const KIND = { daily: 'daily', manual: 'manual', restore: 'before a restore' };
const errorText = (error) => String(error?.message || error);
const failed = (what) => (error) => toast(`Couldn’t ${what}: ${errorText(error)}`, { tone: 'error', duration: 8000 });
const count = (n, one, many = `${one}s`) => `${n.toLocaleString()} ${n === 1 ? one : many}`;
const when = (at) => new Date(at).toLocaleString(undefined, { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });

function SavedNote({ item, busy, onRestore }) {
  const [open, setOpen] = useState(false);
  return (
    <li className="backup-note">
      <div className="backup-note-row">
        <div className="deleted-file-text">
          <span className="deleted-file-name">{item.title}</span>
          <span className="deleted-file-detail">
            {[item.folder, item.state === 'gone' ? 'Not in the vault now' : 'Different now'].filter(Boolean).join(' · ')}
          </span>
        </div>
        <button type="button" className="icon-button" aria-label={`${open ? 'Hide' : 'Show'} the text of ${item.title}`} aria-expanded={open} data-tip={open ? 'Hide text' : 'Show text'} onClick={() => setOpen(!open)}>
          {open ? <IconHide /> : <IconEye />}
        </button>
        <button type="button" className="button button-ghost" aria-label={`Restore ${item.title}`} disabled={busy} onClick={onRestore}>
          <IconUndo /> Restore
        </button>
      </div>
      {open && <pre className="backup-note-text">{item.content || 'Empty'}</pre>}
    </li>
  );
}

function Restore({ vault, store, onRestore, version }) {
  const [backups, setBackups] = useState(null);
  const [file, setFile] = useState(null);
  const [saved, setSaved] = useState(null); // { file, notes }
  const [query, setQuery] = useState('');
  const [all, setAll] = useState(false);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    const list = await backend.backups.list(vault.id);
    setBackups(list);
    setFile((current) => (list.some((item) => item.file === current) ? current : list.find((item) => item.notes != null)?.file || null));
  }, [vault.id]);
  useEffect(() => {
    load().catch(failed('list the backups'));
  }, [load, version]);

  useEffect(() => {
    if (!file) return undefined;
    let alive = true;
    backend.backups.open(vault.id, file)
      .then((notes) => alive && setSaved({ file, notes }))
      .catch((error) => alive && failed('open that backup')(error));
    return () => {
      alive = false;
    };
  }, [vault.id, file]);

  // Compared again whenever a note changes.
  const [tick, setTick] = useState(store.version);
  useEffect(() => store.subscribe(() => setTick(store.version)), [store]);
  const items = useMemo(() => (saved?.file === file && saved ? compareBackup(store, saved.notes) : null), [saved, file, store, tick]);

  if (!backups) return null;
  if (!backups.length) return <p className="settings-note">No backups of “{vault.name}” yet.</p>;
  const other = (items || []).filter((item) => item.state !== 'same');
  const q = query.trim().toLowerCase();
  const found = q ? other.filter((item) => item.path.toLowerCase().includes(q) || item.content.toLowerCase().includes(q)) : other;
  const shown = all ? found : found.slice(0, FEW);

  const restore = async (list) => {
    setBusy(true);
    try {
      await onRestore(list);
      await load();
    } catch (error) {
      failed('restore')(error);
    } finally {
      setBusy(false);
    }
  };
  const restoreAll = async () => {
    const ok = await confirmDialog({
      title: `Restore ${count(other.length, 'note')}?`,
      message: 'Their text goes back to this backup. What they say now is backed up first. Notes made since stay as they are.',
      confirm: 'Restore'
    });
    if (ok) restore(other);
  };

  return (
    <>
      <div className="backup-pick">
        <Select
          label="Backup"
          className="backup-select"
          value={file}
          onChange={setFile}
          options={backups.filter((item) => item.notes != null).map((item) => ({ value: item.file, label: `${when(item.at)} · ${KIND[item.kind]}` }))}
        />
        <button type="button" className="button button-ghost" disabled={busy || other.length < 2} onClick={restoreAll}>Restore all…</button>
      </div>
      {backups.some((item) => item.notes == null) && (
        <div className="mcp-error" role="note">
          <IconWarning aria-hidden="true" />
          <span>{count(backups.filter((item) => item.notes == null).length, 'backup')} can’t be read and {backups.filter((item) => item.notes == null).length === 1 ? 'isn’t' : 'aren’t'} listed.</span>
        </div>
      )}
      {items && other.length > 5 && (
        <div className="shortcut-filter backup-filter">
          <IconSearch aria-hidden="true" />
          <input className="input" aria-label="Find a note in this backup" placeholder="Find a note or text" value={query} spellCheck={false} onChange={(event) => setQuery(event.target.value)} />
        </div>
      )}
      {items && (
        <ul className="deleted-files">
          {shown.map((item) => <SavedNote key={`${file}:${item.path}`} item={item} busy={busy} onRestore={() => restore([item])} />)}
        </ul>
      )}
      {found.length > shown.length && <button type="button" className="button button-ghost" onClick={() => setAll(true)}>Show all {found.length.toLocaleString()}</button>}
      {items && (
        <p className="settings-note">
          {q && !found.length ? 'Nothing found. ' : ''}
          {other.length ? `${count(items.length - other.length, 'other note')} in this backup ${items.length - other.length === 1 ? 'is' : 'are'} the same now.` : `All ${count(items.length, 'note')} in this backup are the same now.`}
        </p>
      )}
    </>
  );
}

// `parts`: Row, from Settings.jsx. `store`, `flush`, `restore`: the open
// vault's notes, saving them, and putting backed-up ones back.
export default function BackupSettings({ vaults, currentId, parts, store, flush, restore }) {
  const { Row } = parts;
  const [info, setInfo] = useState(null);
  const [busy, setBusy] = useState(false);
  const [version, setVersion] = useState(0); // counts the backups made, to list them again
  const alive = useRef(true);
  const vault = vaults.find((item) => item.id === currentId);

  const read = useCallback(async () => {
    const next = await backend.backups.get();
    if (!alive.current) return;
    setInfo(next);
    setVersion((n) => n + 1);
  }, []);
  useEffect(() => {
    alive.current = true;
    read().catch(failed('read the backup settings'));
    const listening = backend.backups.onChanged(() => read().catch(() => {}));
    return () => {
      alive.current = false;
      listening.then((stop) => stop?.());
    };
  }, [read]);

  if (!info) return null;
  const status = info.vaults[currentId];

  const pick = async () => {
    try {
      const next = await backend.backups.pickFolder();
      if (next) setInfo(next);
      return next;
    } catch (error) {
      failed('use that folder')(error);
      return null;
    }
  };
  const setAuto = async (auto) => {
    if (auto && !info.folder && !(await pick())) return;
    try {
      setInfo(await backend.backups.update({ auto }));
    } catch (error) {
      failed('change that')(error);
    }
  };
  // Every vault, the open one with what was typed a moment ago.
  const backUp = async () => {
    if (!info.folder && !(await pick())) return;
    setBusy(true);
    const problems = [];
    let made = 0;
    try {
      await flush();
      for (const item of vaults.filter((one) => one.exists !== false)) {
        try {
          const result = await backend.backups.run(item.id, 'manual');
          if (result.created) made += 1;
          if (result.unread.length) problems.push(`${item.name}: ${count(result.unread.length, 'item')} couldn’t be read`);
        } catch (error) {
          problems.push(`${item.name}: ${errorText(error)}`);
        }
      }
      if (problems.length) toast(`Backup incomplete. ${problems.join('. ')}`, { tone: 'error', duration: 10000 });
      else toast(made ? `Backed up ${count(made, 'vault')}` : 'Nothing has changed since the last backup');
      await read();
    } catch (error) {
      failed('back up')(error);
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <Row label="Backup folder" info="A drive or synced folder keeps them safe if this computer fails">
        <div className="backup-folder">
          {info.folder && <span className="backup-path" title={info.folder}>{info.folder}</span>}
          {info.folder && info.exists && (
            <button type="button" className="icon-button" aria-label="Show in folder" data-tip="Show in folder" onClick={() => backend.backups.reveal().catch(failed('open the folder'))}>
              <IconFolder />
            </button>
          )}
          <button type="button" className="button" onClick={pick}>{info.folder ? 'Change…' : 'Choose folder…'}</button>
        </div>
      </Row>
      <Row label="Automatic backups" info="Once a day, kept for 30 days">
        <Switch label="Automatic backups" checked={info.auto && Boolean(info.folder)} onChange={setAuto} />
      </Row>
      <Row label="Back up now" info="All vaults. These are kept until you delete them">
        <div className="backup-folder">
          {status?.checked && <span className="backup-path">Backed up {timeAgo(status.checked)}</span>}
          <button type="button" className="button" disabled={busy} onClick={backUp}>{busy ? 'Backing up…' : 'Back up'}</button>
        </div>
      </Row>
      {info.folder && (status?.error || !info.exists) && (
        <div className="mcp-error" role="alert">
          <IconWarning aria-hidden="true" />
          <span>{info.exists ? status.error : 'The backup folder isn’t there. Is its drive connected?'}</span>
        </div>
      )}
      {!info.folder && <p className="settings-note">Backups are .zip files of your Markdown notes, without attachments. Nothing is backed up until you choose a folder.</p>}
      {info.folder && info.exists && vault && store && (
        <>
          <h3 className="settings-heading">Restore to “{vault.name}”</h3>
          <Restore key={`${vault.id}:${info.folder}`} vault={vault} store={store} onRestore={restore} version={version} />
        </>
      )}
    </>
  );
}
