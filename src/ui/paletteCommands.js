// What the command palette lists: notes, commands, blocks to insert, and the
// pages one level down. `env` is the workspace (store, actions, settings…).
import { BLOCKS } from '../editor/commands.js';
import { backend, hosted } from '../lib/backend.js';
import { searchNotes } from '../lib/search.js';
import { BUILTIN_THEMES } from '../lib/themes.js';
import { SHORTCUTS } from '../lib/shortcuts.js';
import { baseName, parentPath, pathKey } from '../lib/noteFile.js';
import { filterItems } from './CommandPalette.jsx';
import { vaultIconComponent } from './VaultIcon.jsx';
import { interfaceStore } from '../state/interfaceStore.js';
import { PRESETS } from '../lib/interface.js';
import { pieceIcon } from '../custom/pieceIcons.js';
import { syncManager } from '../lib/sync/manager.js';
import {
  IconMerge,
  IconSync,
  IconBack,
  IconClose,
  IconDock,
  IconFloat,
  IconNewTab,
  IconOutline,
  IconSplit,
  IconSplitDown,
  IconCallout,
  IconChart,
  IconCode,
  IconCopy,
  IconDivider,
  IconExport,
  IconFolder,
  IconForward,
  IconGlobe,
  IconGraph,
  IconHistory,
  IconH1,
  IconH2,
  IconH3,
  IconImage,
  IconImport,
  IconKeyboard,
  IconLink,
  IconList,
  IconListOrdered,
  IconMath,
  IconMove,
  IconNewFolder,
  IconNewNote,
  IconNote,
  IconPalette,
  IconPie,
  IconPin,
  IconQuote,
  IconRefresh,
  IconRename,
  IconScratch,
  IconSearch,
  IconSettings,
  IconSidebar,
  IconSpoiler,
  IconTable,
  IconTask,
  IconTrash,
  IconType,
  IconVault,
  IconWiki,
  IconEye,
  IconPlus,
  IconUnpin,
  IconCustomize,
  IconLayouts,
  IconWindow
} from './icons.js';

export const BLOCK_ICONS = {
  h1: IconH1,
  h2: IconH2,
  h3: IconH3,
  bullet: IconList,
  ordered: IconListOrdered,
  task: IconTask,
  quote: IconQuote,
  callout: IconCallout,
  code: IconCode,
  table: IconTable,
  math: IconMath,
  divider: IconDivider,
  link: IconLink,
  wikilink: IconWiki,
  file: IconImage,
  embed: IconGlobe,
  pie: IconPie,
  graph: IconChart,
  spoiler: IconSpoiler
};

function noteItem(note, extra = {}) {
  return {
    id: `note:${note.id}`,
    label: note.title || 'Untitled',
    detail: note.folder || '',
    icon: note.scratch ? IconScratch : note.pinned ? IconPin : IconNote,
    note,
    ...extra
  };
}

function commandList(env) {
  const { active, settings } = env;
  const has = Boolean(active);
  const real = has && !active.scratch;
  const groups = [
    {
      heading: 'Note',
      items: [
        { id: 'cmd:new-note', label: 'New note', icon: IconNewNote, shortcut: SHORTCUTS.newNote, keywords: 'create add', run: () => env.actions.newNote(null) },
        { id: 'cmd:new-folder', label: 'New folder', icon: IconNewFolder, shortcut: SHORTCUTS.newFolder, keywords: 'create directory', run: () => env.actions.newFolderAndRename(env.actions.currentFolder()) },
        { id: 'cmd:scratch', label: 'New scratchpad', icon: IconScratch, keywords: 'temporary quick unsaved', run: () => env.actions.newScratch() },
        real && { id: 'cmd:rename', label: 'Rename note', icon: IconRename, shortcut: SHORTCUTS.rename, keywords: 'title', run: () => env.actions.focusTitle(true) },
        real && { id: 'cmd:pin', label: active.pinned ? 'Unpin note' : 'Pin note', icon: active.pinned ? IconUnpin : IconPin, shortcut: SHORTCUTS.pin, keywords: 'favorite star bookmark', run: () => env.actions.pin(active.id, !active.pinned) },
        real && { id: 'cmd:move', label: 'Move note to…', icon: IconMove, keywords: 'folder file', page: { id: 'move', title: 'Move to', placeholder: 'Choose a folder…', data: active.id } },
        real && { id: 'cmd:duplicate', label: 'Duplicate note', icon: IconCopy, keywords: 'copy clone', run: () => env.actions.duplicate(active.id) },
        real && { id: 'cmd:copy-link', label: 'Copy link to note', icon: IconLink, keywords: 'wikilink reference', run: () => env.actions.copyLink(active.id) },
        active?.scratch && { id: 'cmd:keep', label: 'Keep scratchpad as a note', icon: IconScratch, keywords: 'save', run: () => env.actions.keepScratch(active.id) },
        { id: 'cmd:import', label: 'Import Markdown file…', icon: IconImport, keywords: 'open md', run: () => env.actions.importMarkdown() },
        has && { id: 'cmd:export', label: 'Export note as Markdown…', icon: IconExport, keywords: 'save md download', run: () => env.actions.exportNote(active.id) },
        real && !hosted && { id: 'cmd:reveal', label: 'Show note in folder', icon: IconFolder, keywords: 'reveal explorer finder files', run: () => env.actions.reveal(active.path) },
        has && { id: 'cmd:delete', label: active.scratch ? 'Discard scratchpad' : 'Delete note', icon: IconTrash, danger: true, keywords: 'remove trash', run: () => env.actions.deleteNote(active.id) }
      ]
    },
    {
      heading: 'Go To',
      items: [
        { id: 'cmd:graph', label: 'Graph', icon: IconGraph, shortcut: SHORTCUTS.graph, keywords: 'links network map view', run: () => env.actions.openGraph() },
        { id: 'cmd:search', label: 'Search in all notes', icon: IconSearch, shortcut: SHORTCUTS.search, keywords: 'find text', run: () => env.actions.focusSearch() },
        env.canBack && { id: 'cmd:back', label: 'Back', icon: IconBack, shortcut: SHORTCUTS.back, keywords: 'previous history', run: () => env.actions.back() },
        env.canForward && { id: 'cmd:forward', label: 'Forward', icon: IconForward, shortcut: SHORTCUTS.forward, keywords: 'next history', run: () => env.actions.forward() },
        { id: 'cmd:sidebar-focus', label: 'Focus files', icon: IconSidebar, keywords: 'tree sidebar', run: () => env.actions.focusSidebar() }
      ]
    },
    {
      heading: 'Tabs And Panels',
      items: [
        has && { id: 'cmd:new-tab', label: 'Open note in a new tab…', icon: IconNewTab, keywords: 'tab open', page: { id: 'open-in', title: 'Open in a new tab', placeholder: 'Find a note…', data: 'tab' } },
        has && { id: 'cmd:split-right', label: 'Split right', icon: IconSplit, shortcut: SHORTCUTS.splitRight, keywords: 'side by side pane column', run: () => env.actions.split(null, 'right') },
        has && { id: 'cmd:split-down', label: 'Split down', icon: IconSplitDown, keywords: 'pane row below', run: () => env.actions.split(null, 'below') },
        { id: 'cmd:close-tab', label: 'Close tab', icon: IconClose, shortcut: SHORTCUTS.closeTab, keywords: 'panel', run: () => env.actions.closeActive() },
        { id: 'cmd:float', label: env.actions.activeIsFloating() ? 'Dock panel' : 'Float panel', icon: env.actions.activeIsFloating() ? IconDock : IconFloat, keywords: 'undock window detach pop out attach', run: () => env.actions.floatActive() },
        { id: 'cmd:files', label: env.actions.panelOpen('files') ? 'Hide files' : 'Show files', icon: IconSidebar, shortcut: SHORTCUTS.toggleSidebar, keywords: 'sidebar tree toggle panel', run: () => env.actions.toggleFiles() },
        { id: 'cmd:outline', label: env.actions.panelOpen('outline') ? 'Hide outline' : 'Show outline', icon: IconOutline, shortcut: SHORTCUTS.outline, keywords: 'headings toc table of contents panel', run: () => env.actions.togglePanel('outline') },
        { id: 'cmd:backlinks', label: env.actions.panelOpen('backlinks') ? 'Hide linked mentions' : 'Show linked mentions', icon: IconLink, keywords: 'backlinks references panel', run: () => env.actions.togglePanel('backlinks') },
        { id: 'cmd:reset-layout', label: 'Reset tabs and panels', icon: IconRefresh, keywords: 'layout default restore close', run: () => env.actions.resetLayout() }
      ]
    },
    has && {
      heading: 'Insert',
      items: [{ id: 'cmd:insert', label: 'Insert block…', icon: IconPlus, keywords: 'table code math image embed chart', page: { id: 'insert', title: 'Insert', placeholder: 'Choose a block…' } }]
    },
    {
      heading: 'Vault',
      items: [
        { id: 'cmd:switch-vault', label: 'Switch vault…', icon: IconVault, keywords: 'open change', page: { id: 'vaults', title: 'Vaults', placeholder: 'Choose a vault…' } },
        { id: 'cmd:add-vault', label: 'Add vault…', icon: IconPlus, keywords: 'new create open folder', run: () => env.actions.addVault() },
        !hosted && { id: 'cmd:vault-folder', label: 'Show vault in folder', icon: IconFolder, keywords: 'reveal explorer finder', run: () => env.actions.reveal('') },
        { id: 'cmd:reload', label: hosted ? 'Reload notes' : 'Reload notes from disk', icon: IconRefresh, keywords: 'refresh rescan sync', run: () => env.actions.reload() },
        syncManager.status(env.vault.id) && { id: 'cmd:sync-now', label: 'Sync now', icon: IconSync, keywords: 'server upload download', run: () => syncManager.syncNow(env.vault.id) },
        syncManager.status(env.vault.id)?.conflicts > 0 && { id: 'cmd:sync-conflicts', label: 'Resolve sync conflicts…', icon: IconMerge, keywords: 'merge versions', run: () => env.actions.resolveConflicts() },
        backend.backups && { id: 'cmd:backups', label: 'Back up or restore notes…', icon: IconHistory, keywords: 'backup zip history recover version', run: () => env.actions.openSettings('backups') },
        { id: 'cmd:sync-settings', label: 'Sync settings', icon: IconSync, keywords: 'server devices self-hosted', run: () => env.actions.openSettings('sync') }
      ]
    },
    {
      heading: 'Appearance',
      items: [
        { id: 'cmd:customize', label: 'Customize', icon: IconCustomize, shortcut: SHORTCUTS.customize, keywords: 'edit interface layout components windows drag widgets', run: () => env.actions.customize() },
        { id: 'cmd:layout', label: 'Switch layout…', icon: IconLayouts, keywords: `interface ${PRESETS.map((preset) => preset.name).join(' ')}`, page: { id: 'layouts', title: 'Layouts', placeholder: 'Choose a layout…' } },
        interfaceStore.value.windows.length > 0 && { id: 'cmd:window', label: 'Open window…', icon: IconWindow, keywords: `canvas ${interfaceStore.value.windows.map((item) => item.name).join(' ')}`, page: { id: 'windows', title: 'Windows', placeholder: 'Choose a window…' } },
        { id: 'cmd:theme', label: 'Change theme…', icon: IconPalette, keywords: 'dark light color', page: { id: 'theme', title: 'Theme', placeholder: 'Choose a theme…' } },
        { id: 'cmd:live-preview', label: settings.livePreview ? 'Show Markdown source' : 'Turn on live preview', icon: IconEye, keywords: 'source raw markdown toggle', run: () => env.update({ livePreview: !settings.livePreview }) },
        { id: 'cmd:width', label: settings.readableWidth ? 'Use full width' : 'Use readable line width', icon: IconType, keywords: 'wide line length', run: () => env.update({ readableWidth: !settings.readableWidth }) }
      ]
    },
    {
      heading: 'Quicknote',
      items: [
        { id: 'cmd:settings', label: 'Settings', icon: IconSettings, shortcut: SHORTCUTS.settings, keywords: 'preferences options', run: () => env.actions.openSettings() },
        { id: 'cmd:shortcuts', label: 'Keyboard shortcuts', icon: IconKeyboard, keywords: 'keys help hotkeys', run: () => env.actions.openSettings('shortcuts') }
      ]
    }
  ];
  return groups.filter(Boolean).map((group) => ({ ...group, items: group.items.filter(Boolean) }));
}

function blockItems(env) {
  return BLOCKS.map((block) => ({
    id: `block:${block.id}`,
    label: block.label,
    keywords: block.keywords,
    detail: block.hint,
    icon: BLOCK_ICONS[block.id],
    run: () => env.actions.insertBlock(block)
  }));
}

function folderTargets(env, exclude = null) {
  const folders = ['', ...[...env.store.tree.keys()].filter((path) => path && !path.startsWith('.'))]
    .filter((path) => !exclude || (pathKey(path) !== pathKey(exclude) && !pathKey(path).startsWith(`${pathKey(exclude)}/`)));
  return folders.sort((a, b) => a.localeCompare(b));
}

// With a query, the groups whose best match is better come first.
function rankGroups(groups, query) {
  const filtered = groups.map((group) => ({ ...group, items: filterItems(group.items, query) }));
  if (!query.trim()) return filtered;
  const best = (group) => Math.max(-Infinity, ...group.items.map((item) => item.score ?? 0));
  return filtered.sort((a, b) => best(b) - best(a));
}

export function createPaletteSource(env) {
  return (page, query) => {
    const q = query.trim();

    if (!page) {
      if (q.startsWith('>')) {
        return rankGroups(commandList(env), q.slice(1));
      }
      if (!q) {
        const recent = env.recent.map((id) => env.store.get(id)).filter((note) => note && note.id !== env.active?.id).slice(0, 6);
        return [{ heading: 'Recent', items: recent.map((note) => noteItem(note)) }, ...commandList(env)];
      }
      const notes = searchNotes(env.store.list, q, { limit: 12 }).map((result) => noteItem(result.note, {
        indices: result.titleIndices,
        snippet: result.snippet,
        run: () => env.actions.open(result.note.id, { focus: true })
      }));
      const exact = env.store.list.some((note) => note.title.toLowerCase() === q.toLowerCase());
      const create = !exact && !/[\\/:*?"<>|]/.test(q)
        ? [{ id: 'create-note', label: `Create note “${q}”`, icon: IconPlus, run: () => env.actions.newNote(null, q) }]
        : [];
      const commands = filterItems(commandList(env).flatMap((group) => group.items), q, 6);
      const blocks = env.active ? filterItems(blockItems(env), q, 4) : [];
      const noteGroup = { heading: 'Notes', items: notes.map((item) => ({ ...item, run: item.run || (() => env.actions.open(item.note.id, { focus: true })) })) };
      // Notes first when any match; otherwise the commands, and creating a
      // note last, so Enter on a command's name runs it.
      if (notes.length) {
        return [{ ...noteGroup, items: [...noteGroup.items, ...create] }, { heading: 'Commands', items: commands }, { heading: 'Insert', items: blocks }];
      }
      return [{ heading: 'Commands', items: commands }, { heading: 'Insert', items: blocks }, { heading: 'New', items: create }];
    }

    if (page.id === 'commands') return rankGroups(commandList(env), q);

    if (page.id === 'open-in') {
      const notes = q
        ? searchNotes(env.store.list, q, { limit: 20 }).map((result) => noteItem(result.note, { indices: result.titleIndices, snippet: result.snippet }))
        : env.store.list.filter((note) => !note.scratch).slice(0, 20).map((note) => noteItem(note));
      return [{ heading: 'Notes', items: notes.map((item) => ({ ...item, run: () => env.actions.open(item.note.id, { focus: true, where: page.data }) })) }];
    }

    if (page.id === 'insert') return [{ heading: 'Blocks', items: filterItems(blockItems(env), q) }];

    if (page.id === 'vaults') {
      const items = env.vaults.map((vault) => ({
        id: `vault:${vault.id}`,
        label: vault.name,
        detail: vault.exists === false ? 'Folder not found' : hosted ? '' : vault.path,
        icon: vaultIconComponent(vault),
        checked: vault.id === env.vault.id,
        disabled: vault.exists === false,
        run: () => vault.id !== env.vault.id && env.actions.switchVault(vault.id)
      }));
      return [
        { heading: 'Vaults', items: filterItems(items, q) },
        { heading: '', items: filterItems([{ id: 'vault:add', label: 'Add vault…', icon: IconPlus, run: () => env.actions.addVault() }, { id: 'vault:manage', label: 'Manage vaults…', icon: IconSettings, run: () => env.actions.openSettings('vaults') }], q) }
      ];
    }

    if (page.id === 'layouts') {
      const items = interfaceStore.value.layouts.map((layout) => ({
        id: `layout:${layout.id}`,
        label: layout.name,
        icon: IconLayouts,
        checked: layout.id === env.layoutId,
        run: () => env.actions.useLayout(layout.id)
      }));
      return [
        { heading: 'Layouts', items: filterItems(items, q) },
        { heading: '', items: filterItems([{ id: 'layout:edit', label: 'Customize…', icon: IconCustomize, run: () => env.actions.customize() }], q) }
      ];
    }

    if (page.id === 'windows') {
      const items = interfaceStore.value.windows.map((item) => ({
        id: `window:${item.id}`,
        label: item.name,
        icon: pieceIcon(item.icon, IconWindow),
        run: () => env.actions.openWindow(item.id)
      }));
      return [{ heading: 'Windows', items: filterItems(items, q) }];
    }

    if (page.id === 'theme') {
      const themes = [
        { id: 'system', name: 'System' },
        ...Object.entries(BUILTIN_THEMES).map(([id, theme]) => ({ id, ...theme })),
        ...env.settings.customThemes.map((theme) => ({ ...theme, id: `custom:${theme.name}` }))
      ];
      return [{
        heading: 'Themes',
        items: filterItems(themes.map((theme) => ({
          id: `theme:${theme.id}`,
          label: theme.name,
          swatch: theme.bg ? `linear-gradient(135deg, ${theme.bg} 50%, ${theme.accent} 50%)` : 'linear-gradient(135deg, #ffffff 50%, #151517 50%)',
          checked: env.settings.theme === theme.id,
          run: () => env.update({ theme: theme.id })
        })), q)
      }];
    }

    if (page.id === 'move' || page.id === 'move-folder') {
      const isFolder = page.id === 'move-folder';
      const note = isFolder ? null : env.store.get(page.data);
      const from = isFolder ? parentPath(page.data) : note?.folder;
      const items = folderTargets(env, isFolder ? page.data : null).map((folder) => ({
        id: `folder:${folder}`,
        label: folder || 'Vault root',
        keywords: baseName(folder),
        icon: IconFolder,
        checked: folder === from,
        run: () => (isFolder ? env.actions.moveFolderTo(page.data, folder) : env.actions.moveNoteTo(page.data, folder))
      }));
      const typed = q.replace(/^\/+|\/+$/g, '');
      const exists = typed && items.some((item) => item.label.toLowerCase() === typed.toLowerCase());
      const create = typed && !exists && !/[\\:*?"<>|]/.test(typed)
        ? [{ id: 'folder:new', label: `New folder “${typed}”`, icon: IconNewFolder, run: () => (isFolder ? env.actions.moveFolderTo(page.data, typed, true) : env.actions.moveNoteTo(page.data, typed, true)) }]
        : [];
      return [{ heading: 'Folders', items: [...filterItems(items, q), ...create] }];
    }

    return [];
  };
}
