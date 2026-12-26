// Projected map units, before screen scaling. The tolerance is about 100 m
// on this projection, allowing for small differences in simplified GTFS paths.
const tolerance = 0.02;
const cell = 1;
type Point = { x: number; y: number; km: number };
type Segment = { a: Point; b: Point };
type Train = { stops: [string, number, number, number][] };

// Draw inactive paths underneath the running trains, including shared portions
// of a longer route. Stable sorting keeps the original route order for ties.
const priority = { inactive: 0, estimated: 1, scheduled: 2 };
export function trackDrawOrder<T extends Train>(
  layers: { trip: T; service?: keyof typeof priority }[],
  focused?: T,
) {
  const lengths = layers.map(({ trip }) => trip.stops.at(-1)![3] - trip.stops[0][3]);
  return layers.map((_, index) => index).sort((a, b) =>
    Number(layers[a].trip === focused) - Number(layers[b].trip === focused)
    || priority[layers[a].service ?? 'scheduled'] - priority[layers[b].service ?? 'scheduled']
    || lengths[a] - lengths[b],
  );
}

export function trackWidth(focused: boolean) {
  return focused ? 3.8 : 2.5;
}

// The popup has a generous hit radius. For a direct click, prefer the last
// stroke covering the pointer, then the nearest line if the click just missed.
export function clickedTrack<T>(
  layers: { trip: T; points: Point[] }[],
  nearby: number[],
  x: number,
  y: number,
  zoom: number,
  focused?: T,
) {
  let nearest: T | undefined;
  let best = Infinity;
  for (let i = nearby.length - 1; i >= 0; i--) {
    const { trip, points } = layers[nearby[i]];
    const radius = trackWidth(trip === focused) / (2 * zoom);
    for (let j = 1; j < points.length; j++) {
      const a = points[j - 1], b = points[j];
      const distance = segmentDistance(x, y, a, b);
      if (distance <= radius) return trip;
      if (distance < best) {
        nearest = trip;
        best = distance;
      }
    }
  }
  return nearest;
}

function segmentDistance(x: number, y: number, a: Point, b: Point) {
  const dx = b.x - a.x, dy = b.y - a.y;
  const t = Math.max(0, Math.min(1,
    ((x - a.x) * dx + (y - a.y) * dy) / (dx * dx + dy * dy || 1),
  ));
  return Math.hypot(x - a.x - t * dx, y - a.y - t * dy);
}

function overlaps(point: Point, direction: Segment, other: Segment) {
  const dx = other.b.x - other.a.x,
    dy = other.b.y - other.a.y;
  const sx = direction.b.x - direction.a.x,
    sy = direction.b.y - direction.a.y;
  const length2 = dx * dx + dy * dy;
  if (
    !length2 ||
    (sx * dx + sy * dy) ** 2 < 0.9 * (sx * sx + sy * sy) * length2
  )
    return false; // Crossing tracks do not obscure each other's stops.
  return segmentDistance(point.x, point.y, other.a, other.b) <= tolerance;
}

// Visit tracks from front to back. Look up the stop on its train's actual
// line using the GTFS distance, since a platform coordinate can be offset.
export function visibleStations<T extends Train>(
  layers: { trip: T; points: Point[] }[],
) {
  const owners = new Map<string, T>();
  const grid = new Map<string, Segment[]>();
  for (const { trip, points } of [...layers].reverse()) {
    let index = 1;
    for (const [id, , , km] of trip.stops) {
      if (owners.has(id) || points.length < 2) continue;
      while (index < points.length - 1 && points[index].km < km) index++;
      const a = points[index - 1],
        b = points[index];
      const t = Math.max(0, Math.min(1, (km - a.km) / (b.km - a.km || 1)));
      const point = { x: a.x + t * (b.x - a.x), y: a.y + t * (b.y - a.y), km };
      const above = grid.get(
        `${Math.floor(point.x / cell)},${Math.floor(point.y / cell)}`,
      );
      if (!above?.some((segment) => overlaps(point, { a, b }, segment)))
        owners.set(id, trip);
    }
    for (let i = 1; i < points.length; i++) {
      const a = points[i - 1],
        b = points[i];
      const segment = { a, b };
      for (
        let x = Math.floor((Math.min(a.x, b.x) - tolerance) / cell);
        x <= Math.floor((Math.max(a.x, b.x) + tolerance) / cell);
        x++
      ) {
        for (
          let y = Math.floor((Math.min(a.y, b.y) - tolerance) / cell);
          y <= Math.floor((Math.max(a.y, b.y) + tolerance) / cell);
          y++
        ) {
          const key = `${x},${y}`;
          const bucket = grid.get(key);
          if (bucket) bucket.push(segment);
          else grid.set(key, [segment]);
        }
      }
    }
  }
  return owners;
}
