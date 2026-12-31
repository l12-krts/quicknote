// The shell's side columns (left and right): how wide they are, dragging
// their edge, sliding open and closed. What's in them, whether they're open
// and their width come from the layout (state/interfaceStore.js).
//
// A column's width is set straight on its element, and the dock is laid out
// in the same frame (its own resize observer would lag a frame behind,
// showing a seam).
//
// Showing or hiding one lays nothing out frame by frame: laying out every
// editor again in every frame is far too slow in WebKitGTK. The dock takes
// its new width at once; the column, and what the dock shows (tab strips,
// note pages, status bars), start where they were on screen and glide into
// place with transforms, which the compositor runs on its own.
import { useEffect, useLayoutEffect, useRef } from 'react';
import { COLUMN_DEFAULT, COLUMN_MAX, COLUMN_MIN } from '../lib/interface.js';
import { drawsInSoftware, prefersReducedMotion } from '../lib/motion.js';
import { onStage } from '../custom/stage.js';

const NOTES_MIN = 280; // room the columns always leave for the dock
const SLIDE_MS = 200;
const SLIDE_EASE = 'cubic-bezier(0.23, 1, 0.32, 1)'; // --ease-out
// What keeps its place on screen while a column slides: the tab strips, the
// header buttons, and each panel's page.
const SLIDE_ANCHORS = '.dv-tabs-and-actions-container > .dv-scrollable, .dock-header-end, .note-column, .status-bar > *, .tool-panel, .graph-view, .empty-state-inner, .settings-tab, .canvas-panel';
const SIDES = ['left', 'right'];

// `columns`: { left: { shown, width }, right: … }. `ownBar`: the top bar is a
// row of its own, so the tab bars leave no room for it. `placeOverlays` puts
// the dock's pages over their groups (Dock.jsx).
export function useColumns({ columns, ownBar, active, layoutId, dockRef, placeOverlays, onResize }) {
  const appRef = useRef(null);
  const mainRef = useRef(null);
  const startRef = useRef(null);
  const endRef = useRef(null);
  const elements = useRef({ left: null, right: null });
  const latest = useRef(null);
  latest.current = { columns, ownBar, onResize };
  // Per side: the width it opens to, and the room it takes now.
  const state = useRef(null);
  if (!state.current) state.current = Object.fromEntries(SIDES.map((side) => [side, { width: columns[side].width, room: columns[side].shown ? columns[side].width : 0 }]));
  const corners = useRef({ start: 0, end: 0 }); // the fixed controls' widths
  const slides = useRef([]); // the running slide animations

  const limit = (side) => {
    const other = state.current[side === 'left' ? 'right' : 'left'].room;
    return Math.max(COLUMN_MIN, Math.min(COLUMN_MAX, window.innerWidth - NOTES_MIN - other));
  };
  const openWidth = (side) => Math.min(state.current[side].width, limit(side));

  const layoutDock = () => {
    const dock = dockRef.current;
    const el = mainRef.current;
    if (dock && el && el.clientWidth > 0) dock.layout(el.clientWidth, el.clientHeight);
    settleDock();
  };

  // dockview measures a group once per frame. One that gets its size later in
  // that frame (a new one does, when the app starts) would keep its page at
  // the old size, 60px high: an empty note. So once the frames after a layout
  // are through, the pages are put over their groups again.
  const settling = useRef(0);
  const settleDock = () => {
    cancelAnimationFrame(settling.current);
    settling.current = requestAnimationFrame(() => {
      settling.current = requestAnimationFrame(() => placeOverlays(dockRef.current));
    });
  };
  useEffect(() => () => cancelAnimationFrame(settling.current), []);

  // The top-left tab bar starts after the fixed controls: what the column
  // doesn't cover of them, it leaves as a gap (see .dock-start-inset); the
  // same at the top-right (.dock-end-inset).
  const setGaps = () => {
    const app = appRef.current;
    if (!app) return;
    const bar = latest.current.ownBar;
    const gaps = {
      '--start-gap': `${bar ? 0 : Math.max(0, corners.current.start - state.current.left.room)}px`,
      '--end-gap': `${bar ? 0 : Math.max(0, corners.current.end - state.current.right.room)}px`
    };
    for (const [name, value] of Object.entries(gaps)) if (app.style.getPropertyValue(name) !== value) app.style.setProperty(name, value);
  };

  // A closed column (no room) keeps its open width, out of the way.
  const apply = (side, room) => {
    state.current[side].room = room;
    const open = openWidth(side);
    const column = elements.current[side];
    // Only what's inside the column uses --files-w: set there, dragging the
    // edge doesn't restyle every note.
    if (column) {
      column.style.width = `${room || open}px`;
      column.style.setProperty('--files-w', `${Math.max(room, open)}px`);
    }
    setGaps();
    layoutDock();
  };

  const slide = (side, open) => {
    const column = elements.current[side];
    const main = mainRef.current;
    if (!column) {
      state.current[side].room = open ? openWidth(side) : 0;
      return;
    }
    const sign = side === 'left' ? -1 : 1;
    const animate = Boolean(main) && !onStage() && !prefersReducedMotion() && !drawsInSoftware();
    const edge = () => (side === 'left' ? column.getBoundingClientRect().left : column.getBoundingClientRect().right - column.offsetParent.getBoundingClientRect().right);
    // Where everything is on screen now (midway, if a slide is running).
    const anchors = animate ? [...main.querySelectorAll(SLIDE_ANCHORS)].filter((el) => !el.parentElement.closest(SLIDE_ANCHORS)) : [];
    const before = anchors.map((el) => el.getBoundingClientRect());
    const from = animate ? edge() : 0;
    for (const running of slides.current) running.cancel();
    slides.current = [];
    column.classList.toggle('is-closed', !open);
    apply(side, open ? openWidth(side) : 0);
    const to = open ? 0 : sign * column.offsetWidth;
    const distance = Math.abs(to - from);
    if (!animate || distance < 1) {
      column.classList.remove('is-sliding');
      return;
    }
    placeOverlays(dockRef.current);
    const after = anchors.map((el) => el.getBoundingClientRect());
    // Interrupted midway, it carries on from where it is, in the time left.
    const options = { duration: SLIDE_MS * Math.min(1, distance / Math.max(1, column.offsetWidth)), easing: SLIDE_EASE };
    column.classList.add('is-sliding');
    const columnSlide = column.animate([{ transform: `translateX(${from}px)` }, { transform: `translateX(${to}px)` }], options);
    columnSlide.onfinish = () => column.classList.remove('is-sliding');
    slides.current.push(columnSlide);
    anchors.forEach((el, i) => {
      const dx = before[i].left - after[i].left;
      // What doesn't move stays put, and what wasn't on screen before (or
      // isn't now) just appears.
      if (Math.abs(dx) < 0.5 || !before[i].width || !after[i].width) return;
      slides.current.push(el.animate([{ transform: `translateX(${dx}px)` }, { transform: 'none' }], options));
    });
  };
  useEffect(() => () => {
    for (const running of slides.current) running.cancel();
  }, []);

  // The fixed controls' widths (they differ by platform, font and layout, and
  // search shrinks to an icon): the tab bars leave them room.
  useLayoutEffect(() => {
    const start = startRef.current;
    const end = endRef.current;
    if (!start || !end) return undefined;
    const measure = () => {
      corners.current = { start: start.offsetWidth, end: end.offsetWidth };
      setGaps();
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(start);
    observer.observe(end);
    return () => observer.disconnect();
  }, [active]);
  useLayoutEffect(setGaps, [ownBar]);

  // The columns' classes are this hook's to set, not React's.
  useLayoutEffect(() => {
    if (!active) return;
    for (const side of SIDES) {
      elements.current[side]?.classList.toggle('is-closed', !state.current[side].room);
      apply(side, state.current[side].room);
    }
  }, [active]);

  // The layout opened or closed a column, or gave it another width. Another
  // layout is simply there.
  const shownLayout = useRef(layoutId);
  for (const side of SIDES) {
    useLayoutEffect(() => {
      const { shown, width } = columns[side];
      const other = shownLayout.current !== layoutId;
      if (side === 'right') shownLayout.current = layoutId;
      const now = state.current[side];
      const open = now.room > 0;
      now.width = width;
      if (open !== shown) {
        if (other) {
          elements.current[side]?.classList.toggle('is-closed', !shown);
          apply(side, shown ? openWidth(side) : 0);
        } else slide(side, shown);
      } else if (shown && now.room !== openWidth(side)) apply(side, openWidth(side));
    }, [columns[side].shown, columns[side].width, layoutId]);
  }

  // The dock follows its area's size as soon as it changes (before the
  // frame is painted).
  useLayoutEffect(() => {
    const el = mainRef.current;
    if (!el || !active) return undefined;
    const observer = new ResizeObserver(() => layoutDock());
    observer.observe(el);
    return () => observer.disconnect();
  }, [active]);

  // A narrower window narrows the columns (the stored widths stay).
  useEffect(() => {
    const onWindow = () => {
      for (const side of SIDES) {
        if (!state.current[side].room || elements.current[side]?.classList.contains('is-sliding')) continue;
        const width = openWidth(side);
        if (width !== state.current[side].room) apply(side, width);
      }
    };
    window.addEventListener('resize', onWindow);
    return () => window.removeEventListener('resize', onWindow);
  }, []);

  // Dragging a column's edge.
  const onSashDown = (side) => (event) => {
    if (event.button !== 0) return;
    event.preventDefault();
    const sash = event.currentTarget;
    sash.setPointerCapture(event.pointerId);
    const sign = side === 'left' ? 1 : -1;
    const x = event.clientX;
    const from = state.current[side].room;
    const column = elements.current[side];
    column?.classList.add('is-resizing');
    // The dock is laid out again at most once a frame.
    let frame = 0;
    let pointerX = x;
    const place = () => {
      frame = 0;
      const width = Math.round(Math.max(COLUMN_MIN, Math.min(limit(side), from + sign * (pointerX - x))));
      if (width === state.current[side].width) return;
      state.current[side].width = width;
      apply(side, width);
    };
    const move = (e) => {
      pointerX = e.clientX;
      if (!frame) frame = requestAnimationFrame(place);
    };
    const up = () => {
      if (frame) {
        cancelAnimationFrame(frame);
        place();
      }
      sash.removeEventListener('pointermove', move);
      sash.removeEventListener('pointerup', up);
      sash.removeEventListener('pointercancel', up);
      column?.classList.remove('is-resizing');
      if (state.current[side].width !== latest.current.columns[side].width) latest.current.onResize(side, state.current[side].width);
    };
    sash.addEventListener('pointermove', move);
    sash.addEventListener('pointerup', up);
    sash.addEventListener('pointercancel', up);
  };

  return {
    appRef,
    mainRef,
    startRef,
    endRef,
    layoutDock,
    settleDock,
    columnProps: (side) => ({
      ref: (el) => {
        elements.current[side] = el;
      }
    }),
    sashProps: (side) => ({ onPointerDown: onSashDown(side), onDoubleClick: () => latest.current.onResize(side, COLUMN_DEFAULT) })
  };
}
