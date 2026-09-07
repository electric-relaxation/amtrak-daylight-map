import type { Coordinate, SunlightSegment, ProcessedTrip } from '../types';

type WorkerStop = {
  coordinates: Coordinate;
  arrivalTime: string;
  departureTime: string;
  dayOffset: number;
};

type WorkerSchedule = {
  tripId: string;
  shapeId?: string;
  stops: WorkerStop[];
};

type ComputeRequest = {
  requestId: number;
  schedule: WorkerSchedule;
  selectedDateMs: number;
  shapeCoords?: Coordinate[];
  samplePoints: number;
  timeZone: string;
};

type ComputeResponse = {
  requestId: number;
  segments: SunlightSegment[];
};

type SegmentRequest = {
  schedule: ProcessedTrip;
  selectedDate: Date;
  shapeCoords?: Coordinate[];
  samplePoints: number;
  timeZone: string;
};

let worker: Worker | null = null;
let requestIdCounter = 1;
const pending = new Map<number, (segments: SunlightSegment[]) => void>();
const DB_NAME = 'amtrak-sunlight-cache';
const DB_VERSION = 1;
const STORE_NAME = 'segments';
const precomputeQueue: SegmentRequest[] = [];
let precomputeScheduled = false;
let dbPromise: Promise<IDBDatabase> | null = null;

function getWorker(): Worker {
  if (!worker) {
    worker = new Worker(new URL('../workers/sunlightWorker.ts', import.meta.url), {
      type: 'module',
    });
    worker.onmessage = (event: MessageEvent<ComputeResponse>) => {
      const { requestId, segments } = event.data;
      const resolver = pending.get(requestId);
      if (resolver) {
        pending.delete(requestId);
        resolver(segments);
      }
    };
  }
  return worker;
}

function shapeSignature(coords?: Coordinate[]): string {
  if (!coords || coords.length === 0) return 'empty';
  const first = coords[0];
  const last = coords[coords.length - 1];
  return `${coords.length}:${first[0]}:${first[1]}:${last[0]}:${last[1]}`;
}

function getDateKey(date: Date): string {
  return `${date.getUTCFullYear()}-${date.getUTCMonth() + 1}-${date.getUTCDate()}`;
}

function buildCacheKey(params: SegmentRequest): string {
  const { schedule, selectedDate, shapeCoords, samplePoints, timeZone } = params;
  return `${schedule.tripId}|${schedule.shapeId || ''}|${shapeSignature(shapeCoords)}|${getDateKey(selectedDate)}|${samplePoints}|${timeZone}`;
}

function openDB(): Promise<IDBDatabase> {
  if (!dbPromise) {
    dbPromise = new Promise((resolve, reject) => {
      const request = indexedDB.open(DB_NAME, DB_VERSION);
      request.onupgradeneeded = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains(STORE_NAME)) {
          db.createObjectStore(STORE_NAME);
        }
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
  }
  return dbPromise;
}

async function readCachedSegments(key: string): Promise<SunlightSegment[] | null> {
  const db = await openDB();
  return new Promise(resolve => {
    const tx = db.transaction(STORE_NAME, 'readonly');
    const store = tx.objectStore(STORE_NAME);
    const request = store.get(key);
    request.onsuccess = () => resolve(request.result ?? null);
    request.onerror = () => resolve(null);
  });
}

async function writeCachedSegments(key: string, segments: SunlightSegment[]): Promise<void> {
  const db = await openDB();
  await new Promise<void>(resolve => {
    const tx = db.transaction(STORE_NAME, 'readwrite');
    const store = tx.objectStore(STORE_NAME);
    store.put(segments, key);
    tx.oncomplete = () => resolve();
    tx.onerror = () => resolve();
  });
}

function toWorkerSchedule(schedule: ProcessedTrip): WorkerSchedule {
  return {
    tripId: schedule.tripId,
    shapeId: schedule.shapeId,
    stops: schedule.stops.map(stop => ({
      coordinates: stop.coordinates,
      arrivalTime: stop.arrivalTime,
      departureTime: stop.departureTime,
      dayOffset: stop.dayOffset,
    })),
  };
}

export function calculateRouteSegmentsInWorker(params: SegmentRequest): Promise<SunlightSegment[]> {
  const requestId = requestIdCounter++;
  const payload: ComputeRequest = {
    requestId,
    schedule: toWorkerSchedule(params.schedule),
    selectedDateMs: params.selectedDate.getTime(),
    shapeCoords: params.shapeCoords,
    samplePoints: params.samplePoints,
    timeZone: params.timeZone,
  };

  return new Promise(resolve => {
    pending.set(requestId, resolve);
    getWorker().postMessage(payload);
  });
}

export async function getRouteSegments(params: SegmentRequest): Promise<SunlightSegment[]> {
  const cacheKey = buildCacheKey(params);
  const cached = await readCachedSegments(cacheKey);
  if (cached) {
    return cached;
  }
  const segments = await calculateRouteSegmentsInWorker(params);
  void writeCachedSegments(cacheKey, segments);
  return segments;
}

function scheduleIdleWork(cb: (deadline: IdleDeadline) => void): void {
  if ('requestIdleCallback' in window) {
    (window as Window & typeof globalThis).requestIdleCallback(cb, { timeout: 1000 });
  } else {
    setTimeout(() => cb({
      didTimeout: true,
      timeRemaining: () => 0,
    } as IdleDeadline), 0);
  }
}

function runPrecompute(): void {
  if (precomputeQueue.length === 0) {
    precomputeScheduled = false;
    return;
  }

  scheduleIdleWork(async deadline => {
    while (precomputeQueue.length > 0 && (deadline.timeRemaining() > 8 || deadline.didTimeout)) {
      const next = precomputeQueue.shift();
      if (!next) break;
      await getRouteSegments(next);
    }
    runPrecompute();
  });
}

export function precomputeRouteSegments(requests: SegmentRequest[]): void {
  precomputeQueue.push(...requests);
  if (!precomputeScheduled) {
    precomputeScheduled = true;
    runPrecompute();
  }
}
