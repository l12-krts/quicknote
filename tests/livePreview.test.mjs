import test from 'node:test';
import assert from 'node:assert/strict';
import { EditorState } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { markdown, markdownLanguage } from '@codemirror/lang-markdown';
import { livePreview, livePreviewField } from '../src/editor/livePreview.js';

function open(doc) {
  let state = EditorState.create({ doc, extensions: [markdown({ base: markdownLanguage }), livePreview] });
  for (const focus of state.facet(EditorView.focusChangeEffect)) state = state.update({ effects: focus(state, true) }).state;
  return state;
}
const caret = (state, anchor) => state.update({ selection: { anchor } }).state;
const shown = (state) => state.field(livePreviewField);
const classes = (state) => {
  const out = [];
  shown(state).decorations.between(0, state.doc.length, (from, to, deco) => void out.push(`${from}-${to} ${deco.spec.class || ''}`));
  return out;
};

test('a caret move that shows or hides nothing keeps the decorations', () => {
  const start = caret(open('plain text here\n\nand **bold** too'), 1);
  assert.equal(shown(caret(start, 5)).decorations, shown(start).decorations);
});

test('a caret move into and out of a span shows and hides its marks', () => {
  const outside = caret(open('plain text here\n\nand **bold** too'), 1);
  const inside = caret(outside, 25);
  assert.notEqual(shown(inside).decorations, shown(outside).decorations);
  assert.equal(shown(inside).groups[0].shown, true);
  assert.equal(shown(caret(inside, 1)).groups[0].shown, false);
});

test('code stays plain after a block that is drawn as a widget', () => {
  const state = open('![[pic.png]]\n\n```js\n[[no]] ==x==\n```\n');
  assert.ok(!classes(state).some((line) => /cm-wikilink|cm-highlight/.test(line)));
});
