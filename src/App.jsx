import React, { useEffect, useMemo, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { getCurrentWindow } from '@tauri-apps/api/window';
import Editor from './components/Editor';
import CommandPalette from './components/CommandPalette';
import Toaster from './components/Toaster';
import { initHighlighter } from './lib/shiki';
import { deriveNoteTitle, notePreviewText } from './lib/noteText';
import { filterNotes } from './lib/noteFilter';
import { findLinkedNote, noteFromLinkTarget } from './lib/noteLinks';
import {
  createScratchNote,
  createScratchRequests,
  isBlankNote,
  keepScratchNote,
  shouldPersistNote,
  splitNotesForSave,
  withScratchNote
} from './lib/scratchNotes';
import { shouldGuardDrop } from './lib/contentConvert';
import { toast } from './lib/toast';
import {
  areVaultWritesDisabled,
  flushNotes,
  loadAppSettingsFromDisk,
  loadNotesFromDisk,
  loadThemesFromDisk,
  noteTimestamp,
  saveAppSettingsToDisk,
  saveNotesToDisk,
  saveThemesToDisk
} from './lib/storage';
import { IoAdd, IoArrowBack, IoCheckmark, IoCloudUploadOutline, IoFolderOpenOutline, IoSettingsOutline, IoTrash } from 'react-icons/io5';

const BUILTIN_THEME_OPTIONS = [
  { id: 'dark', label: 'Dark' },
  { id: 'light', label: 'Light' },
  { id: 'soulless', label: 'Soulless' },
  { id: 'hacker', label: 'Hacker' },
  { id: 'nightsky', label: 'NightSky' }
];

const CUSTOM_THEME_STORAGE_KEY = 'quicknote-custom-theme';
const CUSTOM_THEME_KEYS = ['bg', 'surface', 'surface2', 'text', 'textSoft', 'muted', 'border', 'accent', 'accentSoft', 'danger'];
const DEFAULT_UI_FONT = '"Mulish", "Elms Sans", system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
const DEFAULT_NOTES_FONT = '"JetBrains Mono", ui-monospace, SFMono-Regular, Consolas, "Liberation Mono", monospace';

const MENU_COMMANDS = [
  { id: 'newnote', label: 'newnote', hint: 'Create a new note' },
  { id: 'settings', label: 'settings', hint: 'Open settings' },
  { id: 'quit', label: 'quit', hint: 'Close QuickNote' },
  { id: 'deleteall', label: 'deleteall', hint: 'Delete all notes' }
];

// Saves wait for a 300 ms pause in edits; continuous typing still saves at
// least every 2 s. Closing, quitting, hiding or leaving the window saves at once.
const SAVE_DEBOUNCE_MS = 300;
const SAVE_MAX_WAIT_MS = 2000;

// A menu row's text per note object (edits replace the object), so moving the
// selection doesn't re-derive every row's preview.
const menuRowTextByNote = new WeakMap();

function menuRowText(note) {
  let row = menuRowTextByNote.get(note);
  if (!row) {
    const hasContent = String(note.content || '').trim().length > 0;
    row = { hasContent, preview: hasContent ? notePreviewText(note.content) : '' };
    menuRowTextByNote.set(note, row);
  }
  return row;
}

// How this process was launched: `quicknote --scratchpad`, or a relaunch with it
// that arrived before the frontend was listening. Asked once per page load:
// launch_options hands out such a relaunch only once, and StrictMode runs init
// twice. Never rejects: outside Tauri, or if the command fails, it's a plain launch.
let launchOptionsRequest = null;

function loadLaunchOptions() {
  if (!launchOptionsRequest) {
    launchOptionsRequest = Promise.resolve()
      .then(() => invoke('launch_options'))
      .then((options) => ({ scratchpad: Boolean(options?.scratchpad) }))
      .catch((error) => {
        console.error('Failed to read launch options:', error);
        return { scratchpad: false };
      });
  }
  return launchOptionsRequest;
}

function focusEditor() {
  // Dispatch after the dialog closes (next animation frame) so the editor
  // (already listening for this event) can hand the caret back once its own
  // DOM is visible again.
  requestAnimationFrame(() => {
    window.dispatchEvent(new CustomEvent('quicknote:focus-editor'));
  });
}

// Matches the dialogs' exit animation (.qn-anim-overlay[data-closing], styles.css).
const DIALOG_EXIT_MS = 140;

const EASE_OUT = 'cubic-bezier(0.23, 1, 0.32, 1)'; // --qn-ease-out

// Whether motion is off: the app's own switch or the system setting.
function motionReduced() {
  return document.documentElement.getAttribute('data-reduced-motion') === 'true'
    || Boolean(window.matchMedia?.('(prefers-reduced-motion: reduce)').matches);
}

// element.animate() on the app's spring (--qn-spring / --qn-spring-duration in
// styles.css) unless `options` says otherwise; on the ease-out curve where a
// linear() easing isn't understood.
function animateWithSpring(element, keyframes, options = {}) {
  const root = getComputedStyle(document.documentElement);
  const timing = {
    duration: parseFloat(root.getPropertyValue('--qn-spring-duration')) || 440,
    easing: root.getPropertyValue('--qn-spring').trim() || EASE_OUT,
    ...options
  };
  try {
    return element.animate(keyframes, timing);
  } catch {
    return element.animate(keyframes, { ...timing, easing: EASE_OUT });
  }
}

// FLIP: `update` (applied at once) moves elements in the layout; each one that
// was there before then glides from where it was on screen to its new place.
// Measured on screen, so a glide interrupted by the next change carries on from
// wherever it had got to instead of jumping.
function glideLayoutChange(getElements, keyOf, update) {
  const before = new Map();
  Array.from(getElements()).forEach((el) => before.set(keyOf(el), el.getBoundingClientRect().top));
  flushSync(update);
  Array.from(getElements()).forEach((el) => {
    const top = before.get(keyOf(el));
    if (top == null) return;
    el.getAnimations().forEach((animation) => {
      if (animation.id === 'qn-glide') animation.cancel();
    });
    const offset = top - el.getBoundingClientRect().top;
    if (Math.abs(offset) < 0.5) return;
    const glide = animateWithSpring(el, [{ transform: `translateY(${offset}px)` }, { transform: 'translateY(0)' }]);
    glide.id = 'qn-glide';
  });
}

// A copy of a menu row laid exactly over it inside `list` (position: relative),
// to animate away once the row itself is gone. Inert, and never a keyboard stop.
function ghostOf(row, list) {
  const rowRect = row.getBoundingClientRect();
  const listRect = list.getBoundingClientRect();
  const ghost = row.cloneNode(true);
  ['data-note-id', 'data-note-index', 'tabindex', 'role'].forEach((name) => ghost.removeAttribute(name));
  ghost.setAttribute('aria-hidden', 'true');
  ghost.inert = true;
  Object.assign(ghost.style, {
    position: 'absolute',
    top: `${rowRect.top - listRect.top + list.scrollTop}px`,
    left: `${rowRect.left - listRect.left + list.scrollLeft}px`,
    width: `${rowRect.width}px`,
    height: `${rowRect.height}px`,
    margin: '0',
    pointerEvents: 'none',
    viewTransitionName: 'none'
  });
  return ghost;
}

// Keeps a dialog mounted while its exit animation plays after `open` turns false.
// `closing` is derived during render, so the dialog is never unmounted in between.
function usePresence(open, exitMs = DIALOG_EXIT_MS) {
  const [closing, setClosing] = useState(false);
  const [previousOpen, setPreviousOpen] = useState(open);
  if (open !== previousOpen) {
    setPreviousOpen(open);
    setClosing(!open);
  }

  useEffect(() => {
    if (!closing) return undefined;
    const timer = setTimeout(() => setClosing(false), exitMs);
    return () => clearTimeout(timer);
  }, [closing, exitMs]);

  return { mounted: open || closing, closing: !open && closing };
}

function ToggleSwitch({ checked, onChange, label, description }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      onClick={() => onChange(!checked)}
      className="qn-setting-row group"
    >
      <span>
        <span className="qn-setting-label">{label}</span>
        <span className="qn-setting-description">{description}</span>
      </span>
      <span className={`qn-switch ${checked ? 'qn-switch-on' : ''}`} aria-hidden="true">
        <span />
      </span>
    </button>
  );
}

function SettingsPage({
  theme,
  themeOptions,
  setTheme,
  onBack,
  onLoadCustomTheme,
  onOpenNotesFolder,
  useMonospaceNotes,
  setUseMonospaceNotes,
  reducedMotion,
  setReducedMotion,
  autoConvert,
  setAutoConvert,
  uiFont,
  setUiFont,
  notesFont,
  setNotesFont
}) {
  const rootRef = useRef(null);

  const getSettingsControls = () => Array.from(rootRef.current?.querySelectorAll('button, input, textarea, select, [tabindex]:not([tabindex="-1"])') || [])
    .filter((item) => !item.disabled && item.offsetParent !== null);

  const focusNextControl = (direction) => {
    const controls = getSettingsControls();
    if (controls.length === 0) return;

    const currentIndex = controls.indexOf(document.activeElement);
    const fallbackIndex = direction > 0 ? -1 : 0;
    const nextIndex = (currentIndex >= 0 ? currentIndex : fallbackIndex) + direction;
    const clampedIndex = Math.max(0, Math.min(controls.length - 1, nextIndex));
    controls[clampedIndex]?.focus();
  };

  useEffect(() => {
    requestAnimationFrame(() => {
      getSettingsControls()[0]?.focus();
    });
  }, []);

  const handleSettingsKeyDown = (event) => {
    const isTextField = ['INPUT', 'TEXTAREA'].includes(event.target?.tagName);

    if (isTextField) {
      // Only arrows / Ctrl+J / Ctrl+K navigate; plain j/k (and every other
      // character) type into the field normally.
      const ctrlOrMeta = event.ctrlKey || event.metaKey;
      if (event.key === 'ArrowDown' || (ctrlOrMeta && (event.key === 'j' || event.key === 'J'))) {
        event.preventDefault();
        focusNextControl(1);
      } else if (event.key === 'ArrowUp' || (ctrlOrMeta && (event.key === 'k' || event.key === 'K'))) {
        event.preventDefault();
        focusNextControl(-1);
      }
      return;
    }

    if (event.key === 'ArrowDown' || event.key === 'j') {
      event.preventDefault();
      focusNextControl(1);
      return;
    }
    if (event.key === 'ArrowUp' || event.key === 'k') {
      event.preventDefault();
      focusNextControl(-1);
      return;
    }

    const role = event.target?.getAttribute?.('role');
    const isHorizontal = event.key === 'h' || event.key === 'ArrowLeft' || event.key === 'l' || event.key === 'ArrowRight';

    // h/l or ←/→ on a toggle switch turns it off/on (not a blind toggle).
    if (role === 'switch' && isHorizontal) {
      event.preventDefault();
      const isOn = event.target.getAttribute('aria-checked') === 'true';
      const wantsOff = event.key === 'h' || event.key === 'ArrowLeft';
      if (wantsOff === isOn) event.target.click();
      return;
    }

    // h/l or ←/→ on a theme option moves to the previous/next option and selects it.
    if (role === 'radio' && isHorizontal) {
      event.preventDefault();
      const options = Array.from(rootRef.current?.querySelectorAll('[role="radio"]') || []);
      const currentIndex = options.indexOf(event.target);
      if (currentIndex === -1) return;
      const direction = (event.key === 'h' || event.key === 'ArrowLeft') ? -1 : 1;
      const nextIndex = Math.max(0, Math.min(options.length - 1, currentIndex + direction));
      const nextOption = options[nextIndex];
      nextOption?.focus();
      nextOption?.click();
      return;
    }

    if ((event.key === 'Enter' || event.key === ' ') && event.target?.tagName === 'BUTTON') {
      event.preventDefault();
      event.target.click();
    }
  };

  return (
    // No title bar: the window's edge (this padding) and the topbar move it
    // (see the notes menu).
    <div ref={rootRef} tabIndex={-1} onKeyDown={handleSettingsKeyDown} className="qn-shell qn-settings-shell" data-tauri-drag-region>
      <header className="qn-topbar" data-tauri-drag-region>
        <button type="button" className="qn-icon-button" onClick={onBack} aria-label="Back">
          <IoArrowBack />
        </button>
        <div data-tauri-drag-region>
          <h1 className="qn-title" data-tauri-drag-region>Settings</h1>
          <p className="qn-subtitle" data-tauri-drag-region>Appearance and input preferences</p>
        </div>
      </header>

      <main className="qn-settings-grid subtle-scrollbar">
        <section className="qn-panel">
          <div className="qn-section-header">
            <h2>Theme</h2>
            <button type="button" className="qn-button" onClick={onLoadCustomTheme}>
              <IoCloudUploadOutline />
              Load custom
            </button>
          </div>
          <div className="qn-theme-list" role="radiogroup" aria-label="Theme">
            {themeOptions.map((option) => {
              const selected = theme === option.id;
              return (
                <button
                  key={option.id}
                  type="button"
                  role="radio"
                  aria-checked={selected}
                  className={`qn-theme-option ${selected ? 'is-selected' : ''}`}
                  onClick={() => setTheme(option.id)}
                >
                  <span>{option.label}</span>
                  {selected && <IoCheckmark aria-hidden="true" />}
                </button>
              );
            })}
          </div>
        </section>

        <section className="qn-panel">
          <div className="qn-section-header">
            <h2>Notes</h2>
            <button type="button" className="qn-button" onClick={onOpenNotesFolder}>
              <IoFolderOpenOutline />
              Open folder
            </button>
          </div>
          <ToggleSwitch
            checked={useMonospaceNotes}
            onChange={setUseMonospaceNotes}
            label="Use monospace font for notes"
            description="Keeps code-heavy notes aligned and predictable."
          />
          <label className="qn-field">
            <span>Notes font</span>
            <input
              value={notesFont}
              onChange={(event) => setNotesFont(event.target.value)}
              placeholder={DEFAULT_NOTES_FONT}
            />
          </label>
          <ToggleSwitch
            checked={autoConvert}
            onChange={setAutoConvert}
            label="Convert pasted links and files into blocks"
            description="YouTube links become videos, image links become images, files are attached."
          />
        </section>

        <section className="qn-panel">
          <div className="qn-section-header">
            <h2>Interface</h2>
          </div>
          <ToggleSwitch
            checked={reducedMotion}
            onChange={setReducedMotion}
            label="Use reduced motion animations"
            description="Minimizes transitions and entrance animations."
          />
          <label className="qn-field">
            <span>Interface font</span>
            <input
              value={uiFont}
              onChange={(event) => setUiFont(event.target.value)}
              placeholder={DEFAULT_UI_FONT}
            />
          </label>
        </section>
      </main>
    </div>
  );
}




export default function App() {
  const [notes, setNotes] = useState([{ id: 'note-1', title: 'Untitled Note', content: '' }]);
  // Latest notes for handlers registered once (the close/quit flush).
  const notesRef = useRef(notes);
  notesRef.current = notes;
  const [activeNoteId, setActiveNoteId] = useState('note-1');
  const activeNoteIdRef = useRef(activeNoteId);
  activeNoteIdRef.current = activeNoteId;
  // `--scratchpad` requests fold into init's first note until it has put the
  // loaded notes in place (its setNotes would drop a note added earlier).
  const [scratchRequests] = useState(createScratchRequests);
  // Settles once the `--scratchpad` listener is registered (or failed to be).
  const scratchListenerReadyRef = useRef(Promise.resolve());
  const [view, setView] = useState('editor');
  const [previousView, setPreviousView] = useState('editor');
  const [isReady, setIsReady] = useState(false);
  const [hasLoadedNotes, setHasLoadedNotes] = useState(false);
  const hasLoadedNotesRef = useRef(hasLoadedNotes);
  hasLoadedNotesRef.current = hasLoadedNotes;
  // The pending debounced save, and when its first unsaved edit happened.
  const saveTimerRef = useRef(null);
  const savePendingSinceRef = useRef(0);
  // Problems found while loading, before any <Toaster /> is on screen:
  // message -> toast options, shown once the app renders.
  const startupToastsRef = useRef(new Map());
  const [hasLoadedSettings, setHasLoadedSettings] = useState(false);
  const [renameOpen, setRenameOpen] = useState(false);
  const renamePresence = usePresence(renameOpen);
  const [renameValue, setRenameValue] = useState('');
  const [menuCmdOpen, setMenuCmdOpen] = useState(false);
  const [isHidden, setIsHidden] = useState(false);
  const [menuSelectedIndex, setMenuSelectedIndex] = useState(0);
  // The note whose menu row and editor share `view-transition-name` while it
  // opens or closes (withNoteCardTransition); null the rest of the time.
  const [cardNoteId, setCardNoteId] = useState(null);
  const [armedDeleteId, setArmedDeleteId] = useState(null);
  const [filterOpen, setFilterOpen] = useState(false);
  const [filterQuery, setFilterQuery] = useState('');
  const [deleteAllOpen, setDeleteAllOpen] = useState(false);
  // The count the confirmation asks about, kept while it fades out (by then
  // the notes may already be gone).
  const [deleteAllCount, setDeleteAllCount] = useState(0);
  const deleteAllPresence = usePresence(deleteAllOpen);
  const [theme, setTheme] = useState(() => localStorage.getItem('quicknote-theme') || 'dark');
  const [useMonospaceNotes, setUseMonospaceNotes] = useState(() => localStorage.getItem('quicknote-notes-monospace') !== 'false');
  const [reducedMotion, setReducedMotion] = useState(() => localStorage.getItem('quicknote-reduced-motion') === 'true');
  const [autoConvert, setAutoConvert] = useState(() => localStorage.getItem('quicknote-auto-convert') !== 'false');
  const [uiFont, setUiFont] = useState(() => localStorage.getItem('quicknote-ui-font') || DEFAULT_UI_FONT);
  const [notesFont, setNotesFont] = useState(() => localStorage.getItem('quicknote-notes-font') || DEFAULT_NOTES_FONT);
  const [customTheme, setCustomTheme] = useState(() => {
    try {
      const raw = localStorage.getItem(CUSTOM_THEME_STORAGE_KEY);
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      if (!parsed?.vars) return null;
      return parsed;
    } catch {
      return null;
    }
  });

  const showCursor = () => {
    setIsHidden(false);
  };

  const hideCursor = () => {
    setIsHidden(true);
  };

  const renameInputRef = useRef(null);
  const renameCancelRef = useRef(null);
  const renameSaveRef = useRef(null);
  const themeInputRef = useRef(null);
  const menuListRef = useRef(null);
  const filterInputRef = useRef(null);
  const armedDeleteTimeoutRef = useRef(null);
  const deleteAllCancelRef = useRef(null);
  const deleteAllConfirmRef = useRef(null);


  useEffect(() => {
    window.addEventListener("quicknote:show-cursor", showCursor);
    window.addEventListener("quicknote:hide-cursor", hideCursor);
    return () => {
      window.removeEventListener("quicknote:show-cursor", showCursor);
      window.removeEventListener("quicknote:hide-cursor", hideCursor);
    };
  }, []);

  // Outside the editor surface (which handles its own drops) a dropped file
  // would navigate the webview to the file and a link to its page — away from
  // the app. Cancel those; text or a link dropped into a text field still types in.
  useEffect(() => {
    const guardDrop = (event) => {
      const target = event.target instanceof Element ? event.target : null;
      const guard = shouldGuardDrop({
        inEditor: Boolean(target?.closest('.qn-editor-surface')),
        inTextField: Boolean(target?.closest('input, textarea')),
        hasFiles: Array.from(event.dataTransfer?.types || []).includes('Files')
      });
      if (!guard) return;
      event.preventDefault();
      if (event.type === 'dragover' && event.dataTransfer) event.dataTransfer.dropEffect = 'none';
    };

    window.addEventListener('dragover', guardDrop);
    window.addEventListener('drop', guardDrop);
    return () => {
      window.removeEventListener('dragover', guardDrop);
      window.removeEventListener('drop', guardDrop);
    };
  }, []);
  
  const lastMenuOpenTime = useRef(0);
  const newNoteButtonRef = useRef(null);
  // Counts view transitions: only the newest one cleans up the shared state
  // (a new one takes over from one still running).
  const viewTransitionCountRef = useRef(0);

  // Screen changes play as view transitions: `update` (state changes, applied at
  // once with flushSync) runs between a picture of the old screen and the new
  // one, and :root[data-view-transition=<kind>] picks the animation in
  // styles.css. `prepare` marks the old screen (names shared elements) just
  // before; `finish` runs once it's over. Without the API, or with reduced
  // motion, `update` just runs.
  const runViewTransition = (kind, update, { prepare, finish } = {}) => {
    if (!kind || !document.startViewTransition || motionReduced()) {
      update();
      return;
    }
    const root = document.documentElement;
    const count = ++viewTransitionCountRef.current;
    root.setAttribute('data-view-transition', kind);
    prepare?.(count);
    const transition = document.startViewTransition(() => flushSync(update));
    transition.finished.finally(() => {
      finish?.();
      if (viewTransitionCountRef.current !== count) return;
      root.removeAttribute('data-view-transition');
      setCardNoteId(null);
    });
  };

  // A note grows out of its card into the editor ('card-open'), or shrinks back
  // into its menu row ('card-close'). A shared element: the card — the note's
  // menu row (cardNoteId), or `source`: the + button, a [[link]] ('card-link') —
  // and the editor carry the same view-transition-name, qn-note-card, across the
  // switch; ::view-transition-*(qn-note-card) in styles.css times it.
  const withNoteCardTransition = (noteId, kind, update, source = null) => {
    if (!noteId) {
      update();
      return;
    }
    // A link wrapped over two lines is two boxes: it can't be the card.
    const card = source?.isConnected && source.getClientRects().length === 1 ? source : null;
    runViewTransition(kind, () => {
      if (card) card.style.viewTransitionName = '';
      update();
    }, {
      prepare: () => {
        if (card) card.style.viewTransitionName = 'qn-note-card';
        flushSync(() => setCardNoteId(noteId));
      },
      finish: () => {
        if (card?.style.viewTransitionName === 'qn-note-card') card.style.viewTransitionName = '';
      }
    });
  };

  const openNoteFromMenu = (noteId, index = null) => {
    withNoteCardTransition(noteId, 'card-open', () => {
      setActiveNoteId(noteId);
      if (index != null) setMenuSelectedIndex(index);
      setView('editor');
    });
  };

  // Deleting from the menu: the row falls away — a copy of it fades, shrinks and
  // blurs where it was — and the rows below glide up into its place.
  const withMenuRowsGlide = (removedId, update) => {
    const list = menuListRef.current;
    if (view !== 'menu' || !list || motionReduced()) {
      update();
      return;
    }
    const removedRow = Array.from(list.querySelectorAll('[data-note-id]'))
      .find((row) => row.getAttribute('data-note-id') === removedId);
    const ghost = removedRow ? ghostOf(removedRow, list) : null;
    glideLayoutChange(() => list.querySelectorAll('[data-note-id]'), (row) => row.getAttribute('data-note-id'), update);
    if (ghost) {
      list.appendChild(ghost);
      animateWithSpring(ghost, [
        { opacity: 1, transform: 'scale(1)', filter: 'blur(0px)' },
        { opacity: 0, transform: 'scale(0.94)', filter: 'blur(4px)' }
      ], { duration: 220, easing: EASE_OUT }).finished.catch(() => {}).finally(() => ghost.remove());
    }
  };

  // The `/` filter opening or closing: the list glides down to make room for the
  // field (which fades in, styles.css) or back up.
  const setFilterOpenGliding = (open) => {
    const list = menuListRef.current;
    const update = () => {
      setFilterOpen(open);
      setFilterQuery('');
    };
    if (view !== 'menu' || !list || motionReduced()) {
      update();
      return;
    }
    glideLayoutChange(() => [list], () => 'list', update);
  };

  const themeOptions = customTheme
    ? [...BUILTIN_THEME_OPTIONS, { id: 'custom', label: customTheme.name || 'Custom' }]
    : BUILTIN_THEME_OPTIONS;

  // Settings slide in over the screen they were opened from (a push), and back
  // out the way they came (a pop) — see :root[data-view-transition='push' | 'pop'].
  const openSettings = (fromView = view) => {
    runViewTransition(view === 'settings' ? null : 'push', () => {
      setMenuCmdOpen(false);
      setPreviousView(fromView === 'settings' ? 'editor' : fromView);
      setView('settings');
    });
  };

  const closeSettings = () => {
    const nextView = previousView || 'editor';
    // Back in the menu, the key that closed settings (Enter on Back, Esc) must not
    // also act there — e.g. a repeat of that Enter opening the first note.
    if (nextView === 'menu') lastMenuOpenTime.current = Date.now();
    runViewTransition('pop', () => setView(nextView));
  };

  // A theme change crossfades instead of flashing from one palette to the next.
  const changeTheme = (nextTheme) => {
    runViewTransition(nextTheme === theme ? null : 'theme', () => setTheme(nextTheme));
  };

  const applyCustomThemeVars = (vars) => {
    const root = document.documentElement;
    CUSTOM_THEME_KEYS.forEach((key) => {
      const cssVar = `--qn-${key === 'surface2' ? 'surface-2' : key.replace(/[A-Z]/g, (ch) => `-${ch.toLowerCase()}`)}`;
      const value = vars?.[key];
      if (value) {
        root.style.setProperty(cssVar, value);
      } else {
        root.style.removeProperty(cssVar);
      }
    });
  };

  const parseThemeObject = (objectValue, fallbackName = 'Custom') => {
    if (!objectValue || typeof objectValue !== 'object') return null;

    const vars = {
      bg: objectValue.bg || objectValue.background || objectValue['--qn-bg'],
      surface: objectValue.surface || objectValue['--qn-surface'],
      surface2: objectValue.surface2 || objectValue.surface_2 || objectValue['--qn-surface-2'],
      text: objectValue.text || objectValue['--qn-text'],
      textSoft: objectValue.textSoft || objectValue.text_soft || objectValue['--qn-text-soft'],
      muted: objectValue.muted || objectValue['--qn-muted'],
      border: objectValue.border || objectValue['--qn-border'],
      accent: objectValue.accent || objectValue['--qn-accent'],
      accentSoft: objectValue.accentSoft || objectValue.accent_soft || objectValue['--qn-accent-soft'],
      danger: objectValue.danger || objectValue['--qn-danger']
    };

    if (!vars.bg || !vars.surface || !vars.text || !vars.accent) {
      return null;
    }

    return {
      name: objectValue.name || fallbackName,
      vars
    };
  };

  const parseCustomThemeFromText = (fileText, fileName = 'Custom') => {
    const raw = String(fileText || '').trim();
    if (!raw) return null;

    try {
      const parsedJson = JSON.parse(raw);
      const result = parseThemeObject(parsedJson, fileName);
      if (result) return result;
    } catch {
      // Try markdown fenced JSON or first JSON object below.
    }

    const fencedJsonMatch = raw.match(/```json\s*([\s\S]*?)```/i);
    if (fencedJsonMatch?.[1]) {
      try {
        const parsedFenced = JSON.parse(fencedJsonMatch[1].trim());
        const result = parseThemeObject(parsedFenced, fileName);
        if (result) return result;
      } catch {
        // ignore and continue
      }
    }

    const objectMatch = raw.match(/\{[\s\S]*\}/);
    if (objectMatch?.[0]) {
      try {
        const parsedObject = JSON.parse(objectMatch[0]);
        const result = parseThemeObject(parsedObject, fileName);
        if (result) return result;
      } catch {
        // ignore
      }
    }

    return null;
  };

  const normalizeNoteTitleAndFolder = (value) => {
    const parts = String(value || 'Untitled Note').split(/[\\/]+/).map((part) => part.trim()).filter(Boolean);
    const title = parts.pop() || 'Untitled Note';
    return {
      title,
      folder: parts.join('/')
    };
  };

  const activeNote = notes.find((note) => note.id === activeNoteId) || notes[0];

  // Notes list, most-recently-modified first (used by the menu + its keyboard nav).
  // Each timestamp is parsed once, not once per comparison.
  const menuNotes = useMemo(
    () => notes
      .map((note) => ({ note, timestamp: noteTimestamp(note) }))
      .sort((a, b) => b.timestamp - a.timestamp)
      .map(({ note }) => note),
    [notes]
  );

  // The menu's `/` filter narrows this further; keyboard nav, auto-scroll and
  // d-arming all key off the filtered list so indices stay consistent.
  const filteredMenuNotes = useMemo(
    () => filterNotes(menuNotes, filterQuery),
    [menuNotes, filterQuery]
  );

  // Save the latest notes now, dropping a pending debounced save. Only refs, so
  // a timer or listener registered in an earlier render still saves the latest.
  const saveNotesNow = () => {
    clearTimeout(saveTimerRef.current);
    saveTimerRef.current = null;
    // Until notes have loaded the list is a placeholder; saving it would wipe the
    // local safety-net copy.
    if (!hasLoadedNotesRef.current) return;
    // Scratch notes are never written; their contents keep their assets alive.
    const { notes: notesToPersist, referencedContent } = splitNotesForSave(notesRef.current);
    saveNotesToDisk(notesToPersist, referencedContent).catch((error) => {
      console.error('Failed to persist notes:', error);
    });
  };

  // Persist the latest notes before the app goes away. Bounded, so a hung disk
  // can never block closing forever.
  const flushBeforeExit = async () => {
    saveNotesNow();
    await Promise.race([flushNotes(), new Promise((resolve) => setTimeout(resolve, 2000))]);
  };

  const setActiveContent = (nextContent) => {
    setNotes((prev) =>
      prev.map((note) => {
        if (note.id === activeNoteId) {
          const updatedNote = { ...note, content: nextContent, updatedAt: new Date().toISOString() };
          if (!note.manuallyRenamed) {
            const newTitle = deriveNoteTitle(nextContent);
            if (newTitle !== note.title) {
              updatedNote.title = newTitle;
            }
          }
          return updatedNote;
        }
        return note;
      })
    );
  };

  // From the menu, the new note grows out of the + button.
  const createNote = () => {
    const id = `note-${Date.now()}`;
    const now = new Date().toISOString();
    const newNote = { id, title: 'Untitled Note', folder: '', content: '', manuallyRenamed: false, createdAt: now, updatedAt: now };
    withNoteCardTransition(id, 'card-open', () => {
      setNotes((prev) => [newNote, ...prev]);
      setActiveNoteId(id);
      setView('editor');
    }, view === 'menu' ? newNoteButtonRef.current : null);
  };

  // A new scratch note, active in the editor, from any view. The note being
  // left is dropped if blank. Only setters and refs: the `--scratchpad`
  // listener registered on mount calls this.
  const openScratchNote = () => {
    const scratchNote = createScratchNote();
    const leftNoteId = activeNoteIdRef.current;
    setNotes((prev) => withScratchNote(prev, leftNoteId, scratchNote));
    setActiveNoteId(scratchNote.id);
    setRenameOpen(false);
    setMenuCmdOpen(false);
    setDeleteAllOpen(false);
    setView('editor');
  };

  const disarmDelete = () => {
    if (armedDeleteTimeoutRef.current) {
      clearTimeout(armedDeleteTimeoutRef.current);
      armedDeleteTimeoutRef.current = null;
    }
    setArmedDeleteId(null);
  };

  const armDelete = (noteId) => {
    if (armedDeleteTimeoutRef.current) clearTimeout(armedDeleteTimeoutRef.current);
    setArmedDeleteId(noteId);
    armedDeleteTimeoutRef.current = setTimeout(() => {
      armedDeleteTimeoutRef.current = null;
      setArmedDeleteId(null);
    }, 4000);
  };

  const deleteNote = (noteId) => {
    if (armedDeleteId === noteId) disarmDelete();
    withMenuRowsGlide(noteId, () => setNotes((prev) => {
      const nextNotes = prev.filter((note) => note.id !== noteId);
      if (nextNotes.length === 0) {
        const freshId = `note-${Date.now()}`;
        const now = new Date().toISOString();
        const freshNote = { id: freshId, title: 'Untitled Note', folder: '', content: '', manuallyRenamed: false, createdAt: now, updatedAt: now };
        setActiveNoteId(freshId);
        return [freshNote];
      }

      if (activeNoteId === noteId) {
        setActiveNoteId(nextNotes[0].id);
      }

      return nextNotes;
    }));
  };

  useEffect(() => {
    const isCustom = theme === 'custom' && customTheme?.vars;
    const selectedTheme = isCustom
      ? 'custom'
      : (BUILTIN_THEME_OPTIONS.some((item) => item.id === theme) ? theme : 'dark');

    document.documentElement.setAttribute('data-theme', selectedTheme);
    if (isCustom) {
      applyCustomThemeVars(customTheme.vars);
    } else {
      applyCustomThemeVars(null);
    }

    localStorage.setItem('quicknote-theme', selectedTheme);
    if (customTheme) {
      localStorage.setItem(CUSTOM_THEME_STORAGE_KEY, JSON.stringify(customTheme));
    }
  }, [theme, customTheme]);

  useEffect(() => {
    const root = document.documentElement;
    const normalizedUiFont = uiFont.trim() || DEFAULT_UI_FONT;
    const normalizedNotesFont = notesFont.trim() || DEFAULT_NOTES_FONT;

    root.style.setProperty('--qn-ui-font', normalizedUiFont);
    root.style.setProperty('--qn-note-font', normalizedNotesFont);
    root.setAttribute('data-notes-monospace', String(useMonospaceNotes));
    root.setAttribute('data-reduced-motion', String(reducedMotion));

    localStorage.setItem('quicknote-ui-font', normalizedUiFont);
    localStorage.setItem('quicknote-notes-font', normalizedNotesFont);
    localStorage.setItem('quicknote-notes-monospace', String(useMonospaceNotes));
    localStorage.setItem('quicknote-reduced-motion', String(reducedMotion));
    localStorage.setItem('quicknote-auto-convert', String(autoConvert));
  }, [uiFont, notesFont, useMonospaceNotes, reducedMotion, autoConvert]);

  useEffect(() => {
    if (!hasLoadedSettings) return;
    saveAppSettingsToDisk({
      theme,
      useMonospaceNotes,
      reducedMotion,
      autoConvert,
      uiFont: uiFont.trim() || DEFAULT_UI_FONT,
      notesFont: notesFont.trim() || DEFAULT_NOTES_FONT
    }).catch((error) => {
      console.error('Failed to persist settings:', error);
    });
  }, [theme, useMonospaceNotes, reducedMotion, autoConvert, uiFont, notesFont, hasLoadedSettings]);

  useEffect(() => {
    if (!hasLoadedSettings) return;
    saveThemesToDisk({ customTheme }).catch((error) => {
      console.error('Failed to persist themes:', error);
    });
  }, [customTheme, hasLoadedSettings]);

  // `quicknote --scratchpad` while QuickNote is running: that second launch
  // exits and this instance gets the event (src-tauri/src/lib.rs). Declared
  // before init, which asks launch_options only once this is registered.
  useEffect(() => {
    let disposed = false;
    let unlisten = null;
    const handleScratchpad = () => {
      if (scratchRequests.request()) openScratchNote();
    };

    // Promise.resolve() first so a non-Tauri environment rejects instead of
    // throwing; the catch lets it settle either way, so init never waits forever.
    scratchListenerReadyRef.current = Promise.resolve()
      .then(() => listen('quicknote://scratchpad', handleScratchpad))
      .then((stopListening) => {
        // StrictMode mounts effects twice; if this one was already cleaned up, detach now.
        if (disposed) {
          stopListening();
        } else {
          unlisten = stopListening;
        }
      })
      .catch((error) => {
        console.error('Failed to listen for scratchpad launches:', error);
      });

    return () => {
      disposed = true;
      unlisten?.();
    };
  }, []);

  useEffect(() => {
    const init = async () => {
      // Once the `--scratchpad` listener is registered, a relaunch is either its
      // event or still pending in launch_options. The ref is read a tick later:
      // after StrictMode's remount, the listener that stays is the second one.
      const launchOptionsPromise = Promise.resolve()
        .then(() => scratchListenerReadyRef.current)
        .then(loadLaunchOptions);

      try {
        const [storedSettings, storedThemes] = await Promise.all([
          loadAppSettingsFromDisk(),
          loadThemesFromDisk()
        ]);

        if (storedSettings) {
          if (storedSettings.theme) setTheme(storedSettings.theme);
          if (typeof storedSettings.useMonospaceNotes === 'boolean') setUseMonospaceNotes(storedSettings.useMonospaceNotes);
          if (typeof storedSettings.reducedMotion === 'boolean') setReducedMotion(storedSettings.reducedMotion);
          if (typeof storedSettings.autoConvert === 'boolean') setAutoConvert(storedSettings.autoConvert);
          if (storedSettings.uiFont) setUiFont(storedSettings.uiFont);
          if (storedSettings.notesFont) setNotesFont(storedSettings.notesFont);
        }

        if (storedThemes?.customTheme) {
          setCustomTheme(storedThemes.customTheme);
        }
      } catch (error) {
        console.error('Failed to load settings from disk:', error);
      } finally {
        setHasLoadedSettings(true);
      }

      let storedNotes = [];
      let notesLoaded = false;
      try {
        storedNotes = await loadNotesFromDisk();
        notesLoaded = true;
      } catch (error) {
        // Keep the app usable, but never save: a save of this (empty) list
        // would overwrite the local safety-net copy of the real notes.
        console.error('Failed to load notes from disk:', error);
        startupToastsRef.current.set("Couldn't load your notes — nothing will be saved until QuickNote restarts", { tone: 'error', duration: 8000 });
      }
      if (notesLoaded && areVaultWritesDisabled()) {
        startupToastsRef.current.set("Couldn't read the vault folder — showing the local copy; changes are kept locally, not saved to the vault", { tone: 'error', duration: 8000 });
      }
      const { scratchpad } = await launchOptionsPromise;

      // No await from here to setNotes: a relaunch event before this point folds
      // into this note (so a relaunch seen both as the event and by
      // launch_options opens one), a later one opens its own on top of these notes.
      // Launched with `--scratchpad` (or relaunched so while starting): the note
      // it opens on is a scratch note instead of the usual empty one.
      let freshNote;
      if (scratchRequests.place(scratchpad)) {
        freshNote = createScratchNote();
        setView('editor');
      } else {
        const now = new Date().toISOString();
        freshNote = { id: `note-${Date.now()}`, title: 'Untitled Note', folder: '', content: '', createdAt: now, updatedAt: now };
      }
      setNotes([freshNote, ...storedNotes]);
      setActiveNoteId(freshNote.id);

      if (notesLoaded) setHasLoadedNotes(true);
      // Settings + notes are loaded — render the app now. The syntax
      // highlighter finishes in the background; the editor re-renders code
      // chips itself on `quicknote:highlighter-ready`.
      setIsReady(true);

      try {
        // Avoid blocking startup forever if highlighter init stalls.
        await Promise.race([
          initHighlighter(),
          new Promise((_, reject) => {
            setTimeout(() => reject(new Error('Highlighter init timed out')), 5000);
          })
        ]);
      } catch (error) {
        console.error('Highlighter initialization failed. Continuing without syntax highlighting.', error);
      }
    };
    init();
  }, []);

  // Runs after the first render's <Toaster /> (a child) has started listening.
  useEffect(() => {
    if (!isReady) return;
    startupToastsRef.current.forEach((options, message) => toast(message, options));
    startupToastsRef.current.clear();
  }, [isReady]);

  // Debounced save (see SAVE_DEBOUNCE_MS): a burst of edits becomes one pass.
  useEffect(() => {
    if (!hasLoadedNotes) return;
    const now = Date.now();
    if (!saveTimerRef.current) savePendingSinceRef.current = now;
    clearTimeout(saveTimerRef.current);
    const untilMaxWait = savePendingSinceRef.current + SAVE_MAX_WAIT_MS - now;
    saveTimerRef.current = setTimeout(saveNotesNow, Math.max(0, Math.min(SAVE_DEBOUNCE_MS, untilMaxWait)));
  }, [notes, hasLoadedNotes]);

  // A pending save goes out right away when the window is hidden or loses focus
  // (cheap insurance against a crash or the process being killed).
  useEffect(() => {
    const flushPendingSave = () => {
      if (saveTimerRef.current) saveNotesNow();
    };
    const handleVisibilityChange = () => {
      if (document.visibilityState === 'hidden') flushPendingSave();
    };

    document.addEventListener('visibilitychange', handleVisibilityChange);
    window.addEventListener('blur', flushPendingSave);
    return () => {
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      window.removeEventListener('blur', flushPendingSave);
    };
  }, []);

  // Flush pending saves whenever the window is asked to close (Ctrl+W, Alt+F4,
  // the OS). Tauri destroys the window once this handler resolves.
  useEffect(() => {
    let disposed = false;
    let unlisten = null;
    const handleCloseRequested = async () => {
      try {
        await flushBeforeExit();
      } catch (error) {
        console.error('Failed to flush notes before closing:', error);
      }
    };

    // Promise.resolve() first so a non-Tauri environment rejects instead of throwing.
    Promise.resolve()
      .then(() => getCurrentWindow().onCloseRequested(handleCloseRequested))
      .then((stopListening) => {
        // StrictMode mounts effects twice; if this one was already cleaned up, detach now.
        if (disposed) {
          stopListening();
        } else {
          unlisten = stopListening;
        }
      })
      .catch((error) => {
        console.error('Failed to register the close handler:', error);
      });

    return () => {
      disposed = true;
      unlisten?.();
    };
  }, []);

  // Tell the user when vault saves fail (at most every 15 s), and when they recover.
  useEffect(() => {
    let saveFailing = false;
    let lastFailureToastAt = 0;
    const handleSaveStatus = (event) => {
      if (event.detail?.ok === false) {
        saveFailing = true;
        if (Date.now() - lastFailureToastAt >= 15000) {
          lastFailureToastAt = Date.now();
          toast("Couldn't save to the vault — a local copy is kept", { tone: 'error' });
        }
      } else if (event.detail?.ok === true && saveFailing) {
        saveFailing = false;
        toast('Vault saving recovered');
      }
    };

    window.addEventListener('quicknote:save-status', handleSaveStatus);
    return () => {
      window.removeEventListener('quicknote:save-status', handleSaveStatus);
    };
  }, []);

  useEffect(() => {
    const openMenu = () => {
      lastMenuOpenTime.current = Date.now();
      // Leaving a note, the editor shrinks back into its row (a blank note has no
      // row: it's dropped, so the editor just fades). From settings, they slide away.
      const leave = view === 'editor'
        ? (update) => withNoteCardTransition(activeNoteId, 'card-close', update)
        : (update) => runViewTransition(view === 'settings' ? 'pop' : null, update);
      leave(() => {
        setMenuCmdOpen(false);
        setMenuSelectedIndex(0);
        disarmDelete();
        setFilterOpen(false);
        setFilterQuery('');
        setNotes((prev) => {
          // A blank note is dropped on the way out. Written scratch notes stay in
          // this session's list (they're gone after quitting).
          const active = prev.find((note) => note.id === activeNoteId);
          if (!active || !isBlankNote(active)) {
            return prev;
          }

          const nextNotes = prev.filter((note) => note.id !== activeNoteId);
          const nextActive = nextNotes[0]?.id || null;
          setActiveNoteId(nextActive);
          return nextNotes;
        });
        setView('menu');
      });
    };
    const openRename = () => {
      const current = notes.find((note) => note.id === activeNoteId);
      setRenameValue(current?.folder ? `${current.folder}/${current.title || 'Untitled Note'}` : current?.title || 'Untitled Note');
      setRenameOpen(true);
    };
    const handleOpenSettings = () => {
      openSettings(view);
    };
    // A [[link]] followed in the editor (detail: { target, source } — the link
    // element — or just the target): its note opens, grown out of the link. A
    // link to a note that doesn't exist yet creates it, titled after the link.
    const openNoteLink = (event) => {
      const detail = event.detail;
      const target = typeof detail === 'string' ? detail : detail?.target;
      const source = typeof detail === 'object' ? detail?.source : null;
      if (!String(target || '').trim()) return;

      const linkedNote = findLinkedNote(notes, target);
      if (linkedNote?.id === activeNoteId) return;
      const created = linkedNote ? null : noteFromLinkTarget(target, { id: `note-${Date.now()}` });
      const noteId = linkedNote?.id || created?.id;
      if (!noteId) return;

      withNoteCardTransition(noteId, 'card-link', () => {
        if (created) setNotes((prev) => [created, ...prev]);
        setActiveNoteId(noteId);
        setView('editor');
      }, source);
      if (created) toast(`Created "${created.folder ? `${created.folder}/` : ''}${created.title}"`);
    };

    const renameNote = () => {
      const nextLocation = normalizeNoteTitleAndFolder(renameValue);
      if (!nextLocation.title.trim()) {
        setRenameOpen(false);
        return;
      }
      setNotes((prev) =>
        prev.map((note) =>
          note.id === activeNoteId
            ? { ...note, title: nextLocation.title, folder: nextLocation.folder, manuallyRenamed: true, updatedAt: new Date().toISOString() }
            : note
        )
      );
      setRenameOpen(false);
    };

    // The palette's `keep`: the open scratch note becomes a regular note, saved
    // to the vault from now on (its assets stay where they are, still referenced).
    const keepScratch = () => {
      const scratchNote = notes.find((note) => note.id === activeNoteId && note.scratch);
      if (!scratchNote) return;
      const kept = keepScratchNote(scratchNote);
      // Same note, new id: the editor keeps its caret instead of treating it as a switch.
      window.dispatchEvent(new CustomEvent('quicknote:note-id-changed', { detail: { from: scratchNote.id, to: kept.id } }));
      setNotes((prev) => prev.map((note) => (note.id === scratchNote.id ? kept : note)));
      setActiveNoteId(kept.id);
      // An empty one only reaches the vault once there is something in it.
      toast(shouldPersistNote(kept) ? 'Scratchpad saved to vault' : 'Scratchpad kept — it saves once it has content');
    };

    window.addEventListener('quicknote:go-menu', openMenu);
    window.addEventListener('quicknote:open-rename', openRename);
    window.addEventListener('quicknote:rename-note', openRename);
    window.addEventListener('quicknote:rename-submit', renameNote);
    window.addEventListener('quicknote:open-settings', handleOpenSettings);
    window.addEventListener('quicknote:open-note-link', openNoteLink);
    window.addEventListener('quicknote:keep-scratch', keepScratch);
    return () => {
      window.removeEventListener('quicknote:go-menu', openMenu);
      window.removeEventListener('quicknote:open-rename', openRename);
      window.removeEventListener('quicknote:rename-note', openRename);
      window.removeEventListener('quicknote:rename-submit', renameNote);
      window.removeEventListener('quicknote:open-settings', handleOpenSettings);
      window.removeEventListener('quicknote:open-note-link', openNoteLink);
      window.removeEventListener('quicknote:keep-scratch', keepScratch);
    };
  }, [notes, activeNoteId, renameValue, view, previousView]);

  // The palette's `importmd`: the file becomes a new note (titled from its
  // first line, like any note) and opens; the note that was open is untouched.
  useEffect(() => {
    const importNote = (event) => {
      const text = String(event.detail?.text ?? '');
      const now = new Date().toISOString();
      const imported = {
        id: `note-${Date.now()}`,
        title: deriveNoteTitle(text),
        folder: '',
        content: text,
        manuallyRenamed: false,
        createdAt: now,
        updatedAt: now
      };
      setNotes((prev) => [imported, ...prev]);
      setActiveNoteId(imported.id);
      setView('editor');
      toast(`Imported "${event.detail?.fileName || 'file'}" as a new note`);
    };

    window.addEventListener('quicknote:import-note', importNote);
    return () => {
      window.removeEventListener('quicknote:import-note', importNote);
    };
  }, []);

  useEffect(() => {
    const handleGlobalShortcuts = (event) => {
      if (event.ctrlKey && event.code === 'KeyW') {
        event.preventDefault();
        if (event.shiftKey) {
          window.dispatchEvent(new CustomEvent('quicknote:go-menu'));
        } else {
          // Triggers the close-requested handler, which flushes saves first.
          getCurrentWindow().close().catch((error) => {
            console.error('Failed to close window:', error);
          });
        }
      }

      if (event.ctrlKey && event.code === 'Comma') {
        event.preventDefault();
        openSettings(view);
      }

      if (view === 'settings' && event.key === 'Escape' && !event.repeat) {
        event.preventDefault();
        closeSettings();
      }
    };

    window.addEventListener('keydown', handleGlobalShortcuts);
    return () => {
      window.removeEventListener('keydown', handleGlobalShortcuts);
    };
  }, [view, previousView]);

  useEffect(() => {
    const handleMenuShortcuts = (event) => {
      if (view !== 'menu') return;
      if (menuCmdOpen || deleteAllOpen) return;

      // Cooldown to prevent accidental double-triggers when switching views
      if (Date.now() - lastMenuOpenTime.current < 400) return;
      // A held key repeats: moving through the list may, acting (open, delete,
      // new, settings, back) happens once per press.
      const navigationKey = ['ArrowDown', 'ArrowUp', 'j', 'k'].includes(event.key);
      if (event.repeat && !navigationKey) return;

      // While the filter input is focused, typed letters (j/k/d/n/s) must go
      // into it instead of firing menu shortcuts.
      const filterFocused = filterOpen && document.activeElement === filterInputRef.current;

      if (event.ctrlKey && event.code === 'Space') {
        event.preventDefault();
        setMenuCmdOpen((value) => !value);
        return;
      }

      if (!filterFocused && event.key === '/') {
        event.preventDefault();
        if (filterOpen) {
          setFilterQuery('');
          filterInputRef.current?.focus();
        } else {
          setFilterOpenGliding(true);
        }
        return;
      }

      const ctrlOrMeta = event.ctrlKey || event.metaKey;
      const wantsDown = event.key === 'ArrowDown' || (!filterFocused && event.key === 'j') || (ctrlOrMeta && event.key === 'j');
      const wantsUp = event.key === 'ArrowUp' || (!filterFocused && event.key === 'k') || (ctrlOrMeta && event.key === 'k');

      if (wantsDown) {
        event.preventDefault();
        disarmDelete();
        setMenuSelectedIndex((prev) => Math.min(prev + 1, filteredMenuNotes.length - 1));
        return;
      }
      if (wantsUp) {
        event.preventDefault();
        disarmDelete();
        setMenuSelectedIndex((prev) => Math.max(prev - 1, 0));
        return;
      }

      if (event.key === 'Enter') {
        event.preventDefault();
        const selectedNote = filteredMenuNotes[menuSelectedIndex];
        if (selectedNote) openNoteFromMenu(selectedNote.id);
        return;
      }

      if (event.key === 'Escape') {
        event.preventDefault();
        // Priority: close the filter, then disarm a pending delete, then close
        // the app — like Ctrl+W: the close-requested handler flushes saves first.
        // (The cooldown above and the repeat guard keep the Esc that opened the
        // menu from also closing it.)
        if (filterOpen) {
          setFilterOpenGliding(false);
          return;
        }
        if (armedDeleteId) {
          disarmDelete();
          return;
        }
        getCurrentWindow().close().catch((error) => {
          console.error('Failed to close window:', error);
        });
        return;
      }

      if (!filterFocused && (event.key === 'Delete' || (event.key === 'd' && !event.ctrlKey && !event.metaKey))) {
        event.preventDefault();
        const selectedNote = filteredMenuNotes[menuSelectedIndex];
        if (!selectedNote) return;
        if (armedDeleteId === selectedNote.id) {
          deleteNote(selectedNote.id);
          // Selection adjustment happens naturally because the list shrinks;
          // clamp in case we deleted the last item.
          setMenuSelectedIndex((prev) => Math.min(prev, Math.max(0, filteredMenuNotes.length - 2)));
        } else {
          armDelete(selectedNote.id);
        }
        return;
      }

      if (!filterFocused && event.key === 'n' && !event.ctrlKey && !event.metaKey) {
        event.preventDefault();
        createNote();
        return;
      }

      if (!filterFocused && event.key === 's' && !event.ctrlKey && !event.metaKey) {
        event.preventDefault();
        openSettings('menu');
      }
    };

    window.addEventListener('keydown', handleMenuShortcuts);
    return () => {
      window.removeEventListener('keydown', handleMenuShortcuts);
    };
  }, [view, menuCmdOpen, deleteAllOpen, filterOpen, filteredMenuNotes, menuSelectedIndex, armedDeleteId, activeNote]);

  // Reset the filtered-list selection (and any armed delete) whenever the
  // query changes, since positions shift under the filter.
  useEffect(() => {
    setMenuSelectedIndex(0);
    disarmDelete();
  }, [filterQuery]);

  // Autofocus the filter input when it opens.
  useEffect(() => {
    if (!filterOpen) return;
    requestAnimationFrame(() => {
      filterInputRef.current?.focus();
    });
  }, [filterOpen]);

  // Keep the keyboard-selected note scrolled into view in the menu list.
  useEffect(() => {
    if (view !== 'menu') return;
    const selected = menuListRef.current?.querySelector(`[data-note-index="${menuSelectedIndex}"]`);
    selected?.scrollIntoView({ block: 'nearest' });
  }, [menuSelectedIndex, view, filteredMenuNotes]);

  useEffect(() => {
    if (renameOpen) {
      window.dispatchEvent(new CustomEvent('quicknote:hide-cursor'));
      requestAnimationFrame(() => {
        const input = renameInputRef.current;
        if (!input) return;
        input.focus();
        input.setSelectionRange(0, input.value.length);
      });
    } else {
      window.dispatchEvent(new CustomEvent('quicknote:show-cursor'));
    }
  }, [renameOpen]);

  // Both hand the caret back to the editor (where it was when rename opened).
  const submitRename = () => {
    window.dispatchEvent(new CustomEvent('quicknote:rename-submit'));
    focusEditor();
  };

  const cancelRename = () => {
    setRenameOpen(false);
    focusEditor();
  };

  // On the whole dialog: Esc cancels wherever the focus is, Enter in the field
  // saves (on a button, Enter presses that button), Tab / Shift+Tab cycle the
  // field and buttons, and ←/→ or h/l move between the buttons.
  const handleRenameKeyDown = (event) => {
    if (event.key === 'Escape') {
      event.preventDefault();
      cancelRename();
      return;
    }

    const input = renameInputRef.current;
    const buttons = [renameCancelRef.current, renameSaveRef.current];
    const onButton = buttons.includes(event.target);
    if (event.key === 'Enter') {
      event.preventDefault();
      if (event.target === input) submitRename();
      else if (onButton) event.target.click();
      return;
    }

    if (event.key === 'Tab') {
      event.preventDefault();
      const controls = [input, ...buttons];
      const direction = event.shiftKey ? -1 : 1;
      const currentIndex = controls.indexOf(document.activeElement);
      controls[(currentIndex + direction + controls.length) % controls.length]?.focus();
      return;
    }

    if (!onButton) return;
    const wantsNext = event.key === 'ArrowRight' || event.key === 'l';
    const wantsPrev = event.key === 'ArrowLeft' || event.key === 'h';
    if (wantsNext || wantsPrev) {
      event.preventDefault();
      const nextIndex = (buttons.indexOf(event.target) + (wantsNext ? 1 : -1) + buttons.length) % buttons.length;
      buttons[nextIndex]?.focus();
    }
  };

  useEffect(() => {
    if (deleteAllOpen) {
      window.dispatchEvent(new CustomEvent('quicknote:hide-cursor'));
      requestAnimationFrame(() => {
        deleteAllCancelRef.current?.focus();
      });
    } else {
      window.dispatchEvent(new CustomEvent('quicknote:show-cursor'));
    }
  }, [deleteAllOpen]);

  const confirmDeleteAll = () => {
    setNotes([]);
    setActiveNoteId(null);
    setDeleteAllOpen(false);
  };

  // Cancel focused by default; h/l, arrows and Tab move between the two buttons.
  const handleDeleteAllKeyDown = (event) => {
    if (event.key === 'Escape') {
      event.preventDefault();
      setDeleteAllOpen(false);
      return;
    }
    if (event.key === 'Enter') {
      event.preventDefault();
      document.activeElement?.click?.();
      return;
    }

    const buttons = [deleteAllCancelRef.current, deleteAllConfirmRef.current];
    const wantsNext = event.key === 'ArrowRight' || event.key === 'l' || (event.key === 'Tab' && !event.shiftKey);
    const wantsPrev = event.key === 'ArrowLeft' || event.key === 'h' || (event.key === 'Tab' && event.shiftKey);
    if (wantsNext || wantsPrev) {
      event.preventDefault();
      const currentIndex = buttons.indexOf(document.activeElement);
      const direction = wantsNext ? 1 : -1;
      const nextIndex = (currentIndex + direction + buttons.length) % buttons.length;
      buttons[nextIndex]?.focus();
    }
  };

  const handleThemeFileChange = async (event) => {
    const file = event.target.files?.[0];
    if (!file) return;

    const text = await file.text();
    const parsed = parseCustomThemeFromText(text, file.name.replace(/\.[^.]+$/, ''));
    event.target.value = '';

    if (!parsed) {
      toast('Could not parse custom theme file. See docs/custom-themes.md for format.', { tone: 'error' });
      return;
    }

    setCustomTheme(parsed);
    setTheme('custom');
  };

  const openNotesFolder = async () => {
    try {
      await invoke('open_notes_folder');
    } catch (error) {
      console.error('Failed to open notes folder:', error);
      toast('Could not open the notes folder.', { tone: 'error' });
    }
  };

  if (!isReady) {
    return (
      <div className="qn-loading w-screen h-screen flex items-center justify-center bg-zinc-950 text-zinc-100">
        <div className="text-sm text-zinc-400">Initializing QuickNote...</div>
      </div>
    );
  }

  if (view === 'settings') {
    return (
      <div style={{ cursor: isHidden ? 'none' : 'auto', height: '100vh' }}>
        <SettingsPage
          theme={theme}
          themeOptions={themeOptions}
          setTheme={changeTheme}
          onBack={closeSettings}
          onLoadCustomTheme={() => themeInputRef.current?.click()}
          onOpenNotesFolder={openNotesFolder}
          useMonospaceNotes={useMonospaceNotes}
          setUseMonospaceNotes={setUseMonospaceNotes}
          reducedMotion={reducedMotion}
          setReducedMotion={setReducedMotion}
          autoConvert={autoConvert}
          setAutoConvert={setAutoConvert}
          uiFont={uiFont}
          setUiFont={setUiFont}
          notesFont={notesFont}
          setNotesFont={setNotesFont}
        />
        <input
          ref={themeInputRef}
          type="file"
          accept=".json,.md,text/markdown,application/json,text/plain"
          className="hidden"
          onChange={handleThemeFileChange}
        />
        <Toaster />
      </div>
    );
  }

  if (view === 'menu') {
    return (
      <div style={{ cursor: isHidden ? 'none' : 'auto', height: '100vh' }}>
      {/* No title bar: the window's edge (this padding) and the topbar move it.
          Tauri drags only from the element pressed, so the topbar's text carries
          the attribute too. */}
      <div className="qn-shell w-screen h-screen bg-zinc-950 text-zinc-100 p-6" data-tauri-drag-region>
        <div className="h-full flex flex-col gap-3">
          <div className='qn-topbar' data-tauri-drag-region>
            <div data-tauri-drag-region>
              <h1 className='qn-title' data-tauri-drag-region>QuickNote</h1>
              <p className="qn-subtitle" data-tauri-drag-region>{notes.length} notes</p>
            </div>
            <button
              type="button"
              onClick={() => openSettings('menu')}
              className="qn-icon-button"
              aria-label="Open settings"
              title="Settings"
            >
              <IoSettingsOutline />
            </button>
          </div>
          <div className="flex items-center justify-between">
            <h2 className="text-sm text-zinc-300">All Notes</h2>
            <button
              ref={newNoteButtonRef}
              type="button"
              onClick={createNote}
              className="qn-icon-button"
              aria-label="Create note"
              title="New note"
            >
              <IoAdd/>
            </button>
          </div>
          {filterOpen && (
            <input
              ref={filterInputRef}
              value={filterQuery}
              onChange={(event) => setFilterQuery(event.target.value)}
              placeholder="Filter notes…"
              className="qn-input qn-filter-input"
              aria-label="Filter notes"
            />
          )}
          <div ref={menuListRef} className="relative flex-1 overflow-y-auto subtle-scrollbar space-y-2">
            {filteredMenuNotes.length === 0 && filterQuery.trim() && (
              <div className="text-xs text-zinc-500 px-1 py-2">No notes match</div>
            )}
            {filteredMenuNotes.map((note, index) => {
              const isArmed = armedDeleteId === note.id;
              const { hasContent, preview } = menuRowText(note);
              return (
                <div
                  key={note.id}
                  role="button"
                  tabIndex={0}
                  data-note-index={index}
                  data-note-id={note.id}
                  onClick={() => openNoteFromMenu(note.id, index)}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter' || event.key === ' ') {
                      event.preventDefault();
                      // The menu's own Enter (window) would start the transition twice.
                      event.stopPropagation();
                      if (!event.repeat) openNoteFromMenu(note.id, index);
                    }
                  }}
                  onFocus={() => {
                    disarmDelete();
                    setMenuSelectedIndex(index);
                  }}
                  style={cardNoteId === note.id ? { viewTransitionName: 'qn-note-card' } : undefined}
                  className={`qn-note-row ${
                    index === menuSelectedIndex ? 'is-selected' : ''
                  } ${isArmed ? 'is-armed' : ''}`}
                >
                  <div className="flex items-start justify-between gap-2">
                    <span className="flex-1 text-left min-w-0">
                      <div className="text-sm text-zinc-200">
                        {note.folder ? `${note.folder}/${note.title}` : note.title}
                        {note.scratch && <span className="qn-pill">scratch</span>}
                      </div>
                      {isArmed ? (
                        <div className="text-xs text-zinc-500 truncate">Press d again to delete · Esc to cancel</div>
                      ) : !hasContent ? (
                        <div className="text-xs text-zinc-500 truncate">Empty note</div>
                      ) : preview ? (
                        <div className="text-xs text-zinc-500 truncate">{preview}</div>
                      ) : null}
                    </span>

                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        deleteNote(note.id);
                      }}
                      className="qn-icon-button qn-icon-button-small"
                      title="Delete note"
                      aria-label={`Delete ${note.title}`}
                    >
                      <IoTrash/>
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
        </div>

        <CommandPalette
          open={menuCmdOpen}
          setOpen={setMenuCmdOpen}
          commands={MENU_COMMANDS}
          title="General"
          onCommand={async (id) => {
            if (id === 'newnote') {
              createNote();
              return;
            }

            if (id === 'deleteall') {
              setMenuCmdOpen(false);
              setDeleteAllCount(notes.length);
              setDeleteAllOpen(true);
              return;
            }

            if (id === 'settings') {
              openSettings('menu');
              return;
            }

            if (id === 'quit') {
              // quit_app exits immediately (no close-requested event), so flush first.
              await flushBeforeExit();
              try {
                await invoke('quit_app');
              } catch (invokeError) {
                console.error('quit_app command failed, falling back to close:', invokeError);
                try {
                  await getCurrentWindow().close();
                } catch (error) {
                  console.error('Failed to close Tauri window:', error);
                  window.close();
                }
              }
            }
          }}
        />
        {deleteAllPresence.mounted && (
          <div
            className="qn-anim-overlay fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4"
            data-closing={deleteAllPresence.closing ? '' : undefined}
            inert={deleteAllPresence.closing ? '' : undefined}
          >
            <div className="qn-dialog qn-anim-panel w-full max-w-md border border-zinc-700 bg-zinc-900 p-4" onKeyDown={handleDeleteAllKeyDown}>
              <div className="text-sm text-zinc-200 mb-3">
                Delete all {deleteAllCount} notes? This removes their files from the vault.
              </div>
              <div className="mt-3 flex items-center justify-end gap-2">
                <button
                  ref={deleteAllCancelRef}
                  type="button"
                  onClick={() => setDeleteAllOpen(false)}
                  className="qn-button text-xs"
                >
                  Cancel
                </button>
                <button
                  ref={deleteAllConfirmRef}
                  type="button"
                  onClick={confirmDeleteAll}
                  className="qn-button qn-button-danger text-xs"
                >
                  Delete all
                </button>
              </div>
            </div>
          </div>
        )}
        <Toaster />
      </div>
    );
  }

  return (
    <div
      style={{
        cursor: isHidden ? 'none' : 'auto',
        viewTransitionName: cardNoteId && cardNoteId === activeNote?.id ? 'qn-note-card' : undefined
      }}
      className="qn-editor-shell w-screen h-screen bg-zinc-950 text-zinc-100 p-0"
    >
      <div className="h-full">
        <Editor content={activeNote?.content || ''} setContent={setActiveContent} currentNote={activeNote} autoConvert={autoConvert} notes={menuNotes} />
      </div>

      {renamePresence.mounted && (
        <div
          className="qn-anim-overlay fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4"
          data-closing={renamePresence.closing ? '' : undefined}
          inert={renamePresence.closing ? '' : undefined}
        >
          <div className="qn-dialog qn-anim-panel w-full max-w-md border border-zinc-700 bg-zinc-900 p-4" onKeyDown={handleRenameKeyDown}>
            <div className="text-sm text-zinc-200 mb-3">Rename note</div>
            <input
              ref={renameInputRef}
              value={renameValue}
              onChange={(event) => setRenameValue(event.target.value)}
              className="qn-input w-full bg-zinc-800 text-zinc-100 border border-zinc-700 p-2 outline-none"
              placeholder="Note title"
            />
            <div className="mt-3 flex items-center justify-end gap-2">
              <button
                ref={renameCancelRef}
                type="button"
                onClick={cancelRename}
                className="qn-button text-xs"
              >
                Cancel
              </button>
              <button
                ref={renameSaveRef}
                type="button"
                onClick={submitRename}
                className="qn-button qn-button-primary text-xs"
              >
                Save
              </button>
            </div>
          </div>
        </div>
      )}
      <Toaster />
    </div>
  );
}
