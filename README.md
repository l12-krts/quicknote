# QuickNote

QuickNote is a minimal Tauri desktop notes app tailored for programmers with an inline command workflow and rich inline block chips.

## Features

- Single-surface writing editor (distraction-free)
- Inline block chips (atomic/selectable/deletable as one unit)
- Block types: `code`, `math` (`latex`), `graph`, `pie`, `table` (with formulas), `checklist`, `spoiler`, `link`, `image`, `video`, `file`, `doc`, `embed`, `separator`, `md`
- Command palette with autocomplete (`Ctrl + Space`), plus an inline `:` block autocomplete
- Multi-note menu with a `/` filter
- `[[Note links]]` between notes, with suggestions as you type `[[` (see Note Links below)
- Markdown import/export
- Paste and drag-and-drop: a link or file turns into the matching block automatically (toggle in Settings)
- `--scratchpad`: a temporary note that's never saved to the vault unless you `keep` it
- Fluid, Apple-style motion: springs, surfaces that sharpen out of a blur, notes that grow out of what opened them (all of it off with the reduced-motion setting)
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
- `Esc` — Close the filter, then disarm a pending delete, then close the app (saves are flushed first)

**Editor**

- `Ctrl + R` or `F2` — Rename the current note (in the dialog: `Enter` saves, `Esc` cancels from anywhere in it, `Tab` cycles the field and the buttons, `←` / `→` or `h` / `l` move between the buttons; afterwards the caret is back where it was)
- `Esc` — Back to the notes menu
- `:` — Open the block autocomplete (see Block Commands below): arrows / `Ctrl+J` / `Ctrl+K` move the selection, `Tab` inserts the highlighted suggestion, `Enter` inserts only once you've picked one or typed an exact name, `Esc` closes it
- `Space` or `Enter` right after a complete `:keyword` — Open that block's editor directly
- `Tab` — Insert/commit the open block; `Esc` cancels it
- `←` / `→` — Step over one block at a time, like a character (`Shift` extends the selection block by block)
- `Backspace` / `Delete` next to a block — Select it first; press again to delete it (`Ctrl + Z` brings it back). Clicking a block selects it too
- On a selected block: `Enter` edits it, `←` / `→` step off it, `Esc` lets go, and typing goes after it instead of replacing it
- `[[` — Note suggestions: arrows / `Ctrl+J` / `Ctrl+K` move, `Tab` or `Enter` inserts the link, `Esc` closes them. Typing inside an existing link suggests notes too
- `Ctrl + Enter` — Edit the block chip next to the caret, or open the `[[note link]]` the caret is in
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

- `:code` — Code block, syntax-highlighted in any of 130+ languages (colors follow the theme). The language is detected from the code and shown bottom right in the code editor; click it or press `Ctrl+L` for a menu of every language — type to filter, `↑`/`↓` or `Ctrl+J`/`Ctrl+K` to move, `Enter`/`Tab` to pick ("Auto-detect" goes back to detecting), `Esc` to close
- `:math` (`:latex`) — LaTeX math
- `:graph` — Plot y=f(x)
- `:pie` — Pie chart (see below)
- `:table` — Spreadsheet with Excel-style formulas (see below)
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

### Tables

`:table` opens a spreadsheet: a grid with column letters and row numbers, and a formula bar above it that edits the cell you're in (its name on the left). Cells show what they come to; the one you're in shows what you wrote.

- **Moving:** arrows (`←`/`→` at the edge of a cell's text), `Enter` / `Shift+Enter` down / up (`Enter` on the last row adds one), `Ctrl+J` / `Ctrl+K`, and `j` / `k` from an empty cell.
- **Rows and columns:** `Alt+↑` / `Alt+↓` insert a row above / below, `Alt+←` / `Alt+→` a column left / right, `Alt+Delete` deletes the row (`Alt+Shift+Delete` the column), and `Backspace` in an empty row removes it. Right-click a cell, or press `Ctrl+.` / `Shift+F10`, for the same plus sorting by that column and the header row switch. References in formulas move with inserted and deleted rows and columns, as in Excel.
- **Pasting** cells copied from Excel, Google Sheets or another table fills the grid from the cell you're in, growing it as needed.
- `Tab` inserts the table, `Esc` cancels (in the formula bar, `Esc` goes back to the cell).

Cells starting with `=` are formulas, written like Excel's:

- references `A1`, `$A$1` and ranges `A1:B3`; numbers, `"text"`, `TRUE` / `FALSE`
- `+ - * / ^`, `50%`, `&` to join text, comparisons `= <> < > <= >=`
- functions: `SUM AVERAGE MIN MAX COUNT COUNTA COUNTBLANK COUNTIF SUMIF AVERAGEIF PRODUCT MEDIAN ROUND ROUNDUP ROUNDDOWN INT TRUNC FLOOR CEILING ABS SIGN MOD POWER SQRT EXP LN LOG LOG10 PI IF IFERROR AND OR NOT CONCAT LEN LEFT RIGHT MID UPPER LOWER TRIM VALUE` (older names like `AVG`, `POW`, `CEIL` still work)

While you write a formula it's colored — functions, text, numbers, and each reference in its own color, with the cells it refers to outlined in that color. Typing a function name lists the functions that match (`↑`/`↓` to choose, `Tab` or `Enter` to insert), and the status line shows the arguments of the function you're in, the current one highlighted. Click a cell to put its reference in, `Shift+click` another to make it a range. Errors show as `#DIV/0!`, `#VALUE!`, `#REF!`, `#NAME?`, `#NUM!`, `#CIRC!` (a formula that refers back to itself) or `#ERR!` (a formula that can't be read).

### Pie charts

`:pie` shows the chart as it will look next to its slices: a name and an amount each (any numbers; the shares are worked out and shown). `Enter` goes from a name to its amount to the next slice (adding one at the end), `↑`/`↓` move between slices, and `Backspace` on an empty slice or `Alt+Backspace` removes one. Chart colors come from the theme.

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

## Note Links

Write `[[Note title]]` to link to another note, or `[[Note title|other text]]` to show other text; use `[[folder/Note title]]` when two notes share a title. Typing `[[` lists your notes (most recent first) and narrows them as you type.

A link shows in a faded accent color with its brackets hidden; put the caret in it and the brackets show again (gray) so you can edit it, like `**bold**`. Click a link — or press `Ctrl + Enter` with the caret in it — to open its note; once you are editing a link a click places the caret instead, and `Ctrl + click` always opens. A link to a note that doesn't exist yet is fainter and dotted: following it creates that note.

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

Syntax highlighting loads its grammars from `public/shiki/`, copied from the installed `shiki` package by `scripts/copy-shiki-assets.mjs` — it runs by itself before `npm run dev` and `npm run build`.

Run the unit tests (pure modules only, no Tauri/DOM):

```bash
npm test
```
