import { test } from 'node:test';
import assert from 'node:assert/strict';
import { boxOf, normalizePlace, placeOf, placeStyle, slotFor, snapMove, snapResize } from '../src/lib/placing.js';
import { atRest, SOFT, stepSpring } from '../src/lib/spring.js';

test('a box keeps its place through a round trip, however it is pinned', () => {
  const box = { x: 120, y: 40, w: 200, h: 80 };
  for (const h of ['left', 'right', 'center', 'both']) {
    for (const v of ['top', 'bottom', 'center', 'both']) {
      assert.deepEqual(boxOf(placeOf(box, 900, 600, { pins: { h, v } }), box.w, box.h, 900, 600), box);
    }
  }
});

test('a piece follows the side it is near when the area grows', () => {
  const place = placeOf({ x: 780, y: 540, w: 100, h: 40 }, 900, 600);
  assert.equal(place.h, 'right');
  assert.equal(place.v, 'bottom');
  assert.deepEqual(boxOf(place, 100, 40, 1200, 800), { x: 1080, y: 740, w: 100, h: 40 });
  assert.equal(placeOf({ x: 400, y: 10, w: 100, h: 40 }, 900, 600).h, 'center');
  assert.equal(placeOf({ x: 20, y: 10, w: 860, h: 40 }, 900, 600, { stretch: true }).h, 'both');
  assert.equal(placeOf({ x: 20, y: 10, w: 860, h: 40 }, 900, 600).h, 'center');
});

test('places read from a file are complete', () => {
  assert.deepEqual(normalizePlace(null), { h: 'left', v: 'top', x: 0, y: 0 });
  assert.deepEqual(normalizePlace({ h: 'x', v: 'both', x: NaN, y: 1e9 }), { h: 'left', v: 'both', x: 0, y: 10000, y2: 0 });
});

test('placeStyle leaves transform free and stretches without a width', () => {
  assert.deepEqual(placeStyle({ h: 'both', v: 'top', x: 8, x2: 12, y: 4 }, 100, null), { left: 8, right: 12, top: 4 });
  const centered = placeStyle({ h: 'center', v: 'bottom', x: 0, y: 16 }, 100, 40);
  assert.equal(centered.translate, '-50%');
  assert.equal(centered.transform, undefined);
  assert.equal(placeStyle({ h: 'left', v: 'center', x: 0, y: 0 }, 10, 10).translate, '0 -50%');
});

test('moving snaps to neighbours and the middle, else to the grid', () => {
  const other = { x: 100, y: 100, w: 200, h: 50 };
  const snapped = snapMove({ x: 103, y: 220, w: 60, h: 30 }, [other], 800, 600, { grid: 8 });
  assert.equal(snapped.x, 100);
  assert.equal(snapped.guides.x, 100);
  assert.equal(snapped.y, 224);
  assert.equal(snapped.guides.y, null);
  assert.equal(snapMove({ x: 372, y: 50, w: 60, h: 30 }, [], 800, 600).x, 370);
});

test('resizing moves only the dragged edges and keeps a least size', () => {
  const box = { x: 100, y: 100, w: 95, h: 50 };
  assert.deepEqual(snapResize(box, 'e', [{ x: 200, y: 0, w: 50, h: 50 }], 800, 600), { x: 100, y: 100, w: 100, h: 50, guides: { x: 200, y: null } });
  const west = snapResize({ x: 190, y: 100, w: 5, h: 50 }, 'w', [], 800, 600, { min: 40 });
  assert.equal(west.x + west.w, 195);
  assert.equal(west.w, 40);
});

test('a dragged piece goes before the first box the pointer has not passed', () => {
  const boxes = [{ start: 0, size: 40 }, { start: 40, size: 100 }];
  assert.equal(slotFor(boxes, 10), 0);
  assert.equal(slotFor(boxes, 60), 1);
  assert.equal(slotFor(boxes, 95), 2);
  assert.equal(slotFor([], 5), 0);
});

test('a spring arrives, hardly overshoots, and keeps its speed when turned', () => {
  let state = { x: 0, v: 0 };
  let most = 0;
  let time = 0;
  while (!atRest(state, 100) && time < 3) {
    state = stepSpring(state, 100, 1 / 60, SOFT);
    most = Math.max(most, state.x);
    time += 1 / 60;
  }
  assert.ok(time < 1, `took ${time}s`);
  assert.ok(most < 102, `reached ${most}`);
  let moving = { x: 0, v: 0 };
  for (let i = 0; i < 6; i += 1) moving = stepSpring(moving, 100, 1 / 60, SOFT);
  const turned = stepSpring(moving, 0, 1 / 240, SOFT);
  assert.ok(turned.v > 0 && Math.abs(turned.x - moving.x) < 5, 'no jump');
  // A long pause doesn't blow it up.
  assert.ok(Math.abs(stepSpring({ x: 0, v: 0 }, 100, 60, SOFT).x) < 200);
});
