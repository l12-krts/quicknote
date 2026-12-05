# Custom Themes for QuickNote

QuickNote can load a custom theme from a file. There is no in-app theme editor: you write the
theme file yourself and load it.

## How to load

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
