# Customize Quicknote

Customize zooms the whole window out and puts it on a workbench: what you can add on the left, the
settings of what you picked on the right, and your own window, live, in the middle. Drag things
where you want them.

Open it from **Settings → Appearance → Customize**, the command palette (`Ctrl + P` → Customize) or
with `Ctrl + Shift + ,`. The same key, or **Done**, brings you back.

Everything you do shows right away and is saved. **Undo** goes back one step, and **Revert** puts
everything back the way it was when you opened Customize.

## Pieces and where they go

Everything around your notes is a piece: the files, the search field, a calendar, a button. A piece
can go in

- the **bars**: the top bar (start, middle, end) and the bottom bar,
- the **columns** left and right of your notes,
- the space **over your notes**, where it gets a small floating panel.

Drag a piece from the library on the left, or drag one that's already there. An outline shows where
it will land, and the others make room. Drop it on the bin, or press `Delete`, to remove it. Hold
`Shift` to float a piece over a column or bar instead of putting it in.

### Bars and columns

They lay themselves out: pieces follow each other in the order you drop them. Three things at the
top of the library space them out:

- **Divider**: a line between two pieces
- **Small space**: a little room
- **Flexible space**: takes all the room that's left, and so pushes what comes after it to the end

A piece is as large as it needs to be (**Fit**) or takes the room that's left (**Fill**). You can
also drag its edge; double-click the edge to undo that.

### Floating panels

Drop a piece over your notes and it floats there in a panel of its own. Drop another one onto the
panel, or at its side, and it joins: the panel grows, and the two share a grid. Drag it out again to
give it its own panel.

You don't need Customize to move them. Point at a panel and a grip and a close button appear: drag
the grip to move it, drag an edge to resize it. A panel stays with the edges it's near when the
window changes size.

### Keys

| Key | What it does |
| --- | --- |
| `Ctrl + Z` / `Ctrl + Shift + Z` | Undo / redo |
| Arrow keys | Move the piece one step |
| `Shift` + arrow keys | Make it one step larger or smaller, on a grid or in a panel |
| `Ctrl + D` | Duplicate it |
| `Delete` | Remove it |
| `Esc` | Cancel the drag, let go of the piece, or go back |

## How a piece looks

Click a piece to change it. Most have the same few choices:

- **Show**: its icon, its text, both, or no header at all. For most pieces you can pick
  another icon, too.
- **Look**: **Ghost** (no background), **Subtle** (a light tint), **Secondary** (a solid background)
  or **Accent** (your accent color)
- **Size**: S, M or L
- **Corners**: square, soft or round

The colors come from your theme, so everything keeps matching when you switch to another one. Text,
buttons, inputs and images have a few finer settings under **More**.

## The library

What's used most is at the top, shown as it looks. The rest is under **More pieces**:

- **Around your notes**: files, column toggle, back and forward, search, outline, linked mentions,
  vault, save state, sync state
- **Notes**: note list, a note, quick capture
- **Tasks and calendar**: tasks (from `- [ ]` lines in your notes), a calendar of daily notes
- **Info and focus**: clock, word count, writing goal, focus timer
- **Charts and web**: a chart or a single value from a table in a note, the graph, a web page
- **Basic parts**: text, button, input, image and code, to build your own

Text and buttons can hold live values: `{time}`, `{date}`, `{weekday}`, `{greeting}`, `{note}`,
`{folder}`, `{words}`, `{vault}`, `{notes}` and `{tasks}`.

## Layouts

A layout is one arrangement of the window. The menu at the top left switches between them, makes new
ones and renames, duplicates, exports or deletes them. You start with

- **Default**: Quicknote as it always looked
- **Focus**: only your note
- **Planner**: tasks and a calendar beside your notes
- **Dashboard**: a window with your day at a glance

Outside Customize, switch with `Ctrl + P` → **Switch layout…**. **Only in …** in the menu keeps a
layout to the vault you're in, so Work can look different from Personal.

## Your own components

Press **+** next to **Your components** to build one out of parts, on a small grid. It then shows up
in the library and can be used as often as you like; change it once and it changes everywhere.

### Code

The **Code** part runs your own HTML, CSS and JavaScript:

```html
<b id="count"></b> notes
```

```js
const show = async () => {
  const notes = await quicknote.notes();
  document.getElementById('count').textContent = notes.length;
};
show();
quicknote.onChange(show);
```

| Call | Gives |
| --- | --- |
| `await quicknote.notes()` | All notes: `id`, `title`, `folder`, `pinned`, `createdAt`, `updatedAt` |
| `await quicknote.note(idOrTitle)` | One note, with its `content` |
| `await quicknote.current()` | The open note, with its `content` |
| `await quicknote.tasks()` | All tasks: `text`, `done`, `note`, `noteTitle`, `line` |
| `quicknote.onChange(listener)` | Calls `listener` when notes change |

The theme's colors are there as CSS variables: `--bg`, `--surface`, `--surface-2`, `--text`,
`--text-soft`, `--muted`, `--border`, `--accent`, `--accent-soft` and `--danger`.

Code can **read** your notes and nothing more. It can't change them, can't reach the rest of the
app, and can't reach the internet, so it can't send what it reads anywhere. That also means no
libraries from a CDN and no images from the web: put them in the code itself. When you import a file
that has code in it, Quicknote says so first.

## Your own windows

A window is a grid of twelve columns, shown as dots while you edit it. Pieces take whole cells: drag
one and it lands on the grid, drag its edge and it grows cell by cell. Whatever is in the way moves
over, and moves back if you change your mind. Drag the edges of the window itself to make it larger.

In use, the pieces stretch with the window. When it gets too narrow for them they rearrange into
fewer columns, and the window scrolls.

Make one with **+** next to **Your windows**. Under **Opens as** you choose whether it's a tab, a
floating panel or a desktop window of its own, which can stay on top of other apps.

Open it with `Ctrl + P` → **Open window…**, or from a button whose **When clicked** is "Open a
window". A layout can open one by itself too (**Opens with it**, with nothing selected).

## Look

With nothing selected, the **Look** tab on the right has the theme and the shape of the whole
interface: corners, spacing, lines and shadows. They're the same settings as in Settings →
Appearance. See [Custom themes](custom-themes.md) for the colors.

## Share

**Export…** in the menu of a layout, component or window saves it as a file, together with the
components and windows it uses. **Import…** (in the layout menu) adds such a file next to what you
have; it never replaces anything.

Your layouts, components and windows are kept in `interface.json` in Quicknote's
[config folder](../README.md#your-notes-are-plain-files). They aren't synced between devices.

Windows and components made before they had a grid are placed on it: everything goes to the
cells nearest to where it was.
