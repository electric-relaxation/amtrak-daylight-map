"""Compile official rail GTFS feeds, matching track orientation and auditing every trip."""
import argparse
import csv
import datetime
import hashlib
import io
import json
import math
import pathlib
import subprocess
import urllib.request
import zipfile
from collections import defaultdict

ROOT = pathlib.Path(__file__).resolve().parents[1]
URL = 'https://content.amtrak.com/content/gtfs/GTFS.zip'
GOLD_URL = 'https://d34tiw64n5z4oh.cloudfront.net/wp-content/uploads/GRGTFS.zip'
DAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday']


def distance(a, b):
    return math.hypot((a[0]-b[0])*math.cos(math.radians((a[1]+b[1])/2)), a[1]-b[1])*111.195


def simplify(p, eps=.0007):
    if len(p) < 3:
        return p
    a, b = p[0], p[-1]
    dx, dy = b[0]-a[0], b[1]-a[1]
    den = dx*dx+dy*dy
    best, idx = 0, 0
    for i, c in enumerate(p[1:-1], 1):
        t = max(0, min(1, ((c[0]-a[0])*dx+(c[1]-a[1])*dy)/den)) if den else 0
        d = (c[0]-a[0]-t*dx)**2+(c[1]-a[1]-t*dy)**2
        if d > best:
            best, idx = d, i
    if best > eps*eps:
        return simplify(p[:idx+1], eps)[:-1]+simplify(p[idx:], eps)
    return [a, b]


def reverse_shape(shape):
    end = shape[-1][2]
    return [[p[0], p[1], round(end-p[2], 3)] for p in reversed(shape)]


def match_stops(shape, stations, tolerance=5):
    """Globally minimize station snap error subject to forward travel.

    Greedy nearest-point matching fails when a train revisits a location (Tampa
    excursion on the Floridian). Keep alternative positions until later stops
    disambiguate the visit. Shape orientation is handled by the caller.
    """
    previous = []
    for station in stations:
        point = [station['lon'], station['lat']]
        candidates = {}
        for a, b in zip(shape, shape[1:]):
            dx, dy = b[0]-a[0], b[1]-a[1]
            den = dx*dx+dy*dy
            f = max(0, min(1, ((point[0]-a[0])*dx+(point[1]-a[1])*dy)/den)) if den else 0
            error = distance(point, [a[0]+f*dx, a[1]+f*dy])
            if error <= tolerance:
                km = round(a[2]+f*(b[2]-a[2]), 3)
                candidates[km] = min(error, candidates.get(km, float('inf')))
        current, cursor, best = [], 0, None
        for km, error in sorted(candidates.items()):
            if not previous:
                current.append((km, error*error, [km], error))
                continue
            while cursor < len(previous) and previous[cursor][0] <= km:
                option = previous[cursor]
                if best is None or option[1] < best[1]:
                    best = option
                cursor += 1
            if best is not None:
                current.append((km, best[1]+error*error, best[2]+[km], max(best[3], error)))
        if not current:
            return None
        previous = current
    answer = min(previous, key=lambda x: x[1])
    return answer[2], answer[1], answer[3]


def clip(shape, start, end):
    def point(d):
        for a, b in zip(shape, shape[1:]):
            if a[2] <= d <= b[2]:
                f = (d-a[2])/(b[2]-a[2] or 1)
                return [a[0]+(b[0]-a[0])*f, a[1]+(b[1]-a[1])*f, d]
        raise ValueError('Distance outside shape')
    return [point(start)]+[p for p in shape if start < p[2] < end]+[point(end)]


def seconds(value):
    h, m, s = map(int, value.split(':'))
    return h*3600+m*60+s


def compile_feed(raw, source, prefix='', agency_id='51'):
    archive = zipfile.ZipFile(io.BytesIO(raw))
    def read(name):
        return list(csv.DictReader(io.TextIOWrapper(archive.open(name), encoding='utf-8-sig'))) if name in archive.namelist() else []
    agencies = {a['agency_id']: a for a in read('agency.txt')}
    timezone = agencies[agency_id]['agency_timezone']
    routes = {r['route_id']: r for r in read('routes.txt') if r['agency_id'] == agency_id and r['route_type'] == '2'}
    trips = [t for t in read('trips.txt') if t['route_id'] in routes]
    stops = {s['stop_id']: {'id': prefix+s['stop_id'], 'name': s['stop_name'], 'lon': float(s['stop_lon']), 'lat': float(s['stop_lat']), 'tz': s.get('stop_timezone') or timezone} for s in read('stops.txt')}
    shape_ids = {t['shape_id'] for t in trips}
    raw_shapes = defaultdict(list)
    for s in read('shapes.txt'):
        if s['shape_id'] in shape_ids:
            raw_shapes[s['shape_id']].append((int(s['shape_pt_sequence']), float(s['shape_pt_lon']), float(s['shape_pt_lat'])))
    shapes = {}
    for key, rows in raw_shapes.items():
        points = simplify([[x, y] for _, x, y in sorted(rows)])
        km, out = 0, []
        for i, p in enumerate(points):
            if i:
                km += distance(points[i-1], p)
            out.append([round(p[0], 5), round(p[1], 5), round(km, 3)])
        shapes[key] = out
    times = defaultdict(list)
    trip_ids = {t['trip_id'] for t in trips}
    for st in read('stop_times.txt'):
        if st['trip_id'] in trip_ids:
            times[st['trip_id']].append(st)
    for rows in times.values():
        rows.sort(key=lambda s: int(s['stop_sequence']))
    # One axis per route, including short-running variants. Floridian is east/
    # west along its Chicago–Washington section; Texas Eagle follows its LA end.
    axes = {}
    for rid in routes:
        patterns = [times[t['trip_id']] for t in trips if t['route_id'] == rid and len(times[t['trip_id']]) >= 2]
        longest = max(patterns, key=lambda ss: distance([stops[ss[0]['stop_id']]['lon'], stops[ss[0]['stop_id']]['lat']], [stops[ss[-1]['stop_id']]['lon'], stops[ss[-1]['stop_id']]['lat']]))
        a, b = stops[longest[0]['stop_id']], stops[longest[-1]['stop_id']]
        dx = (b['lon']-a['lon'])*math.cos(math.radians(a['lat']))
        axes[rid] = 'ew' if abs(dx) > abs(b['lat']-a['lat']) else 'ns'
        if routes[rid]['route_long_name'] in ['Floridian', 'Texas Eagle']:
            axes[rid] = 'ew'
    def make_trip(t, shape_id, distances, method):
        rows = times[t['trip_id']]
        a, b = stops[rows[0]['stop_id']], stops[rows[-1]['stop_id']]
        direction = ('east' if b['lon'] > a['lon'] else 'west') if axes[t['route_id']] == 'ew' else ('north' if b['lat'] > a['lat'] else 'south')
        return {'id': prefix+t['trip_id'], 'route': prefix+t['route_id'], 'service': prefix+t['service_id'], 'number': t['trip_short_name'], 'headsign': t['trip_headsign'], 'shape': prefix+shape_id, 'direction': direction, 'timezone': timezone, 'feed': prefix or 'amtrak', 'geometryMethod': method, 'stops': [[prefix+s['stop_id'], seconds(s['arrival_time']), seconds(s['departure_time']), d] for s, d in zip(rows, distances)]}
    result, pending, cache = [], [], {}
    reversed_count, max_snap = 0, 0
    for t in trips:
        rows, shape_id = times[t['trip_id']], t['shape_id']
        if len(rows) < 2 or shape_id not in shapes:
            pending.append(t)
            continue
        key = (shape_id, tuple(s['stop_id'] for s in rows))
        if key not in cache:
            stations = [stops[s['stop_id']] for s in rows]
            forward = match_stops(shapes[shape_id], stations)
            reverse = match_stops(reverse_shape(shapes[shape_id]), stations)
            if reverse and (not forward or reverse[1] < forward[1]):
                cache[key] = (reverse, True)
            else:
                cache[key] = (forward, False)
        match, flipped = cache[key]
        if match is None:
            pending.append(t)
            continue
        if flipped:
            reverse_id = shape_id+'~reversed'
            if reverse_id not in shapes:
                shapes[reverse_id] = reverse_shape(shapes[shape_id])
            shape_id = reverse_id
            reversed_count += 1
        max_snap = max(max_snap, match[2])
        result.append(make_trip(t, shape_id, match[0], 'reversed' if flipped else 'published'))
    # Reuse validated rail segments in either direction for genuinely absent or
    # truncated paths. No station-to-station straight-line geometry is generated.
    pairs = {}
    for t in result:
        for i, a in enumerate(t['stops']):
            for b in t['stops'][i+1:]:
                length = b[3]-a[3]
                if length <= 0:
                    continue
                for key, backward in [((a[0], b[0]), False), ((b[0], a[0]), True)]:
                    if key not in pairs or length < pairs[key][3]:
                        pairs[key] = (t['shape'][len(prefix):], a[3], b[3], length, backward)
    omitted, recovered = [], 0
    for t in pending:
        rows = times[t['trip_id']]
        segments = [pairs.get((prefix+a['stop_id'], prefix+b['stop_id'])) for a, b in zip(rows, rows[1:])]
        if len(rows) < 2 or not all(segments):
            omitted.append({'trip': prefix+t['trip_id'], 'route': prefix+t['route_id'], 'number': t['trip_short_name'], 'reason': 'No complete matching published rail geometry'})
            continue
        joined, distances, km = [], [0.0], 0
        for sh, start, end, length, backward in segments:
            points = [[p[0], p[1], p[2]-start] for p in clip(shapes[sh], start, end)]
            if backward:
                points = reverse_shape(points)
            joined.extend([[round(p[0], 5), round(p[1], 5), round(km+p[2], 3)] for p in (points if not joined else points[1:])])
            km += length
            distances.append(round(km, 3))
        sh = 'recovered-'+hashlib.sha256(json.dumps(joined).encode()).hexdigest()[:16]
        shapes[sh] = joined
        result.append(make_trip(t, sh, distances, 'reused-segments'))
        recovered += 1
    calendars = {prefix+r['service_id']: {'start': r['start_date'], 'end': r['end_date'], 'days': [int(r[d]) for d in DAYS]} for r in read('calendar.txt')}
    exceptions = defaultdict(dict)
    for r in read('calendar_dates.txt'):
        exceptions[prefix+r['service_id']][r['date']] = int(r['exception_type'])
    used = {s[0] for t in result for s in t['stops']}
    used_shapes = {t['shape'] for t in result}
    feed = read('feed_info.txt')[0]
    meta = {'id': prefix or 'amtrak', 'name': agencies[agency_id]['agency_name'], 'source': source, 'version': feed['feed_version'], 'validFrom': feed['feed_start_date'], 'validTo': feed['feed_end_date'], 'sha256': hashlib.sha256(raw).hexdigest(), 'timezone': timezone, 'maxStationSnapKm': round(max_snap, 3), 'omittedTrips': omitted, 'recoveredTrips': recovered, 'reversedTrips': reversed_count, 'inputTrips': len(trips)}
    route_list = [{'id': prefix+k, 'name': 'Gold Runner' if prefix else v['route_long_name'].removeprefix('Amtrak '), 'url': v['route_url'], 'feed': prefix or 'amtrak', 'axis': axes[k]} for k, v in routes.items()]
    return {'meta': meta, 'routes': route_list, 'stops': {s['id']: s for s in stops.values() if s['id'] in used}, 'trips': result, 'shapes': {prefix+k: v for k, v in shapes.items() if prefix+k in used_shapes}, 'calendars': calendars, 'exceptions': dict(exceptions)}


def add_service_ranges(data):
    # Only calendars referenced by rail trips count (the feeds include buses).
    for feed in data['meta']['feeds']:
        services = {t['service'] for t in data['trips'] if t['feed'] == feed['id']}
        dates = []
        for service in services:
            calendar = data['calendars'].get(service)
            if calendar and any(calendar['days']):
                dates.extend([calendar['start'], calendar['end']])
            dates.extend(day for day, kind in data['exceptions'].get(service, {}).items() if kind == 1)
        if not dates:
            raise ValueError(f"No rail service calendar for {feed['name']}")
        feed['serviceFrom'], feed['serviceThrough'] = min(dates), max(dates)


def save_snapshot(out, data):
    meta = data['meta']
    today = datetime.date.fromisoformat(meta['generated'][:10])
    cutoff = min(today.replace(month=1, day=1), today - datetime.timedelta(days=90)).isoformat()
    add_service_ranges(data)
    previous = json.loads(out.read_text()) if out.exists() else None
    history = []
    # The main Amtrak edition sets the weekly handoff. A late refresh can use
    # its published week, but cannot overwrite earlier weeks retroactively.
    effective = min(today, datetime.datetime.strptime(meta['feeds'][0]['validFrom'], '%Y%m%d').date()).isoformat()
    if previous:
        old = previous['meta']
        previous_start = old.get('effectiveFrom', old['generated'][:10])
        history = old.pop('history', [])
        if [f['sha256'] for f in old['feeds']] == [f['sha256'] for f in meta['feeds']]:
            effective = previous_start
        else:
            if meta['feeds'][0]['validFrom'] < old['feeds'][0]['validFrom']:
                raise ValueError('Amtrak returned an older edition; keeping the existing schedule')
            if meta['feeds'][0]['sha256'] == old['feeds'][0]['sha256']:
                effective = today.isoformat()
            effective = max(effective, previous_start)
            start = max(cutoff, previous_start)
            if start < effective:
                add_service_ranges(previous)
                payload = json.dumps(previous, separators=(',', ':')).encode()
                name = 'history-' + hashlib.sha256(payload).hexdigest()[:20] + '.json'
                (out.parent / name).write_bytes(payload)
                history.append({'start': start, 'endExclusive': effective, 'file': name})
    meta['effectiveFrom'] = effective
    meta['history'] = [dict(entry, start=max(entry['start'], cutoff)) for entry in history if entry['endExclusive'] > cutoff]
    temp = out.with_suffix('.tmp')
    temp.write_text(json.dumps(data, separators=(',', ':')))
    temp.replace(out)
    keep = {entry['file'] for entry in meta['history']}
    for archive in out.parent.glob('history-*.json'):
        if archive.name not in keep:
            archive.unlink()


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--zip')
    parser.add_argument('--gold-zip')
    args = parser.parse_args()
    def download(file, url):
        return pathlib.Path(file).read_bytes() if file else urllib.request.urlopen(url, timeout=90).read()
    amtrak = compile_feed(download(args.zip, URL), URL)
    gold = compile_feed(download(args.gold_zip, GOLD_URL), GOLD_URL, 'gr:', 'SJJPA')
    data = amtrak
    feed_meta = [dict(amtrak['meta']), gold['meta']]
    for key in ['routes', 'trips']:
        data[key].extend(gold[key])
    for key in ['stops', 'shapes', 'calendars', 'exceptions']:
        data[key].update(gold[key])
    data['routes'].sort(key=lambda r: r['name'])
    data['meta'].update({'feeds': feed_meta, 'generated': datetime.datetime.now(datetime.timezone.utc).isoformat(), 'omittedTrips': [t for f in feed_meta for t in f['omittedTrips']], 'recoveredTrips': sum(f['recoveredTrips'] for f in feed_meta), 'reversedTrips': sum(f['reversedTrips'] for f in feed_meta)})
    coverage = []
    for r in data['routes']:
        ts = [t for t in data['trips'] if t['route'] == r['id']]
        directions = ['east', 'west'] if r['axis'] == 'ew' else ['north', 'south']
        counts = {d: sum(t['direction'] == d for t in ts) for d in directions}
        if not all(counts.values()):
            raise ValueError(f'Missing route direction: {r["name"]} {counts}; previous snapshot retained')
        coverage.append({'route': r['name'], 'directions': counts, 'omittedTrips': sum(t['route'] == r['id'] for t in data['meta']['omittedTrips'])})
    for t in data['trips']:
        for a, b in zip(t['stops'], t['stops'][1:]):
            if b[1] < a[2] or b[3] < a[3]:
                raise ValueError('Nonmonotonic trip '+t['id'])
    if len(data['trips']) < 1000 or len(data['stops']) < 400:
        raise ValueError('Feed coverage unexpectedly small; previous snapshot retained')
    # Resolve regions before replacing the snapshot; an unknown station fails safely.
    regions = subprocess.run(['node', str(ROOT/'scripts/station-regions.mjs')],
                             input=json.dumps(data['stops']), text=True, capture_output=True, check=True)
    data['stops'] = json.loads(regions.stdout)
    data['meta']['coverage'] = coverage
    out = ROOT/'public/data/amtrak.json'
    save_snapshot(out, data)
    print(f'{len(data["routes"])} routes, {len(data["trips"])} trips, {len(data["stops"])} stations; {data["meta"]["reversedTrips"]} reversed, {data["meta"]["recoveredTrips"]} reconstructed, {len(data["meta"]["omittedTrips"])} omitted')
    print(json.dumps(coverage, indent=2))


if __name__ == '__main__':
    main()
