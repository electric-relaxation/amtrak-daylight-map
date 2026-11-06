import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MapGestures, zoomAt } from '../lib/map-gestures.ts';
const origin = { k: 1, x: 0, y: 0 };
const location = (view, p) => ({
  x: (p.x - view.x) / view.k,
  y: (p.y - view.y) / view.k,
});

test('zoom preserves the geographic point under an off-center cursor', () => {
  const view = { k: 2, x: -150, y: 50 },
    anchor = { x: 730, y: 120 };
  const next = zoomAt(view, 2, anchor);
  assert.equal(next.k, 4);
  assert.deepEqual(location(next, anchor), location(view, anchor));
});
test('zoom clamps at either limit without anchor drift', () => {
  const anchor = { x: 125, y: 250 };
  for (const factor of [0.001, 1000]) {
    const next = zoomAt({ k: 2, x: 20, y: -40 }, factor, anchor);
    assert.equal(next.k, factor < 1 ? 1 : 32);
    assert.deepEqual(
      location(next, anchor),
      location({ k: 2, x: 20, y: -40 }, anchor),
    );
  }
});
test('a pinch scales and follows its moving midpoint', () => {
  const g = new MapGestures();
  g.down(1, { x: 100, y: 100 }, origin);
  g.down(2, { x: 200, y: 100 }, origin);
  const next = g.move(2, { x: 300, y: 100 });
  assert.deepEqual(next, { k: 2, x: -100, y: -100 });
  assert.deepEqual(location(next, { x: 200, y: 100 }), { x: 150, y: 100 });
  assert.equal(g.up(2, next), false);
  assert.equal(g.up(1, next), false);
});
test('lifting one finger rebases panning without a jump or a tap', () => {
  const g = new MapGestures();
  g.down(1, { x: 100, y: 100 }, origin);
  g.down(2, { x: 200, y: 100 }, origin);
  const pinch = g.move(2, { x: 300, y: 100 });
  g.up(2, pinch);
  assert.deepEqual(g.move(1, { x: 100, y: 100 }), pinch);
  const pan = g.move(1, { x: 130, y: 120 });
  assert.deepEqual(pan, { k: 2, x: -70, y: -80 });
  assert.equal(g.up(1, pan), false);
});
test('small tap jitter selects, but dragging and cancellation do not', () => {
  const g = new MapGestures();
  g.down(1, { x: 10, y: 10 }, origin);
  assert.equal(g.move(1, { x: 12, y: 11 }), null);
  assert.equal(g.up(1, origin), true);
  g.down(1, { x: 10, y: 10 }, origin);
  const pan = g.move(1, { x: 40, y: 30 });
  assert.deepEqual(pan, { k: 1, x: 30, y: 20 });
  assert.equal(g.up(1, pan), false);
  g.down(1, { x: 10, y: 10 }, origin);
  assert.equal(g.up(1, origin, true), false);
  assert.equal(g.up(1, origin), false);
});
