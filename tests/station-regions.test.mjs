import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { stationRegion } from '../scripts/station-regions.mjs';
import { stationLabel } from '../lib/daylight.ts';
const { stops } = JSON.parse(fs.readFileSync(new URL('../public/data/amtrak.json', import.meta.url)));

test('distinguishes similarly named stations and covers Canadian provinces and DC', () => {
  for (const [id, state] of Object.entries({ PDX: 'OR', POR: 'ME', VAN: 'WA', VAC: 'BC', MTR: 'QC', SLQ: 'QC', TWO: 'ON', NFS: 'ON', QAN: 'VA', WAS: 'DC' })) {
    assert.equal(stationRegion(stops[id]), state, id);
    assert.equal(stops[id].state, state, id);
  }
  assert.equal(stationLabel(stops.PDX), 'Portland, OR');
  assert.equal(stationLabel(stops.VAC), 'Vancouver, BC');
});

test('every imported rail station has a resolved region, including Gold Runner', () => {
  for (const station of Object.values(stops)) {
    assert.equal(station.state, stationRegion(station), station.id);
    if (station.id.startsWith('gr:')) assert.equal(station.state, 'CA');
  }
  assert.throws(() => stationRegion({ id: 'unknown', name: 'Unknown', lon: 0, lat: 0 }), /Review state/);
});
