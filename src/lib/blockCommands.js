// The `:command` block list: the single source for the editor's `:` autocomplete,
// its Enter/Space `:keyword` trigger and alias normalization. Pure (no DOM or
// Tauri imports), so Node can test it.

// One entry per canonical block type, in the order the popover lists them.
// `aliases` are the other keywords that resolve to the type; accepting a
// suggestion always writes the canonical `:type`. A new block type starts here
// (it must also be added to BLOCK_REGEX in Editor.jsx, which reads saved tokens).
export const BLOCK_COMMANDS = [
  { type: 'code', hint: 'Code block', aliases: [] },
  { type: 'math', hint: 'LaTeX math', aliases: ['latex'] },
  { type: 'graph', hint: 'Plot y=f(x)', aliases: [] },
  { type: 'pie', hint: 'Pie chart', aliases: [] },
  { type: 'table', hint: 'Table with formulas', aliases: [] },
  { type: 'checklist', hint: 'Checklist', aliases: [] },
  { type: 'spoiler', hint: 'Collapsible section', aliases: ['spoler'] },
  { type: 'link', hint: 'Link', aliases: [] },
  { type: 'image', hint: 'Image (file or URL)', aliases: ['img'] },
  { type: 'video', hint: 'Video / YouTube', aliases: [] },
  { type: 'file', hint: 'Attach a file', aliases: [] },
  { type: 'doc', hint: 'PDF / Word document', aliases: ['document'] },
  { type: 'embed', hint: 'Embed a webpage', aliases: [] },
  { type: 'md', hint: 'Markdown block', aliases: ['markdown'] },
  { type: 'separator', hint: 'Horizontal separator', aliases: ['sep', 'seperator'] }
];

export const MAX_BLOCK_SUGGESTIONS = 8;

const namesOf = ({ type, aliases }) => [type, ...aliases];

// Keyword alternations for the Enter/Space trigger (matchTrailingCommand), so it
// accepts exactly the names the autocomplete does. Separators insert directly
// (no block editor), so they get their own pattern. Names are plain [a-z]+.
export const BLOCK_COMMAND_PATTERN = BLOCK_COMMANDS
  .filter(({ type }) => type !== 'separator')
  .flatMap(namesOf)
  .join('|');
export const SEPARATOR_COMMAND_PATTERN = BLOCK_COMMANDS
  .filter(({ type }) => type === 'separator')
  .flatMap(namesOf)
  .join('|');

const CANONICAL_TYPES = new Map(BLOCK_COMMANDS.flatMap((command) => namesOf(command).map((name) => [name, command.type])));

// The canonical type for a block name or alias (latex → math, markdown → md,
// img → image, …); anything else is returned as is.
export function canonicalBlockType(name) {
  return CANONICAL_TYPES.get(name) ?? name;
}

const HINTS = new Map(BLOCK_COMMANDS.map(({ type, hint }) => [type, hint]));

// The block editor's title for a block type or alias: its autocomplete hint
// (`table` → `Table with formulas`).
export function blockHint(type) {
  return HINTS.get(canonicalBlockType(type)) ?? `${type} block`;
}

// The block type Enter accepts in the open `:` autocomplete, or null to leave
// Enter to the editor (a new line). Ordinary text can end in a word-start colon
// (`Liste :`, `:p`), so Enter only accepts the suggestion the user picked with
// the arrows (`navigated`, reset when the query changes) or the command the
// typed query names exactly (`:code`, `:img`, `:sep`). Tab always accepts.
export function enterAcceptType({ query, items, selected, navigated }) {
  if (navigated) return items[selected]?.type ?? null;
  return CANONICAL_TYPES.get(query) ?? null;
}

// The commands whose name or any alias starts with `query`, in list order,
// at most MAX_BLOCK_SUGGESTIONS. An empty query lists the first ones.
export function matchBlockCommands(query) {
  const prefix = String(query ?? '').toLowerCase();
  return BLOCK_COMMANDS
    .filter(({ type, aliases }) => [type, ...aliases].some((name) => name.startsWith(prefix)))
    .slice(0, MAX_BLOCK_SUGGESTIONS);
}

// The `:query` right before the caret, only at a word start (start of the text
// or after whitespace — the same rule as matchTrailingCommand): { query, start }
// with `start` the index of the ':', or null.
export function matchCommandQuery(textBefore) {
  const text = String(textBefore ?? '');
  const match = text.match(/(?:^|\s):([a-z]*)$/);
  if (!match) return null;
  return { query: match[1], start: text.length - match[1].length - 1 };
}
