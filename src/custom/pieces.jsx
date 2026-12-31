// How every piece of the interface looks and works (what kinds there are:
// catalog.js). A piece knows the zone it sits in: a bar shows it as one line,
// a column stacks it, a free area gives it a box. The same components draw
// the app's shell, the user's components and windows, and the artboards of
// Customize mode.
import React, { Component, createContext, memo, useCallback, useContext, useDeferredValue, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { noteTimestamp } from '../lib/noteFile.js';
import { countWords, searchNotes } from '../lib/search.js';
import { keyLabel, SHORTCUTS } from '../lib/shortcuts.js';
import { placeStyle } from '../lib/placing.js';
import { CANVAS_ZONE, stackZone } from '../lib/interface.js';
import { taskLabel, tasksIn } from '../lib/tasks.js';
import { clockText, greeting, isoDay, monthDays, timerText, weekdayNames, weekStartOf } from '../lib/dates.js';
import { cellAt, cellNumber, seriesOf, tablesIn } from '../lib/noteTables.js';
import { fillTemplate, usesTime } from '../lib/template.js';
import { useInterface } from '../state/interfaceStore.js';
import { actionOf, runAction } from './actions.js';
import { sizeOf, typeOf } from './catalog.js';
import { pieceIcon } from './pieceIcons.js';
import { styleCss } from './style.js';
import { useTimer } from './timer.js';
import ChartPiece from './ChartPiece.jsx';
import CodeFrame from './CodeFrame.jsx';
import GraphView from '../ui/GraphView.jsx';
import Keys from '../ui/Keys.jsx';
import NoteView, { SaveState } from '../ui/NoteView.jsx';
import { Mentions, Outline } from '../ui/NotePanels.jsx';
import SyncIndicator from '../ui/SyncIndicator.jsx';
import VaultIcon from '../ui/VaultIcon.jsx';
import { showMenu } from '../ui/Menu.jsx';
import { vaultMenuItems } from '../ui/vaultMenu.js';
import {
  IconBack, IconChevronRight, IconChevrons, IconForward, IconImage, IconPause, IconPlay, IconReset, IconSearch, IconSidebar, IconSidebarRight, IconSkip
} from '../ui/icons.js';

// What pieces need from the workspace (or a window of its own): { store,
// vault, vaults, settings, actions, activeId, editorContext, onDocChange,
// canBack, canForward, columns, filesSide, searchSize }.
export const PieceContext = createContext(null);
export const useEnv = () => useContext(PieceContext);

// Whether Customize mode may take hold of the pieces here: it finds them, and
// their zones, by data attributes. What's inside a component isn't its to move.
export const EditableContext = createContext(false);

const DepthContext = createContext(0);
const MAX_DEPTH = 6; // components in components

// The notes, rendered again when they change (typing comes first).
export function useNotes() {
  const { store } = useEnv();
  const version = useSyncExternalStore(useCallback((listener) => store.subscribe(listener), [store]), () => store.version);
  return useDeferredValue(version);
}

// Rendered again every `seconds`, on the clock's beat.
function useClock(seconds) {
  const [, tick] = useState(0);
  useEffect(() => {
    if (!seconds) return undefined;
    let timer = 0;
    const wait = () => {
      const step = seconds * 1000;
      timer = setTimeout(() => {
        tick((n) => n + 1);
        wait();
      }, step - (Date.now() % step) + 5);
    };
    wait();
    return () => clearTimeout(timer);
  }, [seconds]);
  return new Date();
}

// Per note, until its text changes (a changed note is another object).
const cached = (work) => {
  const cache = new WeakMap();
  return (note) => {
    if (!cache.has(note)) cache.set(note, work(note.content));
    return cache.get(note);
  };
};
const tasksOf = cached(tasksIn);
const tablesOf = cached(tablesIn);
const wordsOf = cached(countWords);

const real = (store) => store.list.filter((note) => !note.scratch);
const inFolder = (note, folder) => !folder || note.folder === folder || note.folder.startsWith(`${folder}/`);
const countOpenTasks = (store) => real(store).reduce((sum, note) => sum + tasksOf(note).filter((task) => !task.done).length, 0);

const clickWhere = (event) => (event.ctrlKey || event.metaKey || event.button === 1 ? 'tab' : undefined);
const isCompact = (kind) => kind === 'bar' || kind === 'row';

// ---- Frames around pieces -----------------------------------------------------------

function Card({ title, plain, kind, className = '', aside = null, children }) {
  const card = !plain && (kind === 'free' || kind === 'canvas');
  return (
    <section className={`piece-card${card ? ' is-card' : ''}${className ? ` ${className}` : ''}`} aria-label={title || undefined}>
      {(title || aside) && (
        <header className="piece-title">
          <span>{title}</span>
          {aside}
        </header>
      )}
      {children}
    </section>
  );
}

const Hint = ({ children }) => <p className="piece-hint">{children}</p>;

class Boundary extends Component {
  constructor(props) {
    super(props);
    this.state = { failed: null };
  }

  static getDerivedStateFromError(error) {
    return { failed: error };
  }

  componentDidCatch(error) {
    console.error('[Interface] A piece failed:', error);
  }

  // Edited since: another try.
  componentDidUpdate(before) {
    if (this.state.failed && before.piece !== this.props.piece) this.setState({ failed: null });
  }

  render() {
    return this.state.failed ? <Hint>This couldn’t be shown.</Hint> : this.props.children;
  }
}

// ---- Shell ------------------------------------------------------------------------------

// The files column's content, from the workspace.
export const FilesContext = createContext(null);
const Files = () => useContext(FilesContext) || <Hint>Files show in the main window.</Hint>;

function SideToggle({ props }) {
  const env = useEnv();
  const side = props.side === 'right' ? 'right' : 'left';
  const open = env.columns?.[side];
  const Icon = side === 'right' ? IconSidebarRight : IconSidebar;
  const name = env.filesSide === side ? 'files' : `${side} column`;
  return (
    <button
      type="button"
      className={`icon-button files-toggle${open ? '' : ' is-on'}`}
      aria-label={`Show or hide ${env.filesSide === side ? 'files' : `the ${name}`}`}
      aria-pressed={Boolean(open)}
      data-tip={`${open ? 'Hide' : 'Show'} ${name}`}
      data-tip-key={env.filesSide === side ? keyLabel(SHORTCUTS.toggleSidebar) : undefined}
      onClick={() => env.actions.toggleColumn(side)}
    >
      <Icon />
    </button>
  );
}

function Nav() {
  const env = useEnv();
  return (
    <div className="nav-buttons">
      <button type="button" className="icon-button" aria-label="Back" data-tip="Back" data-tip-key={keyLabel(SHORTCUTS.back)} disabled={!env.canBack} onClick={() => env.actions.back()}>
        <IconBack />
      </button>
      <button type="button" className="icon-button" aria-label="Forward" data-tip="Forward" data-tip-key={keyLabel(SHORTCUTS.forward)} disabled={!env.canForward} onClick={() => env.actions.forward()}>
        <IconForward />
      </button>
    </div>
  );
}

function Search({ props, zone }) {
  const env = useEnv();
  // Over the top-right tab bar it shrinks with that bar, then goes.
  const size = zone === 'end' ? env.searchSize ?? 3 : 3;
  if (size === 0) return null;
  const open = () => env.actions.openPalette();
  if (props.icon || size <= 2) {
    return (
      <button type="button" className="icon-button" aria-label="Search" data-tip="Search" data-tip-key={keyLabel(SHORTCUTS.palette)} onClick={open}>
        <IconSearch />
      </button>
    );
  }
  return (
    <button type="button" className="search-trigger" onClick={open}>
      <IconSearch />
      <span>Search</span>
      <Keys spec={SHORTCUTS.palette} small />
    </button>
  );
}

function OutlinePiece({ props, kind }) {
  const env = useEnv();
  useNotes();
  return <Card title={props.title} plain={props.plain} kind={kind}><Outline store={env.store} activeId={env.activeId} actions={env.actions} /></Card>;
}

function MentionsPiece({ props, kind }) {
  const env = useEnv();
  useNotes();
  return <Card title={props.title} plain={props.plain} kind={kind}><Mentions store={env.store} activeId={env.activeId} actions={env.actions} /></Card>;
}

function Vault({ kind }) {
  const env = useEnv();
  return (
    <button
      type="button"
      className={`vault-switcher piece-vault${isCompact(kind) ? ' is-compact' : ''}`}
      aria-haspopup="menu"
      onClick={(event) => {
        const box = event.currentTarget.getBoundingClientRect();
        showMenu(box, vaultMenuItems(env.vault, env.vaults, env.actions), { trigger: event.currentTarget, minWidth: box.width });
      }}
    >
      <VaultIcon vault={env.vault} size={isCompact(kind) ? 18 : 22} />
      <span className="vault-name">{env.vault.name}</span>
      <IconChevrons className="vault-chevrons" aria-hidden="true" />
    </button>
  );
}

function Saved() {
  const env = useEnv();
  return <span className="piece-status"><SaveState store={env.store} /></span>;
}

function Sync() {
  const env = useEnv();
  return <SyncIndicator vaultId={env.vault.id} onSettings={() => env.actions.openSettings('sync')} onResolve={() => env.actions.resolveConflicts()} />;
}

// ---- Notes ---------------------------------------------------------------------------------

function NoteRow({ note, detail, preview }) {
  const env = useEnv();
  return (
    <li>
      <button
        type="button"
        className={`piece-row${note.id === env.activeId ? ' is-active' : ''}`}
        onClick={(event) => env.actions.open(note.id, { focus: true, where: clickWhere(event) })}
        onAuxClick={(event) => event.button === 1 && env.actions.open(note.id, { where: 'tab' })}
      >
        <span className="piece-row-title">{note.title || 'Untitled'}</span>
        {detail && <span className="piece-row-detail">{detail}</span>}
        {preview && <span className="piece-row-preview">{preview}</span>}
      </button>
    </li>
  );
}

const previewOf = cached((content) => taskLabel(String(content || '').replace(/^\s*#{1,6}\s+.*$/gm, ' ').replace(/^\s*(?:[-*+>]|\d+[.)])\s+(?:\[[ xX]\]\s+)?/gm, '').replace(/\s+/g, ' ').trim().slice(0, 200)));

function NoteList({ props, kind }) {
  const env = useEnv();
  const version = useNotes();
  const limit = Math.max(1, props.limit || 8);
  const notes = useMemo(() => {
    const all = real(env.store);
    const recent = (list) => [...list].sort((a, b) => noteTimestamp(b) - noteTimestamp(a));
    if (props.source === 'pinned') return recent(all.filter((note) => note.pinned)).slice(0, limit);
    if (props.source === 'folder') return recent(all.filter((note) => inFolder(note, props.folder))).slice(0, limit);
    if (props.source === 'search') return props.query?.trim() ? searchNotes(all, props.query, { limit }).map((result) => result.note) : [];
    return recent(all).slice(0, limit);
  }, [version, env.store, props.source, props.folder, props.query, limit]);
  return (
    <Card title={props.title} plain={props.plain} kind={kind}>
      {notes.length ? (
        <ul className="piece-rows">
          {notes.map((note) => <NoteRow key={note.id} note={note} detail={props.source === 'folder' ? '' : note.folder} preview={props.preview ? previewOf(note) : ''} />)}
        </ul>
      ) : (
        <Hint>{props.source === 'pinned' ? 'Pinned notes show here.' : props.source === 'search' && !props.query?.trim() ? 'Choose what to search for.' : 'No notes.'}</Hint>
      )}
    </Card>
  );
}

const NO_PARTS = { status: false, mentions: false, handles: false };

function NotePiece({ props, kind }) {
  const env = useEnv();
  useNotes();
  const note = props.note ? env.store.get(props.note) : null;
  if (!note) return <Card plain={props.plain} kind={kind}><Hint>{props.note ? 'This note is in another vault, or gone.' : 'Choose a note to show here.'}</Hint></Card>;
  return (
    <Card plain={props.plain} kind={kind} className="is-note">
      <NoteView
        note={note}
        store={env.store}
        settings={env.settings}
        context={env.editorContext}
        parts={{ ...NO_PARTS, title: !props.hideTitle }}
        onDocChange={env.onDocChange}
        onRename={(title) => env.actions.renameNote(note.id, title)}
        onOpen={(id, options) => env.actions.open(id, { focus: true, ...options })}
      />
    </Card>
  );
}

function Capture({ props, kind }) {
  const env = useEnv();
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const save = async () => {
    if (!text.trim() || busy) return;
    setBusy(true);
    const ok = await env.actions.capture({ target: props.target, note: props.note, as: props.as, text: text.trim() });
    setBusy(false);
    if (ok) setText('');
  };
  const where = props.target === 'new' ? 'a new note' : props.target === 'note' ? env.store.get(props.note)?.title || 'a note' : 'today’s note';
  return (
    <Card title={props.title} plain={props.plain} kind={kind} className="is-capture">
      <textarea
        className="piece-capture"
        value={text}
        placeholder={`Add to ${where}…`}
        aria-label={props.title || 'Quick capture'}
        onChange={(event) => setText(event.target.value)}
        onKeyDown={(event) => {
          if (event.key !== 'Enter' || event.shiftKey || event.nativeEvent.isComposing) return;
          event.preventDefault();
          save();
        }}
      />
      <div className="piece-capture-foot">
        <span className="muted">Shift+Enter for a new line</span>
        <button type="button" className="button" disabled={!text.trim() || busy} onClick={save}>Add</button>
      </div>
    </Card>
  );
}

// ---- Tasks and calendar ------------------------------------------------------------------------

const TASKS_SHOWN = 200;
const TICK_MS = 900; // a ticked task stays a moment before it goes

function Tasks({ props, kind }) {
  const env = useEnv();
  const version = useNotes();
  const [ticked, setTicked] = useState(() => new Map()); // key -> { note, task }
  const timers = useRef(new Set());
  useEffect(() => () => timers.current.forEach(clearTimeout), []);
  const groups = useMemo(() => {
    const words = String(props.query || '').toLowerCase().split(/\s+/).filter(Boolean);
    let notes = real(env.store);
    if (props.source === 'open') notes = notes.filter((note) => note.id === env.activeId);
    else if (props.source === 'folder') notes = notes.filter((note) => inFolder(note, props.folder));
    else if (props.source === 'note') notes = notes.filter((note) => note.id === props.note);
    notes = [...notes].sort((a, b) => noteTimestamp(b) - noteTimestamp(a));
    return notes
      .map((note) => ({ note, tasks: tasksOf(note).filter((task) => (props.done || !task.done || ticked.has(`${note.id}:${task.line}:${task.text}`)) && words.every((word) => task.text.toLowerCase().includes(word))) }))
      .filter((group) => group.tasks.length);
  }, [version, env.store, props.source === 'open' ? env.activeId : null, props.source, props.folder, props.note, props.query, props.done, ticked]);
  const total = groups.reduce((sum, group) => sum + group.tasks.length, 0);
  const open = groups.reduce((sum, group) => sum + group.tasks.filter((task) => !task.done).length, 0);

  const tick = (note, task) => {
    const key = `${note.id}:${task.line}:${task.text}`;
    if (!task.done && !props.done) {
      setTicked((now) => new Map(now).set(key, true));
      const timer = setTimeout(() => {
        timers.current.delete(timer);
        setTicked((now) => {
          const next = new Map(now);
          next.delete(key);
          return next;
        });
      }, TICK_MS);
      timers.current.add(timer);
    }
    env.actions.setTask(note.id, task, !task.done);
  };

  let left = TASKS_SHOWN;
  return (
    <Card title={props.title} plain={props.plain} kind={kind} aside={open ? <span className="piece-count">{open}</span> : null}>
      {total ? (
        <div className="piece-tasks">
          {groups.map(({ note, tasks }) => {
            const shown = tasks.slice(0, Math.max(0, left));
            left -= shown.length;
            if (!shown.length) return null;
            return (
              <div key={note.id} className="piece-task-group">
                {props.source !== 'note' && props.source !== 'open' && <div className="piece-task-note">{note.title}</div>}
                {shown.map((task) => (
                  <div key={`${task.line}:${task.text}`} className={`piece-task${task.done ? ' is-done' : ''}`} style={task.depth ? { paddingLeft: Math.min(4, task.depth) * 14 } : undefined}>
                    <button type="button" role="checkbox" aria-checked={task.done} aria-label={taskLabel(task.text)} className="piece-check" onClick={() => tick(note, task)}>
                      <svg viewBox="0 0 12 12" aria-hidden="true"><path d="M2.6 6.4l2.3 2.3 4.5-5" /></svg>
                    </button>
                    <button type="button" className="piece-task-text" onClick={(event) => env.actions.openAt(note.id, task.line + 1, { where: clickWhere(event) })}>{taskLabel(task.text)}</button>
                  </div>
                ))}
              </div>
            );
          })}
          {total > TASKS_SHOWN && <Hint>And {total - TASKS_SHOWN} more.</Hint>}
        </div>
      ) : (
        <Hint>{props.source === 'open' ? 'No open tasks in this note.' : 'No open tasks. Write one as - [ ] in any note.'}</Hint>
      )}
    </Card>
  );
}

function Calendar({ props, kind }) {
  const env = useEnv();
  useNotes();
  const today = useClock(60);
  const [month, setMonth] = useState(() => ({ year: today.getFullYear(), month: today.getMonth() }));
  const weekStart = props.week === '0' || props.week === '1' ? Number(props.week) : weekStartOf(navigator.language);
  const days = useMemo(() => monthDays(month.year, month.month, weekStart), [month, weekStart]);
  const now = isoDay(today);
  const go = (by) => setMonth(({ year, month: at }) => {
    const next = new Date(year, at + by, 1);
    return { year: next.getFullYear(), month: next.getMonth() };
  });
  const name = new Intl.DateTimeFormat(undefined, { month: 'long', year: 'numeric' }).format(new Date(month.year, month.month, 1));
  const open = env.activeId && env.store.get(env.activeId);
  return (
    <Card plain={props.plain} kind={kind} className="piece-calendar">
      <header className="calendar-head">
        <button type="button" className="calendar-month" data-tip="Today" onClick={() => setMonth({ year: today.getFullYear(), month: today.getMonth() })}>{name}</button>
        <button type="button" className="icon-button is-small" aria-label="Month before" onClick={() => go(-1)}><IconChevronRight style={{ transform: 'scaleX(-1)' }} /></button>
        <button type="button" className="icon-button is-small" aria-label="Month after" onClick={() => go(1)}><IconChevronRight /></button>
      </header>
      <div className="calendar-grid">
        {weekdayNames(weekStart).map((day, i) => <span key={i} className="calendar-weekday" aria-hidden="true">{day}</span>)}
        {days.map((day) => {
          const note = env.store.byPath(env.actions.dailyPath(day.iso));
          return (
            <button
              key={day.iso}
              type="button"
              className={`calendar-day${day.inMonth ? '' : ' is-out'}${day.iso === now ? ' is-today' : ''}${note ? ' has-note' : ''}${note && note.id === open?.id ? ' is-open' : ''}`}
              aria-label={`${day.iso}${note ? ', has a note' : ''}`}
              aria-current={day.iso === now ? 'date' : undefined}
              onClick={(event) => env.actions.openDaily(day.iso, { where: clickWhere(event) })}
            >
              {day.day}
            </button>
          );
        })}
      </div>
    </Card>
  );
}

// ---- Info and focus --------------------------------------------------------------------------------

const hour12 = (hours) => (hours === '12' ? true : hours === '24' ? false : null);

function Clock({ props, kind }) {
  const now = useClock(props.seconds ? 1 : 60);
  const time = clockText(now, { seconds: Boolean(props.seconds), hour12: hour12(props.hours) });
  if (isCompact(kind)) {
    return (
      <time className="piece-line is-number">
        {props.date && <span className="muted">{new Intl.DateTimeFormat(undefined, { weekday: 'short', day: 'numeric', month: 'short' }).format(now)}</span>}
        {time}
      </time>
    );
  }
  return (
    <Card plain={props.plain} kind={kind} className="is-centered">
      <time className="piece-clock">{time}</time>
      {props.date && <span className="muted">{new Intl.DateTimeFormat(undefined, { weekday: 'long', day: 'numeric', month: 'long' }).format(now)}</span>}
    </Card>
  );
}

function useOpenWords() {
  const env = useEnv();
  useNotes();
  const note = env.activeId ? env.store.get(env.activeId) : null;
  return note ? wordsOf(note) : null;
}

function Words({ props }) {
  const counts = useOpenWords();
  if (!counts) return <span className="piece-line muted">No note open</span>;
  return (
    <span className="piece-line muted is-number">
      {counts.words.toLocaleString()} {counts.words === 1 ? 'word' : 'words'}
      {props.chars ? ` · ${counts.chars.toLocaleString()} characters` : ''}
    </span>
  );
}

function Goal({ props, kind }) {
  const counts = useOpenWords();
  const goal = Math.max(1, props.goal || 500);
  const words = counts?.words || 0;
  const share = Math.min(1, words / goal);
  const bar = <span className={`piece-meter${share >= 1 ? ' is-full' : ''}`} role="progressbar" aria-label="Writing goal" aria-valuenow={words} aria-valuemin={0} aria-valuemax={goal}><span style={{ transform: `scaleX(${share})` }} /></span>;
  if (isCompact(kind)) return <span className="piece-line is-number" data-tip={`${words.toLocaleString()} of ${goal.toLocaleString()} words`}>{bar}{Math.floor(share * 100)}%</span>;
  return (
    <Card plain={props.plain} kind={kind} className="is-centered">
      <span className="piece-figure">{words.toLocaleString()}</span>
      <span className="muted">of {goal.toLocaleString()} words</span>
      {bar}
    </Card>
  );
}

function Timer({ piece, props, kind }) {
  const timer = useTimer(piece.id, { work: Math.max(1, props.work || 25), rest: Math.max(1, props.rest || 5) });
  const toggle = (
    <button type="button" className="icon-button is-small" aria-label={timer.running ? 'Pause' : 'Start'} onClick={timer.toggle}>
      {timer.running ? <IconPause /> : <IconPlay />}
    </button>
  );
  if (isCompact(kind)) return <span className="piece-line is-number">{toggle}{timerText(timer.left)}</span>;
  return (
    <Card plain={props.plain} kind={kind} className="is-centered piece-timer">
      <span className="piece-timer-phase">{timer.phase === 'work' ? 'Focus' : 'Break'}</span>
      <span className="piece-clock" role="timer">{timerText(timer.left)}</span>
      <span className="piece-meter"><span style={{ transform: `scaleX(${1 - timer.left / timer.total})` }} /></span>
      <div className="piece-timer-buttons">
        <button type="button" className="icon-button is-small" aria-label="Start over" data-tip="Start over" onClick={timer.reset}><IconReset /></button>
        <button type="button" className="button" onClick={timer.toggle}>{timer.running ? 'Pause' : 'Start'}</button>
        <button type="button" className="icon-button is-small" aria-label="Skip" data-tip={timer.phase === 'work' ? 'To the break' : 'Back to focus'} onClick={timer.skip}><IconSkip /></button>
      </div>
    </Card>
  );
}

// ---- Charts and web -----------------------------------------------------------------------------------

function useTable(props) {
  const env = useEnv();
  useNotes();
  const note = props.note ? env.store.get(props.note) : null;
  const tables = note ? tablesOf(note) : [];
  return { note, table: tables.find((table) => table.name === props.table) || tables[0] || null };
}

function Chart({ props, kind }) {
  const { note, table } = useTable(props);
  const items = useMemo(() => (table ? seriesOf(table, { labels: props.labels ?? 0, values: props.values ?? null }) : []), [table, props.labels, props.values]);
  const hint = !props.note ? 'Choose a note with a table.' : !note ? 'This note is in another vault, or gone.' : !table ? `No table in “${note.title}”.` : !items.length ? 'No numbers in this table.' : '';
  return (
    <Card title={props.title} plain={props.plain} kind={kind} className="is-chart">
      {hint ? <Hint>{hint}</Hint> : <ChartPiece items={items} as={props.as} label={props.title || table.name} />}
    </Card>
  );
}

function Value({ props, kind }) {
  const env = useEnv();
  const { note, table } = useTable(props);
  const cell = cellAt(table, props.cell);
  const number = cell !== null && /^[-+]?[\d.,\s]+$/.test(cell) ? cellNumber(cell) : null;
  const text = cell === null || cell === '' ? '—' : number !== null ? number.toLocaleString() : cell;
  const go = () => note && env.actions.open(note.id, { focus: true });
  if (isCompact(kind)) {
    return <button type="button" className="piece-line is-number is-button" disabled={!note} onClick={go}>{props.title && <span className="muted">{props.title}</span>}{text}</button>;
  }
  return (
    <Card plain={props.plain} kind={kind} className="is-centered">
      <button type="button" className="piece-value" disabled={!note} onClick={go}>
        <span className="piece-figure">{text}</span>
        {(props.title || !note) && <span className="muted">{props.title || 'Choose a cell'}</span>}
      </button>
    </Card>
  );
}

function Graph({ props, kind }) {
  const env = useEnv();
  useNotes();
  return <Card plain={props.plain} kind={kind} className="is-graph"><GraphView store={env.store} activeId={env.activeId} onOpen={(id, options) => env.actions.open(id, { focus: true, ...options })} /></Card>;
}

function Web({ props, kind }) {
  let url = null;
  try {
    const parsed = new URL(props.url || '');
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') url = parsed.href;
  } catch {
    // Not an address yet.
  }
  if (!url) return <Card kind={kind}><Hint>{props.url ? 'That isn’t a web address.' : 'Give it an address, like https://example.com.'}</Hint></Card>;
  return <iframe className="piece-web" src={url} title={url} loading="lazy" sandbox="allow-scripts allow-same-origin allow-forms allow-popups" referrerPolicy="no-referrer" />;
}

// ---- Basic parts ------------------------------------------------------------------------------------------

function useTemplate(text) {
  const env = useEnv();
  useNotes();
  const now = useClock(usesTime(text) ? 60 : 0);
  if (!text || !text.includes('{')) return text || '';
  const { store } = env;
  const note = env.activeId ? store.get(env.activeId) : null;
  const date = (options) => new Intl.DateTimeFormat(undefined, options).format(now);
  return fillTemplate(text, {
    time: () => clockText(now),
    date: () => date({ day: 'numeric', month: 'long', year: 'numeric' }),
    weekday: () => date({ weekday: 'long' }),
    greeting: () => greeting(now),
    note: () => note?.title || '',
    folder: () => note?.folder || '',
    words: () => (note ? wordsOf(note).words.toLocaleString() : '0'),
    vault: () => env.vault.name,
    notes: () => real(store).length.toLocaleString(),
    tasks: () => countOpenTasks(store).toLocaleString()
  });
}

function Text({ piece, props, kind }) {
  const env = useEnv();
  const text = useTemplate(props.text);
  const acts = Boolean(actionOf(props.action));
  const Tag = acts ? 'button' : 'span';
  return (
    <Tag
      {...(acts ? { type: 'button', onClick: () => runAction(env.actions, props.action) } : {})}
      className={`piece-text${isCompact(kind) ? ' is-compact' : ''}${acts ? ' is-button' : ''}`}
      style={styleCss(piece.style)}
    >
      {text || '\u200b'}
    </Tag>
  );
}

function ButtonPiece({ piece, props }) {
  const env = useEnv();
  const text = useTemplate(props.text);
  const Icon = pieceIcon(props.icon);
  const label = text || actionOf(props.action)?.label || 'Button';
  return (
    <button
      type="button"
      className={`button piece-button${props.look === 'primary' ? ' button-primary' : props.look === 'ghost' ? ' button-ghost' : ''}${text ? '' : ' is-icon'}`}
      style={styleCss(piece.style)}
      aria-label={label}
      data-tip={text ? undefined : label}
      onClick={() => runAction(env.actions, props.action)}
    >
      {Icon && <Icon aria-hidden="true" />}
      {text && <span>{text}</span>}
    </button>
  );
}

const INPUT_HINTS = { search: 'Search notes…', new: 'New note…', daily: 'Add to today’s note…', note: 'Add to a note…' };

function InputPiece({ piece, props }) {
  const env = useEnv();
  const [text, setText] = useState('');
  const submit = async () => {
    const value = text.trim();
    if (!value) return;
    if (props.does === 'search') {
      env.actions.focusSearch(value);
      setText('');
    } else if (await env.actions.capture({ target: props.does === 'new' ? 'new' : props.does, note: props.note, as: props.task ? 'task' : 'text', text: value })) setText('');
  };
  const hint = props.placeholder || INPUT_HINTS[props.does] || '';
  return (
    <input
      className="input piece-input"
      style={styleCss(piece.style)}
      value={text}
      placeholder={hint}
      aria-label={hint || 'Input'}
      onChange={(event) => setText(event.target.value)}
      onKeyDown={(event) => {
        if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
          event.preventDefault();
          submit();
        }
      }}
    />
  );
}

function ImagePiece({ piece, props }) {
  const env = useEnv();
  const [url, setUrl] = useState('');
  useNotes();
  const path = props.file && env.store.hasFile(props.file) ? props.file : '';
  useEffect(() => {
    let alive = true;
    if (!path) setUrl('');
    else Promise.resolve(env.editorContext.assetUrl(path)).then((next) => alive && setUrl(next || '')).catch(() => alive && setUrl(''));
    return () => {
      alive = false;
    };
  }, [path, env.store]);
  const acts = Boolean(actionOf(props.action));
  const Tag = acts ? 'button' : 'div';
  return (
    <Tag className="piece-image" style={styleCss(piece.style)} {...(acts ? { type: 'button', 'aria-label': actionOf(props.action).label, onClick: () => runAction(env.actions, props.action) } : {})}>
      {url ? <img src={url} alt="" draggable={false} style={{ objectFit: props.fit === 'contain' ? 'contain' : 'cover' }} /> : <span className="piece-image-empty"><IconImage aria-hidden="true" />{props.file ? 'Not in this vault' : 'Choose an image'}</span>}
    </Tag>
  );
}

function Stack({ piece, props }) {
  const row = props.direction === 'row';
  return (
    <Zone
      id={stackZone(piece.id)}
      kind="stack"
      pieces={piece.children || []}
      inside={row ? 'row' : 'column'}
      className={`piece-stack${row ? ' is-row' : ''}`}
      style={{ ...styleCss(piece.style), alignItems: { start: 'flex-start', center: 'center', end: 'flex-end' }[props.across] || (row ? 'center' : 'stretch') }}
    />
  );
}

const Box = ({ piece }) => <div className="piece-box" style={styleCss(piece.style)} />;
const Divider = ({ kind }) => <div className={`piece-divider${isCompact(kind) ? ' is-upright' : ''}`} role="separator" />;
const Spacer = () => null;

function Code({ props, kind }) {
  const env = useEnv();
  const version = useNotes();
  if (!props.html && !props.js) return <Card kind={kind}><Hint>Write its HTML, CSS and JavaScript.</Hint></Card>;
  return <CodeFrame code={{ html: props.html || '', css: props.css || '', js: props.js || '' }} store={env.store} version={version} activeId={env.activeId} />;
}

function Custom({ props }) {
  const doc = useInterface((store) => (props.component ? store.doc('component', props.component) : null));
  const depth = useContext(DepthContext);
  if (!doc) return <Hint>This component is gone.</Hint>;
  if (depth >= MAX_DEPTH) return null;
  return (
    <DepthContext.Provider value={depth + 1}>
      <EditableContext.Provider value={false}>
        <Canvas doc={doc} className="is-component" />
      </EditableContext.Provider>
    </DepthContext.Provider>
  );
}

const PIECES = {
  files: Files,
  sideToggle: SideToggle,
  nav: Nav,
  search: Search,
  outline: OutlinePiece,
  mentions: MentionsPiece,
  vault: Vault,
  saved: Saved,
  sync: Sync,
  notes: NoteList,
  note: NotePiece,
  capture: Capture,
  tasks: Tasks,
  calendar: Calendar,
  clock: Clock,
  words: Words,
  goal: Goal,
  timer: Timer,
  chart: Chart,
  value: Value,
  graph: Graph,
  web: Web,
  text: Text,
  button: ButtonPiece,
  input: InputPiece,
  image: ImagePiece,
  stack: Stack,
  box: Box,
  divider: Divider,
  spacer: Spacer,
  code: Code,
  custom: Custom
};

// ---- Pieces in their zones -----------------------------------------------------------------------------------

// The box of a piece in its zone. In a list the size is the content's (or the
// rest of a column, for the pieces that fill it) unless it was given one.
function frameStyle(piece, kind, component) {
  if (kind === 'free' || kind === 'canvas') {
    const { w, h } = sizeOf(piece, component);
    return placeStyle(piece.place, w, h);
  }
  const style = {};
  if (isCompact(kind)) {
    if (piece.w != null) style.width = piece.w;
    else if (component) style.width = component.width;
    if (component) style.height = `min(100%, ${piece.h ?? component.height}px)`;
    else if (kind === 'row' && piece.h != null) style.height = piece.h;
  } else {
    const h = piece.h ?? component?.height;
    if (h != null) style.height = h;
    if (kind === 'stack' && piece.w != null) style.width = piece.w;
  }
  return style;
}

export const PieceView = memo(function PieceView({ piece, kind, zone }) {
  const editable = useContext(EditableContext);
  const component = useInterface((store) => (piece.type === 'custom' ? store.doc('component', piece.props.component) : null));
  const Body = PIECES[piece.type];
  if (!Body) return null; // from a later version
  const entry = typeOf(piece.type);
  const inList = kind !== 'free' && kind !== 'canvas';
  const fills = inList && !isCompact(kind) && entry.fill && piece.h == null;
  return (
    <div
      className={`piece is-${piece.type}${fills ? ' is-filling' : ''}`}
      style={frameStyle(piece, kind, component)}
      {...(editable ? { 'data-piece': piece.id, 'data-type': piece.type } : {})}
      {...(TOP_BAR.includes(zone) ? { 'data-tauri-drag-region': '' } : {})}
    >
      <Boundary piece={piece}>
        <Body piece={piece} props={piece.props} kind={kind} zone={zone} />
      </Boundary>
    </div>
  );
});

// The empty parts of the top bar move the window.
const TOP_BAR = ['start', 'center', 'end'];

// `inside`: how a stack lays its pieces out ('row' or 'column').
export function Zone({ id, kind, pieces, inside = kind, className = '', style, children = null }) {
  const editable = useContext(EditableContext);
  return (
    <div className={`zone is-${inside}${className ? ` ${className}` : ''}`} style={style} {...(editable ? { 'data-zone': id, 'data-kind': kind } : {})} {...(TOP_BAR.includes(id) ? { 'data-tauri-drag-region': '' } : {})}>
      {pieces.map((piece) => <PieceView key={piece.id} piece={piece} kind={inside === 'row' ? 'row' : kind} zone={id} />)}
      {children}
    </div>
  );
}

// A component's or a window's pieces, placed freely.
export function Canvas({ doc, className = '' }) {
  return <Zone id={CANVAS_ZONE} kind="canvas" pieces={doc.zones[CANVAS_ZONE]} className={`canvas${className ? ` ${className}` : ''}`} style={styleCss(doc.style)} />;
}
