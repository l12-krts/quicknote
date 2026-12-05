import { test } from 'node:test';
import assert from 'node:assert/strict';
import { codeRanges, extractLinks, retargetLinks } from '../src/lib/wikiLinks.js';

test('extractLinks finds links with subpaths, aliases and embeds', () => {
  const links = extractLinks('See [[Plan]] and [[work/Q3#Goals|goals]] and ![[img.png]].');
  assert.deepEqual(links.map(({ target, subpath, alias, embed }) => ({ target, subpath, alias, embed })), [
    { target: 'Plan', subpath: '', alias: '', embed: false },
    { target: 'work/Q3', subpath: '#Goals', alias: 'goals', embed: false },
    { target: 'img.png', subpath: '', alias: '', embed: true }
  ]);
});

test('links inside code are not links', () => {
  const text = 'a `[[no]]` b\n```\n[[nope]]\n```\n[[yes]]';
  assert.deepEqual(extractLinks(text).map((l) => l.target), ['yes']);
  assert.equal(codeRanges(text).length, 2);
});

test('retargetLinks keeps subpath and alias, leaves others alone', () => {
  const text = '[[Old]] [[old#H|x]] [[Other]] `[[Old]]`';
  const out = retargetLinks(text, (t) => (t.toLowerCase() === 'old' ? 'folder/New' : null));
  assert.equal(out, '[[folder/New]] [[folder/New#H|x]] [[Other]] `[[Old]]`');
  assert.equal(retargetLinks('nothing', () => 'x'), 'nothing');
});
