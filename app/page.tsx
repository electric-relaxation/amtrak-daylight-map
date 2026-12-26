'use client';
import { Fragment, useEffect, useMemo, useRef, useState } from 'react';
import { format } from 'date-fns';
import { trackDrawOrder, visibleStations } from '@/lib/visible-stations';
import { geoAlbers } from 'd3-geo';
import { MAX_MAP_ZOOM, MapGestures, zoomAt, type MapView } from '@/lib/map-gestures';
import {
  Sun,
  Moon,
  ArrowUpRight,
  Plus,
  Minus,
  Maximize,
  X,
  ChevronRight,
  Info,
} from 'lucide-react';
import { registerMapTools } from '@/lib/webmcp';
import { Calendar } from '@/components/ui/calendar';
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@/components/ui/popover';
import { Slider } from '@/components/ui/slider';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import {
  stationLabel,
  normalizeVancouverTimes,
  localDepartureSeconds,
  type Data,
  type Stop,
  type Trip,
  available,
  visibleTrips,
  historyStart,
  archiveForDate,
  coversDate,
  routeBranches,
  tripKey,
  serviceEpoch,
  timeAt,
  altitude,
  lightColor,
  lightName,
  clockTime,
  iso,
  active,
} from '@/lib/daylight';
const project = geoAlbers().scale(1100).translate([500, 320]);
type Sample = { x: number; y: number; lon: number; lat: number; km: number; sec: number };
type DotColor = 'light' | 'dark' | 'route';
const focusDotScale = 1.5;
type DrawTrip = { trip: Trip; points: Sample[] };
const shortEndpoints: Record<string, string> = {
  NYP: 'Penn Station',
  GRR: 'Grand Rapids',
  NOL: 'New Orleans',
  LOR: 'Lorton',
  SFA: 'Sanford',
  RVR: 'Richmond Staples Mill',
  MTR: 'Montreal Central',
};
function endpointLabel(stop: Data['stops'][string]) {
  return shortEndpoints[stop.id]
    ? `${shortEndpoints[stop.id]}, ${stop.state}`
    : stationLabel(stop);
}

function mapFrame(width: number, height: number) {
  const scale = Math.min(width / 1000, height / 640);
  return { scale, ox: (width - 1000 * scale) / 2, oy: (height - 640 * scale) / 2 };
}

function StationPin({ station, x, y, width, radius }: {
  station: Stop;
  x: number;
  y: number;
  width: number;
  radius: number;
}) {
  // Keep the label on the roomier side and flip it below stops near the top.
  const right = x < width / 2;
  const below = y < 120;
  const offset = 17 + radius;
  const angle = (right ? 45 : 135) * (below ? 1 : -1);
  const gap = radius + 2;
  return (
    <div className="station-pin" style={{ left: x, top: y }}>
      <span className="station-leader" style={{
        width: Math.SQRT2 * offset - gap,
        transform: `rotate(${angle}deg) translateX(${gap}px)`,
      }} />
      <span className="station-label" style={{
        [right ? 'left' : 'right']: offset - 7,
        [below ? 'top' : 'bottom']: offset,
        maxWidth: Math.min(260, (right ? width - x : x) - offset - 8),
      }}>
        {endpointLabel(station)}
      </span>
    </div>
  );
}

type TrainOption = {
  value: string;
  label: string;
  heading: string;
  from: string;
  to: string;
};
function TrainSummary({ option }: { option: TrainOption }) {
  return (
    <span className="train-summary">
      <strong>{option.heading}</strong>
      <span className="endpoint-label">from</span>
      <span>{option.from}</span>
      <span className="endpoint-label">to</span>
      <span>{option.to}</span>
    </span>
  );
}
function Choice({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: string;
  options: TrainOption[];
  onChange: (v: string) => void;
}) {
  return (
    <Select
      value={value}
      onValueChange={(v) => v && onChange(v)}
      items={options}
    >
      <SelectTrigger
        aria-label={`${label}: ${options.find((o) => o.value === value)?.label ?? value}`}
        className="choice"
      >
        <SelectValue>
          {(id) => {
            const option = options.find((o) => o.value === id);
            return option && <TrainSummary option={option} />;
          }}
        </SelectValue>
      </SelectTrigger>
      <SelectContent
        className="train-options"
        align="start"
        alignItemWithTrigger={false}
      >
        {options.map((o) => (
          <SelectItem key={o.value} value={o.value} label={o.label}>
            <TrainSummary option={o} />
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}
const coverageDates = new Intl.DateTimeFormat('en-US', {
  month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC',
});

function ScheduleCoverage({ data, cutoff }: { data: Data; cutoff: string }) {
  const effective = data.meta.effectiveFrom ?? data.meta.generated.slice(0, 10);
  const formatRange = (start: string, end: string) =>
    coverageDates.formatRange(new Date(start), new Date(end));
  const history = data.meta.history?.filter((entry) => entry.endExclusive > cutoff);
  const first = history?.[0];
  const last = history?.at(-1);
  return (
    <>
      <h4>Schedule coverage</h4>
      <ul>
        {first && last && (
          <li>Archived schedules · {formatRange(
            first.start < cutoff ? cutoff : first.start,
            new Date(Date.parse(last.endExclusive) - 86400000).toISOString().slice(0, 10),
          )}</li>
        )}
        {data.meta.feeds.map((feed) => {
          const isoDate = (day: string) => day.replace(/^(....)(..)(..)$/, '$1-$2-$3');
          const start = [effective, cutoff, isoDate(feed.serviceFrom)].sort().at(-1)!;
          const end = isoDate(feed.serviceThrough);
          return start <= end && <li key={feed.id}>{feed.name} · {formatRange(start, end)}</li>;
        })}
      </ul>
    </>
  );
}

export default function Home() {
  const [latest, setLatest] = useState<Data | null>(null),
    [states, setStates] = useState<{ name: string; path: string }[]>([]),
    [error, setError] = useState('');
  const [date, setDate] = useState('2026-09-07'),
    [dark, setDark] = useState(true),
    [ew, setEW] = useState('west'),
    [ns, setNS] = useState('south');
  const cutoff = historyStart();
  const archive = latest && archiveForDate(latest, date, cutoff);
  const [loaded, setLoaded] = useState<{ file: string; data: Data } | null>(null);
  const [failedArchive, setFailedArchive] = useState('');
  const data = archive ? (loaded?.file === archive ? loaded.data : null) : latest;
  useEffect(() => {
    if (!archive || archive === loaded?.file) return;
    const controller = new AbortController();
    setFailedArchive('');
    fetch(`${process.env.NEXT_PUBLIC_BASE_PATH || ''}/data/${archive}`, { signal: controller.signal })
      .then((response) => {
        if (!response.ok) throw Error();
        return response.json();
      })
      .then((snapshot) => {
        if (!controller.signal.aborted) setLoaded({ file: archive, data: normalizeVancouverTimes(snapshot as Data) });
      })
      .catch(() => { if (!controller.signal.aborted) setFailedArchive(archive); });
    return () => controller.abort();
  }, [archive, loaded?.file]);
  const [selected, setSelected] = useState(''),
    [picks, setPicks] = useState<Record<string, string>>({}),
    [pinnedStop, setPinnedStop] = useState<Stop>(),
    [previewStop, setPreviewStop] = useState<Stop>(),
    [about, setAbout] = useState(false);
  const [dotFill, setDotFill] = useState<DotColor>();
  const [borderMode, setDotBorder] = useState<DotColor>('route');
  const [mapWidth, setMapWidth] = useState(0);
  const [mapHeight, setMapHeight] = useState(0);
  const [diameterOverride, setDotDiameter] = useState<number>();
  const [thicknessOverride, setDotThickness] = useState<number>();
  const widthFraction = Math.max(0, Math.min(1, (mapWidth - 850) / (1100 - 850)));
  const dotDiameter = diameterOverride ?? (3.5 + 1.5 * widthFraction);
  const dotThickness = thicknessOverride ?? (0.6 + 0.3 * widthFraction);
  const [maxDotScale, setMaxDotScale] = useState(2.5);
  const fillMode = dotFill ?? (dark ? 'dark' : 'light');
  const [calendarOpen, setCalendarOpen] = useState(false);
  const calendarDate = new Date(date + 'T12:00:00');
  const [dateExpanded, setDateExpanded] = useState(false);
  const [overRoute, setOverRoute] = useState(false);
  const hoverPopup = useRef<HTMLDivElement>(null);
  const sampleCache = useRef(new WeakMap<Trip, DrawTrip>());
  const [view, setView] = useState({ k: 1, x: 0, y: 0 }),
    [hover, setHover] = useState<{
      x: number;
      y: number;
      routes: string[];
      branchTrain?: Trip;
      station?: string;
    } | null>(null);
  useEffect(() => { setHover(null); }, [data]);
  useEffect(() => { setPinnedStop(undefined); }, [selected]);
  const live = useRef({ date, ew, ns, selected, data });
  live.current = { date, ew, ns, selected, data };
  useEffect(
    () =>
      registerMapTools(
        (p) => {
          if (
            p.routeId &&
            !live.current.data?.routes.some((r) => r.id === p.routeId)
          )
            throw Error('Unknown route ID');
          setDate(p.date);
          if (p.routeId !== undefined) setSelected(p.routeId);
          if (p.eastWest) setEW(p.eastWest);
          if (p.northSouth) setNS(p.northSouth);
        },
        () => ({
          date: live.current.date,
          eastWest: live.current.ew,
          northSouth: live.current.ns,
          routeId: live.current.selected,
          routes: live.current.data?.routes,
        }),
      ),
    [],
  );
  const canvas = useRef<HTMLCanvasElement>(null),
    mapbox = useRef<HTMLDivElement>(null);
  const gestures = useRef(new MapGestures());
  const viewRef = useRef(view);
  viewRef.current = view;
  function updateView(next: MapView) {
    viewRef.current = next;
    setView(next);
  }
  function mapPoint(clientX: number, clientY: number, rect = mapbox.current!.getBoundingClientRect()) {
    const { scale, ox, oy } = mapFrame(rect.width, rect.height);
    return {
      x: (clientX - rect.left - ox) / scale,
      y: (clientY - rect.top - oy) / scale,
      scale,
    };
  }
  function stationPoint(station: Stop) {
    const { scale, ox, oy } = mapFrame(mapWidth, mapHeight);
    const [x, y] = project([station.lon, station.lat])!;
    return {
      x: ox + (view.x + x * view.k) * scale,
      y: oy + (view.y + y * view.k) * scale,
    };
  }
  function toggleStationPin(station: Stop) {
    setHover(null);
    if (pinnedStop?.id === station.id) {
      setPinnedStop(undefined);
      return;
    }
    setPinnedStop(station);
    const { x, y } = stationPoint(station);
    if (x < 0 || x > mapWidth || y < 0 || y > mapHeight) {
      const [px, py] = project([station.lon, station.lat])!;
      updateView({ k: view.k, x: 500 - px * view.k, y: 320 - py * view.k });
    }
  }
  useEffect(() => {
    const clearFocus = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented || event.isComposing)
        return;
      setSelected('');
      setHover(null);
    };
    window.addEventListener('keydown', clearFocus);
    const box = mapbox.current!;
    const section = box.closest('.map-section')!;
    // The info panel sits outside the map section and can extend past its
    // bounds. Only intercept input where the map is actually underneath it.
    function overMap(event: Pick<MouseEvent, 'target' | 'clientX' | 'clientY'>) {
      const target = event.target;
      if (!(target instanceof Element) ||
          !(section.contains(target) || target.closest('.about-panel'))) return false;
      const rect = box.getBoundingClientRect();
      return event.clientX >= rect.left && event.clientX < rect.right &&
        event.clientY >= rect.top && event.clientY < rect.bottom;
    }
    let safariScale: number | null = null;
    function wheelZoom(event: WheelEvent) {
      if (!overMap(event)) return;
      event.preventDefault();
      if (!event.deltaY || (event.ctrlKey && safariScale !== null)) return;
      const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? box.clientHeight : 1;
      const delta = Math.max(-100, Math.min(100, event.deltaY * unit));
      updateView(zoomAt(viewRef.current, Math.exp(-delta * (event.ctrlKey ? 0.01 : 0.002)),
        mapPoint(event.clientX, event.clientY)));
      setHover(null);
    }
    // Safari sends cumulative gesture scales for trackpad pinches. Touch
    // pointers on the canvas already drive MapGestures, so scale only once.
    function safariGesture(raw: Event) {
      const event = raw as MouseEvent & { scale: number };
      if (event.type === 'gesturestart') {
        safariScale = overMap(event) ? 1 : null;
      }
      if (safariScale === null) return;
      event.preventDefault();
      if (event.type === 'gestureend') {
        safariScale = null;
      } else if (event.type === 'gesturechange' && Number.isFinite(event.scale) && event.scale > 0) {
        if (!touchPinch && !gestures.current.isPinching()) {
          updateView(zoomAt(viewRef.current, event.scale / safariScale,
            mapPoint(event.clientX, event.clientY)));
          setHover(null);
        }
        safariScale = event.scale;
      }
    }
    let touchPinch: { distance: number; anchor: ReturnType<typeof mapPoint>; view: MapView } | null = null;
    function overlayTouch(event: TouchEvent) {
      if (event.touches.length !== 2 || event.type === 'touchcancel') {
        if (touchPinch && event.cancelable) event.preventDefault();
        touchPinch = null;
        return;
      }
      const [a, b] = Array.from(event.touches);
      if (!touchPinch) {
        if (event.type !== 'touchstart' || (a.target === canvas.current && b.target === canvas.current)) return;
        if (![a, b].every(t => overMap(t))) return;
      }
      const distance = Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY);
      if (!distance) return;
      event.preventDefault();
      const anchor = mapPoint((a.clientX + b.clientX) / 2, (a.clientY + b.clientY) / 2);
      if (!touchPinch) {
        gestures.current = new MapGestures();
        touchPinch = { distance, anchor, view: viewRef.current };
      } else {
        updateView(zoomAt(touchPinch.view, distance / touchPinch.distance, touchPinch.anchor, anchor));
      }
    }
    function resetInput() {
      safariScale = null;
      touchPinch = null;
      gestures.current = new MapGestures();
    }
    const options = { capture: true, passive: false };
    const safariEvents = ['gesturestart', 'gesturechange', 'gestureend'];
    const touchEvents = ['touchstart', 'touchmove', 'touchend', 'touchcancel'] as const;
    document.addEventListener('wheel', wheelZoom, options);
    for (const name of safariEvents) document.addEventListener(name, safariGesture, options);
    for (const name of touchEvents) document.addEventListener(name, overlayTouch, options);
    window.addEventListener('blur', resetInput);
    return () => {
      window.removeEventListener('keydown', clearFocus);
      window.removeEventListener('blur', resetInput);
      document.removeEventListener('wheel', wheelZoom, true);
      for (const name of safariEvents) document.removeEventListener(name, safariGesture, true);
      for (const name of touchEvents) document.removeEventListener(name, overlayTouch, true);
    };
  }, []);
  useEffect(() => {
    Promise.all([
      fetch(`${process.env.NEXT_PUBLIC_BASE_PATH || ''}/data/amtrak.json`).then(
        (r) => {
          if (!r.ok) throw Error();
          return r.json();
        },
      ),
      fetch(`${process.env.NEXT_PUBLIC_BASE_PATH || ''}/data/states.json`).then(
        (r) => {
          if (!r.ok) throw Error();
          return r.json();
        },
      ),
    ])
      .then(([d, s]) => {
        setLatest(normalizeVancouverTimes(d as Data));
        setStates(s as { name: string; path: string }[]);
        setDate(format(new Date(), 'yyyy-MM-dd'));
      })
      .catch(() =>
        setError(
          'The map data could not be loaded. Please reload to try again.',
        ),
      );
    setDark(window.matchMedia('(prefers-color-scheme: dark)').matches);
  }, []);
  useEffect(() => {
    document.documentElement.classList.toggle('dark', dark);
  }, [dark]);
  const choices = useMemo(
    () =>
      data
        ? Object.fromEntries(
            data.routes.map((r) => [r.id, available(data, r.id, date, ew, ns)]),
          )
        : {},
    [data, date, ew, ns],
  );
  const shown = useMemo(
    () => (data ? visibleTrips(data, choices, picks) : []),
    [data, choices, picks],
  );
  const trip =
    shown.find((t) => t.route === selected && tripKey(t) === picks[selected]) ||
    shown.find((t) => t.route === selected);
  const route = data?.routes.find((r) => r.id === selected);
  useEffect(() => { setPreviewStop(undefined); }, [trip]);
  const firstScheduleDate = latest?.meta.history?.[0]?.start
    ?? latest?.meta.effectiveFrom ?? latest?.meta.generated.slice(0, 10);
  const beforeArchive = date < cutoff || (!!firstScheduleDate && date < firstScheduleDate);
  const covered = !!data && !!trip && coversDate(data, trip, date, cutoff);
  const epoch = useMemo(
    () =>
      serviceEpoch(
        date,
        trip?.timezone || data?.meta.timezone || 'America/New_York',
      ),
    [date, data, trip?.timezone],
  );
  const itinerary = useMemo(() => {
    if (!trip || !data) return [];
    return trip.stops.map(([id, arrival, departure], index) => {
      const station = data.stops[id];
      const seconds = index === 0 ? departure : arrival;
      const instant = new Date(epoch + seconds * 1000);
      const localDay = instant.toLocaleDateString('en-US', {
        timeZone: station.tz,
        month: 'long',
        day: 'numeric',
      });
      return {
        station,
        localDay,
        instant,
        altitude: altitude(epoch, seconds, station.lon, station.lat),
        time: instant
          .toLocaleTimeString('en-US', {
            timeZone: station.tz,
            hour: 'numeric',
            minute: '2-digit',
          })
          .replace(/\s/g, '')
          .toLowerCase(),
        fullTime: clockTime(epoch, seconds, station.tz),
      };
    });
  }, [trip, data, epoch]);
  const drawn = useMemo<DrawTrip[]>(
    () =>
      !data
        ? []
        : shown.map((trip) => {
            const cached = sampleCache.current.get(trip);
            if (cached) return cached;
            const shape = data.shapes[trip.shape];
            const points: Sample[] = [];
            const start = trip.stops[0][3],
              end = trip.stops.at(-1)![3];
            for (let i = 1; i < shape.length; i++) {
              const a = shape[i - 1],
                b = shape[i];
              if (b[2] < start || a[2] > end) continue;
              const n = Math.max(1, Math.ceil((b[2] - a[2]) / 2));
              for (let j = 0; j < n; j++) {
                const f = j / n,
                  km = a[2] + (b[2] - a[2]) * f;
                if (km < start || km > end) continue;
                const lon = a[0] + (b[0] - a[0]) * f,
                  lat = a[1] + (b[1] - a[1]) * f;
                const [x, y] = project([lon, lat])!;
                points.push({ x, y, lon, lat, km, sec: timeAt(trip, km) });
              }
            }
            const last = data.stops[trip.stops.at(-1)![0]],
              xy = project([last.lon, last.lat])!;
            points.push({
              x: xy[0],
              y: xy[1],
              lon: last.lon,
              lat: last.lat,
              km: end,
              sec: trip.stops.at(-1)![1],
            });
            const entry = { trip, points };
            sampleCache.current.set(trip, entry);
            return entry;
          }),
    [data, shown],
  );
  const colors = useMemo(
    () =>
      drawn.map((d) => {
        const passageEpoch = serviceEpoch(date, d.trip.timezone);
        return d.points.map((p) =>
          lightColor(altitude(passageEpoch, p.sec, p.lon, p.lat), dark),
        );
      }),
    [drawn, date, dark],
  );
  // Equal zoom doublings advance equal portions of the selected size increase.
  const dotScale = 1 + (maxDotScale - 1) * Math.log(view.k) / Math.log(MAX_MAP_ZOOM);
  const scaledDiameter = dotDiameter * dotScale;
  const scaledThickness = dotThickness * dotScale;
  const order = useMemo(() => trackDrawOrder(drawn, trip), [drawn, trip]);
  const stationOwners = useMemo(() => visibleStations(order.map(i => drawn[i])), [order, drawn]);
  const stationIds = useMemo(() => [...stationOwners.keys()], [stationOwners]);
  const stationLights = useMemo(() => {
    const lights = new Map<string, { color: string; description: string }>();
    if (!data) return lights;
    for (const train of shown) {
      const epoch = serviceEpoch(date, train.timezone);
      train.stops.forEach(([id, arrival, departure], index) => {
        if (stationOwners.get(id) !== train || lights.has(id)) return;
        const { lon, lat } = data.stops[id];
        const elevation = altitude(epoch, index === 0 ? departure : arrival, lon, lat);
        lights.set(id, {
          color: lightColor(elevation, dark),
          description: `${lightName(elevation)} for train ${train.number}`,
        });
      });
    }
    return lights;
  }, [stationOwners, shown, data, date, dark]);
  const hoverStation = hover?.station && stationLights.get(hover.station);
  const pin = pinnedStop && (data?.stops[pinnedStop.id] ?? pinnedStop);
  const previewPoint = previewStop && stationPoint(previewStop);
  const focusedDiameter = scaledDiameter * focusDotScale;
  const diamondSize = Math.max(13, focusedDiameter + 4);
  useEffect(() => {
    const el = canvas.current,
      box = mapbox.current;
    if (!el || !box || !data) return;
    function render() {
      if (!el || !box || !data) return;
      const w = box.clientWidth,
        h = box.clientHeight,
        dpr = window.devicePixelRatio || 1;
      setMapWidth(w);
      setMapHeight(h);
      el.width = w * dpr;
      el.height = h * dpr;
      const c = el.getContext('2d')!;
      c.scale(dpr, dpr);
      c.clearRect(0, 0, w, h);
      const { scale, ox, oy } = mapFrame(w, h);
      c.translate(ox + view.x * scale, oy + view.y * scale);
      c.scale(scale * view.k, scale * view.k);
      c.fillStyle = dark ? '#17252f' : '#e5ebee';
      c.strokeStyle = dark ? '#34434d' : '#bccbd2';
      c.lineWidth = 0.7 / view.k;
      states.forEach((s) => {
        const p = new Path2D(s.path);
        c.fill(p);
        c.stroke(p);
      });
      c.lineCap = 'round';
      c.lineJoin = 'round';
      for (const idx of order) {
        const { points } = drawn[idx];
        const focused = drawn[idx].trip.id === trip?.id;
        const muted = !!selected && !focused;
        c.globalAlpha = 1;
        c.lineWidth = (focused ? 3.8 : 2.5) / view.k;
        if (muted) {
          // Opaque, uniform gray keeps overlaps and daylight changes equally quiet.
          c.strokeStyle = dark ? '#53616c' : '#98a1a6';
          c.beginPath();
          points.forEach((p, i) =>
            i ? c.lineTo(p.x, p.y) : c.moveTo(p.x, p.y),
          );
          c.stroke();
          continue;
        }
        // A contrasting casing keeps yellow and blue legible over borders in either theme.
        c.strokeStyle = dark ? '#09151e' : '#f9fcff';
        c.beginPath();
        points.forEach((p, i) => (i ? c.lineTo(p.x, p.y) : c.moveTo(p.x, p.y)));
        c.lineWidth += 1.8 / view.k;
        c.stroke();
        c.lineWidth -= 1.8 / view.k;
        for (let i = 1; i < points.length; i++) {
          c.strokeStyle = colors[idx][i];
          c.beginPath();
          c.moveTo(points[i - 1].x, points[i - 1].y);
          c.lineTo(points[i].x, points[i].y);
          c.stroke();
        }
      }
      c.globalAlpha = 1;
      const selStops = new Set(trip?.stops.map(([id]) => id));
      for (const id of stationIds) {
        const s = data.stops[id],
          p = project([s.lon, s.lat])!;
        const focus = selStops.has(id);
        c.globalAlpha = selected && !focus ? 0.22 : 1;
        const routeColor = selected && !focus ? (dark ? '#53616c' : '#98a1a6') : stationLights.get(id)!.color;
        const pixel = 1 / (view.k * scale);
        const radius = scaledDiameter * (focus ? focusDotScale : 1) / 2;
        const innerRadius = Math.max(0, radius - scaledThickness);
        if (scaledThickness > 0) {
          c.beginPath();
          c.arc(p[0], p[1], radius * pixel, 0, Math.PI * 2);
          c.fillStyle = borderMode === 'route' ? routeColor : borderMode === 'light' ? '#ced9df' : '#344754';
          c.fill();
        }
        if (innerRadius > 0) {
          c.beginPath();
          c.arc(p[0], p[1], innerRadius * pixel, 0, Math.PI * 2);
          c.fillStyle = fillMode === 'route' ? routeColor : fillMode === 'light' ? '#ffffff' : '#17252f';
          c.fill();
        }
      }
    }
    render();
    const observer = new ResizeObserver(render);
    observer.observe(box);
    return () => observer.disconnect();
  }, [
    drawn,
    colors,
    data,
    states,
    view,
    dark,
    selected,
    trip,
    stationIds,
    stationLights,
    order,
    scaledDiameter,
    scaledThickness,
    fillMode,
    borderMode,
  ]);
  const year = Number(date.slice(0, 4)),
    day = Math.round(
      (Date.parse(date + 'T12:00:00Z') - Date.UTC(year, 0, 1, 12)) / 86400000,
    ),
    days = (Date.UTC(year + 1, 0, 1) - Date.UTC(year, 0, 1)) / 86400000;
  function choose(id: string, branchTrain?: Trip) {
    if (branchTrain && branchTrain.route === id) {
      setPicks((previous) => ({ ...previous, [id]: tripKey(branchTrain) }));
    }
    setSelected(id);
    setHover(null);
  }
  function zoom(factor: number) {
    updateView(zoomAt(viewRef.current, factor, { x: 500, y: 320 }));
    setHover(null);
  }
  function hit(
    e: React.PointerEvent<HTMLCanvasElement>,
    preservePopup = false,
  ) {
    if (!mapbox.current || !data) return;
    const rect = mapbox.current.getBoundingClientRect();
    const point = mapPoint(e.clientX, e.clientY, rect);
    const x = (point.x - view.x) / view.k,
      y = (point.y - view.y) / view.k,
      scale = point.scale;
    const radius = 10 / (scale * view.k);
    const nearby = drawn.filter((d) =>
      d.points.some((p) => (p.x - x) ** 2 + (p.y - y) ** 2 < radius * radius),
    );
    let station: string | undefined;
    let closestDistance = radius * 0.7;
    for (const id of stationIds) {
      const stop = data.stops[id];
      const [sx, sy] = project([stop.lon, stop.lat])!;
      const distance = Math.hypot(sx - x, sy - y);
      if (distance < closestDistance) {
        station = id;
        closestDistance = distance;
      }
    }
    // At high zoom a platform can sit outside the track's hit radius.
    if (station && !nearby.length) {
      const owner = drawn.find(({ trip }) => trip === stationOwners.get(station));
      if (owner) nearby.push(owner);
    }
    if (e.pointerType === 'mouse') setOverRoute(nearby.length > 0);
    let anchor = { x: e.clientX - rect.left, y: e.clientY - rect.top };
    // Keep a stationary, traversable bridge between the track and its popup.
    // Canvas clicks still hit-test normally; only passive mouse movement sticks.
    if (preservePopup && hover && hoverPopup.current) {
      const popup = hoverPopup.current.getBoundingClientRect();
      const anchorX = rect.left + hover.x;
      const anchorY = rect.top + hover.y;
      const padding = 12;
      if (
        e.clientX >= Math.min(anchorX, popup.left) - padding &&
        e.clientX <= Math.max(anchorX, popup.right) + padding &&
        e.clientY >= Math.min(anchorY, popup.top) - padding &&
        e.clientY <= Math.max(anchorY, popup.bottom) + padding
      ) {
        if (!station || station === hover.station) return hover;
        anchor = { x: hover.x, y: hover.y };
      }
    }
    const near = [...new Set(nearby.map((d) => d.trip.route))];
    const branchedRoute = data.routes.find((r) => near.includes(r.id) && routeBranches(r.name));
    const branches = routeBranches(branchedRoute?.name);
    const branchHits = nearby.filter((d) => d.trip.route === branchedRoute?.id);
    let branchTrain: Trip | undefined;
    if (branches && branchHits.length === 1) {
      const { trip, points } = branchHits[0];
      const junction = trip.stops.find(([id]) => id === branches.junction);
      if (junction) {
        const distance = (p: Sample) => (p.x - x) ** 2 + (p.y - y) ** 2;
        const closest = points.reduce((a, b) => distance(a) < distance(b) ? a : b);
        const onBranch = branches.terminals.includes(trip.stops[0][0])
          ? closest.km < junction[3]
          : branches.terminals.includes(trip.stops.at(-1)![0]) && closest.km > junction[3];
        if (onBranch) branchTrain = trip;
      }
    }
    const found =
      near.length || station
        ? {
            ...anchor,
            routes: near,
            branchTrain,
            station,
          }
        : null;
    setHover((previous) =>
      preservePopup &&
      previous &&
      found &&
      previous.station === found.station &&
      previous.branchTrain === found.branchTrain &&
      previous.routes.length === found.routes.length &&
      previous.routes.every((id) => found.routes.includes(id))
        ? previous
        : found,
    );
    return found;
  }
  return (
    <main className="app">
      <div className="workspace">
        <aside className="route-panel">
          <div className="panel-top">
            <h1>Amtrak Daylight Map</h1>
          </div>
          <div className="directions">
            <div className="direction-label">Travel direction</div>
            <div className="direction-grid">
              {[
                {
                  name: 'east-west',
                  label: 'East or west',
                  value: ew,
                  set: setEW,
                  options: [
                    ['west', 'West'],
                    ['east', 'East'],
                  ],
                },
                {
                  name: 'north-south',
                  label: 'North or south',
                  value: ns,
                  set: setNS,
                  options: [
                    ['south', 'South'],
                    ['north', 'North'],
                  ],
                },
              ].map((axis) => (
                <fieldset className="direction-picker" key={axis.name}>
                  <legend className="sr-only">{axis.label}</legend>
                  {axis.options.map(([value, label]) => (
                    <label key={value}>
                      <input
                        type="radio"
                        name={axis.name}
                        value={value}
                        checked={axis.value === value}
                        onChange={() => axis.set(value)}
                      />
                      <span>{label}</span>
                    </label>
                  ))}
                </fieldset>
              ))}
            </div>
          </div>
          {route && (
            <button className="back" onClick={() => choose('')}>
              <X size={15} /> Show all routes
            </button>
          )}
          {!route ? (
            <div className="route-list" id="route-content" tabIndex={-1}>
              <div className="list-heading">ROUTES</div>
              {data?.routes.map((r) => (
                <button
                  key={r.id}
                  className="route-row"
                  onClick={() => choose(r.id)}
                >
                  <span className="route-mark" />
                  <span>{r.name}</span>
                  <ChevronRight size={15} />
                </button>
              ))}
            </div>
          ) : (
            <div className="route-detail" id="route-content" tabIndex={-1}>
              <h2 className="route-title">{route.name}</h2>
              {trip ? (
                <>
                  {routeBranches(route.name) && (
                    <p className="notice">
                      Choose a {routeBranches(route.name)?.label} train to highlight its branch
                      and see its stops.
                    </p>
                  )}
                  <Choice
                    label="Train departure"
                    value={trip.id}
                    onChange={(v) => {
                      setPicks({
                        ...picks,
                        [selected]: tripKey(
                          choices[selected].find((t) => t.id === v)!,
                        ),
                      });
                    }}
                    options={[...choices[selected]]
                      .sort(
                        (a, b) =>
                          localDepartureSeconds(data!, a, date) -
                            localDepartureSeconds(data!, b, date) ||
                          a.number.localeCompare(b.number, undefined, {
                            numeric: true,
                          }),
                      )
                      .map((t) => {
                        const origin = data!.stops[t.stops[0][0]];
                        const destination = data!.stops[t.stops.at(-1)![0]];
                        const heading = `${t.number} · ${clockTime(serviceEpoch(date, t.timezone), t.stops[0][2], origin.tz)}`;
                        const from = endpointLabel(origin);
                        const to = endpointLabel(destination);
                        return {
                          value: t.id,
                          heading,
                          from,
                          to,
                          label: `${heading} from ${from} to ${to}`,
                        };
                      })}
                  />
                  <div className="trip-summary">
                    <span>TRAIN {trip.number}</span>
                    <strong>{trip.direction}bound</strong>
                  </div>
                  {(!covered || !active(data!, trip, date)) && (
                    <p className="notice">
                      {covered
                        ? 'This train does not run on this date.'
                        : 'Schedule data is unavailable for this date.'}{' '}
                      {beforeArchive
                        ? 'Using the latest published timetable to estimate daylight for this date.'
                        : 'Showing a representative timetable to estimate daylight.'}
                    </p>
                  )}
                  <div className="stop-list">
                    {itinerary.map((row, i) => {
                      const { station, localDay } = row;
                      const detail = `${stationLabel(station)}, ${localDay}, ${row.fullTime}, ${lightName(row.altitude)}`;
                      return (
                        <Fragment key={station.id + i}>
                          {(i === 0 || itinerary[i - 1].localDay !== localDay) && (
                            <div className="stop-date">{localDay}</div>
                          )}
                          <button
                            className={
                              'stop-row ' +
                              (pin?.id === station.id ? 'selected' : '')
                            }
                            aria-label={detail}
                            aria-pressed={pin?.id === station.id}
                            data-preview={previewStop === station || undefined}
                            title={detail}
                            onPointerEnter={(event) => {
                              if (event.pointerType !== 'touch') setPreviewStop(station);
                            }}
                            onPointerLeave={() => setPreviewStop(undefined)}
                            onFocus={(event) => {
                              if (event.currentTarget.matches(':focus-visible')) setPreviewStop(station);
                            }}
                            onBlur={() => setPreviewStop(current => current === station ? undefined : current)}
                            onClick={() => toggleStationPin(station)}
                          >
                            <span
                              className="stop-dot"
                              style={{
                                background: lightColor(row.altitude, dark),
                              }}
                            />
                            <strong>{endpointLabel(station)}</strong>
                            <time dateTime={row.instant.toISOString()}>
                              {row.time}
                            </time>
                          </button>
                        </Fragment>
                      );
                    })}
                  </div>
                </>
              ) : (
                <p className="notice">
                  No complete track geometry is available for this route in the
                  selected direction.
                </p>
              )}
            </div>
          )}
        </aside>
        <button
          className="mobile-route-link"
          onClick={() => {
            setDateExpanded(false);
            const content = document.getElementById('route-content');
            content?.focus({ preventScroll: true });
            content?.scrollIntoView({
              behavior: window.matchMedia('(prefers-reduced-motion: reduce)')
                .matches
                ? 'auto'
                : 'smooth',
              block: 'start',
            });
          }}
          aria-controls="route-content"
        >
          <span>{route ? `${route.name} details` : 'Browse routes'}</span>
          <ChevronRight size={18} aria-hidden="true" />
        </button>
        <section className="map-section" aria-label="Interactive daylight map">
          <div className="map-heading">
            <div className="map-actions">
              <details className="dot-controls">
                <summary>Station dots</summary>
                <div className="dot-settings">
                  {(['Fill', 'Border'] as const).map(label => (
                    <label key={label}>{label} color
                      <select value={label === 'Fill' ? fillMode : borderMode}
                        onChange={event => (label === 'Fill' ? setDotFill : setDotBorder)(event.target.value as DotColor)}>
                        <option value="light">Light</option>
                        <option value="dark">Dark</option>
                        <option value="route">Local route color</option>
                      </select>
                    </label>
                  ))}
                  <label>Diameter <span>{dotDiameter.toFixed(1)} px</span>
                    <input type="range" min="1" max="16" step="0.1" value={dotDiameter}
                      onChange={event => setDotDiameter(event.target.valueAsNumber)} />
                  </label>
                  <label>Border thickness <span>{dotThickness.toFixed(2)} px</span>
                    <input type="range" min="0" max="4" step="0.1" value={dotThickness}
                      onChange={event => setDotThickness(event.target.valueAsNumber)} />
                  </label>
                  <label>Scale at max zoom <span>{maxDotScale.toFixed(1)}×</span>
                    <input type="range" min="1" max="4" step="0.1" value={maxDotScale}
                      onChange={event => setMaxDotScale(event.target.valueAsNumber)} />
                  </label>
                  <small>Map width · {mapWidth} px</small>
                  {(diameterOverride !== undefined || thicknessOverride !== undefined) && (
                    <button type="button" onClick={() => {
                      setDotDiameter(undefined);
                      setDotThickness(undefined);
                    }}>Restore width-based sizes</button>
                  )}
                  <small>Focused dots · {(scaledDiameter * focusDotScale).toFixed(1)} px (1.5×)</small>
                </div>
              </details>
              <button
                className="icon-button"
                aria-label="About the map"
                onClick={() => setAbout(!about)}
              >
                <Info size={20} />
              </button>
              <button
                className="icon-button"
                aria-label={dark ? 'Use light mode' : 'Use dark mode'}
                onClick={() => setDark(!dark)}
              >
                {dark ? <Sun size={20} /> : <Moon size={20} />}
              </button>
            </div>
          </div>
          <div
            className="mapbox"
            ref={mapbox}
            onPointerLeave={(e) => {
              // Touch emits pointerleave on finger lift, immediately after the
              // tap opens this popup. Only mouse hover should dismiss on leave.
              if (e.pointerType === 'mouse') setHover(null);
            }}
          >
            <canvas
              ref={canvas}
              className={overRoute ? 'over-route' : undefined}
              onPointerLeave={() => setOverRoute(false)}
              aria-label="Amtrak routes colored by sunlight at scheduled passage. Use the route list for accessible station details."
              onDoubleClick={(e) => {
                e.preventDefault();
                updateView(
                  zoomAt(viewRef.current, 2, mapPoint(e.clientX, e.clientY)),
                );
                setHover(null);
              }}
              onPointerDown={(e) => {
                if (e.button !== 0) return;
                e.currentTarget.setPointerCapture(e.pointerId);
                const point = mapPoint(e.clientX, e.clientY);
                gestures.current.down(
                  e.pointerId,
                  point,
                  viewRef.current,
                  4 / point.scale,
                );
                setHover(null);
              }}
              onPointerMove={(e) => {
                if (!gestures.current.has(e.pointerId)) {
                  if (e.pointerType === 'mouse') hit(e, true);
                  return;
                }
                const next = gestures.current.move(
                  e.pointerId,
                  mapPoint(e.clientX, e.clientY),
                );
                if (next) {
                  updateView(next);
                  setHover(null);
                }
              }}
              onPointerUp={(e) => {
                const next = gestures.current.move(
                  e.pointerId,
                  mapPoint(e.clientX, e.clientY),
                );
                if (next) updateView(next);
                if (gestures.current.up(e.pointerId, viewRef.current)) {
                  const h = hit(e);
                  if (h === null) choose('');
                  if (h?.routes.length === 1) choose(h.routes[0], h.branchTrain);
                }
              }}
              onPointerCancel={(e) => {
                gestures.current.up(e.pointerId, viewRef.current, true);
              }}
              onLostPointerCapture={(e) => {
                gestures.current.up(e.pointerId, viewRef.current, true);
              }}
            />
            <div className="station-overlay" aria-hidden="true">
              {pin && selected && (
                <StationPin station={pin} {...stationPoint(pin)} width={mapWidth} radius={focusedDiameter / 2} />
              )}
              {previewStop && previewPoint && (
                <div className="station-diamond" style={{
                  left: previewPoint.x,
                  top: previewPoint.y,
                  width: diamondSize,
                  height: diamondSize,
                }}>
                  <span style={{ background: stationLights.get(previewStop.id)?.color }} />
                </div>
              )}
            </div>
            {!data && (
              <div className="map-message" role="status">
                {error || (archive && failedArchive === archive ? 'Historical schedule could not be loaded. Reload to try again.' : 'Loading Amtrak routes and schedules…')}
              </div>
            )}
            {hover && data && (
              <div
                ref={hoverPopup}
                className="map-tooltip"
                style={{
                  left: Math.min(
                    hover.x + 14,
                    (mapbox.current?.clientWidth || 800) - 250,
                  ),
                  top: Math.max(12, hover.y - 60),
                }}
              >
                {hoverStation && (
                  <strong className="station-header" title={hoverStation.description}>
                    <span className="station-light" style={{ backgroundColor: hoverStation.color }}
                      role="img" aria-label={hoverStation.description} />
                    {stationLabel(data.stops[hover.station!])}
                  </strong>
                )}
                {hover.routes.map((id) => (
                  <button key={id} onClick={() => choose(id, hover.branchTrain)}>
                    {data.routes.find((r) => r.id === id)?.name}
                    <ArrowUpRight size={13} />
                  </button>
                ))}
                {hover.routes.length > 1 && (
                  <small>Shared track · select a route to focus</small>
                )}
              </div>
            )}
          </div>
          <div className="map-tools">
            <button aria-label="Zoom in" onClick={() => zoom(1.4)}>
              <Plus size={18} />
            </button>
            <button aria-label="Zoom out" onClick={() => zoom(1 / 1.4)}>
              <Minus size={18} />
            </button>
            <button
              aria-label="Reset map view"
              onClick={() => {
                updateView({ k: 1, x: 0, y: 0 });
                setHover(null);
              }}
            >
              <Maximize size={17} />
            </button>
          </div>
          <div className="map-bottom">
            <div className="legend">
              <span>
                <i className="night" /> Night
              </span>
              <span>
                <i className="twilight" /> Twilight
              </span>
              <span>
                <i className="daylight" /> Daylight
              </span>
            </div>
          </div>
        </section>
      </div>
      <footer className="datebar" data-expanded={dateExpanded}>
        <div className="date-title">
          <span className="eyebrow">DEPARTURE DATE</span>
          <Popover open={calendarOpen} onOpenChange={setCalendarOpen}>
            <PopoverTrigger
              className="calendar-trigger"
              aria-label={`Departure date, ${date}`}
            >
              {calendarDate.toLocaleDateString('en-US')}
            </PopoverTrigger>
            <PopoverContent
              side="top"
              align="start"
              sideOffset={8}
              className="departure-calendar"
              aria-label="Choose departure date"
            >
              <Calendar
                mode="single"
                autoFocus
                captionLayout="dropdown"
                defaultMonth={calendarDate}
                selected={calendarDate}
                startMonth={new Date(2000, 0, 1)}
                endMonth={new Date(2100, 11, 1)}
                disabled={{
                  before: new Date(2000, 0, 1),
                  after: new Date(2100, 11, 31),
                }}
                onSelect={(day) => {
                  if (!day) return;
                  setDate(
                    iso(
                      new Date(
                        Date.UTC(
                          day.getFullYear(),
                          day.getMonth(),
                          day.getDate(),
                        ),
                      ),
                    ),
                  );
                  setCalendarOpen(false);
                }}
              />
            </PopoverContent>
          </Popover>
        </div>
        <button
          className="mobile-date-toggle"
          aria-expanded={dateExpanded}
          aria-controls="date-slider date-actions"
          onClick={() => setDateExpanded((expanded) => !expanded)}
        >
          {dateExpanded ? 'Less' : 'Date options'}
          <ChevronRight size={16} aria-hidden="true" />
        </button>
        <div className="date-actions" id="date-actions">
          <div className="seasons">
            <button onClick={() => setDate(format(new Date(), 'yyyy-MM-dd'))}>
              Today
            </button>
            {[
              ['Spring', '03-20'],
              ['Summer', '06-21'],
              ['Fall', '09-22'],
              ['Winter', '12-21'],
            ].map(([name, d]) => (
              <button
                key={name}
                className={date.endsWith(d) ? 'active' : ''}
                onClick={() => setDate(`${year}-${d}`)}
              >
                {name}
              </button>
            ))}
          </div>
          <div className="date-steps">
            {[-1, 1, -7, 7].map((offset) => {
              const target = iso(
                new Date(Date.parse(date + 'T12:00:00Z') + offset * 86400000),
              );
              const unit = Math.abs(offset) === 7 ? 'week' : 'day';
              return (
                <button
                  key={offset}
                  aria-label={`Go ${offset < 0 ? 'back' : 'forward'} one ${unit}`}
                  disabled={target < '2000-01-01' || target > '2100-12-31'}
                  onClick={() => setDate(target)}
                >
                  {offset < 0 ? '-' : '+'}1{unit === 'week' ? 'w' : 'd'}
                </button>
              );
            })}
          </div>
        </div>
        <div className="year-slider" id="date-slider">
          <Slider
            // Percentage positioning also works when the mobile panel starts hidden.
            thumbAlignment="center"
            aria-label="Day of year"
            value={[day]}
            min={0}
            max={days - 1}
            step={1}
            onValueChange={(v) =>
              setDate(
                iso(
                  new Date(
                    Date.UTC(
                      year,
                      0,
                      1 + Number(Array.isArray(v) ? v[0] : v),
                      12,
                    ),
                  ),
                ),
              )
            }
          />
          <div className="months">
            {'Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec'
              .split(' ')
              .map((m) => (
                <span key={m}>{m}</span>
              ))}
          </div>
        </div>
      </footer>
      {about && (
        <div className="about-panel">
          <button
            className="icon-button"
            aria-label="Close map information"
            onClick={() => setAbout(false)}
          >
            <X size={18} />
          </button>
          <h2>Amtrak Daylight Map</h2>
          <p>
            See where each Amtrak train travels in daylight, twilight, and darkness.
            Select a route to view its stations and schedule.
          </p>
          <p className="mobile-view-note">This map is best viewed on a desktop.</p>
          <h3>Controls</h3>
          <dl className="map-controls-guide">
            <dt>Pan</dt><dd>Drag the map.</dd>
            <dt>Zoom</dt><dd>Scroll, pinch, or use the + and − buttons. Double-click to zoom in.</dd>
            <dt>Focus</dt><dd>Select a route on the map or in the route list. On shared track, choose a route from the popup.</dd>
            <dt>Stations</dt><dd>Hover over a stop in the list to highlight it on the map. Click or tap to pin its label, then select the same stop again to remove it.</dd>
            <dt>Clear focus</dt><dd>Click or tap empty map space, or press Esc.</dd>
          </dl>
          <h3>Sources</h3>
          <ul>
            <li><a href="https://mobilitydatabase.org/feeds/gtfs/mdb-11" target="_blank" rel="noreferrer">Amtrak schedules and track data</a></li>
            <li><a href="https://goldrunner.com/developer-resources/" target="_blank" rel="noreferrer">Gold Runner schedules and track data</a></li>
            <li><a href="https://github.com/topojson/us-atlas" target="_blank" rel="noreferrer">US Atlas state boundaries</a></li>
            <li><a href="https://github.com/mourner/suncalc" target="_blank" rel="noreferrer">SunCalc daylight calculations</a></li>
          </ul>
          {latest && <ScheduleCoverage data={latest} cutoff={cutoff} />}
          {latest && (
            <p>Schedule data last updated{' '}
              <time dateTime={latest.meta.generated.slice(0, 10)}>
                {new Date(latest.meta.generated.slice(0, 10)).toLocaleDateString('en-US', {
                  dateStyle: 'long', timeZone: 'UTC',
                })}
              </time>.
            </p>
          )}
          <h3>Other resources</h3>
          <ul>
            <li><a href="https://asm.transitdocs.com" target="_blank" rel="noreferrer">Real-time train locations</a></li>
            <li><a href="https://railforless.us" target="_blank" rel="noreferrer">Find Amtrak fares with RailForLess</a></li>
            <li><a href="https://www.amtrak.com/content/dam/projects/dotcom/english/public/documents/Maps/Amtrak-System-Map-020923.pdf" target="_blank" rel="noreferrer">Amtrak system map (PDF)</a></li>
            <li><a href="https://amtrakexplorer.com" target="_blank" rel="noreferrer">Interactive Amtrak system map</a></li>
          </ul>
        </div>
      )}
    </main>
  );
}
