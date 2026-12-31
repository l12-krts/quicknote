# Custom Themes for Quicknote

You can make a theme in Quicknote, or write one as a file and load it.

## Edit the colors in Quicknote

1. Open Settings (`Ctrl+,`) → **Appearance**, or Customize (`Ctrl+Shift+,`) → **Look**
2. Pick the theme that's closest to what you want
3. Press **Edit the colors**

The built-in themes stay as they are: you edit a copy, "My theme", and see every change right away.
You can rename it, and export it as a file that others can import.

## Load a theme from a file

1. Open Settings (`Ctrl+,`) → **Appearance**
2. Under **Theme**, press **Import…**
3. Select a `.json` or `.md` file

The theme is selected right away and listed with the others (in Settings and in the command
palette's "Change theme…" page). While it is selected, **Remove** below the theme list deletes it.

## Supported file types

- `.json`
- `.md` (with a JSON object, optionally inside a fenced `json` code block)

## Required fields

A custom theme must include at least:

- `bg`
- `surface`
- `text`
- `accent`

## Full theme schema

```json
{
  "name": "My Theme",
  "bg": "#0f1117",
  "surface": "#161a24",
  "surface2": "#1f2633",
  "text": "#e6edf3",
  "textSoft": "#b6c2d2",
  "muted": "#8a97aa",
  "border": "#2a3344",
  "accent": "#58a6ff",
  "accentSoft": "#79c0ff",
  "danger": "#f87171"
}
```

| Key | Used for |
| --- | --- |
| `bg` | The note page and the editor |
| `surface` | The sidebar, title bar, menus and dialogs |
| `surface2` | Raised surfaces (menus, the palette) and button hover |
| `text` | Body text and headings; hover and selected rows are mixed from it |
| `textSoft` | Secondary text and code punctuation |
| `muted` | Hints, placeholders, Markdown markers, icons |
| `border` | Dividers and outlines |
| `accent` | Links, the caret, selection, buttons, the active note |
| `accentSoft` | Links under the pointer |
| `danger` | Delete actions, error toasts and table formula errors |

Hover and pressed states, selection, shadows and subtle borders are mixed from these colors.
The theme counts as light or dark from the brightness of `bg`. That decides the defaults for
missing keys and the syntax colors in code blocks.

The **Accent color** setting in Appearance overrides `accent` while a color other than "Theme"
is picked there.

## Shape (optional)

A theme can also carry the shape of the interface, in percent of the standard look. Loading the
theme then sets it (Settings → Appearance → **Shape**). An exported theme has it when yours isn't
the standard one.

```json
{
  "shape": { "radius": 60, "density": 90, "lines": 100, "shadows": 50 }
}
```

| Key | What | From – to |
| --- | --- | --- |
| `radius` | Corners | 0 – 250 |
| `density` | Spacing | 80 – 130 |
| `lines` | Strength of the lines | 0 – 250 |
| `shadows` | Strength of the shadows | 0 – 200 |

## Markdown file format example

```md
# My custom theme

```json
{
  "name": "My Markdown Theme",
  "bg": "#10141f",
  "surface": "#192135",
  "surface2": "#24304a",
  "text": "#dbe7ff",
  "accent": "#3e9af0"
}
```
```

## Notes

- Missing optional fields fall back to defaults.
- Loaded custom themes are saved with your settings, under their `name` (or the file name).
- A theme may also put the colors in a `colors` object: `{ "name": "…", "colors": { "bg": "…" } }`.
