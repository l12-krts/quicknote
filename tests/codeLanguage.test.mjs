import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import {
  filterLanguages,
  formatCodeBlock,
  guessLanguage,
  languageDisplayName,
  languageMenuEntries,
  parseCodeBlock,
  resolveLanguage
} from '../src/lib/codeLanguage.js';

// The highlighter's own list of languages (ids and aliases).
const { BUNDLED_LANGUAGES } = createRequire(import.meta.url)('shiki');

test('language names resolve to the highlighter\'s ids', () => {
  const cases = {
    python: 'python',
    py: 'python',
    JS: 'javascript',
    ts: 'typescript',
    'c++': 'cpp',
    yml: 'yaml',
    golang: 'go',
    sh: 'shellscript',
    bash: 'shellscript',
    zsh: 'shellscript',
    cs: 'csharp',
    'c#': 'csharp',
    rs: 'rust',
    dockerfile: 'docker',
    cmd: 'bat',
    ps1: 'powershell',
    postgres: 'sql',
    ' Rust ': 'rust'
  };
  for (const [name, id] of Object.entries(cases)) assert.equal(resolveLanguage(name, BUNDLED_LANGUAGES), id, name);
});

test('plain-text names and unknown names', () => {
  for (const name of ['text', 'txt', 'plaintext', 'output']) assert.equal(resolveLanguage(name, BUNDLED_LANGUAGES), 'text');
  assert.equal(resolveLanguage('klingon', BUNDLED_LANGUAGES), null);
  assert.equal(resolveLanguage('', BUNDLED_LANGUAGES), null);
});

test('every extra alias points at a language the highlighter has', () => {
  const ids = new Set(BUNDLED_LANGUAGES.map((language) => language.id));
  for (const name of ['yml', 'c++', 'golang', 'kt', 'cs', 'dockerfile', 'cmd', 'tf', 'json5', 'console', 'pwsh', 'jl', 'hs', 'gql', 'patch']) {
    assert.ok(ids.has(resolveLanguage(name, BUNDLED_LANGUAGES)), name);
  }
});

test('a named language is kept as a fence around the code', () => {
  assert.equal(formatCodeBlock('python', 'print(1)'), '```python\nprint(1)\n```');
  assert.equal(formatCodeBlock('  ', 'x'), 'x');
  assert.deepEqual(parseCodeBlock('```python\nprint(1)\n```'), { lang: 'python', code: 'print(1)' });
  assert.deepEqual(parseCodeBlock('print(1)'), { lang: '', code: 'print(1)' });
  const code = 'a\n```\nb';
  assert.deepEqual(parseCodeBlock(formatCodeBlock('md', code)), { lang: 'md', code });
});

const SAMPLES = {
  python: 'def greet(name):\n    return f"hi {name}"\n\nprint(greet("x"))',
  javascript: "const total = items.reduce((sum, item) => sum + item.price, 0);\nconsole.log(total);",
  typescript: 'interface User {\n  name: string;\n  age: number;\n}\nconst u: User = { name: "a", age: 1 };',
  jsx: 'export default function App() {\n  return (\n    <div className="app">Hello</div>\n  );\n}',
  tsx: 'type Props = { title: string };\nexport function Card({ title }: Props) {\n  return <h1>{title}</h1>;\n}',
  rust: 'fn main() {\n    let mut count = 0;\n    count += 1;\n    println!("{}", count);\n}',
  go: 'package main\n\nimport "fmt"\n\nfunc main() {\n\tx := 5\n\tfmt.Println(x)\n}',
  java: 'public class Main {\n  public static void main(String[] args) {\n    System.out.println("hi");\n  }\n}',
  csharp: 'using System;\n\nclass Program {\n  static void Main() {\n    Console.WriteLine("hi");\n  }\n}',
  c: '#include <stdio.h>\n\nint main(void) {\n  printf("hi\\n");\n  return 0;\n}',
  cpp: '#include <iostream>\n\nint main() {\n  std::cout << "hi" << std::endl;\n}',
  php: '<?php\n$name = "x";\necho "Hello $name";',
  ruby: 'class Dog\n  attr_accessor :name\n  def bark\n    puts "woof"\n  end\nend',
  lua: 'local count = 0\nfor i = 1, 10 do\n  count = count + i\nend\nprint(count)',
  shellscript: 'npm install\ncd app\nexport NODE_ENV=production\nnpm run build',
  powershell: '$files = Get-ChildItem -Path . -Recurse\nWrite-Host $files.Count',
  sql: 'SELECT id, name\nFROM users\nWHERE active = 1\nORDER BY name;',
  css: '.card {\n  color: red;\n  padding: 4px;\n}',
  scss: '$primary: #333;\n.btn {\n  color: $primary;\n  &:hover { color: red; }\n}',
  html: '<!DOCTYPE html>\n<html>\n<body>\n  <div class="x">Hi</div>\n</body>\n</html>',
  xml: '<?xml version="1.0"?>\n<note><to>A</to></note>',
  json: '{\n  "name": "quicknote",\n  "version": "1.0.0"\n}',
  yaml: 'name: build\non: push\njobs:\n  test:\n    runs-on: ubuntu-latest',
  toml: '[package]\nname = "app"\nversion = "0.1.0"',
  docker: 'FROM node:20\nWORKDIR /app\nCOPY . .\nRUN npm ci\nCMD ["node", "index.js"]',
  make: 'build:\n\tgcc -o app main.c\n\nclean:\n\trm -f app',
  kotlin: 'fun main() {\n    val name = "x"\n    println(name)\n}',
  swift: 'import SwiftUI\n\nstruct ContentView: View {\n  var body: some View { Text("hi") }\n}',
  haskell: 'main :: IO ()\nmain = putStrLn "hi"',
  diff: '--- a/file.txt\n+++ b/file.txt\n@@ -1,2 +1,2 @@\n-old\n+new',
  latex: '\\documentclass{article}\n\\begin{document}\nHi\n\\end{document}',
  bat: '@echo off\nset NAME=x\necho %NAME%'
};

test('guesses the language of common snippets', () => {
  for (const [expected, code] of Object.entries(SAMPLES)) assert.equal(guessLanguage(code), expected, `${expected}:\n${code}`);
});

test('a shebang decides', () => {
  assert.equal(guessLanguage('#!/usr/bin/env bash\nls'), 'shellscript');
  assert.equal(guessLanguage('#!/usr/bin/python3\nx = 1'), 'python');
  assert.equal(guessLanguage('#!/usr/bin/env node\nx'), 'javascript');
});

test('text that looks like no language stays plain', () => {
  assert.equal(guessLanguage(''), 'text');
  assert.equal(guessLanguage('   \n  '), 'text');
  assert.equal(guessLanguage('just some notes about the meeting'), 'text');
  assert.equal(guessLanguage('Error: something failed at step 3'), 'text');
});

test('a generic is not JSX', () => {
  assert.equal(guessLanguage('const cache: Map<string, number> = new Map<string, number>();\nexport const size = cache.size;'), 'typescript');
});

test('every guess is a language the highlighter has', () => {
  const ids = new Set([...BUNDLED_LANGUAGES.map((language) => language.id), 'text']);
  for (const code of Object.values(SAMPLES)) assert.ok(ids.has(guessLanguage(code)), code);
});

test('languages have readable names', () => {
  assert.equal(languageDisplayName('cpp'), 'C++');
  assert.equal(languageDisplayName('shellscript'), 'Shell Script');
  assert.equal(languageDisplayName('python'), 'Python');
  assert.equal(languageDisplayName('dream-maker'), 'Dream Maker');
  assert.equal(languageDisplayName('text'), 'Plain Text');
});

test('the menu lists Plain Text, then every language by name', () => {
  const entries = languageMenuEntries(BUNDLED_LANGUAGES);
  assert.equal(entries[0].id, 'text');
  assert.equal(entries.length, BUNDLED_LANGUAGES.length + 1);
  const names = entries.slice(1).map((entry) => entry.name);
  assert.deepEqual(names, [...names].sort((a, b) => a.localeCompare(b, 'en', { sensitivity: 'base' })));
  assert.equal(new Set(entries.map((entry) => entry.id)).size, entries.length);
});

test('typing in the menu finds languages by name, id or alias, starts first', () => {
  const entries = languageMenuEntries(BUNDLED_LANGUAGES);
  const ids = (query) => filterLanguages(entries, query).map((entry) => entry.id);
  assert.equal(ids('py')[0], 'python');
  assert.ok(ids('c++').includes('cpp'));
  assert.ok(ids('golang').includes('go'));
  assert.ok(ids('yml').includes('yaml'));
  assert.equal(ids('shell script')[0], 'shellscript');
  assert.ok(ids('script').includes('javascript') && ids('script').includes('shellscript'));
  assert.deepEqual(ids('zzzz'), []);
  assert.equal(filterLanguages(entries, '').length, entries.length);
});
