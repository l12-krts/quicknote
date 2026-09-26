// The `:command` block list behind the editor's `:` autocomplete. Pure (no DOM
// or Tauri imports), so Node can test it.

// One entry per canonical block type, in the order the popover lists them.
// `aliases` are the other keywords that resolve to the type (kept in step with
// BLOCK_COMMAND_PATTERN / SEPARATOR_COMMAND_PATTERN / normalizeBlockType in
// Editor.jsx); accepting a suggestion always writes the canonical `:type`.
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
