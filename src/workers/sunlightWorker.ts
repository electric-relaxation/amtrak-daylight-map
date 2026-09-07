import * as SunCalc from 'suncalc';
import type { SunlightPhase, SunlightSegment, Coordinate } from '../types';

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

const EARTH_RADIUS_KM = 6371;
const DEFAULT_SAMPLE_POINTS = 100;
const timeZoneFormatterCache = new Map<string, Intl.DateTimeFormat>();
const timeZoneOffsetCache = new Map<string, number>();
const sunTimesCache = new Map<string, SunCalc.GetTimesResult>();
const sunPositionCache = new Map<string, SunCalc.GetPositionResult>();
const segmentCache = new Map<string, SunlightSegment[]>();
const shapeScheduleCache = new Map<string, { coord: Coordinate; time: Date }[]>();
const MAX_CACHE_SIZE = 50_000;

function pruneCache<K, V>(cache: Map<K, V>): void {
  if (cache.size > MAX_CACHE_SIZE) {
    cache.clear();
  }
}

function coordKey(lat: number, lng: number): string {
  const roundedLat = Math.round(lat * 100) / 100;
  const roundedLng = Math.round(lng * 100) / 100;
  return `${roundedLat.toFixed(2)},${roundedLng.toFixed(2)}`;
}

function minuteKey(date: Date): string {
  return `${date.getUTCFullYear()}-${date.getUTCMonth() + 1}-${date.getUTCDate()}T${date.getUTCHours()}:${date.getUTCMinutes()}`;
}

function shapeSignature(coords: Coordinate[]): string {
  if (coords.length === 0) return 'empty';
  const first = coords[0];
  const last = coords[coords.length - 1];
  return `${coords.length}:${first[0]}:${first[1]}:${last[0]}:${last[1]}`;
}

function calculateDistance(coord1: Coordinate, coord2: Coordinate): number {
  const [lat1, lon1] = coord1;
  const [lat2, lon2] = coord2;

  const dLat = (lat2 - lat1) * Math.PI / 180;
  const dLon = (lon2 - lon1) * Math.PI / 180;

  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(lat1 * Math.PI / 180) *
    Math.cos(lat2 * Math.PI / 180) *
    Math.sin(dLon / 2) * Math.sin(dLon / 2);

  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return EARTH_RADIUS_KM * c;
}

function interpolateCoordinate(coord1: Coordinate, coord2: Coordinate, fraction: number): Coordinate {
  const [lat1, lon1] = coord1;
  const [lat2, lon2] = coord2;

  const lat = lat1 + (lat2 - lat1) * fraction;
  const lon = lon1 + (lon2 - lon1) * fraction;

  return [lat, lon];
}

function calculateCumulativeDistances(coordinates: Coordinate[]): number[] {
  const distances: number[] = [0];
  let cumulative = 0;

  for (let i = 1; i < coordinates.length; i++) {
    cumulative += calculateDistance(coordinates[i - 1], coordinates[i]);
    distances.push(cumulative);
  }

  return distances;
}

function getTimeZoneOffsetMinutes(timeZone: string, date: Date): number {
  const cacheKey = `${timeZone}|${date.getTime()}`;
  const cachedOffset = timeZoneOffsetCache.get(cacheKey);
  if (cachedOffset !== undefined) {
    return cachedOffset;
  }

  let formatter = timeZoneFormatterCache.get(timeZone);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat('en-US', {
      timeZone,
      hour12: false,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
    timeZoneFormatterCache.set(timeZone, formatter);
  }

  const parts = formatter.formatToParts(date);
  const getPart = (type: string) => parts.find(p => p.type === type)?.value ?? '00';
  const year = parseInt(getPart('year'), 10);
  const month = parseInt(getPart('month'), 10);
  const day = parseInt(getPart('day'), 10);
  const hours = parseInt(getPart('hour'), 10);
  const minutes = parseInt(getPart('minute'), 10);
  const seconds = parseInt(getPart('second'), 10);

  const asUTC = Date.UTC(year, month - 1, day, hours, minutes, seconds);
  const offsetMinutes = (asUTC - date.getTime()) / 60_000;
  timeZoneOffsetCache.set(cacheKey, offsetMinutes);
  return offsetMinutes;
}

function zonedTimeToUtc(
  dateParts: { year: number; month: number; day: number; hours: number; minutes: number; seconds: number },
  timeZone: string
): Date {
  const utcGuess = Date.UTC(
    dateParts.year,
    dateParts.month - 1,
    dateParts.day,
    dateParts.hours,
    dateParts.minutes,
    dateParts.seconds
  );
  const offsetMinutes = getTimeZoneOffsetMinutes(timeZone, new Date(utcGuess));
  return new Date(utcGuess - offsetMinutes * 60_000);
}

function parseGTFSTime(timeStr: string): { hours: number; minutes: number; seconds: number; dayOffset: number } {
  const parts = timeStr.split(':');
  const totalHours = parseInt(parts[0], 10);
  const minutes = parseInt(parts[1], 10);
  const seconds = parseInt(parts[2], 10);
  const dayOffset = Math.floor(totalHours / 24);
  const hours = totalHours % 24;
  return { hours, minutes, seconds, dayOffset };
}

function gtfsTimeToDate(baseDate: Date, timeString: string, dayOffset: number, timeZone: string): Date {
  const parsed = parseGTFSTime(timeString);
  const baseUtcDate = new Date(Date.UTC(
    baseDate.getUTCFullYear(),
    baseDate.getUTCMonth(),
    baseDate.getUTCDate() + dayOffset
  ));

  return zonedTimeToUtc(
    {
      year: baseUtcDate.getUTCFullYear(),
      month: baseUtcDate.getUTCMonth() + 1,
      day: baseUtcDate.getUTCDate(),
      hours: parsed.hours,
      minutes: parsed.minutes,
      seconds: parsed.seconds,
    },
    timeZone
  );
}

function interpolateTime(time1: Date, time2: Date, fraction: number): Date {
  const millis1 = time1.getTime();
  const millis2 = time2.getTime();
  return new Date(millis1 + (millis2 - millis1) * fraction);
}

function calculateSunlightPhase(coord: Coordinate, time: Date): SunlightPhase {
  const [lat, lng] = coord;
  const timesKey = `${time.getUTCFullYear()}-${time.getUTCMonth() + 1}-${time.getUTCDate()}|${coordKey(lat, lng)}`;
  let times = sunTimesCache.get(timesKey);
  if (!times) {
    times = SunCalc.getTimes(time, lat, lng);
    sunTimesCache.set(timesKey, times);
    pruneCache(sunTimesCache);
  }

  if (time >= times.nightEnd && time < times.sunrise) {
    return 'dawn';
  }
  if (time >= times.sunrise && time < times.sunset) {
    return 'day';
  }
  if (time >= times.sunset && time < times.night) {
    return 'dusk';
  }
  return 'night';
}

function calculateSunlightIntensity(coord: Coordinate, time: Date): number {
  const [lat, lng] = coord;
  const positionKey = `${minuteKey(time)}|${coordKey(lat, lng)}`;
  let sunPosition = sunPositionCache.get(positionKey);
  if (!sunPosition) {
    sunPosition = SunCalc.getPosition(time, lat, lng);
    sunPositionCache.set(positionKey, sunPosition);
    pruneCache(sunPositionCache);
  }

  const altitude = sunPosition.altitude;
  const minAltitude = -18 * Math.PI / 180;
  const maxAltitude = 0;

  if (altitude >= maxAltitude) {
    return 0.5 + 0.5 * (altitude / (Math.PI / 2));
  }

  if (altitude <= minAltitude) {
    return 0;
  }

  const fraction = (altitude - minAltitude) / (maxAltitude - minAltitude);
  return fraction * 0.5;
}

function normalizeShapeDirection(shapeCoords: Coordinate[], stops: WorkerStop[]): Coordinate[] {
  const firstStop = stops[0];
  const lastStop = stops[stops.length - 1];

  let firstStopIndex = 0;
  let lastStopIndex = 0;
  let firstMin = Infinity;
  let lastMin = Infinity;

  for (let i = 0; i < shapeCoords.length; i++) {
    const coord = shapeCoords[i];
    const distToFirst = calculateDistance(firstStop.coordinates, coord);
    if (distToFirst < firstMin) {
      firstMin = distToFirst;
      firstStopIndex = i;
    }

    const distToLast = calculateDistance(lastStop.coordinates, coord);
    if (distToLast < lastMin) {
      lastMin = distToLast;
      lastStopIndex = i;
    }
  }

  if (firstStopIndex > lastStopIndex) {
    return [...shapeCoords].reverse();
  }

  return shapeCoords;
}

function mapShapeToSchedule(
  shapeCoords: Coordinate[],
  schedule: WorkerSchedule,
  baseDate: Date,
  timeZone: string
): { coord: Coordinate; time: Date }[] {
  if (shapeCoords.length === 0 || schedule.stops.length < 2) {
    return [];
  }

  const dateKey = `${baseDate.getUTCFullYear()}-${baseDate.getUTCMonth() + 1}-${baseDate.getUTCDate()}`;
  const cacheKey = `${schedule.tripId}|${schedule.shapeId || ''}|${shapeSignature(shapeCoords)}|${dateKey}|${timeZone}`;
  const cached = shapeScheduleCache.get(cacheKey);
  if (cached) {
    return cached;
  }

  const stops = schedule.stops;
  const result: { coord: Coordinate; time: Date }[] = [];
  const departureTimes = stops.map(stop =>
    gtfsTimeToDate(baseDate, stop.departureTime, stop.dayOffset, timeZone)
  );
  const arrivalTimes = stops.map(stop =>
    gtfsTimeToDate(baseDate, stop.arrivalTime, stop.dayOffset, timeZone)
  );

  const effectiveShapeCoords = normalizeShapeDirection(shapeCoords, stops);
  const shapeCumulativeDistances = calculateCumulativeDistances(effectiveShapeCoords);

  const stopShapeIndices: { stopIndex: number; shapeIndex: number; distance: number }[] = [];
  for (let stopIdx = 0; stopIdx < stops.length; stopIdx++) {
    const stop = stops[stopIdx];
    let minDistance = Infinity;
    let closestShapeIdx = 0;
    for (let shapeIdx = 0; shapeIdx < effectiveShapeCoords.length; shapeIdx++) {
      const dist = calculateDistance(stop.coordinates, effectiveShapeCoords[shapeIdx]);
      if (dist < minDistance) {
        minDistance = dist;
        closestShapeIdx = shapeIdx;
      }
    }
    stopShapeIndices.push({
      stopIndex: stopIdx,
      shapeIndex: closestShapeIdx,
      distance: shapeCumulativeDistances[closestShapeIdx],
    });
  }

  for (let shapeIdx = 0; shapeIdx < effectiveShapeCoords.length; shapeIdx++) {
    const shapeDistance = shapeCumulativeDistances[shapeIdx];
    let beforeStopMapping = stopShapeIndices[0];
    let afterStopMapping = stopShapeIndices[stopShapeIndices.length - 1];

    for (let i = 0; i < stopShapeIndices.length - 1; i++) {
      if (
        stopShapeIndices[i].distance <= shapeDistance &&
        stopShapeIndices[i + 1].distance >= shapeDistance
      ) {
        beforeStopMapping = stopShapeIndices[i];
        afterStopMapping = stopShapeIndices[i + 1];
        break;
      }
    }

    const beforeTime = departureTimes[beforeStopMapping.stopIndex];
    const afterTime = arrivalTimes[afterStopMapping.stopIndex];

    const distanceFraction =
      afterStopMapping.distance > beforeStopMapping.distance
        ? (shapeDistance - beforeStopMapping.distance) /
          (afterStopMapping.distance - beforeStopMapping.distance)
        : 0;

    const interpolatedTime = interpolateTime(beforeTime, afterTime, distanceFraction);

    result.push({
      coord: effectiveShapeCoords[shapeIdx],
      time: interpolatedTime,
    });
  }

  shapeScheduleCache.set(cacheKey, result);
  pruneCache(shapeScheduleCache);
  return result;
}

function calculateRouteSegmentColors(
  schedule: WorkerSchedule,
  selectedDate: Date,
  shapeCoords?: Coordinate[],
  samplePoints: number = DEFAULT_SAMPLE_POINTS,
  timeZone: string = 'America/New_York'
): SunlightSegment[] {
  if (schedule.stops.length < 2) {
    return [];
  }

  const shapeKey = shapeCoords
    ? `${shapeCoords.length}:${shapeCoords[0]?.[0]}:${shapeCoords[0]?.[1]}:${shapeCoords[shapeCoords.length - 1]?.[0]}:${shapeCoords[shapeCoords.length - 1]?.[1]}`
    : 'stops-only';
  const dateKey = `${selectedDate.getUTCFullYear()}-${selectedDate.getUTCMonth() + 1}-${selectedDate.getUTCDate()}`;
  const cacheKey = `${schedule.tripId}|${schedule.shapeId || ''}|${shapeKey}|${dateKey}|${samplePoints}|${timeZone}`;
  const cachedSegments = segmentCache.get(cacheKey);
  if (cachedSegments) {
    return cachedSegments;
  }

  let pathCoords: Coordinate[];
  let timePoints: { coord: Coordinate; time: Date }[];

  if (shapeCoords && shapeCoords.length > 0) {
    pathCoords = normalizeShapeDirection(shapeCoords, schedule.stops);
    timePoints = mapShapeToSchedule(pathCoords, schedule, selectedDate, timeZone);
  } else {
    pathCoords = schedule.stops.map(stop => stop.coordinates);
    timePoints = schedule.stops.map(stop => ({
      coord: stop.coordinates,
      time: gtfsTimeToDate(selectedDate, stop.departureTime, stop.dayOffset, timeZone),
    }));
  }

  if (timePoints.length === 0) {
    return [];
  }

  const cumulativeDistances = calculateCumulativeDistances(pathCoords);
  const totalDistance = cumulativeDistances[cumulativeDistances.length - 1];
  const numSamples = Math.min(samplePoints, pathCoords.length);
  const sampledPoints: { coord: Coordinate; time: Date }[] = [];

  for (let i = 0; i < numSamples; i++) {
    const targetDistance = (i / (numSamples - 1)) * totalDistance;

    let beforeIdx = 0;
    let afterIdx = pathCoords.length - 1;
    for (let j = 0; j < cumulativeDistances.length - 1; j++) {
      if (
        cumulativeDistances[j] <= targetDistance &&
        cumulativeDistances[j + 1] >= targetDistance
      ) {
        beforeIdx = j;
        afterIdx = j + 1;
        break;
      }
    }

    const segmentDistance = cumulativeDistances[afterIdx] - cumulativeDistances[beforeIdx];
    const fraction = segmentDistance > 0
      ? (targetDistance - cumulativeDistances[beforeIdx]) / segmentDistance
      : 0;

    const coord = interpolateCoordinate(pathCoords[beforeIdx], pathCoords[afterIdx], fraction);
    const beforeTimePoint = timePoints[beforeIdx];
    const afterTimePoint = timePoints[afterIdx];
    const time = interpolateTime(beforeTimePoint.time, afterTimePoint.time, fraction);

    sampledPoints.push({ coord, time });
  }

  const segments: SunlightSegment[] = [];
  for (let i = 0; i < sampledPoints.length - 1; i++) {
    const start = sampledPoints[i];
    const end = sampledPoints[i + 1];
    const midCoord = interpolateCoordinate(start.coord, end.coord, 0.5);
    const midTime = interpolateTime(start.time, end.time, 0.5);
    const phase = calculateSunlightPhase(midCoord, midTime);
    const intensity = calculateSunlightIntensity(midCoord, midTime);

    segments.push({
      startCoord: start.coord,
      endCoord: end.coord,
      sunlightPhase: phase,
      sunlightIntensity: intensity,
    });
  }

  segmentCache.set(cacheKey, segments);
  pruneCache(segmentCache);
  return segments;
}

self.onmessage = (event: MessageEvent<ComputeRequest>) => {
  const { requestId, schedule, selectedDateMs, shapeCoords, samplePoints, timeZone } = event.data;
  const selectedDate = new Date(selectedDateMs);
  const segments = calculateRouteSegmentColors(
    schedule,
    selectedDate,
    shapeCoords,
    samplePoints,
    timeZone
  );

  const response: ComputeResponse = { requestId, segments };
  self.postMessage(response);
};
