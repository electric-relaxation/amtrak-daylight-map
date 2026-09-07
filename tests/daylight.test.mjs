import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  active,
  available,
  serviceEpoch,
  timeAt,
  altitude,
  lightColor,
  clockTime,
} from '../lib/daylight.ts';
const data = JSON.parse(
  fs.readFileSync(new URL('../public/data/amtrak.json', import.meta.url)),
);
test('GTFS service epoch honors agency timezone and DST noon-minus-12h rule', () => {
  assert.equal(
    new Date(serviceEpoch('2026-06-21', 'America/New_York')).toISOString(),
    '2026-06-21T04:00:00.000Z',
  );
  assert.equal(
    new Date(serviceEpoch('2026-12-21', 'America/New_York')).toISOString(),
    '2026-12-21T05:00:00.000Z',
  );
  assert.equal(
    new Date(serviceEpoch('2026-03-08', 'America/New_York')).toISOString(),
    '2026-03-08T04:00:00.000Z',
  );
  assert.equal(
    new Date(serviceEpoch('2026-11-01', 'America/New_York')).toISOString(),
    '2026-11-01T05:00:00.000Z',
  );
});
test('solar altitude uses degrees, summer noon is high, midnight is below horizon', () => {
  const noon = altitude(Date.parse('2026-06-21T18:00:00Z'), 0, -90, 40);
  assert.ok(noon > 70 && noon < 75, `noon altitude ${noon}`);
  assert.ok(altitude(Date.parse('2026-06-21T06:00:00Z'), 0, -90, 40) < -20);
  assert.notEqual(lightColor(-6, true), lightColor(0, true));
});
test('interpolation excludes dwell and preserves overnight times', () => {
  const t = {
    stops: [
      ['A', 82800, 82800, 0],
      ['B', 86400, 90000, 100],
      ['C', 93600, 93600, 200],
    ],
  };
  assert.equal(timeAt(t, 50), 84600);
  assert.equal(timeAt(t, 100), 86400);
  assert.equal(timeAt(t, 150), 91800);
  assert.match(
    clockTime(
      serviceEpoch('2026-09-07', 'America/New_York'),
      93600,
      'America/New_York',
    ),
    /2:00/,
  );
});
test('service calendar exceptions override regular weekdays', () => {
  const d = {
    calendars: {
      x: { start: '20260101', end: '20261231', days: [1, 1, 1, 1, 1, 1, 1] },
    },
    exceptions: { x: { 20260907: 2, 20270101: 1 } },
  };
  assert.equal(active(d, { service: 'x' }, '2026-09-07'), false);
  assert.equal(active(d, { service: 'x' }, '2027-01-01'), true);
});
test('all named routes have official-derived geometry, monotonic times/distances, and valid references', () => {
  assert.ok(data.routes.length >= 40);
  for (const r of data.routes)
    assert.ok(
      data.trips.some((t) => t.route === r.id),
      r.name,
    );
  for (const t of data.trips) {
    assert.ok(data.shapes[t.shape]);
    assert.ok(data.calendars[t.service]);
    t.stops.forEach((s) => assert.ok(data.stops[s[0]]));
    for (let i = 1; i < t.stops.length; i++) {
      assert.ok(t.stops[i][1] >= t.stops[i - 1][2], t.id);
      assert.ok(t.stops[i][3] >= t.stops[i - 1][3], t.id);
    }
    const p = data.shapes[t.shape];
    assert.ok(t.stops.at(-1)[3] <= p.at(-1)[2] + 0.01);
  }
});
test('direction controls and representative seasonal fallback work across the year', () => {
  for (const date of ['2026-09-07', '2026-12-21', '2027-03-20', '2027-06-21'])
    for (const [ew, ns] of [
      ['east', 'north'],
      ['west', 'south'],
    ])
      for (const r of data.routes) {
        const trips = available(data, r.id, date, ew, ns);
        for (const t of trips)
          assert.ok(t.direction === ew || t.direction === ns);
        const running = data.trips.filter(
          (t) =>
            t.route === r.id &&
            (t.direction === ew || t.direction === ns) &&
            active(data, t, date),
        );
        if (running.length)
          assert.ok(trips.every((t) => active(data, t, date)));
      }
});
