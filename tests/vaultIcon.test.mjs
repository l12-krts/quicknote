import test from 'node:test';
import assert from 'node:assert/strict';
import { shapePath, vaultIconSpec } from '../src/lib/vaultIcon.js';

test('the same vault always gets the same icon', () => {
  assert.deepEqual(vaultIconSpec('v18c2a1'), vaultIconSpec('v18c2a1'));
});

test('different vaults get different icons', () => {
  const seen = new Set(['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'].map((seed) => JSON.stringify(vaultIconSpec(seed))));
  assert.equal(seen.size, 8);
});

test('every tile has a shape and two different colors', () => {
  for (const seed of ['x', 'y', 'Notes', '']) {
    const { colors, tiles } = vaultIconSpec(seed);
    assert.equal(colors.length, 3);
    assert.equal(tiles.length, 4);
    for (const tile of tiles) {
      assert.notEqual(tile.bg, tile.fg);
      assert.ok(shapePath(tile.shape).startsWith('M'));
      assert.ok(tile.turn >= 0 && tile.turn < 4);
    }
  }
});
