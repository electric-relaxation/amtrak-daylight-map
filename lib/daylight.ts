import * as SunCalc from 'suncalc';
export type Stop = {
  id: string;
  name: string;
  lon: number;
  lat: number;
  tz: string;
};
export type StopTime = [string, number, number, number];
export type Trip = {
  id: string;
  route: string;
  service: string;
  number: string;
  headsign: string;
  shape: string;
  direction: string;
  stops: StopTime[];
};
export type Data = {
  meta: {
    source: string;
    version: string;
    validFrom: string;
    validTo: string;
    timezone: string;
    generated: string;
    omittedTrips: {
      trip: string;
      route: string;
      number: string;
      reason: string;
    }[];
    recoveredTrips: number;
  };
  routes: { id: string; name: string; url: string }[];
  stops: Record<string, Stop>;
  trips: Trip[];
  shapes: Record<string, number[][]>;
  calendars: Record<string, { start: string; end: string; days: number[] }>;
  exceptions: Record<string, Record<string, number>>;
};
export function iso(d: Date) {
  return d.toISOString().slice(0, 10);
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
  const running = candidates.filter((t) => active(data, t, date));
  const pool = running.length ? running : candidates;
  const unique = new Map<string, Trip>();
  // Longest patterns first preserve long-distance routes and branch choices.
  for (const t of [...pool].sort(
    (a, b) => b.stops.at(-1)![3] - a.stops.at(-1)![3],
  )) {
    const key = t.number + '-' + t.stops[0][0] + '-' + t.stops.at(-1)![0];
    if (!unique.has(key)) unique.set(key, t);
  }
  return [...unique.values()];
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
