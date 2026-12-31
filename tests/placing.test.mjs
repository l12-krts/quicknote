import { test } from 'node:test';
import assert from 'node:assert/strict';
import { boxOf, normalizePlace, placeOf, placeStyle, slotFor, snapFloat, snapFloatSize } from '../src/lib/placing.js';
import { atRest, CALM, SOFT, stepSpring } from '../src/lib/spring.js';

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

test('a panel moves in steps that end at both edges, and stays in its area', () => {
  const near = (a, b) => Math.abs(a - b) < 0.01;
  const corner = snapFloat({ x: 700, y: 530, w: 100, h: 60 }, 803, 600);
  assert.ok(near(corner.x + corner.w, 787) && near(corner.y + corner.h, 584));
  const start = snapFloat({ x: -50, y: 20, w: 100, h: 60 }, 803, 600);
  assert.deepEqual([start.x, start.y], [16, 16]);
});

test('resizing a panel moves only the dragged edges and keeps a least size', () => {
  const box = { x: 100, y: 100, w: 95, h: 50 };
  const east = snapFloatSize(box, 'e', 800, 600, { w: 40, h: 40 });
  assert.deepEqual([east.x, east.y, east.h], [100, 100, 50]);
  const west = snapFloatSize({ x: 190, y: 100, w: 5, h: 50 }, 'w', 800, 600, { w: 40, h: 40 });
  assert.deepEqual([west.x + west.w, west.w], [195, 40]);
});

test('a dragged piece goes before the first box the pointer has not passed', () => {
  const boxes = [{ start: 0, size: 40 }, { start: 40, size: 100 }];
  assert.equal(slotFor(boxes, 10), 0);
  assert.equal(slotFor(boxes, 60), 1);
  assert.equal(slotFor(boxes, 95), 2);
  assert.equal(slotFor([], 5), 0);
});

test('a spring arrives with a slight bounce, or none, and keeps its speed when turned', () => {
  const run = (config) => {
    let state = { x: 0, v: 0 };
    let most = 0;
    let time = 0;
    while (!atRest(state, 100) && time < 3) {
      state = stepSpring(state, 100, 1 / 60, config);
      most = Math.max(most, state.x);
      time += 1 / 60;
    }
    return { most, time };
  };
  const soft = run(SOFT);
  assert.ok(soft.time < 1, `took ${soft.time}s`);
  assert.ok(soft.most > 101 && soft.most < 105, `reached ${soft.most}`);
  assert.ok(run(CALM).most <= 100.01);
  let moving = { x: 0, v: 0 };
  for (let i = 0; i < 6; i += 1) moving = stepSpring(moving, 100, 1 / 60, SOFT);
  const turned = stepSpring(moving, 0, 1 / 240, SOFT);
  assert.ok(turned.v > 0 && Math.abs(turned.x - moving.x) < 5, 'no jump');
  // A long pause doesn't blow it up.
  assert.ok(Math.abs(stepSpring({ x: 0, v: 0 }, 100, 60, SOFT).x) < 200);
});
