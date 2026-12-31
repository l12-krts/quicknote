<p align="center">
  <img src="app-icon.png" width="112" alt="Quicknote logo">
</p>

<h1 align="center">Quicknote</h1>

<p align="center">
  Fast, keyboard-first notes, kept as plain Markdown files in folders you choose.
</p>

<p align="center">
  <a href="https://github.com/l12-krts/quicknote/releases">Download</a> ·
  <a href="#features">Features</a> ·
  <a href="docs/sync.md">Sync</a> ·
  <a href="docs/ios.md">iPhone</a> ·
  <a href="docs/android.md">Android</a> ·
  <a href="docs/umbrel.md">Umbrel</a> ·
  <a href="docs/mcp.md">AI agents</a> ·
  <a href="#keyboard-shortcuts">Shortcuts</a>
</p>

![Quicknote with a trip plan open: a callout, task list, numbered list and a table, with folders in the sidebar](docs/screenshots/hero.png)

## Features

### Writing

- **A live Markdown editor.** Notes look finished while you write. Formatting marks like `**` and `#` fade in only around the caret, and headings slide into place as you type.
- **Blocks with `:`.** Type `:` at the start of a line for a menu of blocks: headings, lists, tasks, callouts, code, tables, math, charts, function graphs, spoilers, web pages, images and files. Keep typing to filter (`:tab` → Table). Prefer `/`? Switch it in Settings → Editor.
- **Tables that calculate.** Type into the grid like a spreadsheet. Cells starting with `=` are formulas (`=SUM(B2:D2)`, `=ROUND(E7/3, 0)`, `IF`, `AVERAGE` and more). Paste cells straight from a spreadsheet, and sort or align columns from the table's toolbar.
- **Charts, math and more.** Pie charts, function graphs, LaTeX math, callouts (tip, note, warning…), spoilers and embedded web pages, all drawn right in the note.
- **Code blocks** with syntax highlighting and a language icon.
- **Attachments.** Drop or paste images, video, audio and PDFs into a note.

<table>
  <tr>
    <td width="50%"><img src="docs/screenshots/tables.png" alt="A budget table with formulas, one being edited, and a pie chart"></td>
    <td width="50%"><img src="docs/screenshots/blocks.png" alt="The block menu opened with a colon"></td>
  </tr>
  <tr>
    <td align="center">Formulas and a pie chart</td>
    <td align="center">Type <code>:</code> to insert a block</td>
  </tr>
</table>

<details>
<summary>Table keys and formulas</summary>

| Key | What it does |
| --- | --- |
| `Tab` / `Shift + Tab` | Next / previous cell |
| `Enter` / `Shift + Enter` | Move down / up |
| `Alt + ↑` / `Alt + ↓` | Insert a row above / below |
| `Alt + ←` / `Alt + →` | Insert a column left / right |
| `Alt + Delete` / `Alt + Shift + Delete` | Delete the row / column |
| `Esc` | Leave the table |

Formulas work like a spreadsheet's: cell references (`A1`, `$A$1`, `A1:B3`), `+ - * / ^`, percentages, `&` to join text, comparisons, and the functions `SUM AVERAGE MIN MAX COUNT COUNTA COUNTBLANK COUNTIF SUMIF AVERAGEIF PRODUCT MEDIAN ROUND ROUNDUP ROUNDDOWN INT TRUNC FLOOR CEILING ABS SIGN MOD POWER SQRT EXP LN LOG LOG10 PI IF IFERROR AND OR NOT CONCAT LEN LEFT RIGHT MID UPPER LOWER TRIM VALUE`.

</details>

### Organizing and finding

- **Vaults.** A vault is a folder of notes and subfolders. Keep as many as you like (say, Personal and Work) and switch between them from the sidebar.
- **Sidebar.** Nested folders with drag and drop, pinned notes, sorting, and search across every note with highlighted snippets.
- **Command palette.** `Ctrl + P` finds any note (with a preview) and runs any command, with its shortcut shown next to it.
- **Links between notes.** Type `[[` to link to another note. Each note lists the notes that link to it, and the outline shows its headings. Renaming a note updates the links to it.
- **Graph.** See how your notes connect. Hover a note to light up its neighbours, click it to open it.

<table>
  <tr>
    <td width="50%"><img src="docs/screenshots/palette.png" alt="The command palette with recent notes, commands and a note preview"></td>
    <td width="50%"><img src="docs/screenshots/graph.png" alt="The graph of linked notes"></td>
  </tr>
  <tr>
    <td align="center">Command palette</td>
    <td align="center">Graph of linked notes</td>
  </tr>
</table>

### Making it yours

- **Customize everything.** Zoom the window out and drag its parts where you want them: files, search, tasks, a calendar, charts, a focus timer and more, in the bars, in the columns or floating over your notes. Give each one a look, a size, and an icon, text or both. Build your own components (with code, if you like) and whole windows on a simple grid, and switch between layouts. **[Customize Quicknote →](docs/customize.md)**
- **Tabs, splits and floating panels.** Open notes in tabs, drag a tab to an edge to split the window, or float a panel over the others. Files, Outline, Linked mentions and Graph are panels too. Each vault remembers its layout.
- **Back and forward** in every tab, like a browser (`Alt + ←` / `Alt + →`, or the mouse's side buttons).
- **Themes.** Dark, Light, Night sky, Soulless and Hacker (or follow the system), accent colors, fonts and text size. Edit every color, the corners, spacing, lines and shadows, or [load a theme from a file](docs/custom-themes.md).
- **Take a note anywhere.** Copy a whole note as Markdown or as rich text, or drag it into an email or another app.
- **Scratchpad.** Start Quicknote with `--scratchpad` for a quick note that's only saved if you decide to keep it.
- **Keyboard first.** You can change the shortcuts in Settings, and optional Vim-style keys (`j`/`k`, `h`/`l`, `g`/`G`) move through lists and menus.

<table>
  <tr>
    <td width="50%"><img src="docs/screenshots/split.png" alt="Two notes side by side in a split view"></td>
    <td width="50%"><img src="docs/screenshots/light.png" alt="The light theme with math, a callout, a function graph and a spoiler"></td>
  </tr>
  <tr>
    <td align="center">Two notes side by side</td>
    <td align="center">Light theme, with math and a graph</td>
  </tr>
</table>

<table>
  <tr>
    <td width="50%"><img src="docs/screenshots/customize.png" alt="Customize: the window zoomed out, with the library on the left and the settings of the selected piece on the right"></td>
    <td width="50%"><img src="docs/screenshots/settings-appearance.png" alt="The Settings tab, Appearance: Customize, themes and accent colors"></td>
  </tr>
  <tr>
    <td align="center">Customize</td>
    <td align="center">Settings, in a tab of their own</td>
  </tr>
</table>

## Download and install

Quicknote 4.0 is in **pre-release**. Get the latest build from the [releases page](https://github.com/l12-krts/quicknote/releases) (they're marked "Pre-release"):

| You're on | Download |
| --- | --- |
| Windows | `Quicknote_…_x64-setup.exe`, the installer |
| Windows, without installing | `Quicknote_…_x64-portable.exe`: just run it |
| Linux | `Quicknote_…_amd64.AppImage` |
| iPhone (iOS 26 or later) | `Quicknote_…_ios-unsigned.ipa`, which you [sideload](docs/ios.md) |
| Android 8 or later | `Quicknote_…_android.apk`, which you [install yourself](docs/android.md) |

On Linux, make the AppImage executable (`chmod +x Quicknote_*.AppImage`) and run it. To add it to your app menu, run [`install.sh`](install.sh) with the file you downloaded: `./install.sh ~/Downloads/Quicknote_*.AppImage`.

Quicknote draws on the GPU on Linux, except where that is known to fail (NVIDIA's own driver, VMware and VirtualBox, no GPU) or has failed before. If the window stays blank, start it with `WEBKIT_DISABLE_DMABUF_RENDERER=1`, which draws on the CPU and is slower; `WEBKIT_DISABLE_DMABUF_RENDERER=0` insists on the GPU.

The first time Quicknote starts, it asks where to keep your notes (a `Quicknote` folder in Documents by default) and which theme you like. Coming from Quicknote 3.0? Your old notes are moved into the new vault during this setup, and the old folder is kept as a backup.

## Sync your notes

Keep your vaults the same on all your devices, through a small sync server **you** run: on a home server, a VPS, in Docker, or inside Quicknote on one of your computers. Edits you make offline are merged when you're back. If two devices change the same words, you choose what to keep side by side, and nothing is lost meanwhile.

Sync is off until you turn it on in Settings → Sync. The server is on the releases page too (`quicknote-sync-server` for Linux and Windows). **[Set up sync →](docs/sync.md)**

<table>
  <tr>
    <td width="50%"><img src="docs/screenshots/settings-sync.png" alt="Settings, Sync: connected to a server, the Personal vault synced"></td>
    <td width="50%"><img src="docs/screenshots/sync-conflict.png" alt="The conflict resolver showing both versions side by side"></td>
  </tr>
  <tr>
    <td align="center">Sync settings</td>
    <td align="center">Settling a conflict</td>
  </tr>
</table>

## Backups

The desktop app can keep a compressed copy of your notes every day, in a folder you choose, and bring back any note from it. Off until you pick the folder in Settings → **Backups**. **[How backups work →](docs/backups.md)**

## In the browser, on your Umbrel

The Quicknote app for [Umbrel](https://umbrel.com) puts Quicknote in every browser on your network: the full window on a computer, and a layout of its own on a phone. The same app is a sync server for the desktop app, and an MCP server for AI agents. **[Quicknote on an Umbrel →](docs/umbrel.md)**

<p align="center">
  <img src="docs/screenshots/web-phone.png" width="85%" alt="Quicknote on a phone: recent notes, a note with a task list and a table, and the tasks of all notes">
</p>

## Use with AI agents (MCP)

Quicknote can let AI agents such as Claude Code, Claude Desktop or Cursor read, search and edit your notes through MCP (the Model Context Protocol). Their changes show up in the open app right away.

It's off until you turn it on in Settings → **Agents**. Every agent needs an access key, and you can share all vaults or only some, read-only if you like. Settings shows the setup to paste into your agent. **[Connect an agent →](docs/mcp.md)**

<p align="center">
  <img src="docs/screenshots/settings-agents.png" width="70%" alt="Settings, Agents: the MCP server running, with the setup command for Claude Code">
</p>

## Keyboard shortcuts

The essentials. Settings → Keyboard shortcuts lists them all and lets you change them.

| Shortcut | Does |
| --- | --- |
| `Ctrl + P` | Find a note or run a command |
| `Ctrl + N` / `Ctrl + T` | New note / new note in a new tab |
| `Ctrl + W` | Close the tab |
| `Ctrl + Shift + F` | Search in all notes |
| `Ctrl + \` | Show or hide the files |
| `Ctrl + Shift + \` | Split to the right |
| `Ctrl + G` / `Ctrl + Shift + O` | Graph / outline |
| `Alt + ←` / `Alt + →` | Back / forward |
| `:` | Insert a block |
| `[[` | Link to a note |
| `Ctrl + B` / `Ctrl + I` / `Ctrl + K` | Bold / italic / link |
| `Ctrl + Enter` | Follow the link, or tick the task, at the caret |
| `F2` | Rename the note |
| `Ctrl + ,` | Settings |
| `Ctrl + Shift + ,` | Customize |

Selecting text also shows a small toolbar with the formatting actions.

## Your notes are plain files

Each note is a Markdown (`.md`) file named after its title, in your vault's folders. You can open, back up or sync them with any other tool. The only extra is one short line at the top of each file with the note's dates. Attachments go into the vault's `attachments` folder.

Changes you make to the files in other apps show up when you come back to Quicknote.

Settings, custom themes, your layouts and components (`interface.json`) and your list of vaults are kept in Quicknote's config folder:

| System | Folder |
| --- | --- |
| Windows | `%APPDATA%\com.l12.quicknote` |
| Linux | `~/.config/com.l12.quicknote` |

## Building from source

You need Node.js and Rust (with the [Tauri 2 prerequisites](https://tauri.app/start/prerequisites/) for your system).

```bash
npm install
npm run tauri dev   # run the app
npm run dev         # or just the interface in a browser; add ?demo to the URL for sample notes
npm test            # unit tests
```

The sync server lives in [`server/`](server) (`cargo build --release`). The web app it can serve is the same interface, built with `npx vite build --mode web` into `dist-web`:

```bash
cargo run --manifest-path server/Cargo.toml -- --data /tmp/quicknote --web dist-web
npx vite --mode web   # or, while that runs, the web app with live reload
```

[`server/Dockerfile`](server/Dockerfile) builds both into one image. `npm run test:sync` and `npm run test:e2e` test them together.

The iPhone app is in [`ios/`](ios): [how to build it](docs/ios.md#build-it). The Android app is in [`android/`](android): [how to build it](docs/android.md#build-it).
