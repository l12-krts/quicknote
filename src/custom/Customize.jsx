// Customize mode: the whole app, live, a step smaller, with everything it's
// made of within reach. The library is at the left, the selected piece's
// settings at the right. Components and windows open on an artboard in the
// middle and are edited the same way.
//
// Every change shows (and is saved) at once, and can be undone; nothing here
// lays the app out again: it's scaled as a picture (stage.js). What's being
// dragged, resized or typed goes through interfaceStore, which the app draws
// from. The gestures are in drag.js, what the page measures in measure.js.
import React, { useCallback, useEffect, useLayoutEffect, useMemo, useReducer, useRef, useState, useSyncExternalStore } from 'react';
import { flushSync } from 'react-dom';
import {
  addDoc, CANVAS_ZONE, chooseLayout, clonePiece, duplicateDoc, exportDoc, find, freeName, getDoc, gridIn, growGrid, importDoc, insertPiece, layoutFor, layoutFromPreset, movePiece, newId,
  normalizeComponent, normalizeLayout, normalizeWindow, piece as makePiece, piecesIn, pinLayout, PRESETS, removeDoc, removePiece, setDoc, SHELL_ZONES, tidyPanels, updatePiece, usedIn, wouldLoop
} from '../lib/interface.js';
import { backend } from '../lib/backend.js';
import { matches, SHORTCUTS } from '../lib/shortcuts.js';
import { bottomOf, cellsAcross, freeCell, GRIDS, heightOf, pitchOf, rowsIn } from '../lib/grid.js';
import { FLOAT, floatStep, placeOf, snapFloat, snapFloatSize } from '../lib/placing.js';
import { createGlide, createSpring, SNAPPY } from '../lib/spring.js';
import { prefersReducedMotion } from '../lib/motion.js';
import { toast } from '../lib/toast.js';
import { interfaceStore, useInterface } from '../state/interfaceStore.js';
import { confirmDialog, promptDialog } from '../ui/Dialog.jsx';
import { showMenu } from '../ui/Menu.jsx';
import { WindowControls } from '../ui/TitleBar.jsx';
import {
  IconBack, IconCheck, IconChevronDown, IconComponent, IconCopy, IconDown, IconExport, IconImport, IconLayouts, IconPlus, IconRedo, IconRename, IconReset, IconTrash, IconUndo, IconUp, IconVault, IconWindow
} from '../ui/icons.js';
import { fits, leastOf, sizeOf, typeOf } from './catalog.js';
import { dropped, gridTarget, openFor } from './drop.js';
import { accepts, isGridZone, kindOfZone, pictureOf, startDrag } from './drag.js';
import { holdBox, panelLeast, stretchedTo, trackPointer } from './floating.js';
import { createHistory } from './history.js';
import Inspector, { pieceName } from './Inspector.jsx';
import Library from './Library.jsx';
import { createSurface, shellZoneBoxes } from './measure.js';
import { Canvas, EditableContext, Grid, useEnv } from './pieces.jsx';
import { clearStage, enterStage, leaveStage, moveStage, screenRect, stageView, watchStage } from './stage.js';

const TOOLBAR = 48;
const PAD = 28;
const LARGEST = 1.6; // a small component is shown larger, up to this
const DRAG_AFTER = 4; // px: less is a click

const sides = () => (window.innerWidth < 960 ? { left: 208, right: 240 } : { left: 252, right: 276 });

// The view that shows w × h in the middle, between the panels.
function fitView(w, h, most) {
  const { left, right } = sides();
  const room = { w: Math.max(120, window.innerWidth - left - right - PAD * 2), h: Math.max(120, window.innerHeight - TOOLBAR - PAD * 2) };
  const scale = Math.min(room.w / w, room.h / h, most);
  return { x: left + PAD + (room.w - w * scale) / 2, y: TOOLBAR + PAD + (room.h - h * scale) / 2, scale };
}

const lookOf = ({ theme, accent, customThemes, shape }) => ({ theme, accent, customThemes, shape });
const sameLook = (a, b) => Object.keys(a).every((key) => a[key] === b[key]);
const isTyping = (el) => Boolean(el?.closest?.('input, textarea, select, [contenteditable="true"], [role="slider"]'));
const errorText = (error) => error?.message || String(error);

const KIND_NAME = { layout: 'layout', component: 'component', window: 'window' };
const normalizers = { layout: normalizeLayout, component: normalizeComponent, window: normalizeWindow };

// Which edges of a piece can be dragged to give it another size.
const ALL_EDGES = ['n', 'e', 's', 'w', 'ne', 'se', 'sw', 'nw'];
function edgesOf(found, kind) {
  const { piece, zone } = found;
  const entry = typeOf(piece.type);
  if (!entry) return [];
  if (kind === 'float' || kind === 'panel' || kind === 'grid') return ALL_EDGES;
  if (entry.parts || (entry.fits.includes('bar') && !['input', 'search', 'image', 'custom', 'button', 'stack'].includes(piece.type))) return [];
  if (kind === 'bar') return zone === 'end' || zone === 'bottomEnd' ? ['w'] : ['e'];
  if (kind === 'row') return ['e', 's', 'se'];
  return kind === 'column' ? ['s'] : ['s', 'e', 'se'];
}

// What a drag shows beside the piece itself. Only what draws it renders again
// while it changes, not all of Customize mode.
function createMarks() {
  let value = null; // { zones, over, label, bin, isNew }
  const listeners = new Set();
  return {
    get: () => value,
    set(next) {
      value = next;
      for (const listener of listeners) listener();
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    }
  };
}

function DragMarks({ marks }) {
  const drag = useSyncExternalStore(marks.subscribe, marks.get);
  if (!drag) return null;
  return (
    <>
      {drag.zones.map((zone) => (
        <div key={zone.id} className={`customize-zone${zone.id === drag.over ? ' is-over' : ''}`} style={{ left: zone.box.x, top: zone.box.y, width: zone.box.w, height: zone.box.h }} />
      ))}
      {drag.label && <div className="customize-hint">{drag.label}</div>}
    </>
  );
}

function Bin({ marks }) {
  const drag = useSyncExternalStore(marks.subscribe, marks.get);
  return <div className={`customize-bin${drag && !drag.isNew ? ' is-shown' : ''}${drag?.bin ? ' is-over' : ''}`} aria-hidden="true"><IconTrash /><span>Drop here to remove</span></div>;
}

export default function Customize({ target: opened, vault, appRef, settings, update, onClose }) {
  const env = useEnv();
  const iface = useInterface((store) => store.value);
  const layoutId = layoutFor(iface, vault.id).id;
  // What's edited: the vault's layout, or a component or window opened from
  // it (`trail`: how it got there).
  const [trail, setTrail] = useState(opened.kind === 'layout' ? [] : [opened]);
  const asked = trail[trail.length - 1] || null;
  const target = asked && getDoc(iface, asked.kind, asked.id) ? asked : { kind: 'layout', id: layoutId };
  const doc = getDoc(iface, target.kind, target.id);
  const [board, setBoard] = useState(null); // the artboard drawn: the target, or the last one on its way out
  const [selected, setSelected] = useState(null);
  const [entered, setEntered] = useState(false);
  const [ghostPiece, setGhostPiece] = useState(null);
  const [, redraw] = useReducer((n) => n + 1, 0);
  const found = selected ? find(doc, selected) : null;

  const rootRef = useRef(null);
  const boardRef = useRef(null);
  const frameRef = useRef(null);
  const hoverRef = useRef(null);
  const boardFrameRef = useRef(null);
  const ghostRef = useRef(null);
  const ghostBodyRef = useRef(null);
  const spotRef = useRef(null);
  const fileRef = useRef(null);
  const firstField = useRef(null);
  const binRef = useRef(null);
  const inspectorRef = useRef(null);
  const live = useRef({});
  Object.assign(live.current, { iface, target, doc, selected, settings, update, vault, onClose, trail, board });

  // ---- The two surfaces -------------------------------------------------------------

  const tools = useMemo(() => {
    const boardView = { x: 0, y: 0, scale: 1 };
    const state = { marks: createMarks(), spot: null, lifted: null, settling: null, glide: null, surfaces: {}, history: createHistory(), boardView, boardSpring: null, drag: null, hover: null, leaving: false, wokenUntil: 0, frame: 0 };
    const offsetOf = (id) => state.glide.offsetOf(id);
    state.surfaces.layout = createSurface({ root: () => appRef.current, view: stageView, offsetOf });
    state.surfaces.board = createSurface({ root: () => boardRef.current, view: () => boardView, offsetOf });
    state.surface = () => (live.current.target.kind === 'layout' ? state.surfaces.layout : state.surfaces.board);
    state.glide = createGlide(
      () => state.surface().elements(),
      // The app measures as if it weren't zoomed (stage.js).
      () => (live.current.target.kind === 'layout' ? 1 : boardView.scale),
      (el) => el.parentElement.closest('[data-piece]')
    );
    return state;
  }, []);
  const surface = tools.surface;

  // ---- The frames around the selected piece and the one under the pointer ---------------

  const place = (node, box) => {
    if (!node) return;
    if (!box) {
      node.style.display = 'none';
      return;
    }
    node.style.display = '';
    node.style.transform = `translate(${Math.round(box.x * 2) / 2}px, ${Math.round(box.y * 2) / 2}px)`;
    node.style.width = `${Math.round(box.w * 2) / 2}px`;
    node.style.height = `${Math.round(box.h * 2) / 2}px`;
  };
  const rectOf = (id) => {
    const el = id && surface().elementOf(id);
    if (!el || !surface().isShown(el)) return null;
    const { x, y, width, height } = screenRect(el);
    return width || height ? { x, y, w: width, h: height } : null;
  };
  const drawFrames = () => {
    const { selected: id, target: at } = live.current;
    const dragging = Boolean(tools.drag && !tools.drag.landed);
    place(frameRef.current, dragging ? null : rectOf(id));
    place(hoverRef.current, dragging || tools.hover === id ? null : rectOf(tools.hover));
    const el = at.kind !== 'layout' && boardRef.current;
    const box = el && screenRect(el);
    place(boardFrameRef.current, box && !tools.leaving ? { x: box.x, y: box.y, w: box.width, h: box.height } : null);
  };
  // Things glide for a moment after most changes: the frames follow.
  const wake = useCallback((ms = 700) => {
    tools.wokenUntil = Math.max(tools.wokenUntil, performance.now() + ms);
    if (tools.frame) return;
    const tick = () => {
      drawFrames();
      tools.frame = performance.now() < tools.wokenUntil ? requestAnimationFrame(tick) : 0;
    };
    tools.frame = requestAnimationFrame(tick);
  }, []);
  useLayoutEffect(() => {
    drawFrames();
    wake();
  });

  // ---- Coming and going --------------------------------------------------------------------

  const fitApp = () => fitView(window.innerWidth, window.innerHeight, 0.92);
  const fitBoard = (now = live.current.doc) => fitView(now.width, now.height, LARGEST);

  useLayoutEffect(() => {
    enterStage(appRef.current);
    moveStage(fitApp());
    const unwatch = watchStage(() => wake(120));
    rootRef.current.focus({ preventScroll: true });
    const enter = requestAnimationFrame(() => setEntered(true));
    const onResize = () => {
      if (tools.leaving) return;
      moveStage(fitApp(), { jump: true });
      if (live.current.target.kind !== 'layout') tools.boardSpring?.jump(springView(fitBoard()));
      wake();
    };
    window.addEventListener('resize', onResize);
    return () => {
      cancelAnimationFrame(enter);
      cancelAnimationFrame(tools.frame);
      tools.frame = 0;
      window.removeEventListener('resize', onResize);
      unwatch();
      tools.drag?.finish();
      tools.boardSpring?.stop();
      tools.settling?.();
      tools.spot?.stop();
      tools.glide.stop();
      interfaceStore.setPreview(null);
      clearStage();
    };
  }, []);

  const finish = useCallback(() => {
    tools.settling?.();
    if (tools.leaving) {
      // Pressed again on the way out: back in.
      tools.leaving = false;
      setEntered(true);
      moveStage(fitApp());
      return;
    }
    tools.drag?.finish();
    tools.leaving = true;
    setSelected(null);
    setTrail([]);
    setEntered(false);
    leaveStage(() => live.current.onClose());
  }, []);

  // ---- The artboard ------------------------------------------------------------------------------

  const springView = ({ x, y, scale }, show = 1) => ({ x, y, s: scale * 1000, show: show * 100 });
  const drawBoard = ({ x, y, s, show }) => {
    Object.assign(tools.boardView, { x, y, scale: s / 1000 });
    const el = boardRef.current;
    if (!el) return;
    el.style.transform = `translate(${x}px, ${y}px) scale(${s / 1000})`;
    el.style.opacity = show >= 100 ? '' : String(Math.max(0, show / 100));
    wake(120);
  };
  // Where a component sits in what's shown behind it: it opens from there.
  const smallView = (at) => {
    const now = getDoc(interfaceStore.value, at.kind, at.id);
    if (!now) return null;
    const instance = at.from && tools.surfaces.layout.elementOf(at.from);
    if (instance && tools.surfaces.layout.isShown(instance)) {
      const box = screenRect(instance);
      if (box.width) return { x: box.x, y: box.y, scale: box.width / now.width };
    }
    const fit = fitBoard(now);
    return { x: fit.x + now.width * fit.scale * 0.06, y: fit.y + now.height * fit.scale * 0.06, scale: fit.scale * 0.88 };
  };

  const onBoard = target.kind !== 'layout';
  useLayoutEffect(() => {
    if (onBoard) {
      if (board?.id === target.id && board.kind === target.kind) {
        tools.boardSpring?.animate(springView(fitBoard()));
        return;
      }
      setBoard(asked);
    } else if (board) {
      const small = smallView(board);
      if (!small) setBoard(null);
      else tools.boardSpring.animate(springView(small, 0), { onRest: () => setBoard(null) });
    }
  }, [target.kind, target.id]);
  useLayoutEffect(() => {
    if (!board) {
      tools.boardSpring?.stop();
      tools.boardSpring = null;
      return;
    }
    if (!tools.boardSpring) {
      const small = smallView(board);
      tools.boardSpring = createSpring(springView(small, 0), drawBoard);
      drawBoard(springView(small, 0));
    }
    // Another one on the board: it takes the size from the one before.
    if (live.current.target.id === board.id) tools.boardSpring.animate(springView(fitBoard()));
  }, [board]);
  // Its own size changed (not by dragging it).
  useEffect(() => {
    if (onBoard && !tools.sizing) tools.boardSpring?.animate(springView(fitBoard()));
  }, [onBoard && doc.width, onBoard && doc.height]);

  const openDoc = (kind, id, from = null) => {
    tools.drag?.finish();
    setSelected(null);
    tools.hover = null;
    setTrail((now) => {
      const at = now.findIndex((item) => item.kind === kind && item.id === id);
      return at >= 0 ? now.slice(0, at + 1) : [...now, { kind, id, from }];
    });
  };
  const goBack = (count = trail.length - 1) => {
    tools.drag?.finish();
    setSelected(null);
    tools.hover = null;
    setTrail((now) => now.slice(0, Math.max(0, count)));
  };

  // ---- Changes ------------------------------------------------------------------------------------------

  const snapshot = () => ({ iface: interfaceStore.value, look: lookOf(live.current.settings) });
  const atStart = useRef(null);
  if (!atStart.current) atStart.current = snapshot();

  // Whatever else moves because of it glides there.
  const applyNow = (change, skip = null) => {
    tools.settling?.();
    tools.glide.before();
    flushSync(change);
    tools.glide.after(skip);
    wake();
  };
  const restore = (to) => {
    tools.drag?.finish();
    applyNow(() => {
      interfaceStore.set(to.iface);
      if (!sameLook(to.look, lookOf(live.current.settings))) live.current.update(to.look);
      redraw();
    });
  };
  // `change(iface)` → the next one.
  const changeAll = (change, key = null, skip = null) => {
    const before = snapshot();
    const next = change(before.iface);
    if (next === before.iface) return false;
    tools.history.push(before, key);
    applyNow(() => {
      interfaceStore.set(next);
      redraw();
    }, skip);
    return true;
  };
  const changeDoc = (change, key, skip) => changeAll((now) => setDoc(now, live.current.target.kind, live.current.target.id, change), key, skip);
  const edit = (id, patch, key = null) => changeDoc((now) => updatePiece(now, id, patch), key);
  const editDoc = (patch, key = null) => changeDoc((now) => (typeof patch === 'function' ? patch(now) : { ...now, ...patch }), key);
  const look = (patch, key = null) => {
    tools.history.push(snapshot(), key);
    live.current.settings = { ...live.current.settings, ...patch };
    update(patch);
    redraw();
  };
  const undo = () => {
    const to = tools.history.undo(snapshot());
    if (to) restore(to);
  };
  const redo = () => {
    const to = tools.history.redo(snapshot());
    if (to) restore(to);
  };
  const now = snapshot();
  const changed = now.iface !== atStart.current.iface || !sameLook(now.look, atStart.current.look);
  const revert = () => {
    tools.history.push(snapshot());
    restore(atStart.current);
  };

  const appear = (id) => {
    if (prefersReducedMotion()) return;
    surface().elementOf(id)?.animate([{ opacity: 0, scale: 0.92 }, { opacity: 1, scale: 1 }], { duration: 200, easing: 'cubic-bezier(0.23, 1, 0.32, 1)' });
  };
  // A picture of what's removed fades where it was.
  const vanish = (id) => {
    const el = surface().elementOf(id);
    if (!el || !surface().isShown(el) || prefersReducedMotion()) return;
    const box = screenRect(el);
    if (!box.width) return;
    const { scale } = surface().view();
    const node = document.createElement('div');
    node.className = 'customize-ghost is-shown';
    Object.assign(node.style, { width: `${box.width / scale}px`, height: `${box.height / scale}px`, transform: `translate(${box.x}px, ${box.y}px) scale(${scale})` });
    const inner = Object.assign(document.createElement('div'), { className: 'ghost-body' });
    inner.append(pictureOf(el));
    node.append(inner);
    rootRef.current.append(node);
    inner.animate([{ opacity: 1, transform: 'none' }, { opacity: 0, transform: 'scale(0.92)' }], { duration: 150, easing: 'ease-out', fill: 'forwards' }).onfinish = () => node.remove();
  };
  const remove = (id = live.current.selected) => {
    if (!id || !find(live.current.doc, id)) return;
    const { zone } = find(live.current.doc, id);
    vanish(id);
    setSelected(null);
    changeDoc((from) => tidyPanels(removePiece(from, id), [zone.slice(3)]));
  };

  const kindOf = ({ zone, parents }) => {
    const kind = kindOfZone(doc, zone);
    return kind === 'stack' && parents[parents.length - 1].props.direction === 'row' ? 'row' : kind;
  };
  // The panel that is or holds a piece, when the piece is all there is in it.
  const loneIn = (at) => {
    if (at?.piece.type === 'panel') return at.piece;
    const holder = at?.parents[at.parents.length - 1];
    return holder?.type === 'panel' && holder.children.length === 1 ? holder : null;
  };
  // How many cells of a grid a piece takes to begin with.
  const cellsFor = (item, zone, of = doc) => {
    const grid = gridIn(of, target.kind, zone);
    const { W, H } = surface().size();
    const pitch = grid.kind === 'panel' ? { x: GRIDS.panel.pitch, y: GRIDS.panel.pitch } : pitchOf(grid, W, H);
    const size = sizeOf(item, componentOf(item));
    const least = leastOf(item);
    const across = (axis, key) => Math.max(cellsAcross(size[key], pitch[axis], grid.gap), Math.ceil((least[key] + grid.gap) / pitch[axis] - 0.05));
    return { w: Math.min(grid.cols, across('x', 'w')), h: across('y', 'h') };
  };
  // Put on a grid where there's room, or under everything.
  const addToGrid = (from, item, zone, size = cellsFor(item, zone, from)) => {
    const grid = gridIn(from, target.kind, zone);
    const cell = freeCell(piecesIn(from, zone).filter((other) => other.type !== 'box').map((other) => other.cell), size.w, size.h, grid.cols, grid.rows);
    return dropped(from, target.kind, item, true, { ...gridTarget(from, target.kind, zone, item, cell), index: item.type === 'box' ? 0 : Infinity });
  };
  const addPanel = (from, item, box) => {
    const area = surface().floatArea();
    const at = snapFloat({ ...box, w: Math.min(box.w, area.w - FLOAT.pad * 2), h: Math.min(box.h, area.h - FLOAT.pad * 2) }, area.w, area.h);
    return dropped(from, 'layout', item, true, { zone: 'float', w: at.w, h: at.h, place: placeOf(at, area.w, area.h) });
  };
  const componentOf = (item) => (item.type === 'custom' ? getDoc(interfaceStore.value, 'component', item.props.component) : null);

  const duplicate = () => {
    const at = selected && find(doc, selected);
    if (!at || typeOf(at.piece.type)?.one) return;
    const copy = clonePiece(at.piece);
    const panel = loneIn(at);
    if (panel) {
      const area = surface().floatArea();
      const box = surface().boxOf(surface().elementOf(panel.id));
      const again = { x: box.x - area.x + floatStep(area.w), y: box.y - area.y + floatStep(area.h), w: box.w, h: box.h };
      changeDoc((from) => (at.piece === panel
        ? insertPiece(from, copy, { zone: 'float', place: placeOf(snapFloat(again, area.w, area.h), area.w, area.h) })
        : addPanel(from, copy, again)));
    } else if (isGridZone(doc, at.zone)) changeDoc((from) => addToGrid(from, copy, at.zone, at.piece.cell));
    else changeDoc((from) => insertPiece(from, copy, { zone: at.zone, index: at.index + 1 }));
    setSelected(copy.id);
    appear(copy.id);
  };

  // A clicked library entry goes where it fits best: next to the selected
  // piece, else the zone made for it, else over the notes.
  const addPiece = (item) => {
    let to = null;
    if (found) {
      const inside = found.piece.children ? `in:${found.piece.id}` : null;
      if (inside && accepts(doc, inside, item)) to = { zone: inside, index: Infinity };
      else if (found.zone !== 'float' && accepts(doc, found.zone, item)) to = { zone: found.zone, index: found.index + 1 };
    }
    if (!to && target.kind === 'layout') {
      const wide = !fits(item.type, 'bar') || item.type === 'image' || item.type === 'custom';
      if (item.type === 'files') to = { zone: 'left', index: 0 };
      else if (typeOf(item.type).parts) to = { zone: 'left', index: Infinity };
      else if (!wide) to = { zone: 'end', index: 0 };
      else if (fits(item.type, 'column')) to = { zone: 'right', index: Infinity };
    }
    if (!to && target.kind !== 'layout') to = { zone: CANVAS_ZONE };
    if (!to) {
      const area = surface().floatArea();
      const size = sizeOf(item, componentOf(item));
      changeDoc((from) => addPanel(from, item, { x: area.w - size.w - FLOAT.pad, y: FLOAT.pad, ...size }));
    } else if (isGridZone(doc, to.zone)) changeDoc((from) => addToGrid(from, item, to.zone));
    else changeDoc((from) => openFor(insertPiece(from, item, to), to.zone));
    setSelected(item.id);
    appear(item.id);
  };

  // ---- Layouts, components, windows ---------------------------------------------------------------------------

  const newDoc = (kind) => {
    const name = freeName(iface, kind, kind === 'component' ? 'Component' : 'Window');
    const made = normalizers[kind]({ name });
    changeAll((from) => addDoc(from, kind, made));
    openDoc(kind, made.id);
  };
  const newLayout = (made) => changeAll((from) => {
    const next = { ...made, id: newId('l'), name: freeName(from, 'layout', made.name) };
    return chooseLayout(addDoc(from, 'layout', next), vault.id, next.id);
  });
  const rename = async (kind, id) => {
    const current = getDoc(interfaceStore.value, kind, id);
    const name = await promptDialog({ title: `Rename ${KIND_NAME[kind]}`, value: current.name, confirm: 'Rename' });
    if (name && name !== current.name) changeAll((from) => setDoc(from, kind, id, { name: name.slice(0, 80) }));
  };
  const copyDoc = (kind, id) => {
    let made = null;
    changeAll((from) => {
      made = duplicateDoc(from, kind, id);
      return kind === 'layout' ? chooseLayout(made.iface, vault.id, made.id) : made.iface;
    });
    if (kind !== 'layout' && made) openDoc(kind, made.id);
  };
  const deleteDoc = async (kind, id) => {
    const current = getDoc(iface, kind, id);
    const uses = kind === 'layout' ? [] : usedIn(iface, kind, id);
    if (uses.length && !(await confirmDialog({
      title: `Delete “${current.name}”?`,
      message: kind === 'component' ? `It’s used in ${uses.join(', ')}, and goes from there too.` : `${uses.join(', ')} can open it. Those buttons will do nothing.`,
      confirm: 'Delete',
      danger: true
    }))) return;
    setTrail((from) => from.filter((item) => item.id !== id));
    setSelected(null);
    changeAll((from) => removeDoc(from, kind, id));
  };
  const saveFile = async (kind, id) => {
    try {
      const saved = await backend.jsonExport(getDoc(iface, kind, id).name, JSON.stringify(exportDoc(iface, kind, id), null, 2));
      if (saved) toast('Exported');
    } catch (error) {
      toast(`Couldn’t export: ${errorText(error)}`, { tone: 'error' });
    }
  };
  const openFile = async (file) => {
    if (!file) return;
    let made = null;
    try {
      if (file.size < 8e6) made = importDoc(interfaceStore.value, JSON.parse(await file.text()));
    } catch {
      // Not JSON: said below.
    }
    if (!made) {
      toast('That isn’t a Quicknote layout, component or window', { tone: 'error' });
      return;
    }
    if (made.code && !(await confirmDialog({
      title: 'This file brings code',
      message: 'Its code can read your notes. It can’t change them or reach the internet. Import it only if you trust where it’s from.',
      confirm: 'Import'
    }))) return;
    changeAll(() => (made.kind === 'layout' ? chooseLayout(made.iface, vault.id, made.id) : made.iface));
    if (made.kind === 'layout') setTrail([]);
    else openDoc(made.kind, made.id);
  };

  const docMenu = (kind, id) => [
    { label: 'Edit', icon: IconRename, run: () => openDoc(kind, id) },
    { label: 'Rename…', run: () => rename(kind, id) },
    { label: 'Duplicate', icon: IconCopy, run: () => copyDoc(kind, id) },
    { label: 'Export…', icon: IconExport, run: () => saveFile(kind, id) },
    'separator',
    { label: 'Delete', icon: IconTrash, danger: true, run: () => deleteDoc(kind, id) }
  ];
  const layoutMenu = (event) => {
    const layout = getDoc(iface, 'layout', layoutId);
    const anchor = event.currentTarget.getBoundingClientRect();
    const preset = PRESETS.find((item) => item.id === layout.preset);
    const own = Boolean(iface.vaults[vault.id]);
    showMenu(anchor, [
      { heading: 'Layouts' },
      ...iface.layouts.map((item) => ({ label: item.name, checked: item.id === layoutId, run: () => { setTrail([]); setSelected(null); changeAll((from) => chooseLayout(from, vault.id, item.id)); } })),
      'separator',
      {
        label: 'New layout…',
        icon: IconPlus,
        run: () => showMenu(anchor, [
          { heading: 'Start From' },
          { label: 'This layout', run: () => copyDoc('layout', layoutId) },
          ...PRESETS.map((item) => ({ label: item.name, run: () => newLayout({ ...layoutFromPreset(item.id), name: `My ${item.name.toLowerCase()}` }) })),
          { label: 'Nothing', run: () => newLayout(normalizeLayout({ name: 'My layout', zones: { left: [makePiece('files')] } })) }
        ])
      },
      { label: 'Rename…', icon: IconRename, run: () => rename('layout', layoutId) },
      { label: `Only in ${vault.name}`, icon: IconVault, checked: own, run: () => changeAll((from) => pinLayout(from, vault.id, own ? null : layoutId)) },
      { label: 'Export…', icon: IconExport, run: () => saveFile('layout', layoutId) },
      { label: 'Import…', icon: IconImport, run: () => fileRef.current.click() },
      preset && { label: `Reset to ${preset.name}`, icon: IconReset, run: () => { setSelected(null); changeAll((from) => setDoc(from, 'layout', layoutId, () => layoutFromPreset(preset.id, { id: layoutId, name: layout.name }))); } },
      iface.layouts.length > 1 && 'separator',
      iface.layouts.length > 1 && { label: 'Delete', icon: IconTrash, danger: true, run: () => deleteDoc('layout', layoutId) }
    ].filter(Boolean));
  };

  // A stack becomes a component, and a copy of it takes its place.
  const makeComponent = (id) => {
    const at = find(doc, id);
    const box = surface().boxOf(surface().elementOf(id));
    const width = Math.max(24, Math.round(box.w));
    const height = Math.max(16, Math.round(box.h));
    const { w, h, cell, ...inner } = clonePiece(at.piece);
    const made = normalizeComponent({
      name: freeName(iface, 'component', 'Component'),
      width,
      height,
      zones: { [CANVAS_ZONE]: [{ ...inner, cell: { x: 0, y: 0, w: GRIDS.component.cols, h: rowsIn('component', height) } }] }
    });
    const copy = makePiece('custom', { component: made.id }, { ...(at.piece.w != null ? { w: at.piece.w } : {}), ...(at.piece.h != null ? { h: at.piece.h } : {}) });
    changeAll((from) => setDoc(addDoc(from, 'component', made), target.kind, target.id, (now) => insertPiece(removePiece(now, id), copy, { zone: at.zone, index: at.index, cell: at.piece.cell || null })));
    setSelected(copy.id);
    toast(`“${made.name}” is in the library`);
  };

  // ---- Size ------------------------------------------------------------------------------------------------------

  // Dragging a frame's edge: the piece itself changes size, a frame at a time.
  const track = (event, onMove, onEnd) => {
    event.preventDefault();
    event.stopPropagation();
    rootRef.current.focus({ preventScroll: true });
    const node = event.currentTarget;
    node.setPointerCapture(event.pointerId);
    let latest = null;
    let frame = 0;
    const run = () => {
      frame = 0;
      onMove(latest);
      wake(120);
    };
    const move = (e) => {
      latest = e;
      if (!frame) frame = requestAnimationFrame(run);
    };
    const end = (keep) => {
      if (frame) cancelAnimationFrame(frame);
      if (keep && frame) onMove(latest);
      node.removeEventListener('pointermove', move);
      node.removeEventListener('pointerup', up);
      node.removeEventListener('pointercancel', cancel);
      tools.stopTracking = null;
      onEnd(keep);
    };
    const up = () => end(true);
    const cancel = () => end(false);
    tools.stopTracking = cancel;
    node.addEventListener('pointermove', move);
    node.addEventListener('pointerup', up);
    node.addEventListener('pointercancel', cancel);
  };
  const setPreview = (next, dragging = null) => interfaceStore.setPreview(next && { ...live.current.target, doc: next, dragging });

  // While something is resized or lands, one more thing may want it: then it's
  // there at once.
  const settle = (start) => {
    let stop = null;
    let landed = false; // at once, without animations
    const finishNow = () => {
      tools.settling = null;
      stop();
    };
    stop = start(() => {
      landed = true;
      if (tools.settling === finishNow) tools.settling = null;
      wake(120);
    });
    if (!landed) tools.settling = finishNow;
    wake();
  };

  // A panel, whose steps are those over the notes.
  const resizePanel = (event, edges, panel) => {
    const el = surface().elementOf(panel.id);
    const { scale } = surface().view();
    const area = surface().floatArea();
    const at = surface().boxOf(el);
    const box = { x: at.x - area.x, y: at.y - area.y, w: at.w, h: at.h };
    const least = panelLeast(panel);
    const hold = holdBox(el);
    const raw = ({ dx, dy }) => stretchedTo(box, edges, dx / scale, dy / scale, least);
    const snapped = (by) => snapFloatSize(raw(by), edges, area.w, area.h, least);
    dots(true);
    trackPointer(event, (by) => {
      hold.set(raw(by));
      const to = snapped(by);
      spot({ ...to, x: to.x + area.x, y: to.y + area.y });
      wake(120);
    }, ({ kept, ...by }) => {
      dots(false);
      spot(null);
      const to = kept ? snapped(by) : box;
      const next = kept ? { w: Math.round(to.w), h: Math.round(to.h), place: placeOf(to, area.w, area.h) } : panel;
      if (kept) changeDocQuietly(updatePiece(live.current.doc, panel.id, next));
      settle((landed) => {
        hold.settle(raw(by), to, next, { onRest: landed });
        return () => hold.release(next);
      });
    });
  };

  // A piece on a grid: it follows the pointer, the outline shows the cells it
  // gets, and the others make room.
  const resizeCells = (event, edges, at) => {
    const { zone, piece } = at;
    const el = surface().elementOf(piece.id);
    const { scale } = surface().view();
    const before = live.current.doc;
    const { kind } = live.current.target;
    const around = surface().boxOf(surface().zoneElement(zone));
    const grid = gridIn(before, kind, zone);
    const pitch = pitchOf(grid, around.w, around.h);
    const box = surface().boxOf(el);
    const area = kind === 'layout' ? surface().floatArea() : null;
    const size = leastOf(piece);
    const least = { w: Math.min(box.w, size.w), h: Math.min(box.h, size.h) };
    const raw = ({ dx, dy }) => stretchedTo(box, edges, dx / scale, dy / scale, least);
    const hold = (now, base) => Object.assign(el.style, { width: `${now.w}px`, height: `${now.h}px`, translate: `${now.x - base.x}px ${now.y - base.y}px`, zIndex: 2 });
    const letGo = () => Object.assign(el.style, { width: '', height: '', translate: '', zIndex: '' });
    const cellOf = (now) => {
      const edge = (value, axis) => Math.max(0, Math.round((value - around[axis] - grid.pad) / pitch[axis]));
      let x = edge(now.x, 'x');
      let y = edge(now.y, 'y');
      const right = Math.min(grid.cols, edge(now.x + now.w + grid.gap, 'x'));
      const bottom = edge(now.y + now.h + grid.gap, 'y');
      // The edges that aren't dragged stay where they are.
      if (!edges.includes('w')) x = piece.cell.x;
      if (!edges.includes('n')) y = piece.cell.y;
      const toRight = edges.includes('e') ? right : piece.cell.x + piece.cell.w;
      const toBottom = edges.includes('s') ? bottom : piece.cell.y + piece.cell.h;
      const w = Math.max(1, Math.ceil((least.w + grid.gap) / pitch.x - 0.05), toRight - x);
      const h = Math.max(1, Math.ceil((least.h + grid.gap) / pitch.y - 0.05), toBottom - y);
      return { x: edges.includes('w') ? Math.max(0, toRight - w) : x, y: edges.includes('n') ? Math.max(0, toBottom - h) : y, w, h };
    };
    let key = '';
    let to = null;
    let rows = grid.rows;
    rootRef.current.classList.add('is-sizing');
    trackPointer(event, (by) => {
      const now = raw(by);
      hold(now, box);
      const cell = cellOf(now);
      const nextKey = [cell.x, cell.y, cell.w, cell.h].join();
      if (nextKey !== key) {
        key = nextKey;
        to = { ...gridTarget(before, kind, zone, piece, cell), area };
        if (to.rows !== rows) {
          rows = to.rows;
          flushSync(() => setPreview(growGrid(before, kind, zone, to)));
        }
        tools.glide.aim(new Map(piecesIn(before, zone).filter((other) => other.id !== piece.id).map((other) => {
          const moved = to.cells.get(other.id);
          return [other.id, { x: (moved.x - other.cell.x) * pitch.x, y: (moved.y - other.cell.y) * pitch.y }];
        }).filter(([, by]) => by.x || by.y)));
        spot({ x: around.x + grid.pad + to.cell.x * pitch.x, y: around.y + grid.pad + to.cell.y * pitch.y, w: to.cell.w * pitch.x - grid.gap, h: to.cell.h * pitch.y - grid.gap });
      }
      wake(120);
    }, ({ kept, ...by }) => {
      rootRef.current?.classList.remove('is-sizing');
      spot(null);
      const from = raw(by);
      const next = kept && to ? dropped(before, kind, piece, false, to) : before;
      letGo();
      if (next !== before) tools.history.push(snapshot());
      applyNow(() => {
        interfaceStore.set(setDoc(interfaceStore.value, kind, live.current.target.id, () => next));
        setPreview(null);
        redraw();
      }, piece.id);
      const final = surface().boxOf(el);
      settle((landed) => {
        const spring = createSpring({ ...from }, (now) => hold(now, final), { spring: SNAPPY });
        hold(from, final);
        spring.animate(final, { onRest: () => { letGo(); landed(); } });
        return () => { spring.stop(); letGo(); };
      });
    });
  };

  const onResizeDown = (edges) => (event) => {
    if (event.button !== 0 || !found) return;
    event.preventDefault();
    event.stopPropagation();
    tools.settling?.();
    const zoneKind = kindOf(found);
    const lone = loneIn(found);
    if (lone) return resizePanel(event, edges, lone);
    if (isGridZone(doc, found.zone)) return resizeCells(event, edges, found);
    const id = found.piece.id;
    const { scale } = surface().view();
    const start = surface().boxOf(surface().elementOf(id));
    const { clientX: x, clientY: y } = event;
    const before = doc;
    let next = before;
    return track(event, (e) => {
      const dx = (e.clientX - x) / scale;
      const dy = (e.clientY - y) / scale;
      const patch = {};
      if (edges.includes('e')) patch.w = Math.max(16, Math.round(start.w + dx));
      if (edges.includes('w')) patch.w = Math.max(16, Math.round(start.w - dx));
      if (edges.includes('s')) patch.h = Math.max(zoneKind === 'column' && typeOf(found.piece.type).fill ? 60 : 8, Math.round(start.h + dy));
      next = updatePiece(before, id, patch);
      setPreview(next);
    }, (keep) => {
      flushSync(() => {
        if (keep && next !== before) {
          tools.history.push(snapshot());
          interfaceStore.set(setDoc(interfaceStore.value, target.kind, target.id, () => next));
          redraw();
        }
        setPreview(null);
      });
    });
  };
  // What the page already shows.
  const changeDocQuietly = (next) => {
    tools.history.push(snapshot());
    flushSync(() => {
      interfaceStore.set(setDoc(interfaceStore.value, live.current.target.kind, live.current.target.id, () => next));
      redraw();
    });
  };
  const autoSize = () => {
    if (found && !isGridZone(doc, found.zone) && found.zone !== 'float') edit(found.piece.id, { w: null, h: null });
  };

  // The window itself: its width in small steps, its height by whole rows. The
  // rows keep their height while it's pulled, and what's in it stays put.
  const onBoardSizeDown = (edges) => (event) => {
    if (event.button !== 0) return;
    event.preventDefault();
    event.stopPropagation();
    tools.settling?.();
    const el = boardRef.current;
    const { scale } = tools.boardView;
    const before = live.current.doc;
    const { kind } = live.current.target;
    const least = heightOf(kind, Math.max(1, bottomOf(before.zones[CANVAS_ZONE].map((item) => item.cell))));
    const raw = ({ dx, dy }) => ({
      w: edges.includes('e') ? Math.min(2400, Math.max(kind === 'window' ? 240 : 24, before.width + dx / scale)) : before.width,
      h: edges.includes('s') ? Math.min(2400, Math.max(least, before.height + dy / scale)) : before.height
    });
    const size = ({ w, h }) => Object.assign(el.style, { width: `${w}px`, height: `${h}px` });
    const rowHeight = (before.height - GRIDS[kind].pad * 2 + GRIDS[kind].gap) / rowsIn(kind, before.height);
    el.classList.add('is-sizing');
    rootRef.current.classList.add('is-sizing');
    el.style.setProperty('--row', `${rowHeight}px`);
    tools.sizing = true;
    tools.boardSpring?.stop();
    trackPointer(event, (by) => {
      size(raw(by));
      wake(120);
    }, ({ kept, ...by }) => {
      rootRef.current?.classList.remove('is-sizing');
      const from = raw(by);
      const next = kept ? {
        ...before,
        width: edges.includes('e') ? Math.round(from.w / 8) * 8 : before.width,
        height: edges.includes('s') ? heightOf(kind, rowsIn(kind, from.h)) : before.height
      } : before;
      if (next.width !== before.width || next.height !== before.height) changeDocQuietly(next);
      tools.sizing = false;
      tools.boardSpring?.animate(springView(fitBoard(next)));
      const end = () => {
        size({ w: next.width, h: next.height });
        el.classList.remove('is-sizing');
      };
      settle((landed) => {
        const spring = createSpring(from, size, { spring: SNAPPY });
        spring.animate({ w: next.width, h: next.height }, { onRest: () => { end(); landed(); } });
        return () => { spring.stop(); end(); };
      });
    });
  };

  // ---- Dragging ------------------------------------------------------------------------------------------------------------

  // The outline of where something would go, gliding from place to place.
  // `box`: in the surface's own pixels, or null.
  const spot = (box) => {
    const node = spotRef.current;
    node.classList.toggle('is-shown', Boolean(box));
    if (!box) {
      tools.spotShown = false;
      return;
    }
    const to = surface().toScreen(box);
    if (!tools.spot) {
      tools.spot = createSpring(to, ({ x, y, w, h }) => {
        node.style.transform = `translate(${x}px, ${y}px)`;
        node.style.width = `${Math.max(0, w)}px`;
        node.style.height = `${Math.max(0, h)}px`;
      }, { spring: SNAPPY });
    }
    if (tools.spotShown) tools.spot.animate(to);
    else tools.spot.jump(to);
    tools.spotShown = true;
  };
  // The dots over the notes, while something moves there.
  const dots = (on) => {
    const app = appRef.current;
    if (!app || (on && live.current.target.kind !== 'layout')) return;
    app.toggleAttribute('data-dots', on);
    if (!on) return;
    const area = surface().floatArea();
    app.querySelector('.shell-float-layer').style.setProperty('--step-x', `${floatStep(area.w)}px`);
    app.querySelector('.shell-float-layer').style.setProperty('--step-y', `${floatStep(area.h)}px`);
  };
  // What the piece that's being dragged looks like where it was: 'gone', a
  // 'slot' in a list, or 'landing'.
  const lift = (id, mode = null) => {
    const el = id && mode ? surface().elementOf(id) : null;
    for (const other of [tools.lifted, el]) if (other) delete other.dataset.lift;
    tools.lifted = el;
    if (el) el.dataset.lift = mode;
  };
  const inside = (el, { x, y }) => {
    const box = el?.getBoundingClientRect();
    return Boolean(box) && x >= box.left && x <= box.right && y >= box.top && y <= box.bottom;
  };
  const zoneName = (zone) => (zone.startsWith('in:') ? (kindOfZone(live.current.doc, zone) === 'panel' ? 'Floating panel' : 'Stack') : zone === 'float' ? 'Floating, over your notes' : zone === CANVAS_ZONE ? live.current.doc.name : SHELL_ZONES.find((item) => item.id === zone).label);

  const editorFor = (item, isNew) => ({
    surface: surface(),
    kind: live.current.target.kind,
    doc: () => live.current.doc,
    ghostNode: ghostRef.current,
    // Another copy of the same element where it can be copied; a new piece is drawn.
    fillGhost(from) {
      const node = ghostRef.current;
      node.classList.add('is-shown');
      if (from instanceof Element) ghostBodyRef.current.replaceChildren(pictureOf(from));
      else flushSync(() => setGhostPiece(from));
    },
    emptyGhost() {
      const node = ghostRef.current;
      if (!node) return;
      node.classList.remove('is-shown');
      node.style.transform = '';
      ghostBodyRef.current.replaceChildren();
      setGhostPiece(null);
      // The frame around it shows again.
      wake();
    },
    preview(next, id) {
      const shown = next && next !== live.current.doc ? next : null;
      if (shown || interfaceStore.preview) applyNow(() => setPreview(shown, id), id);
    },
    aim: (offsets) => tools.glide.aim(offsets),
    spot,
    commit(next, id) {
      tools.history.push(snapshot());
      applyNow(() => {
        interfaceStore.set(setDoc(interfaceStore.value, live.current.target.kind, live.current.target.id, () => next));
        setPreview(null);
        setSelected(id);
        redraw();
      }, id);
    },
    remove(id) {
      const removedFrom = find(live.current.doc, id).zone;
      tools.history.push(snapshot());
      applyNow(() => {
        interfaceStore.set(setDoc(interfaceStore.value, live.current.target.kind, live.current.target.id, (from) => tidyPanels(removePiece(from, id), [removedFrom.slice(3)])));
        setPreview(null);
        setSelected(null);
        redraw();
      }, id);
    },
    show(next) {
      dots(next?.zone === 'float');
      if (!next && tools.ending) {
        tools.marks.set(null);
        return;
      }
      const at = surface();
      let zones = [];
      if (live.current.target.kind === 'layout') {
        const boxes = shellZoneBoxes(at.shell());
        zones = SHELL_ZONES.filter((zone) => zone.kind !== 'float' && accepts(live.current.doc, zone.id, item)).map((zone) => ({ id: zone.id, box: at.toScreen(boxes[zone.id]) }));
      }
      if (next?.zone?.startsWith('in:')) {
        const el = at.zoneElement(next.zone);
        if (el) zones.push({ id: next.zone, box: at.toScreen(at.boxOf(el)) });
      }
      tools.marks.set({ zones, over: next?.zone || null, label: next?.zone && live.current.target.kind === 'layout' ? zoneName(next.zone) : null, bin: Boolean(next?.bin), isNew });
    },
    lift,
    overBin: (point) => inside(binRef.current, point),
    overPanel: (point) => inside(inspectorRef.current, point) || point.y < TOOLBAR,
    sizeOf: (piece) => sizeOf(piece, componentOf(piece))
  });

  // From a press to a drag, a click or a cancel. `make()`: the new piece (from
  // the library), or null: the piece under the pointer moves.
  const press = (event, { from, make, id }) => {
    tools.drag?.finish();
    tools.drag = null;
    const start = { x: event.clientX, y: event.clientY };
    const pointer = event.pointerId;
    let session = null;
    let point = start;
    const keysOf = (e) => ({ shift: e.shiftKey });
    const move = (e) => {
      if (e.pointerId !== pointer) return;
      point = { x: e.clientX, y: e.clientY };
      if (!session) {
        if (Math.hypot(point.x - start.x, point.y - start.y) < DRAG_AFTER) return;
        const item = make ? make() : find(live.current.doc, id)?.piece;
        if (!item) return end();
        tools.ending = false;
        tools.hover = null;
        tools.settling?.();
        try {
          rootRef.current.setPointerCapture(pointer);
        } catch {
          // The pointer is already up.
        }
        rootRef.current.classList.add('is-dragging');
        session = startDrag(editorFor(item, Boolean(make)), { piece: item, isNew: Boolean(make), from, point, press: start });
        tools.drag = session;
      }
      session.move(point, keysOf(e));
    };
    const end = () => {
      window.removeEventListener('pointermove', move, true);
      window.removeEventListener('pointerup', up, true);
      window.removeEventListener('pointercancel', cancel, true);
      window.removeEventListener('keydown', key, true);
      window.removeEventListener('keyup', key, true);
      rootRef.current?.classList.remove('is-dragging');
      if (!session) return;
      // The click that follows a drag isn't one.
      const stop = (e) => {
        e.stopPropagation();
        e.preventDefault();
      };
      window.addEventListener('click', stop, { capture: true, once: true });
      setTimeout(() => window.removeEventListener('click', stop, true), 0);
      wake();
    };
    const finishWith = (how) => {
      tools.ending = true;
      session?.[how]();
      end();
    };
    const up = (e) => e.pointerId === pointer && finishWith('drop');
    const cancel = (e) => e.pointerId === pointer && finishWith('cancel');
    const key = (e) => {
      if (!session) return;
      e.stopPropagation();
      if (e.key === 'Escape' && e.type === 'keydown') {
        e.preventDefault();
        finishWith('cancel');
      } else session.keys(keysOf(e));
    };
    window.addEventListener('pointermove', move, true);
    window.addEventListener('pointerup', up, true);
    window.addEventListener('pointercancel', cancel, true);
    window.addEventListener('keydown', key, true);
    window.addEventListener('keyup', key, true);
  };

  const grabNew = (event, make) => {
    if (event.button !== 0) return;
    press(event, { from: event.currentTarget, make });
  };
  const onSurfaceDown = (event) => {
    rootRef.current.focus({ preventScroll: true });
    if (event.button !== 0 && event.button !== 2) return;
    event.preventDefault();
    tools.drag?.finish();
    const el = surface().pieceAt({ x: event.clientX, y: event.clientY });
    const id = el?.dataset.piece || null;
    setSelected(id);
    if (event.button === 0 && el) press(event, { from: el, id });
  };
  const onSurfaceMove = (event) => {
    if (event.buttons || (tools.drag && !tools.drag.landed)) return;
    const id = surface().pieceAt({ x: event.clientX, y: event.clientY })?.dataset.piece || null;
    if (id === tools.hover) return;
    tools.hover = id;
    const at = id && find(live.current.doc, id);
    hoverRef.current.firstChild.textContent = at ? pieceName(at.piece, live.current.iface) : '';
    wake(60);
  };
  const onSurfaceDouble = (event) => {
    const id = surface().pieceAt({ x: event.clientX, y: event.clientY })?.dataset.piece;
    const at = id && find(doc, id);
    if (!at) return;
    if (at.piece.type === 'custom') openDoc('component', at.piece.props.component, id);
    else {
      firstField.current?.focus();
      firstField.current?.select?.();
    }
  };
  const onSurfaceMenu = (event) => {
    event.preventDefault();
    const id = surface().pieceAt({ x: event.clientX, y: event.clientY })?.dataset.piece;
    const at = id && find(doc, id);
    if (!at) return;
    const { piece: item } = at;
    const count = doc.zones.float?.length || 0;
    const panel = loneIn(at);
    const order = (index) => changeDoc((from) => movePiece(from, panel.id, { zone: 'float', index, place: panel.place }));
    showMenu({ x: event.clientX, y: event.clientY }, [
      item.type === 'custom' && { label: 'Edit component', icon: IconComponent, run: () => openDoc('component', item.props.component, id) },
      !typeOf(item.type)?.one && { label: 'Duplicate', icon: IconCopy, shortcut: 'Mod-D', run: duplicate },
      item.type === 'stack' && target.kind !== 'component' && { label: 'Make it a component', icon: IconComponent, run: () => makeComponent(id) },
      loneIn(at) && count > 1 && 'separator',
      loneIn(at) && count > 1 && { label: 'Bring to front', icon: IconUp, disabled: doc.zones.float[count - 1] === loneIn(at), run: () => order(count) },
      loneIn(at) && count > 1 && { label: 'Send to back', icon: IconDown, disabled: doc.zones.float[0] === loneIn(at), run: () => order(0) },
      'separator',
      { label: 'Remove', icon: IconTrash, danger: true, run: () => remove(id) }
    ].filter(Boolean));
  };
  // A long column still scrolls.
  const onSurfaceWheel = (event) => {
    const at = { x: event.clientX, y: event.clientY };
    for (const el of surface().root()?.querySelectorAll('.zone.is-column[data-zone]') || []) {
      if (el.scrollHeight > el.clientHeight + 1 && inside({ getBoundingClientRect: () => screenRect(el) }, at)) {
        el.scrollTop += event.deltaY / surface().view().scale;
        wake(60);
      }
    }
  };

  // ---- Keys -------------------------------------------------------------------------------------------------------------------

  // The arrow keys: a step on, or with `size`, a step larger or smaller.
  const nudge = (dx, dy, size) => {
    if (!found) return;
    const id = found.piece.id;
    const lone = loneIn(found);
    if (lone) {
      const area = surface().floatArea();
      const at = surface().boxOf(surface().elementOf(lone.id));
      const box = { x: at.x - area.x, y: at.y - area.y, w: at.w, h: at.h };
      const by = { x: dx * floatStep(area.w), y: dy * floatStep(area.h) };
      const to = size
        ? snapFloatSize({ ...box, w: box.w + by.x, h: box.h + by.y }, `${dx ? 'e' : ''}${dy ? 's' : ''}`, area.w, area.h, panelLeast(lone))
        : snapFloat({ ...box, x: box.x + by.x, y: box.y + by.y }, area.w, area.h);
      edit(lone.id, { w: Math.round(to.w), h: Math.round(to.h), place: placeOf(to, area.w, area.h) }, `${id}:box`);
      return;
    }
    if (isGridZone(doc, found.zone)) {
      const { cell } = found.piece;
      const { cols } = gridIn(doc, target.kind, found.zone);
      const to = size
        ? { ...cell, w: Math.max(1, Math.min(cols - cell.x, cell.w + dx)), h: Math.max(1, cell.h + dy) }
        : { ...cell, x: Math.max(0, Math.min(cols - cell.w, cell.x + dx)), y: Math.max(0, cell.y + dy) };
      changeDoc((from) => dropped(from, target.kind, found.piece, false, gridTarget(from, target.kind, found.zone, found.piece, to)), `${id}:box`);
      return;
    }
    const by = surface().isRow(found.zone) ? dx : dy;
    const index = found.index + by;
    if (by && index >= 0 && index < piecesIn(doc, found.zone).length) changeDoc((from) => movePiece(from, id, { zone: found.zone, index }), `${id}:order`);
  };
  const keyRef = useRef(null);
  keyRef.current = (event) => {
    if (event.defaultPrevented || document.querySelector('.dialog-backdrop, .menu, .inspect-popover, .color-panel')) return;
    const typing = isTyping(event.target);
    const run = (action) => {
      event.preventDefault();
      action();
    };
    if (matches(event, SHORTCUTS.customize)) return run(finish);
    if (matches(event, 'Mod-Shift-Z') || matches(event, 'Mod-Y')) return run(redo);
    if (matches(event, 'Mod-Z')) return run(undo);
    if (event.key === 'Escape') {
      return run(() => {
        if (tools.stopTracking) tools.stopTracking();
        else if (typing) rootRef.current.focus({ preventScroll: true });
        else if (selected) setSelected(null);
        else if (onBoard) goBack();
        else finish();
      });
    }
    if (typing || !found) return undefined;
    if (matches(event, 'Mod-D')) return run(duplicate);
    if (event.key === 'Delete' || event.key === 'Backspace') return run(() => remove());
    const arrow = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[event.key];
    if (arrow && !event.ctrlKey && !event.metaKey && !event.altKey) return run(() => nudge(...arrow, event.shiftKey));
    return undefined;
  };
  useEffect(() => {
    const onKey = (event) => keyRef.current(event);
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  // ---- What it looks like ---------------------------------------------------------------------------------------------------------

  const ctx = {
    iface, env, target, doc, settings, selected: found ? selected : null, firstField,
    select: setSelected,
    patched: updatePiece,
    edit, editDoc, look, remove: () => remove(), duplicate, makeComponent, addPiece, grabNew, openDoc, newDoc, docMenu, kindOf, loneIn,
    canUse: (id) => target.kind !== 'component' || !wouldLoop(iface, target.id, id)
  };
  const { left, right } = sides();
  const showsBoard = board && getDoc(iface, board.kind, board.id);
  const layout = getDoc(iface, 'layout', layoutId);

  useLayoutEffect(() => {
    appRef.current?.toggleAttribute('data-away', onBoard);
    return () => appRef.current?.removeAttribute('data-away');
  }, [onBoard]);

  return (
    <>
      <div className={`customize-backdrop${entered ? ' is-entered' : ''}`} />
      <div
        ref={rootRef}
        className={`customize${entered ? ' is-entered' : ''}`}
        style={{ '--left': `${left}px`, '--right': `${right}px`, '--toolbar': `${TOOLBAR}px` }}
        role="region"
        aria-label="Customize"
        tabIndex={-1}
      >
        {showsBoard && <Board key={board.id} at={board} boardRef={boardRef} editable={onBoard && board.id === target.id} />}
        <div
          className="customize-surface"
          onPointerDown={onSurfaceDown}
          onPointerMove={onSurfaceMove}
          onPointerLeave={() => {
            tools.hover = null;
            wake(60);
          }}
          onDoubleClick={onSurfaceDouble}
          onContextMenu={onSurfaceMenu}
          onWheel={onSurfaceWheel}
        />
        <div className="customize-marks" aria-hidden="true">
          <DragMarks marks={tools.marks} />
          <div ref={spotRef} className="customize-spot" />
          <div ref={boardFrameRef} className="customize-frame is-board" style={{ display: 'none' }}>
            {['e', 's', 'se'].map((edge) => <span key={edge} className={`customize-edge is-${edge}`} onPointerDown={onBoardSizeDown(edge)} />)}
          </div>
          <div ref={hoverRef} className="customize-frame is-hover" style={{ display: 'none' }}><span className="customize-tag" /></div>
          <div ref={frameRef} className="customize-frame is-selected" style={{ display: 'none' }}>
            {found && <span className="customize-tag">{pieceName(found.piece, iface)}</span>}
            {found && edgesOf(found, kindOf(found)).map((edge) => <span key={edge} className={`customize-edge is-${edge}`} onPointerDown={onResizeDown(edge)} onDoubleClick={autoSize} />)}
          </div>
        </div>

        <header className="customize-toolbar" data-tauri-drag-region>
          <WindowControls side="left" />
          <nav className="customize-crumbs" aria-label="What’s being edited" data-tauri-drag-region>
            {onBoard && <button type="button" className="icon-button" aria-label="Back" data-tip="Back" onClick={() => goBack()}><IconBack /></button>}
            <button type="button" className={`button button-ghost customize-layout${onBoard ? ' is-quiet' : ''}`} aria-haspopup={onBoard ? undefined : 'menu'} onClick={onBoard ? () => goBack(0) : layoutMenu}>
              <IconLayouts /><span>{layout.name}</span>{!onBoard && <IconChevronDown className="select-button-chevron" />}
            </button>
            {onBoard && trail.map((item, index) => {
              const at = getDoc(iface, item.kind, item.id);
              const last = index === trail.length - 1;
              const Icon = item.kind === 'window' ? IconWindow : IconComponent;
              return at && (
                <React.Fragment key={item.id}>
                  <span className="customize-slash" aria-hidden="true">/</span>
                  <button type="button" className={`button button-ghost${last ? '' : ' is-quiet'}`} aria-current={last ? 'page' : undefined} onClick={(event) => (last ? showMenu(event.currentTarget.getBoundingClientRect(), docMenu(item.kind, item.id).slice(1)) : goBack(index + 1))}>
                    <Icon /><span>{at.name}</span>{last && <IconChevronDown className="select-button-chevron" />}
                  </button>
                </React.Fragment>
              );
            })}
          </nav>
          <div className="customize-actions">
            <button type="button" className="icon-button" aria-label="Undo" data-tip="Undo" data-tip-key="Mod-Z" disabled={!tools.history.canUndo} onClick={undo}><IconUndo /></button>
            <button type="button" className="icon-button" aria-label="Redo" data-tip="Redo" data-tip-key="Mod-Shift-Z" disabled={!tools.history.canRedo} onClick={redo}><IconRedo /></button>
            <button type="button" className="button" disabled={!changed} data-tip="Back to how it was when you opened this" onClick={revert}>Revert</button>
            <button type="button" className="button button-primary" onClick={finish}><IconCheck /> Done</button>
          </div>
          <WindowControls side="right" />
        </header>

        <div ref={binRef} className="customize-panel is-left"><Library ctx={ctx} /><Bin marks={tools.marks} /></div>
        <div ref={inspectorRef} className="customize-panel is-right"><Inspector ctx={ctx} /></div>

        <div ref={ghostRef} className="customize-ghost" aria-hidden="true">
          <div ref={ghostBodyRef} className="ghost-body" />
          {ghostPiece && <GhostPiece piece={ghostPiece} kind={target.kind === 'layout' ? 'panel' : 'grid'} />}
        </div>
        <input ref={fileRef} type="file" accept=".json,application/json" hidden onChange={(event) => { openFile(event.target.files?.[0]); event.target.value = ''; }} />
      </div>
    </>
  );
}

function Board({ at, boardRef, editable }) {
  const doc = useInterface((store) => store.doc(at.kind, at.id));
  if (!doc) return null;
  return (
    <div ref={boardRef} className={`customize-board is-${at.kind}`} style={{ width: doc.width, height: doc.height }} inert="">
      <EditableContext.Provider value={editable}>
        <Canvas doc={doc} kind={at.kind} />
      </EditableContext.Provider>
    </div>
  );
}

// A new piece on its way out of the library. The heavy ones show as a card.
const PLAIN = new Set(['files', 'web', 'code', 'note', 'graph', 'stack', 'spacer', 'divider', 'custom']);
const WHOLE = { cols: 1, rows: 1, gap: 0, pad: 0 };

function GhostPiece({ piece, kind }) {
  const entry = typeOf(piece.type);
  const Icon = entry.icon;
  const plain = PLAIN.has(piece.type) && !(piece.type === 'custom' && piece.props.component);
  return plain
    ? <div className="ghost-card"><Icon /><span>{entry.label}</span></div>
    : <div className="ghost-new"><Grid kind={kind} pieces={[{ ...piece, cell: { x: 0, y: 0, w: 1, h: 1 } }]} grid={WHOLE} /></div>;
}
