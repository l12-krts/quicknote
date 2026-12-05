import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fuzzyMatch, isWordAnchored } from '../src/lib/search.js';

const anchored = (query, text) => {
  const match = fuzzyMatch(query, text);
  return Boolean(match) && isWordAnchored(text, match.indices);
};

test('letters that start words or continue a run match', () => {
  assert.equal(anchored('gview', 'Graph view'), true);
  assert.equal(anchored('road', 'Roadmap'), true);
  assert.equal(anchored('nn', 'New note'), true);
  assert.equal(anchored('set', 'Open settings'), true);
  assert.equal(anchored('pr/la', 'Projects/Launch plan'), true);
  assert.equal(anchored('tog side', 'Toggle sidebar'), true);
});

test('letters scattered inside words do not', () => {
  assert.equal(anchored('road', 'Reload notes from disk'), false);
  assert.equal(anchored('road', 'Export note as Markdown…'), false);
  assert.equal(anchored('tbl', 'Table'), false);
});
