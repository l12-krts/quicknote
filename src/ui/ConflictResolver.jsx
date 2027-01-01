// Sync conflicts of a vault: notes both devices changed in the same lines.
// Each shows this device's text beside the other device's, and is settled
// by keeping one, keeping both (the other as "Title (conflict)"), or
// editing a merge (both versions between conflict markers to start with).
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { backend } from '../lib/backend.js';
import { diffBlocks, hasConflictMarkers, merge3 } from '../lib/merge3.js';
import { encodeNoteFile, noteLocation, parseNoteFile } from '../lib/noteFile.js';
import { mergeMeta } from '../lib/sync/noteMerge.js';
import { isNote } from '../lib/sync/paths.js';
import { timeAgo } from '../lib/sync/statusText.js';
import { toast } from '../lib/toast.js';
import { syncManager } from '../lib/sync/manager.js';
import { confirmDialog } from './Dialog.jsx';
import { IconClose, IconMerge, IconNote } from './icons.js';

const EXIT_MS = 150;
// Unchanged stretches longer than this are folded to their edges.
const CONTEXT_LINES = 2;

const errorText = (error) => String(error?.message || error);

function split(path, raw) {
  if (raw == null) return { meta: {}, content: null };
  if (!isNote(path)) return { meta: {}, content: raw };
  const { meta, content } = parseNoteFile(raw);
  return { meta, content };
}

const stripBreak = (line) => line.replace(/\r?\n$/, '');

function Lines({ lines, kind }) {
  return lines.map((line, index) => (
    <div key={index} className={`diff-line${kind ? ` is-${kind}` : ''}`}>{stripBreak(line) || ' '}</div>
  ));
}

// This device's text beside the other's, changed lines marked.
function SideBySide({ ours, theirs }) {
  const blocks = useMemo(() => diffBlocks(ours ?? '', theirs ?? ''), [ours, theirs]);
  return (
    <div className="diff" role="table" aria-label="Differences">
      {blocks.map((block, index) => {
        if (block.kind === 'same') {
          const fold = block.a.length > CONTEXT_LINES * 2 + 1;
          const head = fold ? block.a.slice(0, index === 0 ? 0 : CONTEXT_LINES) : block.a;
          const tail = fold ? block.a.slice(index === blocks.length - 1 ? block.a.length : block.a.length - CONTEXT_LINES) : [];
          const hidden = block.a.length - head.length - tail.length;
          return (
            <div key={index} className="diff-row is-same" role="row">
              <div className="diff-cell" role="cell"><Lines lines={head} />{hidden > 0 && <div className="diff-fold">{hidden} unchanged {hidden === 1 ? 'line' : 'lines'}</div>}<Lines lines={tail} /></div>
              <div className="diff-cell" role="cell"><Lines lines={head} />{hidden > 0 && <div className="diff-fold">{hidden} unchanged {hidden === 1 ? 'line' : 'lines'}</div>}<Lines lines={tail} /></div>
            </div>
          );
        }
        return (
          <div key={index} className="diff-row is-changed" role="row">
            <div className="diff-cell is-ours" role="cell">{block.a.length ? <Lines lines={block.a} kind="ours" /> : <div className="diff-line is-empty" />}</div>
            <div className="diff-cell is-theirs" role="cell">{block.b.length ? <Lines lines={block.b} kind="theirs" /> : <div className="diff-line is-empty" />}</div>
          </div>
        );
      })}
    </div>
  );
}

function Detail({ vaultId, conflict: latest, onDone }) {
  // As it's shown: the other device may change the note again meanwhile.
  const [conflict, setConflict] = useState(latest);
  const [ours, setOurs] = useState(undefined); // raw text, null when deleted here
  const [editing, setEditing] = useState(null); // the merge being edited
  const [busy, setBusy] = useState(false);
  const editorRef = useRef(null);

  useEffect(() => {
    let alive = true;
    backend.readText(vaultId, latest.path).catch(() => null).then((text) => {
      if (!alive) return;
      setOurs(text);
      setConflict(latest);
      if (latest.theirs.hash === conflict.theirs.hash) return;
      // A merge being written stays, with the other's new changes in it.
      const before = split(latest.path, conflict.theirs.text).content ?? '';
      const after = split(latest.path, latest.theirs.text).content ?? '';
      setEditing((now) => (now === null ? null : merge3(before, now, after).text));
    });
    return () => {
      alive = false;
    };
  }, [vaultId, latest.key, latest.theirs.rev, latest.theirs.hash]);

  useEffect(() => {
    if (editing !== null) editorRef.current?.focus();
  }, [editing !== null]);

  if (ours === undefined) return <div className="resolver-detail" />;
  const mine = split(conflict.path, ours);
  const other = split(conflict.path, conflict.theirs.text);
  const base = split(conflict.path, conflict.base?.text ?? '');
  const who = conflict.theirs.deviceName || (conflict.theirs.local ? 'Another app' : 'Other device');
  const { title } = noteLocation(conflict.path);

  const run = async (choice, text) => {
    setBusy(true);
    try {
      await syncManager.resolve(vaultId, conflict.key, choice, text, conflict.theirs.hash);
      onDone(choice);
    } catch (error) {
      toast(errorText(error), { tone: 'error' });
      setBusy(false);
    }
  };

  const startEdit = () => {
    const merged = merge3(base.content ?? '', mine.content ?? '', other.content ?? '');
    setEditing(merged.text);
  };

  const saveEdit = async () => {
    if (hasConflictMarkers(editing)) {
      const ok = await confirmDialog({
        title: 'Save with conflict markers?',
        message: 'The <<<<<<< and >>>>>>> lines are still in the text.',
        confirm: 'Save anyway'
      });
      if (!ok) return;
    }
    const text = isNote(conflict.path) ? encodeNoteFile({ ...mergeMeta(base.meta, mine.meta, other.meta), updatedAt: new Date().toISOString() }, editing) : editing;
    run('text', text);
  };

  return (
    <div className="resolver-detail">
      <header className="resolver-detail-header">
        <div className="resolver-detail-title">{title}</div>
        <div className="resolver-detail-path">{conflict.path}</div>
      </header>
      {editing === null ? (
        <>
          <div className="resolver-columns" aria-hidden="true">
            <div className="resolver-column-label is-ours">This device{ours === null ? ' · deleted' : ''}</div>
            <div className="resolver-column-label is-theirs">{who}{conflict.theirs.updated ? ` · ${timeAgo(conflict.theirs.updated)}` : ''}</div>
          </div>
          <div className="resolver-scroll">
            <SideBySide ours={mine.content} theirs={other.content} />
          </div>
        </>
      ) : (
        <div className="resolver-edit">
          <textarea
            ref={editorRef}
            className="resolver-textarea"
            aria-label="Merged text"
            value={editing}
            spellCheck={false}
            onChange={(event) => setEditing(event.target.value)}
          />
        </div>
      )}
      <footer className="resolver-actions">
        {editing === null ? (
          <>
            <button type="button" className="button" disabled={busy} onClick={() => run('ours')}>Keep this device’s</button>
            <button type="button" className="button" disabled={busy} onClick={() => run('theirs')}>Keep other’s</button>
            <button type="button" className="button" disabled={busy} onClick={() => run('both')}>Keep both</button>
            <span className="resolver-actions-spacer" />
            <button type="button" className="button button-primary" disabled={busy} onClick={startEdit}><IconMerge /> Edit merged</button>
          </>
        ) : (
          <>
            <span className="resolver-hint">{hasConflictMarkers(editing) ? 'Edit between the markers, then remove them' : 'Ready to save'}</span>
            <span className="resolver-actions-spacer" />
            <button type="button" className="button" disabled={busy} onClick={() => setEditing(null)}>Back</button>
            <button type="button" className="button button-primary" disabled={busy} onClick={saveEdit}>Save merged</button>
          </>
        )}
      </footer>
    </div>
  );
}

export default function ConflictResolver({ vaultId, vaultName, onClose }) {
  const [conflicts, setConflicts] = useState(null);
  const [selected, setSelected] = useState(null);
  const [leaving, setLeaving] = useState(false);
  const restore = useRef(document.activeElement);

  const load = async () => {
    const list = await syncManager.conflicts(vaultId);
    setConflicts(list);
    setSelected((current) => (list.some((item) => item.key === current) ? current : list[0]?.key ?? null));
    return list;
  };

  useEffect(() => {
    load();
    return syncManager.subscribe(() => {
      syncManager.conflicts(vaultId).then((list) => {
        setConflicts((current) => (current && current.length === list.length && current.every((item, i) => item.key === list[i].key && item.theirs.rev === list[i].theirs.rev && item.theirs.hash === list[i].theirs.hash) ? current : list));
      });
    });
  }, [vaultId]);

  const close = () => {
    if (leaving) return;
    setLeaving(true);
    setTimeout(() => {
      onClose();
      if (restore.current?.isConnected) restore.current.focus?.({ preventScroll: true });
    }, EXIT_MS);
  };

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

  const done = async (choice) => {
    const list = await load();
    toast(choice === 'both' ? 'Kept both versions' : 'Conflict resolved');
    if (!list.length) close();
  };

  const current = conflicts?.find((item) => item.key === selected) || null;

  return (
    <div className={`modal-backdrop${leaving ? ' is-leaving' : ''}`} onPointerDown={(event) => event.target === event.currentTarget && close()}>
      <div className="settings resolver" role="dialog" aria-modal="true" aria-label="Sync conflicts">
        <nav className="settings-nav resolver-list">
          <div className="settings-nav-title">Conflicts{vaultName ? ` · ${vaultName}` : ''}</div>
          {conflicts?.map((item) => (
            <button
              key={item.key}
              type="button"
              className="settings-nav-item resolver-item"
              aria-current={item.key === selected ? 'page' : undefined}
              onClick={() => setSelected(item.key)}
            >
              <IconNote />
              <span className="resolver-item-text">
                <span className="resolver-item-title">{noteLocation(item.path).title}</span>
                <span className="resolver-item-meta">{item.theirs.deviceName || 'Another app'} · {timeAgo(Date.parse(item.at))}</span>
              </span>
            </button>
          ))}
          {conflicts && !conflicts.length && <p className="resolver-empty">No conflicts left.</p>}
        </nav>
        <div className="settings-content">
          <header className="settings-header">
            <h2>Resolve conflict</h2>
            <button type="button" className="icon-button" aria-label="Close" data-tip="Close" data-tip-key="Esc" onClick={close}>
              <IconClose />
            </button>
          </header>
          {current ? <Detail key={current.key} vaultId={vaultId} conflict={current} onDone={done} /> : <div className="resolver-detail" />}
        </div>
      </div>
    </div>
  );
}
