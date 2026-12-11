import test from 'node:test';
import assert from 'node:assert/strict';
import { visibleStations } from '../lib/visible-stations.ts';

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
