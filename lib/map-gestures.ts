export const MAX_MAP_ZOOM = 32;

export type MapView = { k: number; x: number; y: number };
export type Point = { x: number; y: number };

export function mapFrame(width: number, height: number) {
  const scale = Math.min(width / 1000, height / 640);
  return { scale, ox: (width - 1000 * scale) / 2, oy: (height - 640 * scale) / 2 };
}

// Route samples are projected map coordinates. The viewport and its insets
// are CSS pixels, independent of the extra canvas area used for dragging.
export function fitRoute(
  points: readonly Point[],
  width: number,
  height: number,
  padding: { left: number; right: number; top: number; bottom: number },
): MapView | null {
  if (!points.length || width <= 0 || height <= 0) return null;
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const { x, y } of points) {
    minX = Math.min(minX, x);
    minY = Math.min(minY, y);
    maxX = Math.max(maxX, x);
    maxY = Math.max(maxY, y);
  }
  const { scale, ox, oy } = mapFrame(width, height);
  const w = width - padding.left - padding.right;
  const h = height - padding.top - padding.bottom;
  if (w <= 0 || h <= 0) return null;
  const k = Math.max(1, Math.min(
    MAX_MAP_ZOOM,
    w / (scale * (maxX - minX)),
    h / (scale * (maxY - minY)),
  ));
  return {
    k,
    x: (padding.left + w / 2 - ox) / scale - k * (minX + maxX) / 2,
    y: (padding.top + h / 2 - oy) / scale - k * (minY + maxY) / 2,
  };
}

const midpoint = (a: Point, b: Point): Point => ({
  x: (a.x + b.x) / 2,
  y: (a.y + b.y) / 2,
});
const distance = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y);

// Keep the geographic point under the cursor/fingers stationary while scaling.
export function zoomAt(
  view: MapView,
  factor: number,
  anchor: Point,
  destination = anchor,
): MapView {
  const k = Math.max(1, Math.min(MAX_MAP_ZOOM, view.k * factor));
  return {
    k,
    x: destination.x - ((anchor.x - view.x) * k) / view.k,
    y: destination.y - ((anchor.y - view.y) * k) / view.k,
  };
}

export class MapGestures {
  private pointers = new Map<number, Point>();
  private baseline: { view: MapView; points: Point[] } | null = null;
  private dragged = false;
  private threshold = 4;

  private rebase(view: MapView) {
    this.baseline = this.pointers.size
      ? { view: { ...view }, points: [...this.pointers.values()].slice(0, 2) }
      : null;
  }
  down(id: number, point: Point, view: MapView, threshold = 4) {
    if (!this.pointers.size) this.dragged = false;
    this.threshold = threshold;
    this.pointers.set(id, point);
    if (this.pointers.size > 1) this.dragged = true;
    this.rebase(view);
  }
  move(id: number, point: Point): MapView | null {
    if (!this.pointers.has(id) || !this.baseline) return null;
    this.pointers.set(id, point);
    const now = [...this.pointers.values()].slice(0, 2),
      start = this.baseline.points,
      view = this.baseline.view;
    if (now.length >= 2 && start.length >= 2) {
      const initialDistance = distance(start[0], start[1]);
      if (initialDistance < 1) return null;
      return zoomAt(
        view,
        distance(now[0], now[1]) / initialDistance,
        midpoint(start[0], start[1]),
        midpoint(now[0], now[1]),
      );
    }
    if (distance(start[0], now[0]) > this.threshold) this.dragged = true;
    if (!this.dragged) return null;
    return {
      ...view,
      x: view.x + now[0].x - start[0].x,
      y: view.y + now[0].y - start[0].y,
    };
  }
  up(id: number, view: MapView, canceled = false): boolean {
    if (!this.pointers.has(id)) return false;
    const tap = !canceled && !this.dragged && this.pointers.size === 1;
    this.pointers.delete(id);
    if (canceled) this.dragged = true;
    // Rebase the remaining finger so lifting one finger after a pinch cannot jump.
    this.rebase(view);
    return tap;
  }
  isPinching() {
    return this.pointers.size >= 2;
  }
  has(id: number) {
    return this.pointers.has(id);
  }
}
