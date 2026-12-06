import { test } from 'node:test';
import assert from 'node:assert/strict';
import { TbBrandPython, TbCode } from 'react-icons/tb';
import { codeLanguage, codeLanguageSvg, iconSvg } from '../src/editor/codeLanguages.js';

test('common names and aliases find their language', () => {
  const cases = {
    py: 'Python', Python: 'Python', js: 'JavaScript', jsx: 'JSX', ts: 'TypeScript', tsx: 'TSX',
    'c++': 'C++', cpp: 'C++', cs: 'C#', golang: 'Go', rs: 'Rust', sh: 'Shell', bash: 'Bash',
    yml: 'YAML', json5: 'JSON', dockerfile: 'Dockerfile', scss: 'Sass', 'C#': 'C#'
  };
  for (const [alias, name] of Object.entries(cases)) assert.equal(codeLanguage(alias).name, name, alias);
});

test('no language reads as text; an unknown one keeps its word and the code icon', () => {
  assert.equal(codeLanguage('').name, 'Text');
  assert.equal(codeLanguage(undefined).name, 'Text');
  const unknown = codeLanguage('mermaid');
  assert.equal(unknown.name, 'mermaid');
  assert.equal(unknown.icon, TbCode);
});

test('icons become SVG markup with kebab-case attributes', () => {
  const svg = iconSvg(TbBrandPython);
  assert.match(svg, /^<svg viewBox="0 0 24 24"[^>]* stroke-width="2"[^>]* stroke-linecap="round"[^>]* aria-hidden="true"/);
  assert.match(svg, /<path d="[^"]+"><\/path>/);
  assert.match(svg, /<\/svg>$/);
  assert.doesNotMatch(svg, /strokeWidth|undefined|\[object/);
});

test('icon markup is made once per icon', () => {
  const icon = codeLanguage('py').icon;
  assert.equal(codeLanguageSvg(icon), codeLanguageSvg(icon));
  assert.equal(codeLanguageSvg(icon), iconSvg(icon));
});
