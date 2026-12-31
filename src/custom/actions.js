// What a button (or a clicked component) can do. `arg` names the kind of
// target the inspector asks for. `run(actions, arg)` gets the workspace's
// actions, in a window of its own a version of them that asks the main
// window (see CanvasWindow.jsx).
export const ACTIONS = [
  { id: 'newNote', label: 'New note', run: (a) => a.newNote(null) },
  { id: 'openDaily', label: 'Open today’s note', run: (a) => a.openDaily() },
  { id: 'newScratch', label: 'New scratchpad', run: (a) => a.newScratch() },
  { id: 'openNote', label: 'Open a note', arg: 'note', run: (a, id) => a.open(id, { focus: true }) },
  { id: 'openWindow', label: 'Open a window', arg: 'window', run: (a, id) => a.openWindow(id) },
  { id: 'layout', label: 'Switch layout', arg: 'layout', run: (a, id) => a.useLayout(id) },
  { id: 'url', label: 'Open a web page', arg: 'url', run: (a, url) => a.openUrl(url) },
  { id: 'palette', label: 'Search', run: (a) => a.openPalette() },
  { id: 'search', label: 'Search in all notes', run: (a) => a.focusSearch() },
  { id: 'graph', label: 'Graph', run: (a) => a.togglePanel('graph') },
  { id: 'outline', label: 'Outline', run: (a) => a.togglePanel('outline') },
  { id: 'backlinks', label: 'Linked mentions', run: (a) => a.togglePanel('backlinks') },
  { id: 'left', label: 'Left column', run: (a) => a.toggleColumn('left') },
  { id: 'right', label: 'Right column', run: (a) => a.toggleColumn('right') },
  { id: 'back', label: 'Back', run: (a) => a.back() },
  { id: 'forward', label: 'Forward', run: (a) => a.forward() },
  { id: 'settings', label: 'Settings', run: (a) => a.openSettings() },
  { id: 'customize', label: 'Customize', run: (a) => a.customize() }
];

export const actionOf = (action) => ACTIONS.find((item) => item.id === action?.do) || null;

export function runAction(actions, action) {
  const found = actionOf(action);
  if (!found || (found.arg && !action.arg)) return;
  if (found.id === 'url' && !/^(https?:\/\/|mailto:)/i.test(action.arg)) return;
  found.run(actions, action.arg);
}
