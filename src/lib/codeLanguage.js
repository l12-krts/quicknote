// Which language a code block is in: the one it names (`:code` stores it as a
// fence, ```python … ```), or a guess from the code itself. Pure — the list of
// languages the highlighter knows is passed in — so Node can test it.

// Names people write that the highlighter doesn't list itself (it knows `js`,
// `py`, `sh`, … already). Checked first, so `cmd` means a batch file.
const EXTRA_ALIASES = {
  yml: 'yaml',
  'c++': 'cpp',
  cc: 'cpp',
  cxx: 'cpp',
  hpp: 'cpp',
  hh: 'cpp',
  h: 'c',
  golang: 'go',
  kt: 'kotlin',
  kts: 'kotlin',
  cs: 'csharp',
  dotnet: 'csharp',
  dockerfile: 'docker',
  node: 'javascript',
  mjs: 'javascript',
  cjs: 'javascript',
  javascriptreact: 'jsx',
  typescriptreact: 'tsx',
  mts: 'typescript',
  cts: 'typescript',
  htm: 'html',
  xhtml: 'html',
  svg: 'xml',
  plist: 'xml',
  mysql: 'sql',
  postgres: 'sql',
  postgresql: 'sql',
  psql: 'sql',
  pgsql: 'sql',
  sqlite: 'sql',
  tsql: 'sql',
  json5: 'jsonc',
  jsonl: 'json',
  ipynb: 'jupyter',
  tf: 'hcl',
  terraform: 'hcl',
  console: 'shellscript',
  terminal: 'shellscript',
  shellsession: 'shellscript',
  ksh: 'shellscript',
  pwsh: 'powershell',
  psm1: 'powershell',
  cmd: 'bat',
  vbnet: 'vb',
  'vb.net': 'vb',
  jl: 'julia',
  ex: 'elixir',
  exs: 'elixir',
  erl: 'erlang',
  hs: 'haskell',
  ml: 'ocaml',
  'objective-c++': 'objective-cpp',
  mm: 'objective-cpp',
  sol: 'solidity',
  gql: 'graphql',
  patch: 'diff',
  mdown: 'markdown'
};

// Names that mean "no highlighting".
const PLAIN_NAMES = new Set(['text', 'txt', 'plain', 'plaintext', 'none', 'output', 'log']);

// `name` as one of `languages` ([{ id, aliases }], the highlighter's list): its
// id, 'text' for plain text, or null when it names nothing known.
export function resolveLanguage(name, languages = []) {
  const key = String(name ?? '').trim().toLowerCase();
  if (!key) return null;
  if (PLAIN_NAMES.has(key)) return 'text';
  const wanted = EXTRA_ALIASES[key] || key;
  const match = languages.find((language) => language.id === wanted)
    || languages.find((language) => language.aliases?.includes(wanted));
  return match ? match.id : null;
}

// ---- The language menu --------------------------------------------------------

// How a language is called in the code editor's language menu and label;
// anything not listed is its id in title case (`dream-maker` → Dream Maker).
const DISPLAY_NAMES = {
  text: 'Plain Text',
  javascript: 'JavaScript',
  typescript: 'TypeScript',
  jsx: 'JavaScript (JSX)',
  tsx: 'TypeScript (TSX)',
  cpp: 'C++',
  'cpp-macro': 'C++ Macro',
  csharp: 'C#',
  fsharp: 'F#',
  'objective-c': 'Objective-C',
  'objective-cpp': 'Objective-C++',
  shellscript: 'Shell Script',
  powershell: 'PowerShell',
  bat: 'Batch File',
  json: 'JSON',
  jsonc: 'JSON with Comments',
  jsonnet: 'Jsonnet',
  yaml: 'YAML',
  toml: 'TOML',
  ini: 'INI',
  xml: 'XML',
  xsl: 'XSL',
  html: 'HTML',
  'php-html': 'PHP (HTML)',
  'vue-html': 'Vue (HTML)',
  'jinja-html': 'Jinja (HTML)',
  css: 'CSS',
  scss: 'SCSS',
  sass: 'Sass',
  less: 'Less',
  postcss: 'PostCSS',
  sql: 'SQL',
  plsql: 'PL/SQL',
  php: 'PHP',
  graphql: 'GraphQL',
  docker: 'Dockerfile',
  make: 'Makefile',
  latex: 'LaTeX',
  tex: 'TeX',
  bibtex: 'BibTeX',
  mdx: 'MDX',
  viml: 'Vim Script',
  hcl: 'HCL',
  hlsl: 'HLSL',
  wasm: 'WebAssembly',
  vb: 'Visual Basic',
  'actionscript-3': 'ActionScript 3',
  applescript: 'AppleScript',
  coffee: 'CoffeeScript',
  purescript: 'PureScript',
  codeql: 'CodeQL',
  ocaml: 'OCaml',
  'git-commit': 'Git Commit Message',
  'git-rebase': 'Git Rebase Todo',
  'ssh-config': 'SSH Config',
  'system-verilog': 'SystemVerilog',
  vhdl: 'VHDL',
  sas: 'SAS',
  sparql: 'SPARQL',
  riscv: 'RISC-V',
  asm: 'Assembly',
  apl: 'APL',
  abap: 'ABAP',
  awk: 'AWK',
  jssm: 'JSSM',
  tasl: 'TASL',
  cue: 'CUE',
  r: 'R',
  d: 'D',
  c: 'C'
};

export function languageDisplayName(id) {
  const key = String(id ?? '');
  if (DISPLAY_NAMES[key]) return DISPLAY_NAMES[key];
  return key.split('-').map((part) => (part ? part[0].toUpperCase() + part.slice(1) : part)).join(' ');
}

// The language menu's entries for `languages` (the highlighter's list):
// [{ id, name, aliases }], Plain Text first, then by name. `aliases` holds
// every name that finds it — the highlighter's and the extra ones above.
export function languageMenuEntries(languages = []) {
  const extra = new Map();
  Object.entries(EXTRA_ALIASES).forEach(([alias, id]) => extra.set(id, [...(extra.get(id) || []), alias]));
  const entries = languages.map((language) => ({
    id: language.id,
    name: languageDisplayName(language.id),
    aliases: [...(language.aliases || []), ...(extra.get(language.id) || [])]
  }));
  entries.sort((a, b) => a.name.localeCompare(b.name, 'en', { sensitivity: 'base' }));
  return [{ id: 'text', name: DISPLAY_NAMES.text, aliases: [...PLAIN_NAMES] }, ...entries];
}

// The entries matching what's typed in the menu — by name, id or alias —
// the ones starting with it first, each group in menu order.
export function filterLanguages(entries, query) {
  const needle = String(query ?? '').trim().toLowerCase();
  if (!needle) return entries;
  const starting = [];
  const containing = [];
  entries.forEach((entry) => {
    const names = [entry.name.toLowerCase(), entry.id, ...(entry.aliases || [])];
    if (names.some((name) => name.startsWith(needle))) starting.push(entry);
    else if (names.some((name) => name.includes(needle))) containing.push(entry);
  });
  return [...starting, ...containing];
}

// A code block's stored content: its code, and the language it names ('' when
// it names none). A named language is kept as a fence around the code.
const FENCED = /^```([^\n`]*)\n([\s\S]*?)\n?```\s*$/;

export function parseCodeBlock(content) {
  const source = String(content ?? '');
  const fenced = source.match(FENCED);
  return fenced ? { lang: fenced[1].trim(), code: fenced[2] } : { lang: '', code: source };
}

export function formatCodeBlock(lang, code) {
  const name = String(lang ?? '').trim();
  const text = String(code ?? '');
  return name ? `\`\`\`${name}\n${text}\n\`\`\`` : text;
}

// ---- Guessing ----------------------------------------------------------------
// Tell-tale signs of each language, weighed: 3 all but settles it, 2 is a good
// hint, 1 only adds up. The language with the most weight wins, if it has at
// least 2; otherwise the code stays plain. Tests are regexes, or functions of
// the whole text.

const lines = (text) => text.split('\n').filter((line) => line.trim());

// Most lines are `key: value` / `- item`, nothing looks like code.
function looksLikeYaml(text) {
  const all = lines(text);
  if (all.length < 2 || /[;{}()]/.test(text) || /^\s*(def|class|if|for|while|return)\b/m.test(text)) return false;
  const keyed = all.filter((line) => /^\s*(-\s+)?[\w."'-]+:(\s|$)/.test(line) || /^\s*-\s+\S/.test(line) || /^\s*#/.test(line));
  return keyed.length >= Math.max(2, all.length * 0.8);
}

// A `[section]` line and `key = value` lines.
function looksLikeToml(text) {
  return /^\s*\[{1,2}[\w."-]+\]{1,2}\s*$/m.test(text) && /^\s*[\w."-]+\s*=\s*("|'|\d|\[|\{|true|false)/m.test(text);
}

function looksLikeMakefile(text) {
  return /^[\w.%$()/-]+\s*:(?!=)[^\n]*$/m.test(text) && /^\t\S/m.test(text);
}

const SIGNS = [
  // Python
  ['python', 3, /^\s*(async\s+)?def \w+\s*\([^)]*\)\s*(->\s*[^:]+)?:\s*$/m],
  ['python', 2, /^\s*class \w+(\([^)]*\))?:\s*$/m],
  ['python', 2, /^\s*from [\w.]+ import /m],
  ['python', 1, /^\s*import [\w.]+(\s+as \w+)?\s*$/m],
  ['python', 2, /\bself\./],
  ['python', 2, /^\s*(elif\b.*|except\b.*|finally|else|try):\s*$/m],
  ['python', 2, /^\s*if __name__ == ['"]__main__['"]/m],
  ['python', 1, /^\s*(for|while|if|with)\b[^{};]*:\s*$/m],
  ['python', 1, /\bprint\(/],
  ['python', 1, /\b(None|True|False)\b/],

  // JavaScript (TypeScript counts these too)
  ['javascript', 2, /\bconst\s+[\w{}[\], ]+\s*=/],
  ['javascript', 1, /\blet\s+\w+\s*=/],
  ['javascript', 3, /\bconsole\.(log|error|warn|info)\(/],
  ['javascript', 2, /\bfunction\s*\w*\s*\([^)]*\)\s*\{/],
  ['javascript', 3, /\brequire\(['"]/],
  ['javascript', 3, /^\s*import\s+.+\s+from\s+['"]/m],
  ['javascript', 3, /^\s*export\s+(default\s+)?(function|const|class|let|async)\b/m],
  ['javascript', 2, /===|!==/],
  ['javascript', 2, /\b(document|window)\.\w+/],
  ['javascript', 1, /=>/],

  // TypeScript's own
  ['typescript', 3, /:\s*(string|number|boolean|any|unknown|void|never)\b/],
  ['typescript', 3, /\b(const|let|var)\s+\w+\s*:\s*[\w<>[\], |.]+=/],
  ['typescript', 2, /<(string|number|boolean)\b/],
  ['typescript', 2, /\binterface\s+\w+\s*(<[^>]*>)?\s*\{/],
  ['typescript', 2, /\btype\s+\w+(<[^>]*>)?\s*=\s*[^=]/],
  ['typescript', 2, /\bas\s+(const|string|number|any|unknown)\b/],

  // Rust
  ['rust', 3, /\bfn\s+\w+\s*(<[^>]*>)?\s*\(/],
  ['rust', 3, /\blet\s+mut\b/],
  ['rust', 3, /\b(println|print|format|vec|panic|eprintln|assert_eq)!\(/],
  ['rust', 3, /\bpub\s+(fn|struct|enum|mod|trait)\b/],
  ['rust', 2, /\bimpl\b[^{]*\{/],
  ['rust', 2, /^\s*use\s+[\w:]+::/m],
  ['rust', 2, /&(mut\s+)?self\b|&str\b/],

  // Go
  ['go', 4, /^\s*package\s+\w+\s*$/m],
  ['go', 3, /\bfmt\.\w+\(/],
  ['go', 2, /:=/],
  ['go', 2, /\bfunc\s+(\([^)]*\)\s*)?\w+\s*\(/],
  ['go', 2, /\bgo\s+func\b|\bchan\s+\w+|\bdefer\s+\w+/],

  // Java
  ['java', 3, /\bpublic\s+(static\s+)?(final\s+)?(class|interface|enum|void)\b/],
  ['java', 3, /\bSystem\.out\.print/],
  ['java', 3, /^\s*import\s+javax?\./m],
  ['java', 2, /@Override\b/],
  ['java', 2, /\bString\[\]\s+args\b/],
  ['java', 1, /^\s*package\s+[\w.]+;\s*$/m],

  // C#
  ['csharp', 4, /^\s*using\s+System(\.[\w.]+)?;/m],
  ['csharp', 3, /\bConsole\.Write(Line)?\(/],
  ['csharp', 2, /\{\s*get;\s*(set;)?\s*\}/],
  ['csharp', 2, /\bpublic\s+(async\s+)?Task\b|\bvar\s+\w+\s*=\s*new\b/],
  ['csharp', 2, /\b(string|bool|int)\s+\w+\s*(\{|;|=[^=])/],
  ['csharp', 1, /\bnamespace\s+[\w.]+/],

  // C / C++
  ['c', 3, /#include\s*<[\w/]+\.h>/],
  ['c', 2, /\bprintf\s*\(|\bmalloc\s*\(|\bfree\s*\(/],
  ['c', 2, /\bint\s+main\s*\(/],
  ['cpp', 4, /#include\s*<(iostream|vector|string|map|set|memory|algorithm|unordered_map|cstdio|cstdlib|cmath|array)>/],
  ['cpp', 3, /\bstd::/],
  ['cpp', 2, /\bcout\s*<<|\bcin\s*>>/],
  ['cpp', 2, /\btemplate\s*</],
  ['cpp', 1, /\bint\s+main\s*\(/],

  // PHP
  ['php', 5, /<\?php/],
  ['php', 2, /\$this->/],
  ['php', 1, /\$\w+\s*=[^=]/],

  // Ruby
  ['ruby', 3, /^\s*def\s+\w+[?!]?(\s*\([^)]*\))?\s*$/m],
  ['ruby', 3, /\battr_(accessor|reader|writer)\b/],
  ['ruby', 3, /\.each\s+do\b|\bdo\s*\|\w+/],
  ['ruby', 2, /\bputs\b/],
  ['ruby', 2, /^\s*require\s+['"]/m],
  ['ruby', 1, /^\s*end\s*$/m],

  // Lua
  ['lua', 3, /\blocal\s+\w+\s+=\s/],
  ['lua', 2, /~=/],
  ['lua', 1, /\bfunction\s+[\w.:]+\s*\([^)]*\)\s*$/m],
  ['lua', 1, /^\s*end\s*$/m],

  // Shell
  ['shellscript', 2, /^\s*(sudo|npm|npx|yarn|pnpm|git|cd|ls|echo|apt|apt-get|brew|curl|wget|mkdir|rm|cp|mv|chmod|chown|cargo|pip|pip3|docker|kubectl|source|cat|grep|touch|ssh)\s/m],
  ['shellscript', 2, /^\s*export\s+\w+=/m],
  ['shellscript', 2, /^\s*\$\s+\w/m],
  ['shellscript', 2, /^\s*(fi|esac|done)\s*$/m],
  ['shellscript', 1, /\$\(\w|\$\{\w+\}/],

  // PowerShell
  ['powershell', 3, /\b(Get|Set|New|Remove|Write|Invoke|Start|Stop|Test|Import|Export)-[A-Z]\w+/],
  ['powershell', 2, /\s-(eq|ne|lt|gt|le|ge|like|match|and|or)\s/],
  ['powershell', 2, /\[\w+(\.\w+)*\]::\w+/],

  // Batch
  ['bat', 3, /^\s*@echo\s+off/im],
  ['bat', 2, /%\w+%/],

  // SQL
  ['sql', 3, /\bSELECT\b[\s\S]+?\bFROM\b/],
  ['sql', 2, /\bselect\b[\s\S]+?\bfrom\b/i],
  ['sql', 3, /\b(INSERT\s+INTO|CREATE\s+(TABLE|INDEX|VIEW|DATABASE)|UPDATE\s+\w+\s+SET|DELETE\s+FROM|ALTER\s+TABLE|DROP\s+TABLE)\b/i],
  ['sql', 1, /\b(WHERE|INNER JOIN|LEFT JOIN|GROUP BY|ORDER BY)\b/],

  // CSS / SCSS
  ['css', 2, /^\s*([.#][\w-]+|[a-z]+[.#:][\w-]+|(html|body|div|span|p|a|ul|li|h[1-6]|button|input|main|header|footer|nav|section|\*))[^(){};=]*\{\s*$/m],
  ['css', 2, /^\s*[a-z-]+\s*:\s*[^;{}]+;\s*$/m],
  ['css', 3, /@(media|import|keyframes|font-face)\b/],
  ['scss', 3, /^\s*\$[\w-]+\s*:/m],
  ['scss', 3, /@(mixin|include|extend)\b/],
  ['scss', 1, /&[:.]\w/],

  // HTML / XML
  ['html', 4, /<!DOCTYPE html/i],
  ['html', 3, /<(html|head|body|div|span|p|a|ul|ol|li|script|style|section|button|input|form|table|h[1-6])\b[^>]*>/i],
  ['html', 2, /<\/(div|span|p|a|li|ul|ol|body|html|head|section|button|form|table|h[1-6])>/i],
  ['xml', 5, /^\s*<\?xml/],
  ['xml', 3, /<svg\b/],
  ['xml', 2, /<\/?[\w-]+:[\w-]+/],

  // Data / config
  ['yaml', 4, looksLikeYaml],
  ['toml', 4, looksLikeToml],
  ['docker', 4, /^\s*FROM\s+[\w./:@-]+(\s+AS\s+\w+)?\s*$/im],
  ['docker', 3, /^\s*(RUN|COPY|CMD|ENTRYPOINT|WORKDIR|ENV|EXPOSE|ARG|ADD)\s/m],
  ['make', 4, looksLikeMakefile],

  // Others
  ['kotlin', 3, /\bfun\s+\w+\s*\(/],
  ['kotlin', 2, /\bval\s+\w+\s*[:=]/],
  ['swift', 4, /^\s*import\s+(SwiftUI|UIKit|Foundation|Combine|AppKit)\b/m],
  ['swift', 2, /\bfunc\s+\w+\s*\([^)]*\)\s*(->\s*\w+\s*)?\{/],
  ['swift', 2, /\bguard\s+let\b/],
  ['haskell', 3, /^\w+\s+::\s+\S/m],
  ['haskell', 2, /^\s*module\s+[\w.]+\s+where\b/m],
  ['diff', 4, /^@@ .* @@/m],
  ['diff', 2, /^(\+\+\+|---)\s\S/m],
  ['latex', 4, /\\(documentclass|usepackage|begin\{|section\{)/],
  ['graphql', 3, /^\s*(query|mutation|subscription|fragment)\b[^{]*\{/m],
  ['r', 3, /\blibrary\(\w+\)/],
  ['r', 2, /\w\s*<-\s*\S/],
  ['markdown', 1, /^#{1,6}\s+\S/m],
  ['markdown', 2, /\[[^\]]+\]\([^)]+\)/],
  ['markdown', 1, /^\s*[-*]\s+\S/m]
];

// JSX markup inside JavaScript / TypeScript — not a generic (`Map<string, T>`,
// `useState<T>(`).
const JSX_MARKUP = /<\/[a-zA-Z][\w.]*>|<[a-zA-Z][\w.]*\s+[\w-]+=[{"']|\bclassName=|(^|[(=]|return)\s*<[a-zA-Z][\w.]*[\s/>]/m;

// The highlighter's name for the language `code` seems to be in, or 'text'.
export function guessLanguage(code) {
  const text = String(code ?? '');
  const trimmed = text.trim();
  if (!trimmed) return 'text';

  // `#!/bin/bash`, `#!/usr/bin/env python3`: the program's name.
  const shebang = trimmed.match(/^#!\s*(?:\S*\/)?(?:env\s+)?([\w.-]+)/);
  if (shebang) {
    const program = shebang[1];
    if (/^(bash|sh|zsh|ksh|dash)$/.test(program)) return 'shellscript';
    if (/^python\d?$/.test(program)) return 'python';
    if (program === 'node') return 'javascript';
    if (program === 'ruby') return 'ruby';
    if (program === 'perl') return 'perl';
  }
  if (/^[[{]/.test(trimmed)) {
    try {
      JSON.parse(trimmed);
      return 'json';
    } catch {
      // Not JSON: weigh the signs below.
    }
  }

  const scores = new Map();
  for (const [language, weight, test] of SIGNS) {
    const matches = typeof test === 'function' ? test(text) : test.test(text);
    if (matches) scores.set(language, (scores.get(language) || 0) + weight);
  }
  // TypeScript is JavaScript with types, SCSS is CSS with more: their own signs
  // come on top of the other's.
  if (scores.has('typescript')) scores.set('typescript', scores.get('typescript') + (scores.get('javascript') || 0));
  if (scores.has('scss')) scores.set('scss', scores.get('scss') + (scores.get('css') || 0));

  let best = 'text';
  let bestScore = 1;
  for (const [language, score] of scores) {
    if (score > bestScore) {
      best = language;
      bestScore = score;
    }
  }
  if ((best === 'javascript' || best === 'typescript') && JSX_MARKUP.test(text)) {
    return best === 'typescript' ? 'tsx' : 'jsx';
  }
  return best;
}
