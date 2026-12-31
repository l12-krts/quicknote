// How every piece of the interface looks and works (what kinds there are:
// catalog.js). A piece knows the zone it sits in: a bar shows it as one line,
// a column stacks it, a grid gives it cells. The same components draw
// the app's shell, the user's components and windows, and the artboards of
// Customize mode.
import React, { Component, createContext, memo, useCallback, useContext, useDeferredValue, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { noteTimestamp } from '../lib/noteFile.js';
import { countWords, searchNotes } from '../lib/search.js';
import { keyLabel, SHORTCUTS } from '../lib/shortcuts.js';
import { placeStyle } from '../lib/placing.js';
import { colsFor, gridOf, panelGrid, reflow } from '../lib/grid.js';
import { CANVAS_ZONE, gridItems, stackZone } from '../lib/interface.js';
import { createGlide } from '../lib/spring.js';
import { taskLabel, tasksIn } from '../lib/tasks.js';
import { clockText, greeting, isoDay, monthDays, timerText, weekdayNames, weekStartOf } from '../lib/dates.js';
import { cellAt, cellNumber, seriesOf, tablesIn } from '../lib/noteTables.js';
import { fillTemplate, usesTime } from '../lib/template.js';
import { useInterface } from '../state/interfaceStore.js';
import { actionOf, runAction } from './actions.js';
import { lookOf, showOf, typeOf } from './catalog.js';
import FloatChrome from './FloatChrome.jsx';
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
  IconBack, IconChevronRight, IconChevrons, IconForward, IconImage, IconPause, IconPlay, IconReset, IconSidebar, IconSidebarRight, IconSkip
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

// Its icon: the one chosen for it, else its kind's.
export const iconOf = (piece) => pieceIcon(piece.props.icon, typeOf(piece.type)?.icon);

// A small piece as its icon, its text, or both.
function Label({ piece, kind, icon: Icon = iconOf(piece), children }) {
  const show = showOf(piece, kind);
  return (
    <>
      {show !== 'text' && Icon && <Icon className="piece-icon" aria-hidden="true" />}
      {show !== 'icon' && children}
    </>
  );
}

function Card({ piece, kind, className = '', aside = null, children }) {
  const show = isCompact(kind) ? 'none' : showOf(piece, kind);
  const title = piece.props.title || typeOf(piece.type).label;
  const Icon = iconOf(piece);
  return (
    <section className={`piece-card${className ? ` ${className}` : ''}`} aria-label={title}>
      {show !== 'none' && (
        <header className="piece-title">
          {show !== 'text' && <Icon className="piece-icon" aria-hidden="true" />}
          <span>{show === 'icon' ? '' : title}</span>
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

function SideToggle({ piece, props, kind }) {
  const env = useEnv();
  const side = props.side === 'right' ? 'right' : 'left';
  const open = env.columns?.[side];
  const Icon = pieceIcon(props.icon, side === 'right' ? IconSidebarRight : IconSidebar);
  const name = env.filesSide === side ? 'files' : `${side} column`;
  return (
    <button
      type="button"
      className={`icon-button files-toggle${open ? '' : ' is-on'}${showOf(piece, kind) === 'icon' ? '' : ' has-text'}`}
      aria-label={`Show or hide ${env.filesSide === side ? 'files' : `the ${name}`}`}
      aria-pressed={Boolean(open)}
      data-tip={`${open ? 'Hide' : 'Show'} ${name}`}
      data-tip-key={env.filesSide === side ? keyLabel(SHORTCUTS.toggleSidebar) : undefined}
      onClick={() => env.actions.toggleColumn(side)}
    >
      <Label piece={piece} kind={kind} icon={Icon}><span>{name[0].toUpperCase() + name.slice(1)}</span></Label>
    </button>
  );
}

function Nav({ piece, kind }) {
  const env = useEnv();
  const button = `icon-button${showOf(piece, kind) === 'icon' ? '' : ' has-text'}`;
  return (
    <div className="nav-buttons">
      <button type="button" className={button} aria-label="Back" data-tip="Back" data-tip-key={keyLabel(SHORTCUTS.back)} disabled={!env.canBack} onClick={() => env.actions.back()}>
        <Label piece={piece} kind={kind} icon={IconBack}><span>Back</span></Label>
      </button>
      <button type="button" className={button} aria-label="Forward" data-tip="Forward" data-tip-key={keyLabel(SHORTCUTS.forward)} disabled={!env.canForward} onClick={() => env.actions.forward()}>
        <Label piece={piece} kind={kind} icon={IconForward}><span>Forward</span></Label>
      </button>
    </div>
  );
}

function Search({ piece, kind, zone }) {
  const env = useEnv();
  // Over the top-right tab bar it shrinks with that bar, then goes.
  const size = zone === 'end' ? env.searchSize ?? 3 : 3;
  if (size === 0) return null;
  const open = () => env.actions.openPalette();
  const Icon = iconOf(piece);
  if (showOf(piece, kind) === 'icon' || size <= 2) {
    return (
      <button type="button" className="icon-button" aria-label="Search" data-tip="Search" data-tip-key={keyLabel(SHORTCUTS.palette)} onClick={open}>
        <Icon />
      </button>
    );
  }
  return (
    <button type="button" className="search-trigger" onClick={open}>
      <Label piece={piece} kind={kind}><span>Search</span></Label>
      <Keys spec={SHORTCUTS.palette} small />
    </button>
  );
}

function OutlinePiece({ piece, props, kind }) {
  const env = useEnv();
  useNotes();
  return <Card piece={piece} kind={kind}><Outline store={env.store} activeId={env.activeId} actions={env.actions} /></Card>;
}

function MentionsPiece({ piece, props, kind }) {
  const env = useEnv();
  useNotes();
  return <Card piece={piece} kind={kind}><Mentions store={env.store} activeId={env.activeId} actions={env.actions} /></Card>;
}

function Vault({ piece, kind }) {
  const env = useEnv();
  const show = showOf(piece, kind);
  const Icon = pieceIcon(piece.props.icon);
  return (
    <button
      type="button"
      className={`vault-switcher piece-vault${isCompact(kind) ? ' is-compact' : ''}`}
      aria-haspopup="menu"
      aria-label={env.vault.name}
      onClick={(event) => {
        const box = event.currentTarget.getBoundingClientRect();
        showMenu(box, vaultMenuItems(env.vault, env.vaults, env.actions), { trigger: event.currentTarget, minWidth: box.width });
      }}
    >
      {show !== 'text' && (Icon ? <Icon className="piece-icon" aria-hidden="true" /> : <VaultIcon vault={env.vault} size={isCompact(kind) ? 18 : 22} />)}
      {show !== 'icon' && <span className="vault-name">{env.vault.name}</span>}
      <IconChevrons className="vault-chevrons" aria-hidden="true" />
    </button>
  );
}

function Saved({ piece, kind }) {
  const env = useEnv();
  return <span className="piece-status"><Label piece={piece} kind={kind}><SaveState store={env.store} /></Label></span>;
}

function Sync({ piece, kind }) {
  const env = useEnv();
  return <SyncIndicator show={showOf(piece, kind)} vaultId={env.vault.id} onSettings={() => env.actions.openSettings('sync')} onResolve={() => env.actions.resolveConflicts()} />;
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

function NoteList({ piece, props, kind }) {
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
    <Card piece={piece} kind={kind}>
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

function NotePiece({ piece, props, kind }) {
  const env = useEnv();
  useNotes();
  const note = props.note ? env.store.get(props.note) : null;
  if (!note) return <Card piece={piece} kind={kind}><Hint>{props.note ? 'This note is in another vault, or gone.' : 'Choose a note to show here.'}</Hint></Card>;
  return (
    <Card piece={piece} kind={kind} className="is-note">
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

function Capture({ piece, props, kind }) {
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
    <Card piece={piece} kind={kind} className="is-capture">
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

function Tasks({ piece, props, kind }) {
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
    <Card piece={piece} kind={kind} aside={open ? <span className="piece-count">{open}</span> : null}>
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

function Calendar({ piece, props, kind }) {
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
    <Card piece={piece} kind={kind} className="piece-calendar">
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

function Clock({ piece, props, kind }) {
  const now = useClock(props.seconds ? 1 : 60);
  const time = clockText(now, { seconds: Boolean(props.seconds), hour12: hour12(props.hours) });
  if (isCompact(kind)) {
    return (
      <time className="piece-line is-number">
        <Label piece={piece} kind={kind} />
        {props.date && <span className="muted">{new Intl.DateTimeFormat(undefined, { weekday: 'short', day: 'numeric', month: 'short' }).format(now)}</span>}
        {time}
      </time>
    );
  }
  return (
    <Card piece={piece} kind={kind} className="is-centered">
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

function Words({ piece, props, kind }) {
  const counts = useOpenWords();
  if (!counts) return <span className="piece-line muted">No note open</span>;
  return (
    <span className="piece-line muted is-number">
      <Label piece={piece} kind={kind} />
      {counts.words.toLocaleString()}
      {showOf(piece, kind) !== 'icon' && ` ${counts.words === 1 ? 'word' : 'words'}`}
      {props.chars ? ` · ${counts.chars.toLocaleString()}${showOf(piece, kind) === 'icon' ? '' : ' characters'}` : ''}
    </span>
  );
}

function Goal({ piece, props, kind }) {
  const counts = useOpenWords();
  const goal = Math.max(1, props.goal || 500);
  const words = counts?.words || 0;
  const share = Math.min(1, words / goal);
  const bar = <span className={`piece-meter${share >= 1 ? ' is-full' : ''}`} role="progressbar" aria-label="Writing goal" aria-valuenow={words} aria-valuemin={0} aria-valuemax={goal}><span style={{ transform: `scaleX(${share})` }} /></span>;
  if (isCompact(kind)) return <span className="piece-line is-number" data-tip={`${words.toLocaleString()} of ${goal.toLocaleString()} words`}><Label piece={piece} kind={kind} />{bar}{showOf(piece, kind) !== 'icon' && `${Math.floor(share * 100)}%`}</span>;
  return (
    <Card piece={piece} kind={kind} className="is-centered">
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
  if (isCompact(kind)) return <span className="piece-line is-number"><Label piece={piece} kind={kind} />{toggle}{timerText(timer.left)}</span>;
  return (
    <Card piece={piece} kind={kind} className="is-centered piece-timer">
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

function Chart({ piece, props, kind }) {
  const { note, table } = useTable(props);
  const items = useMemo(() => (table ? seriesOf(table, { labels: props.labels ?? 0, values: props.values ?? null }) : []), [table, props.labels, props.values]);
  const hint = !props.note ? 'Choose a note with a table.' : !note ? 'This note is in another vault, or gone.' : !table ? `No table in “${note.title}”.` : !items.length ? 'No numbers in this table.' : '';
  return (
    <Card piece={piece} kind={kind} className="is-chart">
      {hint ? <Hint>{hint}</Hint> : <ChartPiece items={items} as={props.as} label={props.title || table.name} />}
    </Card>
  );
}

function Value({ piece, props, kind }) {
  const env = useEnv();
  const { note, table } = useTable(props);
  const cell = cellAt(table, props.cell);
  const number = cell !== null && /^[-+]?[\d.,\s]+$/.test(cell) ? cellNumber(cell) : null;
  const text = cell === null || cell === '' ? '—' : number !== null ? number.toLocaleString() : cell;
  const go = () => note && env.actions.open(note.id, { focus: true });
  if (isCompact(kind)) {
    return <button type="button" className="piece-line is-number is-button" disabled={!note} onClick={go}><Label piece={piece} kind={kind}>{props.title && <span className="muted">{props.title}</span>}</Label>{text}</button>;
  }
  // Its label is the header here, under the number.
  const label = (props.title || !note) && showOf(piece, kind) !== 'icon' && <span className="muted">{props.title || 'Choose a cell'}</span>;
  return (
    <section className="piece-card is-centered" aria-label={props.title || 'Value'}>
      <button type="button" className="piece-value" disabled={!note} onClick={go}>
        <span className="piece-figure">{text}</span>
        <span className="piece-value-label"><Label piece={piece} kind={kind} />{label}</span>
      </button>
    </section>
  );
}

function Graph({ piece, props, kind }) {
  const env = useEnv();
  useNotes();
  return <Card piece={piece} kind={kind} className="is-graph"><GraphView store={env.store} activeId={env.activeId} onOpen={(id, options) => env.actions.open(id, { focus: true, ...options })} /></Card>;
}

function Web({ piece, props, kind }) {
  let url = null;
  try {
    const parsed = new URL(props.url || '');
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') url = parsed.href;
  } catch {
    // Not an address yet.
  }
  if (!url) return <Card piece={piece} kind={kind}><Hint>{props.url ? 'That isn’t a web address.' : 'Give it an address, like https://example.com.'}</Hint></Card>;
  return (
    <Card piece={piece} kind={kind} className="is-web">
      <iframe className="piece-web" src={url} title={url} loading="lazy" sandbox="allow-scripts allow-same-origin allow-forms allow-popups" referrerPolicy="no-referrer" />
    </Card>
  );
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
      className={`piece-text${isCompact(kind) ? ' is-compact' : ''}${acts ? ' is-button' : ''}${props.as === 'heading' ? ' is-heading' : ''}`}
      style={styleCss(piece.style)}
    >
      <Label piece={piece} kind={kind}><span>{text || '\u200b'}</span></Label>
    </Tag>
  );
}

const BUTTON_LOOKS = { ghost: ' button-ghost', subtle: ' button-subtle', accent: ' button-primary' };

function ButtonPiece({ piece, props, kind }) {
  const env = useEnv();
  const text = useTemplate(props.text);
  const show = showOf(piece, kind);
  const label = text || actionOf(props.action)?.label || 'Button';
  return (
    <button
      type="button"
      className={`button piece-button${BUTTON_LOOKS[lookOf(piece, kind)] || ''}${show === 'icon' ? ' is-icon' : ''}`}
      style={styleCss(piece.style)}
      aria-label={label}
      data-tip={show === 'icon' ? label : undefined}
      onClick={() => runAction(env.actions, props.action)}
    >
      <Label piece={piece} kind={kind}><span>{label}</span></Label>
    </button>
  );
}

const INPUT_HINTS = { search: 'Search notes…', new: 'New note…', daily: 'Add to today’s note…', note: 'Add to a note…' };

function InputPiece({ piece, props, kind }) {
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
  const Icon = showOf(piece, kind) === 'both' ? iconOf(piece) : null;
  const input = (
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
  return Icon ? <span className="piece-input-with-icon"><Icon className="piece-icon" aria-hidden="true" />{input}</span> : input;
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

function Code({ piece, props, kind }) {
  const env = useEnv();
  const version = useNotes();
  if (!props.html && !props.js) return <Card piece={piece} kind={kind}><Hint>Write its HTML, CSS and JavaScript.</Hint></Card>;
  return (
    <Card piece={piece} kind={kind}>
      <CodeFrame code={{ html: props.html || '', css: props.css || '', js: props.js || '' }} store={env.store} version={version} activeId={env.activeId} />
    </Card>
  );
}

function Custom({ props }) {
  const doc = useInterface((store) => (props.component ? store.doc('component', props.component) : null));
  const depth = useContext(DepthContext);
  if (!doc) return <Hint>This component is gone.</Hint>;
  if (depth >= MAX_DEPTH) return null;
  return (
    <DepthContext.Provider value={depth + 1}>
      <EditableContext.Provider value={false}>
        <Canvas doc={doc} kind="component" />
      </EditableContext.Provider>
    </DepthContext.Provider>
  );
}

// What floats over the notes: pieces on a grid of their own, and nothing
// around them until the pointer is there.
function Panel({ piece }) {
  const alone = piece.children.length === 1;
  return (
    <>
      <Grid id={stackZone(piece.id)} kind="panel" pieces={piece.children} grid={panelGrid(piece)} className={`is-panel${alone ? ' is-alone' : ''}`} />
      <FloatChrome panel={piece} />
    </>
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
  custom: Custom,
  panel: Panel
};

// ---- Pieces in their zones -----------------------------------------------------------------------------------

// The box of a piece in its zone. In a list the size is the content's (or the
// rest, for the pieces that fill it) unless it was given one; on a grid it's
// its cells.
function frameStyle(piece, kind, component) {
  if (piece.type === 'panel') return placeStyle(piece.place, piece.w, piece.h);
  if (isGrid(kind)) {
    const { x, y, w, h } = piece.cell;
    return { gridColumn: `${x + 1} / span ${w}`, gridRow: `${y + 1} / span ${h}` };
  }
  const style = {};
  if (isCompact(kind)) {
    if (piece.w != null) style.width = piece.w;
    else if (component && !piece.props.fill) style.width = component.width;
    if (component) style.height = `min(100%, ${piece.h ?? component.height}px)`;
    else if (kind === 'row' && piece.h != null) style.height = piece.h;
  } else {
    const h = piece.h ?? (piece.props.fill ? null : component?.height);
    if (h != null) style.height = h;
    if (kind === 'stack' && piece.w != null) style.width = piece.w;
  }
  return style;
}

const isGrid = (kind) => kind === 'grid' || kind === 'panel';

// Whether it takes the room its bar or column has left.
export function fillsIn(piece, kind) {
  if (isGrid(kind) || kind === 'float' || (isCompact(kind) ? piece.w : piece.h) != null) return false;
  return typeof piece.props.fill === 'boolean' ? piece.props.fill : Boolean(typeOf(piece.type)?.fill) && !isCompact(kind);
}

// The parts of its look every piece has, as classes (styles/custom.css).
function lookClasses(piece, kind) {
  const entry = typeOf(piece.type);
  // A panel with one piece in it looks like that piece.
  const from = piece.type === 'panel' && piece.children.length === 1 ? { ...piece.props, corners: piece.children[0].props.corners } : piece.props;
  return [
    entry.looks === false || piece.type === 'button' ? '' : `look-${lookOf(piece, kind)}`,
    from.size === 's' || from.size === 'l' ? `size-${from.size}` : '',
    from.corners === 'square' || from.corners === 'round' ? `corners-${from.corners}` : '',
    entry.shows ? `shows-${showOf(piece, kind)}` : ''
  ].filter(Boolean).join(' ');
}

export const PieceView = memo(function PieceView({ piece, kind, zone }) {
  const editable = useContext(EditableContext);
  const component = useInterface((store) => (piece.type === 'custom' ? store.doc('component', piece.props.component) : null));
  const Body = PIECES[piece.type];
  if (!Body) return null; // from a later version
  return (
    <div
      className={`piece is-${piece.type} ${lookClasses(piece, kind)}${fillsIn(piece, kind) ? ' is-filling' : ''}`}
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

// Pieces on a grid (lib/grid.js), whose cells stretch with it.
export function Grid({ id, kind, pieces, grid, className = '', style, gridRef }) {
  const editable = useContext(EditableContext);
  return (
    <div
      ref={gridRef}
      className={`zone is-grid${className ? ` ${className}` : ''}`}
      style={{ ...style, '--cols': grid.cols, '--rows': grid.rows, '--gap': `${grid.gap}px`, '--pad': `${grid.pad}px` }}
      {...(editable ? { 'data-zone': id, 'data-kind': kind } : {})}
    >
      {pieces.map((piece) => <PieceView key={piece.id} piece={piece} kind={kind} zone={id} />)}
    </div>
  );
}

// A component or a window. `fluid`: a window in use, whose pieces move to
// fewer columns when it gets too narrow for them.
export function Canvas({ doc, kind, fluid = false }) {
  const pieces = doc.zones[CANVAS_ZONE];
  const grid = gridOf(doc, kind);
  const ref = useRef(null);
  const [cols, setCols] = useState(grid.cols);
  useLayoutEffect(() => {
    const el = ref.current?.parentElement;
    if (!fluid || !el) {
      setCols(grid.cols);
      return undefined;
    }
    const measure = () => el.clientWidth && setCols(colsFor(el.clientWidth, doc.width));
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [fluid, doc.width, grid.cols]);
  const narrow = useMemo(() => {
    if (cols >= grid.cols) return null;
    const cells = reflow(gridItems(pieces), cols);
    // In the order they're read (for the keyboard as well).
    const shown = pieces.filter((piece) => cells.has(piece.id)).map((piece) => ({ ...piece, cell: cells.get(piece.id) }));
    shown.sort((a, b) => a.cell.y - b.cell.y || a.cell.x - b.cell.x);
    return { pieces: shown, rows: Math.max(1, ...shown.map(({ cell }) => cell.y + cell.h)) };
  }, [pieces, cols, grid.cols]);

  // They glide to their new places.
  const glide = useRef(null);
  if (!glide.current) glide.current = createGlide(() => new Map([...(ref.current?.children || [])].map((el, index) => [ref.current.pieceIds?.[index], el])));
  const shownCols = useRef(cols);
  if (shownCols.current !== cols && ref.current) glide.current.before();
  const list = narrow?.pieces || pieces;
  useLayoutEffect(() => {
    if (ref.current) ref.current.pieceIds = list.map((piece) => piece.id);
    if (shownCols.current === cols) return;
    shownCols.current = cols;
    glide.current.after();
  });
  useEffect(() => () => glide.current.stop(), []);

  return (
    <Grid
      gridRef={ref}
      id={CANVAS_ZONE}
      kind="grid"
      pieces={list}
      grid={narrow ? { ...grid, cols, rows: narrow.rows } : grid}
      className={`canvas is-${kind}${narrow ? ' is-narrow' : ''}`}
      style={styleCss(doc.style)}
    />
  );
}
