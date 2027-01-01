// What the note editor asks of the app around it: following links, opening
// files, completing note names. Each argument but `attach` and `flush` (hands
// over what was typed) is a function that answers what's current.
import { backend } from '../lib/backend.js';
import { encodeNoteFile, joinPath, parentPath } from '../lib/noteFile.js';
import { noteLinkSuggestions } from '../lib/noteLinks.js';
import { toast } from '../lib/toast.js';

const errorText = (error) => String(error?.message || error);

export function createEditorContext({ store, vaultId, activeId, settings, actions, attach, flush }) {
  const resolveFile = (dest) => {
    if (!dest || /^[a-z][a-z0-9+.-]*:/i.test(dest)) return null;
    let path = dest;
    try {
      path = decodeURIComponent(dest);
    } catch {
      // Keep it as written.
    }
    path = path.replace(/^<|>$/g, '').replace(/\\/g, '/').replace(/^\.\//, '').split(/[?#]/)[0];
    const note = store().get(activeId());
    const candidates = [];
    if (note?.folder && !path.startsWith('/')) candidates.push(joinPath(note.folder, path));
    candidates.push(path.replace(/^\/+/, ''));
    const normalize = (value) => {
      const parts = [];
      for (const part of value.split('/')) {
        if (!part || part === '.') continue;
        if (part === '..') parts.pop();
        else parts.push(part);
      }
      return parts.join('/');
    };
    for (const candidate of candidates.map(normalize)) {
      if (store().hasFile(candidate) || store().byPath(candidate)) return candidate;
    }
    return null;
  };
  return {
    // The editor kept typing that clashed with a change from outside:
    // that change is kept (a sync conflict, or a note of its own).
    keepOtherVersion(noteId, content, base = '') {
      const note = store().get(noteId);
      if (note) store().keepOtherVersion({ path: note.path, base: base ? encodeNoteFile(note, base) : '', ours: '', theirs: encodeNoteFile(note, content) });
    },
    openLink(target, options = {}) {
      const found = store().resolve(target);
      if (found) actions().open(found.id, { focus: true, where: options.newTab ? 'tab' : undefined });
      else {
        const title = target.split('#')[0].split('/').pop().trim();
        const folder = target.includes('/') ? parentPath(target.split('#')[0]) : '';
        if (title) actions().newNote(folder, title, options.newTab ? 'tab' : undefined);
      }
    },
    openUrl(url) {
      if (!/^(https?:|mailto:)/i.test(url)) {
        const path = resolveFile(url);
        if (path) backend.open(vaultId(), path).catch((error) => toast(errorText(error), { tone: 'error' }));
        return;
      }
      backend.openUrl(url).catch((error) => toast(errorText(error), { tone: 'error' }));
    },
    openFile(path) {
      if (!path) return;
      const note = store().byPath(path);
      if (note) actions().open(note.id);
      else backend.open(vaultId(), path).catch((error) => toast(errorText(error), { tone: 'error' }));
    },
    revealFile: (path) => actions().reveal(path),
    resolveFile,
    // `found()` once the vault has the file; answers how to stop waiting.
    whenFile(dest, found) {
      const stop = store().subscribe(() => {
        if (!resolveFile(dest)) return;
        stop();
        found();
      });
      return stop;
    },
    assetUrl: (path) => backend.assetUrl(store().root, path),
    fileSize: () => 0,
    resolveLink: (target) => store().resolve(target),
    // Changes whenever resolveLink's answers may.
    linksVersion: () => store().version,
    linkSuggestions: (query) => noteLinkSuggestions(store().list, query, { excludeId: activeId(), limit: 30 }),
    saveAttachment: (name, bytes) => store().saveAttachment(name, bytes),
    // Change a note's text whether or not an editor shows it.
    changeNote(id, change) {
      flush();
      const note = store().get(id);
      if (note) store().updateContent(id, change(note.content));
    },
    attachFiles: attach,
    notify: (message, tone) => toast(message, { tone }),
    settings,
    onEscape() {
      if (actions().back()) return true;
      actions().focusSidebar();
      return true;
    },
    focusTitle: () => actions().focusTitle(false),
    searchFor: (tag) => actions().focusSearch(`#${tag}`)
  };
}
