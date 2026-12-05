import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SHAPES, TONES, iconChoice, isIconFile, shapePath, vaultIconSpec, vaultLetter } from '../src/lib/vaultIcon.js';

test('the same id draws the same icon', () => {
  assert.deepEqual(vaultIconSpec('v-abc'), vaultIconSpec('v-abc'));
});

test('different ids draw different icons', () => {
  const seen = new Set();
  for (let i = 0; i < 200; i += 1) seen.add(JSON.stringify(vaultIconSpec(`vault-${i}`)));
  assert.ok(seen.size > 150, `only ${seen.size} distinct icons out of 200`);
});

test('one to three shapes, inside the tile, in distinct cells', () => {
  const counts = new Set();
  for (let i = 0; i < 300; i += 1) {
    const { shapes } = vaultIconSpec(`seed-${i}`);
    counts.add(shapes.length);
    assert.ok(shapes.length >= 1 && shapes.length <= 3);
    const cells = new Set(shapes.map((s) => `${s.x},${s.y}`));
    assert.equal(cells.size, shapes.length);
    for (const s of shapes) {
      assert.ok(SHAPES.includes(s.shape));
      assert.ok(s.x >= 0 && s.y >= 0 && s.x + s.size <= 20 && s.y + s.size <= 20);
      assert.ok(s.turn >= 0 && s.turn < 4);
      assert.ok(TONES[s.tone] !== undefined);
      assert.ok(shapePath(s.shape).startsWith('M'));
    }
  }
  assert.deepEqual([...counts].sort(), [1, 2, 3]);
});

test('letter icons use the first letter or digit', () => {
  assert.equal(vaultLetter('notes'), 'N');
  assert.equal(vaultLetter('  ✨ Ödland'), 'Ö');
  assert.equal(vaultLetter('2026 journal'), '2');
  assert.equal(vaultLetter(''), '·');
});

test('icon choices fall back to generated', () => {
  assert.deepEqual(iconChoice({}, 'a'), { kind: 'generated' });
  assert.deepEqual(iconChoice({ a: { kind: 'letter' } }, 'a'), { kind: 'letter' });
  assert.deepEqual(iconChoice({ a: { kind: 'custom', file: 'vault-icon.svg', rev: 5 } }, 'a'), { kind: 'custom', file: 'vault-icon.svg', rev: 5 });
  assert.deepEqual(iconChoice({ a: { kind: 'custom', file: 'notes/x.png' } }, 'a'), { kind: 'generated' });
  assert.deepEqual(iconChoice({ a: { kind: 'custom', file: 'evil.exe' } }, 'a'), { kind: 'generated' });
  assert.equal(isIconFile('logo.PNG'), true);
  assert.equal(isIconFile('a/logo.png'), false);
});
