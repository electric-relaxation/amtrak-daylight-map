import test from 'node:test';
import assert from 'node:assert/strict';
import { clickedTrack, trackDrawOrder, visibleStations } from '../lib/visible-stations.ts';

test('shared track shows only the top train’s stops and retains the lower branch', () => {
  const layer = (coords, stops) => ({
    points: coords.map(([x, y], km) => ({ x, y, km })),
    trip: { stops: stops.map(([id, km]) => [id, 0, 0, km]) },
  });
  const local = layer(
    [
      [0, 0],
      [1, 0],
      [2, 0],
      [3, 1],
    ],
    [
      ['both', 0],
      ['local', 1],
      ['branch', 3],
    ],
  );
  const express = layer(
    [
      [2, 0],
      [1, 0],
      [0, 0],
    ],
    [['both', 2]],
  );
  const crossing = layer(
    [
      [1, -1],
      [1, 1],
    ],
    [],
  );
  const dots = visibleStations([local, express, crossing]);
  assert.equal(dots.get('both'), express.trip);
  assert.equal(dots.has('local'), false);
  assert.equal(dots.get('branch'), local.trip);
  assert.equal(
    visibleStations([express, local, crossing]).get('local'),
    local.trip,
  );
});

test('draw order uses trip distance, preserves alphabetical ties, and puts focus last', () => {
  const layer = (start, end) => ({ trip: { stops: [['A', 0, 0, start], ['B', 0, 0, end]] } });
  const layers = [layer(0, 800), layer(950, 1000), layer(100, 900)];
  assert.deepEqual(trackDrawOrder(layers), [1, 0, 2]);
  assert.deepEqual(trackDrawOrder(layers, layers[1].trip), [0, 2, 1]);
});

test('direct clicks follow the visible shared track, including current focus and service changes', () => {
  const layer = (km, service) => ({
    trip: { stops: [['A', 0, 0, 0], ['B', 0, 0, km]] },
    service,
    points: [{ x: 0, y: 0, km: 0 }, { x: 10, y: 0, km }],
  });
  const local = layer(100, 'scheduled');
  const express = layer(500, 'scheduled');
  const layers = [express, local];
  const click = focused => clickedTrack(layers, trackDrawOrder(layers, focused), 5, 0, 1, focused);
  assert.equal(click(), express.trip);
  assert.equal(click(local.trip), local.trip);
  express.service = 'inactive';
  assert.equal(click(), local.trip);
});

test('a nearby line in the popup cannot steal a click on a separate track', () => {
  const layers = [0, 2].map(y => ({
    trip: { y },
    points: [{ x: 0, y, km: 0 }, { x: 10, y, km: 10 }],
  }));
  const click = (y, zoom) => clickedTrack(layers, [0, 1], 5, y, zoom);
  assert.equal(click(0, 1), layers[0].trip);
  assert.equal(click(1, 1), layers[1].trip);
  assert.equal(click(0.8, 4), layers[0].trip);
  assert.equal(click(1.9, 4), layers[1].trip);
});

test('a short running train owns shared track and the inactive extension retains its stops', () => {
  const layer = (service, ids) => ({
    service,
    trip: { stops: ids.map((id, km) => [id, 0, 0, km]) },
    points: ids.map((_, km) => ({ x: km, y: 0, km })),
  });
  const active = layer('scheduled', ['A', 'B']);
  const inactive = layer('inactive', ['A', 'B', 'C']);
  const estimated = layer('estimated', ['A', 'B']);
  const layers = [active, inactive, estimated];
  const order = trackDrawOrder(layers);
  assert.deepEqual(order, [1, 2, 0]);
  const dots = visibleStations(order.map(i => layers[i]));
  assert.equal(dots.get('A'), active.trip);
  assert.equal(dots.get('B'), active.trip);
  assert.equal(dots.get('C'), inactive.trip);
  assert.equal(trackDrawOrder(layers, inactive.trip).at(-1), 1);
});
