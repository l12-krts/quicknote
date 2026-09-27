import { test } from 'node:test';
import assert from 'node:assert/strict';
import { blockTokenRegex, formatBlockToken } from '../src/lib/blockTokens.js';
import { headingPrefix, inlineSegments, lineSegments, segmentSignature, segmentSource } from '../src/lib/livePreview.js';

const BLOCKS = blockTokenRegex('code|math|image|link');
const joined = (segments) => segments.map(segmentSource).join('');

test('segments always add up to exactly the source text', () => {
  const samples = [
    'plain text',
    '**bold** and _italic_ and *also* and __strong__',
    'a ** b ** c',
    '5 * 3 * 2',
    'my_var_name and __init__',
    '***both*** **unclosed',
    '[[Some note]] then **x**',
    `before ${formatBlockToken('code', 'x = **1**')} **after**`,
    `${formatBlockToken('math', 'x \\')} _y_`,
    ''
  ];
  for (const sample of samples) assert.equal(joined(lineSegments(sample, BLOCKS)), sample, sample);
});

test('bold and italic keep their markers', () => {
  assert.deepEqual(inlineSegments('a **b** c'), [
    { kind: 'text', text: 'a ' },
    { kind: 'strong', open: '**', content: 'b', close: '**' },
    { kind: 'text', text: ' c' }
  ]);
  assert.deepEqual(inlineSegments('_it_'), [{ kind: 'em', open: '_', content: 'it', close: '_' }]);
  assert.deepEqual(inlineSegments('*it*'), [{ kind: 'em', open: '*', content: 'it', close: '*' }]);
  assert.deepEqual(inlineSegments('__b__'), [{ kind: 'strong', open: '__', content: 'b', close: '__' }]);
});

test('emphasis cannot start or end with a space', () => {
  assert.deepEqual(inlineSegments('a ** b ** c'), [{ kind: 'text', text: 'a ** b ** c' }]);
  assert.deepEqual(inlineSegments('5 * 3 * 2'), [{ kind: 'text', text: '5 * 3 * 2' }]);
  assert.deepEqual(inlineSegments('_ x _'), [{ kind: 'text', text: '_ x _' }]);
});

test('underscores inside words stay plain (snake_case)', () => {
  assert.deepEqual(inlineSegments('my_var_name'), [{ kind: 'text', text: 'my_var_name' }]);
  assert.deepEqual(inlineSegments('a_b_ c'), [{ kind: 'text', text: 'a_b_ c' }]);
  assert.equal(inlineSegments('call _this_ now')[1].kind, 'em');
});

test('note links are segments of their own', () => {
  assert.deepEqual(inlineSegments('see [[Plans]]'), [
    { kind: 'text', text: 'see ' },
    { kind: 'link', target: 'Plans', text: '[[Plans]]' }
  ]);
});

test('block tokens become chip segments and their content is not parsed', () => {
  const segments = lineSegments(`x ${formatBlockToken('code', 'a **b**')} y`, BLOCKS);
  assert.deepEqual(segments.map((segment) => segment.kind), ['text', 'chip', 'text']);
  assert.equal(segments[1].type, 'code');
  assert.equal(segments[1].content, 'a **b**');
});

test('headingPrefix needs #s then a space', () => {
  assert.equal(headingPrefix('# Title'), '# ');
  assert.equal(headingPrefix('###   Spaced'), '###   ');
  assert.equal(headingPrefix('## '), '## ');
  assert.equal(headingPrefix('#hashtag'), '');
  assert.equal(headingPrefix('####### seven'), '');
  assert.equal(headingPrefix('text # not'), '');
});

test('segmentSignature tells structures apart', () => {
  const sig = (text) => segmentSignature(lineSegments(text, BLOCKS));
  assert.equal(sig('a **b**'), sig('a **b**'));
  assert.notEqual(sig('a **b**'), sig('a **bc**'));
  assert.notEqual(sig('a **b**'), sig('a *b*'));
  assert.notEqual(sig('**b**'), sig('__b__'));
});
