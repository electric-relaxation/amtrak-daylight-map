'use client';
import { Fragment, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { format } from 'date-fns';
import { clickedTrack, trackDrawOrder, trackWidth, visibleStations } from '@/lib/visible-stations';
import { geoAlbers } from 'd3-geo';
import { fitRoute, mapFrame, MAX_MAP_ZOOM, MapGestures, zoomAt, type MapView } from '@/lib/map-gestures';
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
  mapTrips,
  visibleTrips,
  timetableDate,
  coversDate,
  routeBranches,
  tripKey,
  tripPathKey,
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
const focusDotScale = 1.5;
const maxDotScale = 2.5;
// Draw a little beyond the viewport so short pans only move the existing layer.
const panMargin = 192;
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

function routePadding(box: HTMLElement) {
  const section = box.parentElement!;
  const rect = box.getBoundingClientRect();
  const actions = section.querySelector('.map-actions')!.getBoundingClientRect();
  const tools = section.querySelector('.map-tools')!.getBoundingClientRect();
  const legend = section.querySelector('.map-bottom')!.getBoundingClientRect();
  const margin = Math.max(22, Math.min(rect.width, rect.height) * 0.07);
  // Leave room for the corner controls and legend, even on short screens.
  return {
    left: margin,
    right: Math.max(margin, rect.right - tools.left + 12),
    top: Math.min(rect.height / 4, Math.max(margin, actions.bottom - rect.top + 12)),
    bottom: Math.min(rect.height / 4, Math.max(margin, rect.bottom - legend.top + 8)),
  };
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
  onPreview,
}: {
  label: string;
  value: string;
  options: TrainOption[];
  onChange: (v: string) => void;
  onPreview: (id: string | undefined) => void;
}) {
  return (
    <Select
      value={value}
      onValueChange={(v) => v && onChange(v)}
      onOpenChange={(open) => { if (!open) onPreview(undefined); }}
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
          <SelectItem
            key={o.value}
            value={o.value}
            label={o.label}
            onPointerEnter={(event) => {
              if (event.pointerType !== 'touch') onPreview(o.value);
            }}
            onPointerLeave={() => onPreview(undefined)}
            onPointerCancel={() => onPreview(undefined)}
            onFocus={(event) => {
              if (event.currentTarget.matches(':focus-visible')) onPreview(o.value);
            }}
          >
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

function ScheduleCoverage({ data, today }: { data: Data; today: string }) {
  const formatRange = (start: string, end: string) =>
    coverageDates.formatRange(new Date(start), new Date(end));
  return (
    <>
      <h3>Schedule coverage</h3>
      <ul>
        {data.meta.feeds.map((feed) => {
          const isoDate = (day: string) => day.replace(/^(....)(..)(..)$/, '$1-$2-$3');
          const start = [today, isoDate(feed.serviceFrom)].sort()[1];
          const end = isoDate(feed.serviceThrough);
          return start <= end && <li key={feed.id}>{feed.name} · {formatRange(start, end)}</li>;
        })}
      </ul>
      <p>
        For past dates, the map estimates train times using the same weekday
        52 weeks later when available. Daylight always follows the selected date.
      </p>
    </>
  );
}

export default function Home() {
  const [data, setData] = useState<Data | null>(null),
    [states, setStates] = useState<{ name: string; path: string }[]>([]),
    [error, setError] = useState('');
  const [date, setDate] = useState('2026-09-07'),
    [dark, setDark] = useState(true),
    [ew, setEW] = useState('west'),
    [ns, setNS] = useState('south');
  const today = format(new Date(), 'yyyy-MM-dd');
  const scheduleDate = timetableDate(date, today);
  const [selected, setSelected] = useState(''),
    [picks, setPicks] = useState<Record<string, string>>({}),
    [previewTrainId, setPreviewTrainId] = useState<string>(),
    [pinnedStop, setPinnedStop] = useState<Stop>(),
    [previewStop, setPreviewStop] = useState<Stop>(),
    [about, setAbout] = useState(false);
  const [{ width: mapWidth, height: mapHeight, dpr }, setMapSize] = useState({
    width: 0, height: 0, dpr: 1,
  });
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
      trains: Map<string, Trip>;
      inactiveRoutes: Set<string>;
      station?: string;
    } | null>(null);
  useEffect(() => { setHover(null); }, [data, date, ew, ns]);
  useLayoutEffect(() => {
    const popup = hoverPopup.current;
    if (!hover || !popup) return;
    const gap = 14;
    const width = popup.offsetWidth;
    const height = popup.offsetHeight;
    const right = mapWidth - hover.x - gap;
    const left = hover.x - gap;
    // Keep the track clickable even with a long list of shared routes.
    const x = right >= width + 10 ? hover.x + gap : left - width;
    let y = hover.y - 60;
    if (Math.max(left, right) < width + 10) {
      y = hover.y < mapHeight / 2 ? hover.y + gap : hover.y - height - gap;
    }
    popup.style.left = Math.max(10, Math.min(x, mapWidth - width - 10)) + 'px';
    popup.style.top = Math.max(10, Math.min(y, mapHeight - height - 10)) + 'px';
  }, [hover, mapWidth, mapHeight]);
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
    mapbox = useRef<HTMLDivElement>(null),
    mapLayer = useRef<HTMLDivElement>(null);
  const gestures = useRef(new MapGestures());
  const viewRef = useRef(view);
  const sidebarFit = useRef<{ id: string; points: Sample[]; previous: MapView } | null>(null);
  function updateView(next: MapView) {
    sidebarFit.current = null;
    viewRef.current = next;
    setView(next);
  }
  // The canvas and station labels share one layer. During a pan, view is its
  // painted origin and viewRef tracks the latest position under the pointer.
  function translateLayer(next: MapView) {
    const { scale } = mapFrame(mapWidth, mapHeight);
    const dx = (next.x - view.x) * scale;
    const dy = (next.y - view.y) * scale;
    const distance = Math.max(Math.abs(dx), Math.abs(dy));
    if (distance <= panMargin) {
      mapLayer.current!.style.transform = distance ? `translate3d(${dx}px, ${dy}px, 0)` : '';
    }
    return distance;
  }
  function dragView(next: MapView) {
    sidebarFit.current = null;
    viewRef.current = next;
    // Repaint before a long drag reaches the edge of the extra map area.
    if (next.k !== view.k || translateLayer(next) >= panMargin * 0.8) {
      setView(next);
    }
  }
  function finishDrag() {
    setView(viewRef.current);
  }
  // Keep a sidebar selection fitted through resizes until the user navigates.
  // A map click on a different route keeps the current viewport.
  useLayoutEffect(() => {
    const fit = sidebarFit.current;
    if (!fit) return;
    if (fit.id !== selected) {
      sidebarFit.current = null;
      if (!selected) updateView(fit.previous);
      return;
    }
    const next = fitRoute(fit.points, mapWidth, mapHeight, routePadding(mapbox.current!));
    if (next) {
      viewRef.current = next;
      setView(next);
    }
  }, [selected, mapWidth, mapHeight]);
  useLayoutEffect(() => {
    const box = mapbox.current!;
    function measure() {
      const width = box.clientWidth;
      const height = box.clientHeight;
      const dpr = window.devicePixelRatio || 1;
      setMapSize(previous =>
        previous.width === width && previous.height === height && previous.dpr === dpr
          ? previous
          : { width, height, dpr },
      );
      finishDrag();
    }
    const observer = new ResizeObserver(measure);
    observer.observe(box);
    window.addEventListener('resize', measure);
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', measure);
    };
  }, []);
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
      // Let the info panel scroll normally. Trackpad pinches send Ctrl+wheel.
      if (!event.ctrlKey && event.target instanceof Element && event.target.closest('.about-panel')) return;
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
      finishDrag();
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
        setData(normalizeVancouverTimes(d as Data));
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
            data.routes.map((r) => [r.id, available(data, r.id, scheduleDate, ew, ns)]),
          )
        : {},
    [data, scheduleDate, ew, ns],
  );
  const departures = choices[selected];
  const trip = departures?.find(t => tripKey(t) === picks[selected]) ?? departures?.[0];
  // Keep the picker, itinerary and saved choices on the committed train.
  // The map uses the same path and daylight calculations as a real selection.
  const mapTrip = departures?.find(t => t.id === previewTrainId) ?? trip;
  useEffect(() => { setPreviewTrainId(undefined); }, [selected, date, ew, ns]);
  const route = data?.routes.find((r) => r.id === selected);
  const trainOptions = useMemo(() => {
    if (!data || !choices[selected]) return [];
    return [...choices[selected]]
      .sort((a, b) =>
        localDepartureSeconds(data, a, date) - localDepartureSeconds(data, b, date) ||
        a.number.localeCompare(b.number, undefined, { numeric: true }),
      )
      .map((t) => {
        const origin = data.stops[t.stops[0][0]];
        const destination = data.stops[t.stops.at(-1)![0]];
        const heading = `${t.number} · ${clockTime(serviceEpoch(date, t.timezone), t.stops[0][2], origin.tz)}`;
        const from = endpointLabel(origin);
        const to = endpointLabel(destination);
        return { value: t.id, heading, from, to, label: `${heading} from ${from} to ${to}` };
      });
  }, [data, choices, selected, date]);
  useEffect(() => { setPreviewStop(undefined); }, [trip]);
  const covered = !!data && !!trip && coversDate(data, trip, scheduleDate);
  const scheduled = covered && active(data, trip, scheduleDate);
  const inactive = covered && !scheduled;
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
  const layers = useMemo(() => {
    if (!data) return [];
    const mapPicks = mapTrip && mapTrip !== trip
      ? { ...picks, [selected]: tripKey(mapTrip) }
      : picks;
    return mapTrips(data, scheduleDate, ew, ns, visibleTrips(data, choices, mapPicks));
  }, [data, scheduleDate, ew, ns, choices, picks, selected, mapTrip, trip]);
  const drawn = useMemo<DrawTrip[]>(
    () =>
      !data
        ? []
        : layers.map(({ trip }) => {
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
    [data, layers],
  );
  const inactiveColor = dark ? '#87959f' : '#717d85';
  const mutedColor = dark ? '#53616c' : '#98a1a6';
  const colors = useMemo(
    () =>
      drawn.map((d, i) => {
        if (layers[i].service === 'inactive' || (selected && d.trip !== mapTrip)) return null;
        const passageEpoch = serviceEpoch(date, d.trip.timezone);
        return d.points.map((p) =>
          lightColor(altitude(passageEpoch, p.sec, p.lon, p.lat), dark),
        );
      }),
    [drawn, layers, date, dark, selected, mapTrip],
  );
  // Interpolate between phone and desktop sizes, then scale evenly per zoom doubling.
  const widthFraction = Math.max(0, Math.min(1, (mapWidth - 850) / (1100 - 850)));
  const dotScale = 1 + (maxDotScale - 1) * Math.log(view.k) / Math.log(MAX_MAP_ZOOM);
  const scaledDiameter = (3.5 + 1.5 * widthFraction) * dotScale;
  const scaledThickness = (0.6 + 0.3 * widthFraction) * dotScale;
  const order = useMemo(() => trackDrawOrder(layers, mapTrip), [layers, mapTrip]);
  const stationOwners = useMemo(() => visibleStations(order.map(i => drawn[i])), [order, drawn]);
  const stationIds = useMemo(() => [...stationOwners.keys()], [stationOwners]);
  const stationLights = useMemo(() => {
    const lights = new Map<string, { color: string; description: string }>();
    if (!data) return lights;
    for (const { trip: train, service } of layers) {
      const epoch = serviceEpoch(date, train.timezone);
      train.stops.forEach(([id, arrival, departure], index) => {
        if (stationOwners.get(id) !== train || lights.has(id)) return;
        if (service === 'inactive') {
          lights.set(id, { color: inactiveColor, description: 'No scheduled service' });
          return;
        }
        const { lon, lat } = data.stops[id];
        const elevation = altitude(epoch, index === 0 ? departure : arrival, lon, lat);
        lights.set(id, {
          color: lightColor(elevation, dark),
          description: `${lightName(elevation)} for train ${train.number}`,
        });
      });
    }
    return lights;
  }, [stationOwners, layers, data, date, dark, inactiveColor]);
  const hoverStation = hover?.station && stationLights.get(hover.station);
  const pin = pinnedStop && (data?.stops[pinnedStop.id] ?? pinnedStop);
  const previewPoint = previewStop && stationPoint(previewStop);
  const focusedDiameter = scaledDiameter * focusDotScale;
  const diamondSize = Math.max(13, focusedDiameter + 4);
  const statePaths = useMemo(() => states.map(s => new Path2D(s.path)), [states]);
  useLayoutEffect(() => {
    const el = canvas.current;
    if (!el || !data || !mapWidth || !mapHeight) return;
    // Preserve any movement since this repaint was requested.
    translateLayer(viewRef.current);
    const w = Math.round((mapWidth + 2 * panMargin) * dpr);
    const h = Math.round((mapHeight + 2 * panMargin) * dpr);
    if (el.width !== w) el.width = w;
    if (el.height !== h) el.height = h;
    const c = el.getContext('2d')!;
    c.resetTransform();
    c.clearRect(0, 0, w, h);
    c.save();
    c.scale(dpr, dpr);
    const { scale, ox, oy } = mapFrame(mapWidth, mapHeight);
    c.translate(panMargin + ox + view.x * scale, panMargin + oy + view.y * scale);
    c.scale(scale * view.k, scale * view.k);
    c.fillStyle = dark ? '#17252f' : '#e5ebee';
    c.strokeStyle = dark ? '#34434d' : '#bccbd2';
    c.lineWidth = 0.7 / view.k;
    statePaths.forEach((p) => {
      c.fill(p);
      c.stroke(p);
    });
    c.lineCap = 'round';
    c.lineJoin = 'round';
    for (const idx of order) {
      const { points, trip: train } = drawn[idx];
      const focused = train === mapTrip;
      const lineColors = colors[idx];
      c.globalAlpha = 1;
      c.lineWidth = trackWidth(focused) / view.k;
      if (!lineColors) {
        c.strokeStyle = layers[idx].service === 'inactive' && (!selected || train.route === selected)
          ? inactiveColor : mutedColor;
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
        c.strokeStyle = lineColors[i];
        c.beginPath();
        c.moveTo(points[i - 1].x, points[i - 1].y);
        c.lineTo(points[i].x, points[i].y);
        // Night and full daylight often span hundreds of adjacent samples.
        while (i + 1 < points.length && lineColors[i + 1] === lineColors[i]) {
          i++;
          c.lineTo(points[i].x, points[i].y);
        }
        c.stroke();
      }
    }
    c.globalAlpha = 1;
    const selStops = new Set(mapTrip?.stops.map(([id]) => id));
    const pixel = 1 / (view.k * scale);
    for (const id of stationIds) {
      const s = data.stops[id],
        p = project([s.lon, s.lat])!;
      const focus = selStops.has(id);
      c.globalAlpha = selected && !focus ? 0.22 : 1;
      const routeColor = selected && !focus ? mutedColor : stationLights.get(id)!.color;
      const radius = scaledDiameter * (focus ? focusDotScale : 1) / 2;
      c.beginPath();
      c.arc(p[0], p[1], radius * pixel, 0, Math.PI * 2);
      c.fillStyle = routeColor;
      c.fill();
      c.beginPath();
      c.arc(p[0], p[1], (radius - scaledThickness) * pixel, 0, Math.PI * 2);
      c.fillStyle = dark ? '#17252f' : '#ffffff';
      c.fill();
    }
    c.restore();
  }, [
    drawn,
    layers,
    colors,
    inactiveColor,
    mutedColor,
    data,
    statePaths,
    mapWidth,
    mapHeight,
    dpr,
    view,
    dark,
    selected,
    mapTrip,
    stationIds,
    stationLights,
    order,
    scaledDiameter,
    scaledThickness,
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
  function chooseFromSidebar(id: string) {
    // Fit every path in the picker, including branches and fallback schedules.
    // Ignore inactive extensions that have no train to preview on this date.
    const paths = new Set(choices[id].map(tripPathKey));
    const points = drawn
      .filter(d => d.trip.route === id && paths.has(tripPathKey(d.trip)))
      .flatMap(d => d.points);
    sidebarFit.current = { id, points, previous: viewRef.current };
    choose(id);
    if (window.matchMedia('(max-width: 760px)').matches) {
      setDateExpanded(false);
      mapbox.current?.scrollIntoView({
        block: 'start',
        behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth',
      });
    }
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
    const nearby = order.filter(i =>
      drawn[i].points.some((p) => (p.x - x) ** 2 + (p.y - y) ** 2 < radius * radius),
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
      const owner = drawn.findIndex(({ trip }) => trip === stationOwners.get(station));
      if (owner >= 0) nearby.push(owner);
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
        if (!station || station === hover.station) return;
        anchor = { x: hover.x, y: hover.y };
      }
    }
    const near: string[] = [];
    const trains = new Map<string, Trip>();
    const inactiveRoutes = new Set<string>();
    for (const route of data.routes) {
      const hits = nearby.filter(i => layers[i].trip.route === route.id);
      if (!hits.length) continue;
      const branches = routeBranches(route.name);
      const distance = (p: Sample) => (p.x - x) ** 2 + (p.y - y) ** 2;
      const closest = (i: number) => drawn[i].points.reduce((a, b) => distance(a) < distance(b) ? a : b);
      const top = branches
        ? hits.reduce((a, b) => distance(closest(a)) < distance(closest(b)) ? a : b)
        : hits.at(-1)!;
      near.push(route.id);
      const { trip: train, service } = layers[top];
      if (service === 'inactive') inactiveRoutes.add(route.id);
      // A click on a shared trunk keeps the current train. On a separate
      // branch, select a train that actually serves the clicked track.
      const current = choices[route.id].find(t => tripKey(t) === picks[route.id])
        ?? choices[route.id][0];
      if (!choices[route.id].includes(train)) continue;
      if (branches) {
        const junction = train.stops.find(([id]) => id === branches.junction);
        if (!junction) continue;
        const km = closest(top).km;
        const onBranch = branches.terminals.includes(train.stops[0][0])
          ? km < junction[3]
          : branches.terminals.includes(train.stops.at(-1)![0]) && km > junction[3];
        if (!onBranch) continue;
      } else if (hits.some(i => layers[i].trip === current)) {
        continue;
      }
      trains.set(route.id, train);
    }
    if (!preservePopup) {
      if (!near.length) return choose('');
      if (near.length === 1) return choose(near[0], trains.get(near[0]));
      // Touch and pen users need the chooser because they can't rely on hover.
      if (e.pointerType === 'mouse') {
        const top = clickedTrack(drawn, nearby, x, y, view.k, mapTrip);
        if (top) return choose(top.route, trains.get(top.route));
      }
    }
    const found =
      near.length || station
        ? {
            ...anchor,
            routes: near,
            trains,
            inactiveRoutes,
            station,
          }
        : null;
    setHover((previous) =>
      preservePopup &&
      previous &&
      found &&
      previous.station === found.station &&
      previous.routes.length === found.routes.length &&
      previous.routes.every((id, i) => id === found.routes[i] &&
        previous.trains.get(id) === trains.get(id) &&
        previous.inactiveRoutes.has(id) === inactiveRoutes.has(id))
        ? previous
        : found,
    );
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
                  onClick={() => chooseFromSidebar(r.id)}
                >
                  <span className="route-mark" />
                  <span>{r.name}</span>
                  <ChevronRight size={15} />
                </button>
              ))}
            </div>
          ) : (
            <div key={route.id} className="route-detail" id="route-content" tabIndex={-1}>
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
                    onPreview={setPreviewTrainId}
                    onChange={(v) => {
                      setPicks({
                        ...picks,
                        [selected]: tripKey(
                          choices[selected].find((t) => t.id === v)!,
                        ),
                      });
                    }}
                    options={trainOptions}
                  />
                  <div className="trip-summary">
                    <span>TRAIN {trip.number}</span>
                    <strong>{trip.direction}bound</strong>
                  </div>
                  {inactive ? (
                    <p className="notice">
                      {date < today
                        ? `No train is scheduled for the matching weekday, ${coverageDates.format(new Date(scheduleDate))}.`
                        : 'This train does not run on this date.'}{' '}
                      Times below are for reference.
                    </p>
                  ) : date < today ? (
                    <p className="notice">
                      {scheduled
                        ? `Estimated train times based on the ${coverageDates.format(new Date(scheduleDate))} schedule.`
                        : 'Estimated train times based on a representative timetable.'}
                    </p>
                  ) : !covered && (
                    <p className="notice">
                      Schedule data is unavailable for this date.{' '}
                      Showing a representative timetable to estimate daylight.
                    </p>
                  )}
                  <div className="stop-list">
                    {itinerary.map((row, i) => {
                      const { station, localDay } = row;
                      const detail = `${stationLabel(station)}, ${localDay}, ${row.fullTime}, ${inactive ? 'Inactive' : lightName(row.altitude)}`;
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
                                background: inactive ? inactiveColor : lightColor(row.altitude, dark),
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
            <div className="map-viewport">
              <div className="map-layer" ref={mapLayer}>
                <canvas
                  ref={canvas}
                  style={{
                    inset: -panMargin,
                    width: `calc(100% + ${2 * panMargin}px)`,
                    height: `calc(100% + ${2 * panMargin}px)`,
                  }}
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
                    if (next) dragView(next);
                  }}
                  onPointerUp={(e) => {
                    const next = gestures.current.move(
                      e.pointerId,
                      mapPoint(e.clientX, e.clientY),
                    );
                    if (next) updateView(next);
                    if (gestures.current.up(e.pointerId, viewRef.current)) {
                      hit(e);
                    }
                  }}
                  onPointerCancel={(e) => {
                    gestures.current.up(e.pointerId, viewRef.current, true);
                    finishDrag();
                  }}
                  onLostPointerCapture={(e) => {
                    gestures.current.up(e.pointerId, viewRef.current, true);
                    finishDrag();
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
              </div>
            </div>
            {!data && (
              <div className="map-message" role="status">
                {error || 'Loading Amtrak routes and schedules…'}
              </div>
            )}
            {hover && data && (
              <div ref={hoverPopup} className="map-tooltip">
                {hoverStation && (
                  <strong className="station-header" title={hoverStation.description}>
                    <span className="station-light" style={{ backgroundColor: hoverStation.color }}
                      role="img" aria-label={hoverStation.description} />
                    {stationLabel(data.stops[hover.station!])}
                  </strong>
                )}
                {hover.routes.map((id) => (
                  <button key={id} onClick={() => choose(id, hover.trains.get(id))}>
                    <span>
                      {data.routes.find((r) => r.id === id)?.name}
                      {hover.inactiveRoutes.has(id) && <span className="inactive-label"> · Inactive</span>}
                    </span>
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
              <span>
                <i style={{ background: inactiveColor }} /> Inactive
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
            Gray segments have no scheduled train in the chosen direction.
          </p>
          <p className="mobile-view-note">This map is best viewed on a desktop.</p>
          <h3>Controls</h3>
          <dl className="map-controls-guide">
            <dt>Pan</dt><dd>Drag the map.</dd>
            <dt>Zoom</dt><dd>Scroll, pinch, and double-click.</dd>
            <dt>Routes</dt><dd>Select a route on the map or sidebar to highlight it.</dd>
            <dt>Stations</dt><dd>Hover over a stop in the sidebar to highlight it and click it to pin its label.</dd>
            <dt>Clear focus</dt><dd>Click empty map space or press escape.</dd>
          </dl>
          <h3>Sources</h3>
          <ul>
            <li><a href="https://mobilitydatabase.org/feeds/gtfs/mdb-11" target="_blank" rel="noreferrer">Amtrak schedules and track data</a></li>
            <li><a href="https://goldrunner.com/developer-resources/" target="_blank" rel="noreferrer">Gold Runner schedules and track data</a></li>
            <li><a href="https://github.com/topojson/us-atlas" target="_blank" rel="noreferrer">US Atlas state boundaries</a></li>
            <li><a href="https://github.com/mourner/suncalc" target="_blank" rel="noreferrer">SunCalc daylight calculations</a></li>
          </ul>
          {data && <ScheduleCoverage data={data} today={today} />}
          {data && (
            <p>Schedule data last updated{' '}
              <time dateTime={data.meta.generated.slice(0, 10)}>
                {new Date(data.meta.generated.slice(0, 10)).toLocaleDateString('en-US', {
                  dateStyle: 'long', timeZone: 'UTC',
                })}
              </time>.
            </p>
          )}
          <h3>Other resources</h3>
          <ul>
            <li><a href="https://asm.transitdocs.com" target="_blank" rel="noreferrer">Real-time train locations</a></li>
            <li><a href="https://juckins.net/asmad/" target="_blank" rel="noreferrer">Past Amtrak on-time performance</a></li>
            <li><a href="https://railforless.us" target="_blank" rel="noreferrer">Find Amtrak fares with RailForLess</a></li>
            <li><a href="https://www.amtrak.com/content/dam/projects/dotcom/english/public/documents/Maps/Amtrak-System-Map-020923.pdf" target="_blank" rel="noreferrer">Amtrak system map (PDF)</a></li>
            <li><a href="https://amtrakexplorer.com" target="_blank" rel="noreferrer">Interactive Amtrak system map</a></li>
          </ul>
        </div>
      )}
    </main>
  );
}
