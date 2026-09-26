// The inline block token grammar, in one place: `type+block{<content>}` inside
// a note's Markdown. Everything that reads or writes tokens (the editor, asset
// cleanup, titles and previews) goes through this module. No Tauri or DOM
// imports, so Node can test it.
//
// Content is escaped so it can hold anything:
// - a newline becomes BLOCK_NEWLINE_TOKEN (a token never spans lines);
// - '}' becomes '\}';
// - each '\' of a run at the very end becomes BLOCK_BACKSLASH_TOKEN. A trailing
//   '\' would otherwise turn the closing '}' into an escaped brace, and the
//   token would swallow the note up to the next '}'. Files written before this
//   token existed never contain it, so they read exactly as before.

export const BLOCK_NEWLINE_TOKEN = '__QN_BLOCK_NL__';
export const BLOCK_BACKSLASH_TOKEN = '__QN_BLOCK_BS__';

// Escaped content, as the source of a capturing group: '\}' or any character
// but '}' (raw newlines included: content saved before the newline token).
export const BLOCK_CONTENT_PATTERN = '((?:\\\\}|[^}])*)';

// A global token regex for a type alternation ('code|math|…'); by default any
// lowercase type. Group 1 is the type, group 2 the escaped content.
export function blockTokenRegex(typePattern = '[a-z]+') {
  return new RegExp(`(${typePattern})\\+block\\{${BLOCK_CONTENT_PATTERN}\\}`, 'g');
}

// Any block type: asset extraction, titles and previews read every token.
export const BLOCK_TOKEN_REGEX = blockTokenRegex();

const TRAILING_BACKSLASHES = /\\+$/;
const TRAILING_BACKSLASH_TOKENS = new RegExp(`(?:${BLOCK_BACKSLASH_TOKEN})+$`);

export function escapeBlockContent(value) {
  return String(value ?? '')
    .replace(/\n/g, BLOCK_NEWLINE_TOKEN)
    .replace(/}/g, '\\}')
    .replace(TRAILING_BACKSLASHES, (run) => BLOCK_BACKSLASH_TOKEN.repeat(run.length));
}

export function unescapeBlockContent(value) {
  return String(value ?? '')
    .replace(TRAILING_BACKSLASH_TOKENS, (run) => '\\'.repeat(run.length / BLOCK_BACKSLASH_TOKEN.length))
    .replace(/\\}/g, '}')
    .replaceAll(BLOCK_NEWLINE_TOKEN, '\n');
}

// The saved token for a block: `type+block{<escaped content>}`.
export function formatBlockToken(type, content) {
  return `${type}+block{${escapeBlockContent(content)}}`;
}

// Raw newlines inside the tokens `regex` matches (content saved before the
// newline token) become the newline token, so each token stays on one line.
export function keepBlockTokensOnOneLine(text, regex = BLOCK_TOKEN_REGEX) {
  return String(text ?? '').replace(regex, (_full, type, escaped) => (
    `${type}+block{${String(escaped || '').replace(/\n/g, BLOCK_NEWLINE_TOKEN)}}`
  ));
}
