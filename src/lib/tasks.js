// The tasks in notes (`- [ ] …` lines), for the Tasks component. Pure, so
// Node can test it.

const TASK = /^(\s*)((?:[-*+]|\d{1,9}[.)])[ \t]+\[)([ xX])(\][ \t]+)(.*\S)\s*$/;
const FENCE = /^\s{0,3}(`{3,}|~{3,})/;

// A note's tasks: [{ line (from 0), text, done, depth }]. Code blocks and the
// front matter don't count.
export function tasksIn(content) {
  const lines = String(content || '').split('\n');
  const tasks = [];
  let fence = null;
  let start = 0;
  if (lines[0] === '---') {
    const end = lines.indexOf('---', 1);
    if (end > 0) start = end + 1;
  }
  for (let line = start; line < lines.length; line += 1) {
    const marker = FENCE.exec(lines[line]);
    if (marker) {
      if (!fence) fence = marker[1][0];
      else if (marker[1][0] === fence) fence = null;
      continue;
    }
    if (fence) continue;
    const match = TASK.exec(lines[line]);
    if (match) tasks.push({ line, text: match[5], done: match[3] !== ' ', depth: Math.floor(match[1].replace(/\t/g, '  ').length / 2) });
  }
  return tasks;
}

// A task as plain text: links by their name, no formatting marks.
export function taskLabel(text) {
  return String(text)
    .replace(/\[\[([^\]|]+)\|([^\]]+)\]\]/g, '$2')
    .replace(/\[\[([^\]]+)\]\]/g, '$1')
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\*\*|__|~~|==|`/g, '')
    .replace(/(^|\s)[*_](\S[^*_]*)[*_](?=\s|$|[.,!?;:])/g, '$1$2')
    .trim();
}

// The note's text with that task ticked (or not). The note may have changed
// since it was listed: a task that moved is found by its text, and null means
// it's gone.
export function setTaskDone(content, task, done) {
  const lines = String(content || '').split('\n');
  const isIt = (line) => TASK.exec(lines[line] ?? '')?.[5] === task.text;
  let at = isIt(task.line) ? task.line : -1;
  if (at === -1) {
    const found = tasksIn(content).filter((item) => item.text === task.text);
    found.sort((a, b) => Math.abs(a.line - task.line) - Math.abs(b.line - task.line));
    at = found[0]?.line ?? -1;
  }
  if (at === -1) return null;
  lines[at] = lines[at].replace(TASK, (all, indent, open, mark, close, rest) => `${indent}${open}${done ? 'x' : ' '}${close}${rest}`);
  return lines.join('\n');
}

// Text added at the end of a note, on a line of its own.
export function appendLine(content, line) {
  const text = String(content || '').replace(/\s+$/, '');
  return `${text ? `${text}\n` : ''}${line}\n`;
}
