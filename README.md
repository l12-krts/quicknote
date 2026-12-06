# Quicknote

Quicknote is a fast, keyboard-first desktop notes app (Tauri 2 + React). Notes are plain Markdown files in folders you choose, so they read well in any editor and sync with any tool.

## Features

- **Live Markdown editor.** Formatting marks fade out once the caret leaves them and come back when it returns, as in Obsidian. Headings, lists, task lists, quotes, callouts, code, math, tables, images and embeds all render in place.
- **Blocks with `:`.** Type `:` at the start of a line, or after a space, for a small menu of blocks at the caret. It lists headings, lists, tasks, callouts, code, tables, math, dividers, links, attachments, web pages, pie charts, function graphs and spoilers. Keep typing to filter (`:tab` → Table), then press `Enter` to insert. You can switch the key to `/` in Settings → Editor.
- **Tables you edit in place.** Excel-style formulas, stored as standard GFM pipe tables.
- **Vaults.** Each vault is a folder of notes and subfolders. Switch between vaults from the sidebar or the command palette.
- **Sidebar.**
  - Nested folders with drag and drop.
  - Pinned notes and sorting.
  - Search across all notes, with snippets.
  - Context menus for notes and folders.
- **Command palette.**
  - Fuzzy note search with a preview.
  - Commands grouped and shown with their shortcuts.
  - Insert blocks, switch vault or theme, and move notes.
- **Note links.**
  - `[[Note links]]` with suggestions as you type.
  - Backlinks under each note, or in their own Linked mentions panel.
  - A graph of how notes link, opened as a tab.
  - An outline of the note's headings.
- **Tabs, splits and floating panels.**
  - Every part of the window is a panel you can drag: notes, Files, Outline, Linked mentions and Graph.
  - Drop a tab on another tab bar to join that group, or on an edge to split the view to the right, left, above or below.
  - Float a group over the window and dock it back with the buttons at the end of its tab bar. Maximize a group to focus on it.
  - Drag a note from Files onto a tab bar or an edge to open it there. `Ctrl`-click or middle-click opens a note or link in a new tab.
  - The tabs share the top bar with the window buttons, so there is only one bar. The layout is saved per vault; "Reset layout" in the palette puts it back.
- **Navigation.** Each tab has its own back and forward, like a browser (`Alt + ←/→`, `Esc`, mouse side buttons).
- **Themes.** Dark and light (or follow the system), more built-in themes, accent colors and custom theme files.
- **Settings page.** Sections for Appearance, Editor, Vaults, Shortcuts and About.
- **Scratchpad.** `--scratchpad` opens a note that is only saved if you keep it.

## Vaults

The first time Quicknote starts, it asks where to keep your notes (a `Quicknote` folder in Documents by default) and which theme you like. Add more vaults later from the vault menu at the top of the sidebar, the palette ("Switch vault…"), or Settings → Vaults. There you can also rename a vault, show it in its folder, locate it after it moved, or remove it from the list (its files stay where they are).

Notes from Quicknote 3.0 (the app-data `vault/notes` folder) are moved into your first vault during onboarding:

- Blocks become Markdown.
- Attachments go to the vault's `attachments/` folder.
- The old folder is kept as a backup.

## File format

Each note is one `.md` file named after its title, inside its folder. The first line is a small metadata comment, and everything after it is plain Markdown:

```
<!-- quicknote: {"id":"n-lx2k9a01ab3c","createdAt":"2026-11-30T09:12:00.000Z","updatedAt":"2026-12-01T17:40:00.000Z"} -->
Regular **Markdown** from here on — lists, tables, code, [[links]] …
```

Renaming or moving a note renames or moves its file, and links to it are updated. Attachments you drop, paste or attach are copied into the vault's `attachments/` folder and linked with a relative path (`![photo.png](attachments/photo.png)`).

Quicknote's own blocks are fenced code blocks that other editors show as code:

| Block | Markdown |
| --- | --- |
| Pie chart | ```` ```qn-pie ```` with `Label: amount` lines |
| Function graph | ```` ```qn-graph ```` with one expression per line, such as `sin(x)` |
| Web page | ```` ```qn-embed ```` with a URL |
| Spoiler | ```` ```qn-spoiler Title ```` with Markdown inside |
| Math | `$$ … $$` |
| Callout | `> [!note] Title` |

Notes are saved a moment after you stop typing, and right away when you switch notes or close the window. Changes made to the files by other apps are picked up when the window regains focus.

Settings, custom themes and the vault list are stored in the app's config folder:

| OS | Folder |
| --- | --- |
| Windows | `%APPDATA%\com.l12.quicknote` |
| Linux | `~/.config/com.l12.quicknote` |
| macOS | `~/Library/Application Support/com.l12.quicknote` |

## Keyboard shortcuts

`Ctrl` is `⌘` on macOS. Every shortcut is also listed in Settings → Shortcuts.

**General**

| Shortcut | Action |
| --- | --- |
| `Ctrl + P` | Search notes and commands |
| `Ctrl + Shift + P` | Commands |
| `Ctrl + N` / `Ctrl + Shift + N` | New note / new folder |
| `Ctrl + Shift + F` | Search in all notes |
| `Ctrl + \` | Show or hide files |
| `Ctrl + G` | Graph |
| `Ctrl + Shift + O` | Outline |
| `Ctrl + ,` | Settings |

**Tabs and panels**

| Shortcut | Action |
| --- | --- |
| `Ctrl + T` | New note in a new tab |
| `Ctrl + W` | Close the tab |
| `Ctrl + Shift + \` | Split right |
| `Ctrl + PgDn` / `Ctrl + PgUp` | Next / previous tab (also `Ctrl + Tab` / `Ctrl + Shift + Tab`) |

**Navigation**

| Shortcut | Action |
| --- | --- |
| `Alt + ←` / `Alt + →` | Back / forward |
| `Esc` | Back. With no history, it moves focus to the sidebar. |
| `Ctrl + Enter` | Follow the link at the caret, or toggle the task |
| `F2` | Rename the note |
| `Ctrl + Shift + S` | Pin or unpin the note |

**Formatting**

| Shortcut | Action |
| --- | --- |
| `Ctrl + B` / `Ctrl + I` / `Ctrl + E` | Bold / italic / inline code |
| `Ctrl + Shift + X` / `Ctrl + Shift + H` | Strikethrough / highlight |
| `Ctrl + K` | Link |
| `Ctrl + Alt + 1`–`3` / `Ctrl + Alt + 0` | Heading 1–3 / plain text |
| `Tab` / `Shift + Tab` | Indent / outdent a list item |
| `:` (or `/`, see Settings → Editor) | Insert a block |
| `[[` | Link to a note |
| `Ctrl + F` | Find in the note |

Selecting text shows a toolbar with the same formatting actions. Lists continue when you press `Enter`, and an empty item ends the list.

**Command palette**

| Shortcut | Action |
| --- | --- |
| `↑` / `↓` | Move the selection |
| `Enter` | Run the selected command |
| `Tab` | Open a page, such as "Insert block…" or "Move to…" |
| `Backspace` | In an empty field, go back to the previous page |
| `Esc` | Close the palette |

**Sidebar**

| Shortcut | Action |
| --- | --- |
| `↑` / `↓` | Move |
| `←` / `→` | Close or open a folder |
| `Enter` | Open |
| `F2` | Rename |
| `Delete` | Delete. A toast lets you undo it. |
| `/` | Search |
| `Shift + F10` / Menu key | Context menu |

### Vim-style keys

Vim-style keys are off by default; turn them on in Settings → Editor → "Vim-style navigation". Once on:

- `j`/`k` move through the sidebar, menus and lists.
- `h`/`l` close and open folders.
- `g`/`G` jump to the top and bottom.
- `Ctrl + J`/`Ctrl + K` move in the command palette.

## Tables

Insert a table with `:table`, or write a GFM pipe table. The table becomes a grid you type into directly.

| Key or action | What it does |
| --- | --- |
| `Tab` / `Shift + Tab` | Move to the next or previous cell (the cell's text is selected) |
| `Enter` / `Shift + Enter` | Move down or up |
| Arrow keys | Move between cells. `←`/`→` move only at the edge of the text. |
| `Esc` or `Ctrl + Enter` | Leave the table |
| `Alt + ↑` / `Alt + ↓` | Insert a row above / below |
| `Alt + ←` / `Alt + →` | Insert a column left / right |
| `Alt + Delete` | Delete the row |
| `Alt + Shift + Delete` | Delete the column |
| `Backspace` in an empty row | Remove the row |
| Paste | Cells copied from a spreadsheet fill the grid from the current cell |
| Toolbar above the table | Add or delete rows and columns, align or sort a column, or show the Markdown source |

Cells starting with `=` are formulas, written like Excel's:

- **Values:** references `A1`, `$A$1` and ranges `A1:B3`; numbers, `"text"`, `TRUE` / `FALSE`.
- **Operators:**
  - `+ - * / ^` and percentages like `50%`.
  - `&` joins text.
  - Comparisons: `= <> < > <= >=`.
- **Functions:** `SUM AVERAGE MIN MAX COUNT COUNTA COUNTBLANK COUNTIF SUMIF AVERAGEIF PRODUCT MEDIAN ROUND ROUNDUP ROUNDDOWN INT TRUNC FLOOR CEILING ABS SIGN MOD POWER SQRT EXP LN LOG LOG10 PI IF IFERROR AND OR NOT CONCAT LEN LEFT RIGHT MID UPPER LOWER TRIM VALUE`.
- **Errors:** `#DIV/0!`, `#VALUE!`, `#REF!`, `#NAME?`, `#NUM!`, `#CIRC!` (a formula that refers to itself) or `#ERR!`.

## Attachments

Drop or paste files into a note, or use `:` → "Image or file…". Each file is copied into the vault's `attachments/` folder:

- Images, video and audio play in place.
- PDFs and other files show as a card.

Clicking a card opens the file with its default app only for these types:

- documents: `pdf`
- images: `png jpg jpeg gif webp svg bmp avif ico`
- audio: `mp3 wav flac ogg m4a aac`
- video: `mp4 webm mov m4v ogv mkv avi`
- text: `txt md csv json log`
- Office: `docx xlsx pptx odt ods odp odf`

Any other file is shown in its folder instead, so nothing in a note can run a program.

## Scratchpad

Launch Quicknote with `--scratchpad` (`quicknote.exe --scratchpad` on Windows, `quicknote --scratchpad` on Linux) for a temporary note that is never written to disk. It appears at the top of the sidebar until Quicknote quits. To save it as a regular note, run "Keep scratchpad as a note" from the palette or the sidebar.

Only one Quicknote runs at a time. Launching it again brings the window to the front, and `--scratchpad` then opens a new scratchpad there.

## Sync

Settings → **Sync** keeps vaults the same on all your devices through a sync server you run yourself (on its own, in Docker, or inside Quicknote on one of your computers), reached through an HTTPS tunnel such as Tailscale Funnel. Offline edits merge when the device is back; overlapping edits become conflicts you settle side by side. It's off by default. See [docs/sync.md](docs/sync.md).

## Agents (MCP)

Settings → **Agents** turns on an MCP server, so AI agents such as Claude Code can read, search and change your notes, also from the cloud through an HTTPS tunnel. It's off by default and needs an access key. See [docs/mcp.md](docs/mcp.md).

## Custom themes

See [docs/custom-themes.md](docs/custom-themes.md).

## Releases

Every push to `main` builds Quicknote on GitHub Actions and publishes a release tagged `v4.0.0-beta.1-build.<n>`. The release has these downloads:

- the Windows installer (NSIS);
- a portable Windows `.exe`;
- a Linux `.AppImage`;
- the sync server, `quicknote-sync-server`, for Linux (x64) and Windows (x64).

## Development

```bash
npm install
```

Run the interface in a browser. It uses an in-memory mock backend; add `?demo` for sample notes, or `?legacy` to try the 3.0 migration:

```bash
npm run dev
```

Run the desktop app:

```bash
npm run tauri dev
```

Build the frontend:

```bash
npm run build
```

Run the unit tests (pure modules, no Tauri or DOM):

```bash
npm test
```

Run the Rust tests:

```bash
cd src-tauri && cargo test --lib
cd server && cargo test
```

Sync against the real server: devices in Node (`test:sync`), and the interface in two browsers with Playwright (`test:e2e`). Both build the server first:

```bash
npm run test:sync
npm run test:e2e
```
