export const MAX_MAP_ZOOM = 32;

export type MapView = { k: number; x: number; y: number };
export type Point = { x: number; y: number };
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
