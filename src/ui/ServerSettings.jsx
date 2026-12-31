// What Settings has only in the web app (see lib/web): how a computer's
// Quicknote syncs with this server, and the files deleted lately. Row,
// KeyField and useCopy come from Settings.jsx, as for SyncSettings.jsx.
import React, { useCallback, useEffect, useState } from 'react';
import { backend } from '../lib/backend.js';
import { isNotePath, noteLocation } from '../lib/noteFile.js';
import { timeAgo } from '../lib/sync/statusText.js';
import { toast } from '../lib/toast.js';
import { IconCheck, IconCopy, IconUndo } from './icons.js';

const FEW = 8;
const errorText = (error) => String(error?.message || error);

export function ServerSync({ parts }) {
  const { Row, KeyField, useCopy } = parts;
  const [key, setKey] = useState('');
  const [copied, copy] = useCopy();
  useEffect(() => {
    let alive = true;
    backend.serverKey().then((value) => alive && setKey(value)).catch((error) => toast(`Couldn’t read the key: ${errorText(error)}`, { tone: 'error' }));
    return () => {
      alive = false;
    };
  }, []);
  return (
    <>
      <h3 className="settings-heading">Connect the desktop app</h3>
      <Row label="Server address">
        <div className="mcp-key">
          <code className="mcp-key-value is-revealed">{location.origin}</code>
          <button type="button" className={`icon-button${copied === 'url' ? ' is-copied' : ''}`} aria-label="Copy address" data-tip={copied === 'url' ? 'Copied' : 'Copy'} onClick={() => copy('url', location.origin)}>
            {copied === 'url' ? <IconCheck /> : <IconCopy />}
          </button>
        </div>
      </Row>
      <Row label="Access key" info="Whoever has it can read and change every vault">
        <KeyField value={key} label="Access key" />
      </Row>
      <ol className="settings-steps">
        <li>In Quicknote on your computer, open Settings → Sync and turn it on.</li>
        <li>Enter this address and key.</li>
        <li>Choose which vault here each of your vaults syncs with.</li>
      </ol>
      <p className="settings-note">Nothing to set up in the browser: notes are saved on this server as you type.</p>
    </>
  );
}

export function DeletedFiles({ vault }) {
  const [files, setFiles] = useState(null);
  const [all, setAll] = useState(false);
  const [busy, setBusy] = useState(null);

  const load = useCallback(async () => {
    try {
      setFiles(await backend.deletedFiles(vault.id));
    } catch (error) {
      setFiles((current) => current || []);
      toast(`Couldn’t read the deleted files: ${errorText(error)}`, { tone: 'error' });
    }
  }, [vault.id]);
  useEffect(() => {
    load();
  }, [load]);

  const restore = async (file) => {
    setBusy(file.path);
    try {
      const path = await backend.restoreDeleted(vault.id, file);
      toast(`“${noteLocation(path).title}” is back`);
      await load();
    } catch (error) {
      toast(`Couldn’t restore: ${errorText(error)}`, { tone: 'error' });
    } finally {
      setBusy(null);
    }
  };

  if (!files) return null;
  const shown = all ? files : files.slice(0, FEW);
  return (
    <>
      <h3 className="settings-heading">Recently deleted from {vault.name}</h3>
      {!files.length && <p className="settings-note">Nothing here. Deleted notes can be brought back for a while.</p>}
      <ul className="deleted-files">
        {shown.map((file) => {
          const { title, folder } = noteLocation(file.path);
          return (
            <li key={file.path}>
              <div className="deleted-file-text">
                <span className="deleted-file-name">{isNotePath(file.path) ? title : file.path.split('/').pop()}</span>
                <span className="deleted-file-detail">{[folder, timeAgo(file.updated), file.deviceName].filter(Boolean).join(' · ')}</span>
              </div>
              <button type="button" className="button button-ghost" disabled={busy === file.path} onClick={() => restore(file)}>
                <IconUndo /> Restore
              </button>
            </li>
          );
        })}
      </ul>
      {files.length > shown.length && <button type="button" className="button" onClick={() => setAll(true)}>Show all {files.length}</button>}
    </>
  );
}
