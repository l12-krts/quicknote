# QuickNote

QuickNote is a minimal Tauri desktop notes app tailored for programmers with an inline command workflow and rich inline block chips.

## Features

- Single-surface writing editor (distraction-free)
- Inline block chips (atomic/selectable/deletable as one unit)
- Block types: `code`, `math` (`latex`), `graph`, `pie`, `table` (with formulas), `checklist`, `spoiler`, `link`, `image`, `video`, `file`, `doc`, `embed`, `separator`, `md`
- Command palette with autocomplete (`Ctrl + Space`), plus an inline `:` block autocomplete
- Multi-note menu with a `/` filter
- Markdown import/export
- Paste and drag-and-drop: a link or file turns into the matching block automatically (toggle in Settings)
- `--scratchpad`: a temporary note that's never saved to the vault unless you `keep` it
- Five built-in themes plus custom themes loaded from a JSON/Markdown file (Settings → Theme → "Load custom", see [docs/custom-themes.md](docs/custom-themes.md)), adjustable UI/notes fonts, and a reduced-motion setting

## Keyboard Shortcuts

Arrow keys and vim keys (`h j k l`, `j`/`k` for down/up) work throughout the app; every menu, dialog and editor is fully operable without a mouse.

**Global**

- `Ctrl + Space` — Open the command palette
- `Ctrl + ,` — Open settings
- `Ctrl + Shift + W` — Go to the notes menu
- `Ctrl + W` — Close the window (pending saves are flushed first)

**Notes menu**

- `j` / `k` or `↓` / `↑` — Move the selection
- `Enter` — Open the selected note
- `/` — Filter notes by folder/title and the start of their content
- `d` or `Delete` (press twice) — Delete the selected note: the first press arms it, the second confirms
- `n` — New note
- `s` — Open settings
- `Esc` — Close the filter, then disarm a pending delete, then return to the open note

**Editor**

- `Ctrl + R` or `F2` — Rename the current note (in the dialog: `Enter` saves, `Esc` cancels from anywhere in it, `Tab` cycles the field and the buttons, `←` / `→` or `h` / `l` move between the buttons; afterwards the caret is back where it was)
- `Esc` — Back to the notes menu
- `:` — Open the block autocomplete (see Block Commands below): arrows / `Ctrl+J` / `Ctrl+K` move the selection, `Tab` inserts the highlighted suggestion, `Enter` inserts only once you've picked one or typed an exact name, `Esc` closes it
- `Space` or `Enter` right after a complete `:keyword` — Open that block's editor directly
- `Tab` — Insert/commit the open block; `Esc` cancels it
- `Ctrl + Enter` — Edit the block chip next to the caret, or open a `[[note link]]`
- `Ctrl + O` — Open a chip's link in the browser, or its attached file with its default app — only for document and media types; any other file is shown in its folder instead (see "Opening attachments" below)
- `Ctrl + Shift + O` — Always show the chip's file in its folder
- `Ctrl + Shift + V` — Paste as plain text, skipping link/file auto-conversion

**Settings**

- `j` / `k` or `↓` / `↑` (or `Ctrl+J` / `Ctrl+K` from inside a text field) — Move between controls
- `h` / `l` or `←` / `→` — Toggle a switch, or step to the previous/next theme
- `Enter` / `Space` — Activate a button
- `Esc` — Back

## Block Commands

Type `:` to open the block autocomplete, or type a full keyword and press `Enter` or `Space`:

- `:code` — Code block
- `:math` (`:latex`) — LaTeX math
- `:graph` — Plot y=f(x)
- `:pie` — Pie chart
- `:table` — Table with formulas (see below)
- `:checklist` — Checklist
- `:spoiler` (`:spoler`) — Collapsible section (its body is Markdown; raw HTML is shown as text)
- `:link` — Link
- `:image` (`:img`) — Image (a picked file or a URL)
- `:video` — Video (a picked file, a direct URL, or a YouTube link — rendered as a privacy-friendly embed)
- `:file` — Attach a file
- `:doc` (`:document`) — PDF / Word document (PDFs preview inline)
- `:embed` — Embed a webpage (sandboxed iframe)
- `:md` (`:markdown`) — Markdown block (raw HTML is shown as text, and links only keep `http(s)`, `mailto` and `#` targets)
- `:separator` (`:sep`, `:seperator`) — Horizontal separator

Once the block editor opens, enter content and press `Tab` to insert it (`Esc` cancels). Image / video / file / doc blocks add a "Pick…" button (`Ctrl+O`) to attach a local file instead of typing a URL; `Backspace`/`Delete` clears a picked file.

### Opening attachments

A chip's "open" action (or `Ctrl + O`) opens an attached file with its default app only for these types: `pdf`, images (`png jpg jpeg gif webp svg bmp avif ico`), audio (`mp3 wav flac ogg m4a aac`), video (`mp4 webm mov m4v ogv mkv avi`), text (`txt md csv json log`) and office documents (`docx xlsx pptx odt ods odp odf`). Any other file — programs, scripts, shortcuts, older Office formats like `doc` or `rtf`, unknown types — is shown selected in its folder instead, so nothing in a note can ever run a program. Only files inside the vault's `.assets` folders can be opened this way; "show in folder" (`Ctrl + Shift + O`) works for any attachment.

Table cells starting with `=` are formulas: cell refs (`A1`), ranges (`A1:B3`), `+ - * / % ^`, comparisons, `&& || !`, and `SUM AVG/AVERAGE MIN MAX COUNT PRODUCT MEDIAN MOD ABS ROUND FLOOR CEIL INT SQRT POW IF AND OR NOT`. Insert a reference into a formula by typing it (`A2`) or clicking a cell while editing the formula.

## Command Palette Commands

Editor (`Ctrl + Space`):

- `exit` — Go to the notes menu
- `settings` — Open settings
- `rename` — Rename the current note
- `copyall` — Copy the entire note content
- `exportmd` — Export the current note as Markdown
- `importmd` — Import a Markdown file as a new note (the open note is left as it is)
- `help` — Keybindings, cheats and credits
- `keep` — Save the scratchpad to the vault (listed last, only while a scratchpad is open)

Notes menu (`Ctrl + Space`):

- `newnote` — Create a new note
- `settings` — Open settings
- `quit` — Close QuickNote
- `deleteall` — Delete all notes (asks for confirmation; `h`/`l`/arrows/`Tab` move between Cancel and Delete, `Enter` confirms, `Esc` cancels)

## Paste & Drag-and-Drop

Pasting or dropping a single link, or one or more files, turns it into a block. Turn this off in Settings ("Convert pasted links and files into blocks"); `Ctrl+Shift+V` always pastes as plain text regardless of the setting.

- A YouTube link (or a direct video URL) becomes a `video` block; an image URL becomes an `image` block; a PDF URL becomes a `doc` block; any other link becomes a `link` block.
- A dropped/pasted file becomes an `image` or `video` block only if the webview can render it directly (`png jpg jpeg gif webp svg bmp avif ico` / `mp4 webm mov m4v ogv`); a PDF/DOC/DOCX/ODT/ODF/RTF becomes a `doc` block; everything else becomes a `file` block. Files over 100 MB are skipped.

## Scratchpad

Launch QuickNote with `--scratchpad` to open a temporary note that is never written to the vault:

- Windows: `quicknote.exe --scratchpad`
- Linux: `quicknote --scratchpad`

The editor shows `Scratchpad · not saved`, and the notes menu tags it `scratch`. It stays in the menu for the rest of the session (unless it is empty) and is gone once QuickNote quits. Run `keep` from the command palette (`Ctrl + Space`) to turn it into a regular note, titled from its first line, and save it to the vault.

Only one QuickNote runs at a time: launching it again (with or without `--scratchpad`) brings the running window to the front instead of opening a second one, and `--scratchpad` then opens a new scratchpad there.

## Vault & File Format

Notes live as Markdown files under:

- Windows: `%APPDATA%\com.l12.quicknote\vault\notes`
- Linux: `~/.local/share/com.l12.quicknote/vault/notes`
- macOS: `~/Library/Application Support/com.l12.quicknote/vault/notes`

Each note is one `.md` file (named after its title, nested under its folder if it has one), starting with a metadata comment followed by its plain Markdown content:

```
<!-- quicknote: {"id":"note-123","title":"My note","folder":"","manuallyRenamed":false,"createdAt":"2024-01-01T00:00:00.000Z","updatedAt":"2024-01-01T00:00:00.000Z"} -->
# My note
Regular Markdown from here on — headings, lists, blocks, ...
```

Blocks are stored inline as `type+block{…}`; inside the braces `}` is written as `\}`, a line break as `__QN_BLOCK_NL__`, and backslashes at the very end of a block as `__QN_BLOCK_BS__` (so a block ending in `\`, like a Windows folder path, can't swallow the text after it).

A note's attachments live beside it in a `<title>.assets` folder.

Notes are saved a moment after you stop typing (at least every 2 seconds while you keep typing), and right away when the window closes, is hidden or loses focus. A copy of all notes is also kept in the app's local storage: if the vault folder can't be read when QuickNote starts, you get that copy and a warning, and nothing is written to the vault until the next start (your edits stay in the local copy and are merged back in then). Settings and custom themes are stored as JSON in the same vault folder (`vault/settings.json`, `vault/themes.json`).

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

Run the unit tests (pure modules only, no Tauri/DOM):

```bash
npm test
```
