import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  localDepartureSeconds,
  active,
  available,
  coversDate,
  mapTrips,
  timetableDate,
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

test('every imported route has both directions and every source train is accounted for', () => {
  assert.equal(data.meta.omittedTrips.length, 0);
  assert.equal(
    data.trips.length,
    data.meta.feeds.reduce((sum, f) => sum + f.inputTrips, 0),
  );
  for (const route of data.routes) {
    const directions =
      route.axis === 'ew' ? ['east', 'west'] : ['north', 'south'];
    for (const d of directions)
      assert.ok(
        data.trips.some((t) => t.route === route.id && t.direction === d),
        `${route.name} ${d}`,
      );
    assert.ok(!route.name.startsWith('Amtrak '));
  }
  for (const [name, direction] of [
    ['Texas Eagle', 'west'],
    ['Wolverine', 'west'],
    ['Floridian', 'east'],
    ['Vermonter', 'south'],
    ['Valley Flyer', 'south'],
  ]) {
    const route = data.routes.find((r) => r.name === name);
    assert.ok(
      available(
        data,
        route.id,
        '2026-09-07',
        direction === 'west' ? 'west' : 'east',
        direction === 'south' ? 'south' : 'north',
      ).some((t) => t.direction === direction),
      name,
    );
  }
});

test('Gold Runner uses its own agency timezone and includes both terminal patterns', () => {
  const route = data.routes.find((r) => r.name === 'Gold Runner');
  assert.ok(route);
  const trips = data.trips.filter((t) => t.route === route.id);
  assert.equal(trips.length, 14);
  assert.ok(trips.some((t) => t.stops.at(-1)[0] === 'gr:SAC'));
  assert.ok(trips.some((t) => t.stops.at(-1)[0] === 'gr:OKJ'));
  for (const t of trips) assert.equal(t.timezone, 'America/Los_Angeles');
  const train = trips.find((t) => t.number === '701');
  assert.match(
    clockTime(
      serviceEpoch('2026-09-07', train.timezone),
      train.stops[0][2],
      'America/Los_Angeles',
    ),
    /6:58 AM/,
  );
});

test('both Empire Builder branches stay on the map in either direction and when inspecting either train', async () => {
  const { visibleTrips, tripKey } = await import('../lib/daylight.ts');
  const r = data.routes.find((r) => r.name === 'Empire Builder');
  for (const date of ['2026-09-07', '2026-12-21', '2027-06-21'])
    for (const ew of ['east', 'west']) {
      const options = available(data, r.id, date, ew, 'south');
      for (const selected of options) {
        const visible = visibleTrips(
          data,
          { [r.id]: options },
          { [r.id]: tripKey(selected) },
        );
        assert.equal(visible.length, 2);
        assert.ok(visible.some((t) => t.id === selected.id));
        for (const terminal of ['SEA', 'PDX'])
          assert.ok(
            visible.some(
              (t) =>
                t.stops[0][0] === terminal || t.stops.at(-1)[0] === terminal,
            ),
          );
        assert.ok(visible.every((t) => t.direction === ew));
      }
    }
});

test('picker sorts Pacific evening trains after morning trains despite Eastern feed rollover', () => {
  const evening = data.trips.find((t) => t.number === '551');
  const morning = data.trips.find((t) => t.number === '521');
  for (const date of ['2026-11-05', '2026-09-09']) {
    assert.equal(localDepartureSeconds(data, evening, date), 21 * 3600 + 3 * 60);
    assert.equal(localDepartureSeconds(data, morning, date), 4 * 3600 + 20 * 60);
    const ordered = [evening, morning].sort((a, b) =>
      localDepartureSeconds(data, a, date) - localDepartureSeconds(data, b, date));
    assert.equal(ordered[0].number, '521');
  }
});

test('Lake Shore Limited shows both terminals before and after picking a branch', async () => {
  const { visibleTrips, tripKey } = await import('../lib/daylight.ts');
  const { id } = data.routes.find((route) => route.name === 'Lake Shore Limited');
  for (const date of ['2026-09-07', '2027-06-21']) {
    for (const direction of ['east', 'west']) {
      const options = available(data, id, date, direction, 'south');
      for (const pick of [undefined, ...options]) {
        const trips = visibleTrips(data, { [id]: options }, pick ? { [id]: tripKey(pick) } : {});
        const endpoints = trips.map((trip) => direction === 'east' ? trip.stops.at(-1)[0] : trip.stops[0][0]);
        assert.ok(endpoints.includes('BOS') && endpoints.includes('NYP'));
        if (pick) assert.ok(trips.includes(pick));
      }
    }
  }
});

test('only past dates advance by whole 52-week periods, including leap days and DST', () => {
  const today = '2026-12-26';
  assert.equal(timetableDate(today, today), today);
  assert.equal(timetableDate('2027-03-01', today), '2027-03-01');
  assert.equal(timetableDate('2028-02-29', today), '2028-02-29');
  assert.equal(timetableDate('2026-12-25', today), '2027-12-24');
  assert.equal(timetableDate('2025-12-27', today), today);
  assert.equal(timetableDate('2026-03-08', today), '2027-03-07');
  assert.equal(timetableDate('2026-11-01', today), '2027-10-31');
  assert.equal(timetableDate('2024-02-29', today), '2027-02-25');
});

test('past previews select the matching weekday service and honor service exceptions', () => {
  const sample = {
    routes: [{ id: 'r', name: 'Regional' }],
    trips: ['wed', 'thu', 'special'].map(service => ({
      number: service, service, route: 'r', direction: 'west', stops: [['A', 0, 0, 0], ['B', 0, 0, 20]],
    })),
    calendars: {
      wed: { start: '20270101', end: '20271231', days: [0, 0, 0, 1, 0, 0, 0] },
      thu: { start: '20270101', end: '20271231', days: [0, 0, 0, 0, 1, 0, 0] },
    },
    exceptions: { wed: { 20271020: 2 }, special: { 20271020: 1 } },
  };
  const options = date => available(sample, 'r', timetableDate(date, '2026-12-26'), 'west', 'south')
    .map(t => t.number);
  assert.deepEqual(options('2026-10-14'), ['wed']);
  assert.deepEqual(options('2026-10-15'), ['thu']);
  assert.deepEqual(options('2026-10-21'), ['special']);
  assert.deepEqual(options('2027-10-14'), ['thu']);
  assert.equal(options('2026-10-16').length, 3); // No Friday trains, use representative trips.
});

test('coverage is inclusive and independent for feeds with different publication windows', () => {
  const sample = { meta: { feeds: [
    { id: 'amtrak', serviceFrom: '20261220', serviceThrough: '20271221' },
    { id: 'gr:', serviceFrom: '20241118', serviceThrough: '20261231' },
  ] }};
  const trip = { feed: 'amtrak' };
  const shifted = timetableDate('2026-10-14', '2026-12-26');
  assert.equal(shifted, '2027-10-13');
  assert.equal(coversDate(sample, trip, shifted), true);
  assert.equal(coversDate(sample, { feed: 'gr:' }, shifted), false);
  assert.equal(coversDate(sample, trip, '2026-12-19'), false);
  assert.equal(coversDate(sample, trip, '2026-12-20'), true);
  assert.equal(coversDate(sample, trip, '2027-12-21'), true);
  assert.equal(coversDate(sample, trip, '2027-12-22'), false);
});

test('map keeps every path through short turns, exceptions and days off', () => {
  const train = (service, end, km, shape = 'main') => ({
    service, number: service, shape, feed: 'rail', route: 'r', direction: 'west',
    stops: [['A', 0, 0, 0], [end, 0, 0, km]],
  });
  const full = train('full', 'C', 300);
  const short = train('short', 'B', 150);
  const second = train('second', 'B', 150);
  const branch = train('branch', 'D', 210, 'branch');
  const sample = {
    meta: { feeds: [{ id: 'rail', serviceFrom: '20270101', serviceThrough: '20270131' }] },
    routes: [{ id: 'r' }],
    trips: [full, short, second, branch, { ...full, direction: 'east', shape: 'reverse' }],
    calendars: {},
    exceptions: {
      full: { 20270101: 1 },
      short: { 20270102: 1, 20270103: 1 },
      second: { 20270102: 1 },
      branch: { 20270101: 1, 20270102: 1 },
    },
  };
  const paths = date => mapTrips(sample, date, 'west', 'south', [second]);
  assert.deepEqual(paths('2027-01-01').map(p => p.service), ['scheduled', 'inactive', 'scheduled']);
  assert.deepEqual(paths('2027-01-02'), [
    { trip: full, service: 'inactive' },
    { trip: second, service: 'scheduled' },
    { trip: branch, service: 'scheduled' },
  ]);
  assert.equal(paths('2027-01-03')[1].trip, short);
  assert.deepEqual(paths('2027-01-04').map(p => p.service), ['inactive', 'inactive', 'inactive']);
  assert.deepEqual(paths('2027-02-01').map(p => p.service), ['estimated', 'estimated', 'estimated']);
});

test('every published path stays visible as the date changes in both directions', () => {
  const key = t => [t.route, t.shape, t.stops[0][3], t.stops.at(-1)[3]].join('|');
  for (const [ew, ns] of [['west', 'south'], ['east', 'north']]) {
    const trains = data.trips.filter(t => t.direction === ew || t.direction === ns);
    const expected = [...new Set(trains.map(key))].sort();
    for (const date of [data.meta.effectiveFrom, '2027-01-04', '2027-01-07', '2027-07-04', '2100-01-01']) {
      const layers = mapTrips(data, date, ew, ns, []);
      assert.deepEqual(layers.map(l => key(l.trip)).sort(), expected);
      const running = new Set(trains.filter(t => active(data, t, date)).map(key));
      for (const { trip, service } of layers) {
        if (!coversDate(data, trip, date)) assert.equal(service, 'estimated');
        else {
          assert.equal(service === 'scheduled', running.has(key(trip)));
          assert.equal(service === 'scheduled', active(data, trip, date));
        }
      }
    }
  }
});

test('Vancouver WA feed rollover preserves real overnight days in either direction', async () => {
  const { normalizeVancouverTimes } = await import('../lib/daylight.ts');
  const trip = (ids, minutes) => ({ stops: ids.map((id, i) => [id, minutes[i] * 60, minutes[i] * 60, i]) });
  const examples = [
    trip(['KEL', 'VAN', 'PDX'], [932, 2352, 2452]),
    trip(['PDX', 'VAN', 'KEL'], [2476, 3873, 3965]),
    trip(['KEL', 'VAN', 'PDX'], [932, 972, 1012]),
    trip(['BNG', 'VAN', 'PDX'], [3610, 3635, 3737]),
  ];
  const sample = { stops: { VAN: { state: 'WA', tz: 'America/Vancouver' }, VAC: { tz: 'America/Vancouver' } }, trips: examples };
  normalizeVancouverTimes(sample);
  assert.equal(sample.stops.VAN.tz, 'America/Los_Angeles');
  assert.equal(sample.stops.VAC.tz, 'America/Vancouver');
  assert.deepEqual(examples.map(t => t.stops.map(s => s[1] / 60)), [
    [932, 972, 1012], [2476, 2493, 2525], [932, 972, 1012], [3610, 3695, 3737],
  ]);
});
