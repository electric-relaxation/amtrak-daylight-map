import * as SunCalc from 'suncalc';
export type Stop = {
  id: string;
  name: string;
  state: string;
  lon: number;
  lat: number;
  tz: string;
};
export function stationLabel(station: Stop) {
  const name = station.name
    .replace(/ Amtrak (Station|Stop)/g, '')
    .replace(/ Union Station/g, '');
  return `${name}, ${station.state}`;
}
export type StopTime = [string, number, number, number];
export type Trip = {
  id: string;
  route: string;
  service: string;
  number: string;
  headsign: string;
  shape: string;
  direction: string;
  timezone: string;
  feed: string;
  stops: StopTime[];
};
export type Data = {
  meta: {
    feeds: {
      id: string;
      name: string;
      source: string;
      version: string;
      validFrom: string;
      validTo: string;
      serviceFrom: string;
      serviceThrough: string;
      timezone: string;
    }[];
    source: string;
    version: string;
    validFrom: string;
    validTo: string;
    timezone: string;
    generated: string;
    effectiveFrom?: string;
    history?: { start: string; endExclusive: string; file: string }[];
    omittedTrips: {
      trip: string;
      route: string;
      number: string;
      reason: string;
    }[];
    recoveredTrips: number;
  };
  routes: {
    id: string;
    name: string;
    url: string;
    feed: string;
    axis: string;
  }[];
  stops: Record<string, Stop>;
  trips: Trip[];
  shapes: Record<string, number[][]>;
  calendars: Record<string, { start: string; end: string; days: number[] }>;
  exceptions: Record<string, Record<string, number>>;
};
// Normalize once on load so the sidebar, map and station dots use the same times.
export function normalizeVancouverTimes(data: Data): Data {
  const station = data.stops.VAN;
  if (station?.state !== 'WA' || station.tz !== 'America/Vancouver') return data;
  station.tz = 'America/Los_Angeles';
  for (const trip of data.trips) {
    const stops = trip.stops;
    const i = stops.findIndex(([id]) => id === 'VAN');
    if (i < 1 || i + 1 >= stops.length) continue;
    const previous = stops[i - 1], van = stops[i], next = stops[i + 1];
    const incoming = (van[1] - previous[2]) / 60;
    const outgoing = (next[1] - van[2]) / 60;
    // December GTFS put VAN an hour early. If its clock then ran
    // backwards, the feed rolled VAN and all later stops forward 24 hours.
    // Match the paired anomalous legs; a timezone label alone is insufficient.
    const fromPortland = previous[0] === 'PDX' && (
      (next[0] === 'KEL' && outgoing >= 90 && outgoing <= 95) ||
      (next[0] === 'BNG' && outgoing >= 130 && outgoing <= 140)
    );
    const fromKelso = previous[0] === 'KEL' && next[0] === 'PDX' &&
      outgoing >= 80 && outgoing <= 105;
    const rolled = (fromPortland || fromKelso) && incoming >= 1390 && incoming <= 1425;
    const fromBingen = previous[0] === 'BNG' && next[0] === 'PDX' &&
      incoming === 25 && outgoing === 102;
    if (!rolled && !fromBingen) continue;
    if (rolled) {
      for (const stop of stops.slice(i)) {
        stop[1] -= 86400;
        stop[2] -= 86400;
      }
    }
    van[1] += 3600;
    van[2] += 3600;
  }
  return data;
}

export function iso(d: Date) {
  return d.toISOString().slice(0, 10);
}
// Only shift the service calendar. Solar calculations and stop dates always
// use the selected day. Whole weeks preserve weekdays across leap years and DST.
export function timetableDate(date: string, today: string) {
  if (date >= today) return date;
  const period = 52 * 7 * 86400000;
  const start = Date.parse(date);
  const periods = Math.ceil((Date.parse(today) - start) / period);
  return iso(new Date(start + periods * period));
}

export function coversDate(data: Data, trip: Trip, date: string) {
  const key = date.replaceAll('-', '');
  const feed = data.meta.feeds.find((f) => f.id === trip.feed);
  return !!feed && key >= feed.serviceFrom && key <= feed.serviceThrough;
}

export function active(data: Data, t: Trip, date: string) {
  const key = date.replaceAll('-', '');
  const ex = data.exceptions[t.service]?.[key];
  if (ex) return ex === 1;
  const c = data.calendars[t.service];
  return (
    !!c &&
    key >= c.start &&
    key <= c.end &&
    !!c.days[new Date(date + 'T12:00:00Z').getUTCDay()]
  );
}
const branches: Record<string, { terminals: string[]; junction: string; label: string }> = {
  'Empire Builder': { terminals: ['SEA', 'PDX'], junction: 'SPK', label: 'Seattle or Portland' },
  'Lake Shore Limited': { terminals: ['NYP', 'BOS'], junction: 'ALB', label: 'New York or Boston' },
};

export function routeBranches(name?: string) {
  return name ? branches[name] : undefined;
}

function servesTerminal(trip: Trip, terminal: string) {
  return trip.stops[0][0] === terminal || trip.stops.at(-1)![0] === terminal;
}

export function available(
  data: Data,
  route: string,
  date: string,
  ew: string,
  ns: string,
) {
  const candidates = data.trips.filter(
    (t) => t.route === route && (t.direction === ew || t.direction === ns),
  );
  const branches = routeBranches(data.routes.find((r) => r.id === route)?.name);
  // Keep each full branch available for previews. Include scheduled short turns too.
  const groups = branches
    ? [
        ...branches.terminals.map((terminal) => candidates.filter((t) => servesTerminal(t, terminal))),
        candidates.filter((t) => active(data, t, date) && !branches.terminals.some((terminal) => servesTerminal(t, terminal))),
      ]
    : [candidates];
  return groups.flatMap((group) => {
    const running = group.filter((t) => active(data, t, date));
    const pool = running.length ? running : group;
    const unique = new Map<string, Trip>();
    for (const t of [...pool].sort(
      (a, b) => b.stops.at(-1)![3] - a.stops.at(-1)![3],
    )) {
      const key = tripKey(t);
      if (!unique.has(key)) unique.set(key, t);
    }
    return [...unique.values()];
  });
}
export const tripKey = (t: Trip) =>
  [t.number, t.stops[0][0], t.stops.at(-1)![0]].join('|');
export function visibleTrips(
  data: Data,
  choices: Record<string, Trip[]>,
  picks: Record<string, string>,
) {
  return data.routes.flatMap((route) => {
    const candidates = choices[route.id] || [];
    const chosen = candidates.find((t) => tripKey(t) === picks[route.id]);
    const branches = routeBranches(route.name);
    if (branches) {
      const visible = branches.terminals.flatMap((terminal) => {
        const branch = candidates.filter(
          (t) => servesTerminal(t, terminal),
        );
        const t = branch.find((t) => t.id === chosen?.id) || branch[0];
        return t ? [t] : [];
      });
      if (chosen && !visible.includes(chosen)) visible.push(chosen);
      return visible;
    }
    const t = chosen || candidates[0];
    return t ? [t] : [];
  });
}

export type MapTrip = {
  trip: Trip;
  service: 'scheduled' | 'estimated' | 'inactive';
};

// A short turn may use only part of the same GTFS shape as a through train.
export const tripPathKey = (trip: Trip) =>
  `${trip.shape}|${trip.stops[0][3]}|${trip.stops.at(-1)![3]}`;

// The picker can offer just the day's trains, but the map needs every path.
export function mapTrips(
  data: Data,
  date: string,
  ew: string,
  ns: string,
  preferred: Trip[],
): MapTrip[] {
  const routes = new Map(data.routes.map(r => [r.id, new Map<string, MapTrip>()]));
  const preferredTrips = new Set(preferred);
  for (const trip of data.trips) {
    if (trip.direction !== ew && trip.direction !== ns) continue;
    const paths = routes.get(trip.route)!;
    const key = tripPathKey(trip);
    const previous = paths.get(key);
    const service = !coversDate(data, trip, date)
      ? 'estimated'
      : active(data, trip, date) ? 'scheduled' : 'inactive';
    if (!previous ||
        (previous.service === 'inactive' && service === 'scheduled') ||
        (previous.service === service && preferredTrips.has(trip))) {
      paths.set(key, { trip, service });
    }
  }
  return Array.from(routes.values()).flatMap(paths => [...paths.values()]);
}

// GTFS times are seconds from agency-local noon minus 12 hours (including DST days).
export function serviceEpoch(date: string, tz: string) {
  const noon = Date.parse(date + 'T12:00:00Z');
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: tz,
    timeZoneName: 'longOffset',
  }).formatToParts(new Date(noon));
  const off = parts
    .find((x) => x.type === 'timeZoneName')!
    .value.match(/GMT([+-])(\d{2}):(\d{2})/);
  const offset = off
    ? (off[1] === '-' ? -1 : 1) * (Number(off[2]) * 60 + Number(off[3])) * 60000
    : 0;
  return noon - offset - 43200000;
}
export function timeAt(t: Trip, km: number) {
  const st = t.stops;
  if (km <= st[0][3]) return st[0][2];
  for (let i = 1; i < st.length; i++) {
    const a = st[i - 1],
      b = st[i];
    if (km <= b[3])
      return (
        a[2] +
        (b[1] - a[2]) *
          Math.max(0, Math.min(1, (km - a[3]) / (b[3] - a[3] || 1)))
      );
  }
  return st.at(-1)![1];
}
export function altitude(
  epoch: number,
  seconds: number,
  lon: number,
  lat: number,
) {
  return SunCalc.getPosition(new Date(epoch + seconds * 1000), lat, lon)
    .altitude;
}
export function lightName(a: number) {
  return a >= 0 ? 'Daylight' : a >= -6 ? 'Twilight' : 'Night';
}
const mix = (a: number[], b: number[], f: number) =>
  `rgb(${a.map((v, i) => Math.round(v + (b[i] - v) * f)).join(',')})`;
export function lightColor(a: number, dark: boolean) {
  const night = dark ? [111, 140, 222] : [44, 65, 132],
    pink = dark ? [242, 142, 180] : [186, 66, 113],
    day = dark ? [255, 209, 82] : [175, 112, 0];
  return a < -6
    ? mix(night, night, 0)
    : a < 0
      ? mix(night, pink, (a + 6) / 6)
      : mix(pink, day, Math.min(a / 6, 1));
}
export function clockTime(epoch: number, seconds: number, tz: string) {
  return new Intl.DateTimeFormat('en-US', {
    timeZone: tz,
    hour: 'numeric',
    minute: '2-digit',
    timeZoneName: 'short',
  }).format(new Date(epoch + seconds * 1000));
}

// Picker ordering follows the displayed origin-local clock, not the feed day.
export function localDepartureSeconds(data: Data, trip: Trip, date: string) {
  const departure = trip.stops[0];
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: data.stops[departure[0]].tz,
    hourCycle: 'h23',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  }).formatToParts(
    new Date(serviceEpoch(date, trip.timezone) + departure[2] * 1000),
  );
  const value = (type: string) =>
    Number(parts.find((part) => part.type === type)!.value);
  return value('hour') * 3600 + value('minute') * 60 + value('second');
}
