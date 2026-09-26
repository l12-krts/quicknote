# QuickNote

QuickNote is a minimal Tauri desktop notes app tailored for programmers with an inline command workflow and rich inline block chips.

## Features

- Single-surface writing editor (distraction-free)
- Inline block chips (atomic/selectable/deletable as one unit)
- Block types: `code`, `latex`, `link`, `image`, `video`, `file`
- Command palette with autocomplete
- Multi-note menu
- Markdown import/export

## Keyboard Shortcuts

- `Ctrl + Space` — Open command palette
- `Ctrl + R` — Rename current note (popup)
- In block editor:
	- `Tab` — Insert block
	- `Esc` — Cancel block

## Block Commands

Type one of these and press `Enter` or `Space`:

- `:code`
- `:latex`
- `:link`
- `:image`
- `:video`
- `:file`

After the block input appears, enter content and press `Tab`.

## Command Palette Commands

- `exit` — Go to “All Notes” menu
- `copyall` — Copy entire note content
- `exportmd` — Export current note as Markdown
- `importmd` — Import Markdown into current note
- `keep` — Save the scratchpad to the vault (listed only while a scratchpad is open)

## Scratchpad

Launch QuickNote with `--scratchpad` to open a temporary note that is never written to the vault:

- Windows: `quicknote.exe --scratchpad`
- Linux: `quicknote --scratchpad`

The editor shows `Scratchpad · not saved`, and the notes menu tags it `scratch`. It stays in the menu for the rest of the session (unless it is empty) and is gone once QuickNote quits. Run `keep` from the command palette (`Ctrl + Space`) to turn it into a regular note, titled from its first line, and save it to the vault.

Only one QuickNote runs at a time: launching it again (with or without `--scratchpad`) brings the running window to the front instead of opening a second one, and `--scratchpad` then opens a new scratchpad there.

## Development

Install dependencies:

```bash
npm install
```

Run web dev server:

```bash
npm run dev
```

Run desktop app (Tauri):

```bash
npm run tauri dev
```

Build production frontend:

```bash
npm run build
```
