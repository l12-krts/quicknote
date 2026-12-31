// The customizable interface (lib/interface.js) as the app holds it: one for
// all vaults, read from interface.json at the start and saved a moment after
// each change. While a piece is dragged in Customize mode, `preview` stands
// in for the layout, component or window being edited, and nothing is saved.
import { useCallback, useRef, useSyncExternalStore } from 'react';
import { backend } from '../lib/backend.js';
import { layoutFor, needsBar, normalizeInterface } from '../lib/interface.js';

const FILE = 'interface.json';
const SAVE_MS = 300;

class InterfaceStore {
  constructor() {
    this.value = null;
    this.preview = null; // { kind, id, doc, dragging }
    this.listeners = new Set();
    this.timer = 0;
  }

  subscribe(listener) {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  emit() {
    for (const listener of this.listeners) listener();
  }

  async load(legacy = {}) {
    let stored = null;
    try {
      stored = JSON.parse((await backend.configRead(FILE)) || 'null');
    } catch (error) {
      console.error('[Interface] Could not read the interface:', error);
    }
    this.value = normalizeInterface(stored, legacy);
    this.emit();
  }

  set(next) {
    if (next === this.value) return;
    this.value = next;
    this.emit();
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.save(), SAVE_MS);
  }

  update(change) {
    this.set(change(this.value));
  }

  setPreview(preview) {
    if (preview === this.preview) return;
    this.preview = preview;
    this.emit();
  }

  async save() {
    clearTimeout(this.timer);
    this.timer = 0;
    try {
      await backend.configWrite(FILE, JSON.stringify(this.value));
      backend.tellWindows?.({ kind: 'interface' });
    } catch (error) {
      console.error('[Interface] Could not save the interface:', error);
    }
  }

  // Before the window closes.
  async flush() {
    if (this.timer) await this.save();
  }

  // The layout, component or window as it shows now.
  doc(kind, id) {
    if (this.preview?.kind === kind && this.preview.id === id) return this.preview.doc;
    const list = { layout: 'layouts', component: 'components', window: 'windows' }[kind];
    return this.value?.[list].find((item) => item.id === id) || null;
  }

  layout(vaultId) {
    return this.doc('layout', layoutFor(this.value, vaultId).id);
  }

  // The layout as far as the workspace needs it: another object only when
  // something other than the pieces in its zones changed. The zones draw
  // themselves (custom/Shell.jsx), so moving a piece leaves the notes, and
  // everything else around it, alone.
  frame(vaultId) {
    const layout = this.layout(vaultId);
    if (layout === this.framed?.latest) return this.framed.layout;
    const key = frameKey(layout);
    this.framed = key === this.framed?.key ? { ...this.framed, latest: layout } : { key, layout, latest: layout };
    return this.framed.layout;
  }
}

const frameKey = (layout) => {
  const { zones, ...rest } = layout;
  const filled = Object.entries(zones).map(([zone, list]) => [zone, list.length > 0, list.some((item) => item.type === 'files'), list.some((item) => item.type === 'search')]);
  return JSON.stringify([rest, filled, needsBar(layout)]);
};

export const interfaceStore = new InterfaceStore();

// `select(store)`: a part of the interface. The component renders again only
// when that part is another object (the functions in lib/interface.js keep
// what they don't change).
export function useInterface(select) {
  const latest = useRef(select);
  latest.current = select;
  const subscribe = useCallback((listener) => interfaceStore.subscribe(listener), []);
  return useSyncExternalStore(subscribe, () => latest.current(interfaceStore));
}
