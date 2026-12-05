// The `- [ ] ` token at the start of a task line, for Backspace: at the start
// of a task's text it removes the whole token. Pure, so Node can test it.

const TASK_PREFIX = /^(\s*)((?:[-*+]|\d{1,9}[.)])[ \t]+\[[ xX]\][ \t]?)/;

// { from, to }: offsets in `text` of the task token (after any indentation),
// or null when the line isn't a task.
export function taskPrefix(text) {
  const match = TASK_PREFIX.exec(String(text ?? ''));
  if (!match) return null;
  return { from: match[1].length, to: match[1].length + match[2].length };
}

// The token to delete for Backspace with the caret at `offset` in `text`:
// only when the caret is right after the token.
export function taskPrefixToDelete(text, offset) {
  const prefix = taskPrefix(text);
  if (!prefix || offset !== prefix.to) return null;
  return prefix;
}
