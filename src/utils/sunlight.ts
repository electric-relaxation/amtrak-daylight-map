import * as SunCalc from 'suncalc';
import { parseGTFSTime } from './gtfsLoader';
import type {
  ProcessedRoute,
  ProcessedTrip,
  Coordinate,
  SunlightPhase,
  SunlightSegment,
} from '../types';

// ============================================================================
// Constants
// ============================================================================

const EARTH_RADIUS_KM = 6371;
const DEFAULT_SAMPLE_POINTS = 100; // Points to sample along the route for smooth gradients
const DEFAULT_AGENCY_TIMEZONE = 'America/New_York';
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

function shapeSignature(coords: Coordinate[]): string {
  if (coords.length === 0) return 'empty';
  const first = coords[0];
  const last = coords[coords.length - 1];
  return `${coords.length}:${first[0]}:${first[1]}:${last[0]}:${last[1]}`;
}

function minuteKey(date: Date): string {
  return `${date.getUTCFullYear()}-${date.getUTCMonth() + 1}-${date.getUTCDate()}T${date.getUTCHours()}:${date.getUTCMinutes()}`;
}

// ============================================================================
// Helper Functions - Distance and Interpolation
// ============================================================================

/**
 * Calculate distance between two coordinates using Haversine formula
 *
 * @param coord1 - First coordinate [lat, lng]
 * @param coord2 - Second coordinate [lat, lng]
 * @returns Distance in kilometers
 */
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

/**
 * Interpolate a coordinate between two points
 *
 * @param coord1 - Start coordinate [lat, lng]
 * @param coord2 - End coordinate [lat, lng]
 * @param fraction - Fraction along the path (0 = coord1, 1 = coord2)
 * @returns Interpolated coordinate
 */
function interpolateCoordinate(
  coord1: Coordinate,
  coord2: Coordinate,
  fraction: number
): Coordinate {
  const [lat1, lon1] = coord1;
  const [lat2, lon2] = coord2;

  const lat = lat1 + (lat2 - lat1) * fraction;
  const lon = lon1 + (lon2 - lon1) * fraction;

  return [lat, lon];
}

/**
 * Calculate cumulative distances along a path
 *
 * @param coordinates - Array of coordinates
 * @returns Array of cumulative distances in km
 */
function calculateCumulativeDistances(coordinates: Coordinate[]): number[] {
  const distances: number[] = [0];
  let cumulative = 0;

  for (let i = 1; i < coordinates.length; i++) {
    cumulative += calculateDistance(coordinates[i - 1], coordinates[i]);
    distances.push(cumulative);
  }

  return distances;
}

/**
 * Convert a date/time in a specific IANA timezone to a UTC Date.
 */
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

/**
 * Get timezone offset minutes at a given instant for an IANA timezone.
 */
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

/**
 * Ensure shape coordinates are ordered in the same direction as the trip stops.
 */
function normalizeShapeDirection(
  shapeCoords: Coordinate[],
  stops: ProcessedTrip['stops']
): Coordinate[] {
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

// ============================================================================
// Helper Functions - Time Conversion
// ============================================================================

/**
 * Convert a GTFS time string and base date to an absolute Date object
 *
 * @param baseDate - The base date (typically the selected date)
 * @param timeString - GTFS time string (HH:MM:SS, can exceed 24:00:00)
 * @param dayOffset - Day offset from parseGTFSTime
 * @returns Absolute Date object
 */
export function gtfsTimeToDate(
  baseDate: Date,
  timeString: string,
  dayOffset: number,
  timeZone: string = DEFAULT_AGENCY_TIMEZONE
): Date {
  const parsed = parseGTFSTime(timeString);
  const baseUtcDate = new Date(Date.UTC(
    baseDate.getFullYear(),
    baseDate.getMonth(),
    baseDate.getDate() + dayOffset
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

/**
 * Interpolate a time between two dates
 *
 * @param time1 - Start time
 * @param time2 - End time
 * @param fraction - Fraction between the times (0 = time1, 1 = time2)
 * @returns Interpolated Date
 */
function interpolateTime(time1: Date, time2: Date, fraction: number): Date {
  const millis1 = time1.getTime();
  const millis2 = time2.getTime();
  return new Date(millis1 + (millis2 - millis1) * fraction);
}

// ============================================================================
// Helper Functions - Sunlight Calculation
// ============================================================================

/**
 * Calculate the sunlight phase at a given location and time
 *
 * @param coord - Coordinate [lat, lng]
 * @param time - Date/time
 * @returns Sunlight phase (day, night, dawn, dusk)
 */
function calculateSunlightPhase(coord: Coordinate, time: Date): SunlightPhase {
  const [lat, lng] = coord;
  const timesKey = `${time.getUTCFullYear()}-${time.getUTCMonth() + 1}-${time.getUTCDate()}|${coordKey(lat, lng)}`;
  let times = sunTimesCache.get(timesKey);
  if (!times) {
    times = SunCalc.getTimes(time, lat, lng);
    sunTimesCache.set(timesKey, times);
    pruneCache(sunTimesCache);
  }

  // Dawn = astronomical dawn (nightEnd) to sunrise
  if (time >= times.nightEnd && time < times.sunrise) {
    return 'dawn';
  }

  // Day = sunrise to sunset
  if (time >= times.sunrise && time < times.sunset) {
    return 'day';
  }

  // Dusk = sunset to astronomical dusk (night)
  if (time >= times.sunset && time < times.night) {
    return 'dusk';
  }

  return 'night';
}

/**
 * Calculate sunlight intensity (0-1) at a given location and time
 *
 * @param coord - Coordinate [lat, lng]
 * @param time - Date/time
 * @returns Intensity value between 0 (darkest) and 1 (brightest)
 */
function calculateSunlightIntensity(coord: Coordinate, time: Date): number {
  const [lat, lng] = coord;
  const positionKey = `${minuteKey(time)}|${coordKey(lat, lng)}`;
  let sunPosition = sunPositionCache.get(positionKey);
  if (!sunPosition) {
    sunPosition = SunCalc.getPosition(time, lat, lng);
    sunPositionCache.set(positionKey, sunPosition);
    pruneCache(sunPositionCache);
  }
  const altitude = sunPosition.altitude; // radians, -π/2 to π/2

  // Convert altitude to intensity
  // When sun is at horizon, altitude = 0
  // When sun is at zenith, altitude = π/2 (90 degrees)
  // When sun is below horizon, altitude is negative

  // Full darkness when sun is 18 degrees below horizon (astronomical twilight)
  const minAltitude = -18 * Math.PI / 180;
  // Full brightness when sun is above horizon
  const maxAltitude = 0;

  if (altitude >= maxAltitude) {
    // Daylight - intensity based on sun height
    // Map 0 to π/2 → 0.5 to 1.0
    return 0.5 + 0.5 * (altitude / (Math.PI / 2));
  }

  if (altitude <= minAltitude) {
    // Full night
    return 0;
  }

  // Twilight - interpolate between 0 and 0.5
  const fraction = (altitude - minAltitude) / (maxAltitude - minAltitude);
  return fraction * 0.5;
}

// ============================================================================
// Main Functions
// ============================================================================

/**
 * Get the train's position at a specific time
 *
 * @param schedule - The train schedule
 * @param targetTime - The time to get position for
 * @param baseDate - The base date for the trip (default is today)
 * @returns Train position with coordinates and nearest stops, or null if not in transit
 *
 * @example
 * ```typescript
 * const schedule = useRouteSchedule('96', 'Emeryville');
 * const position = getTrainPositionAtTime(schedule, new Date(), new Date());
 *
 * if (position) {
 *   console.log(`Train is at ${position.lat}, ${position.lng}`);
 *   console.log(`Between ${position.nearestStops[0]} and ${position.nearestStops[1]}`);
 * }
 * ```
 */
export function getTrainPositionAtTime(
  schedule: ProcessedTrip,
  targetTime: Date,
  baseDate: Date = new Date(),
  timeZone: string = DEFAULT_AGENCY_TIMEZONE
): { lat: number; lng: number; nearestStops: [string, string] } | null {
  const stops = schedule.stops;

  if (stops.length < 2) {
    return null;
  }

  // Convert all stop times to absolute dates
  const stopTimes = stops.map(stop =>
    gtfsTimeToDate(baseDate, stop.departureTime, stop.dayOffset, timeZone)
  );

  const firstDeparture = stopTimes[0];
  const lastArrival = gtfsTimeToDate(
    baseDate,
    stops[stops.length - 1].arrivalTime,
    stops[stops.length - 1].dayOffset,
    timeZone
  );

  // Check if train hasn't departed yet or has already arrived
  if (targetTime < firstDeparture || targetTime > lastArrival) {
    return null;
  }

  // Find the two stops the train is between
  for (let i = 0; i < stops.length - 1; i++) {
    const currentStop = stops[i];
    const nextStop = stops[i + 1];

    const currentTime = gtfsTimeToDate(
      baseDate,
      currentStop.departureTime,
      currentStop.dayOffset,
      timeZone
    );
    const nextTime = gtfsTimeToDate(
      baseDate,
      nextStop.arrivalTime,
      nextStop.dayOffset,
      timeZone
    );

    if (targetTime >= currentTime && targetTime <= nextTime) {
      // Interpolate position between these two stops
      const totalDuration = nextTime.getTime() - currentTime.getTime();
      const elapsedDuration = targetTime.getTime() - currentTime.getTime();
      const fraction = totalDuration > 0 ? elapsedDuration / totalDuration : 0;

      const position = interpolateCoordinate(currentStop.coordinates, nextStop.coordinates, fraction);

      return {
        lat: position[0],
        lng: position[1],
        nearestStops: [currentStop.stopName, nextStop.stopName],
      };
    }
  }

  // If we're at a stop (exact match), return the stop's position
  for (let i = 0; i < stops.length; i++) {
    const stopTime = stopTimes[i];
    if (Math.abs(targetTime.getTime() - stopTime.getTime()) < 60000) { // Within 1 minute
      const stop = stops[i];
      const nextStopName = i < stops.length - 1 ? stops[i + 1].stopName : stop.stopName;
      return {
        lat: stop.coordinates[0],
        lng: stop.coordinates[1],
        nearestStops: [stop.stopName, nextStopName],
      };
    }
  }

  return null;
}

/**
 * Map shape coordinates to schedule times by interpolating between stops
 *
 * @param shapeCoords - Array of shape coordinates
 * @param schedule - The train schedule
 * @param baseDate - The base date for the trip
 * @returns Array of coordinate-time pairs
 *
 * @example
 * ```typescript
 * const shapeCoords = [[40.7, -74.0], [40.8, -73.9], ...];
 * const timePoints = mapShapeToSchedule(shapeCoords, schedule, new Date());
 * ```
 */
export function mapShapeToSchedule(
  shapeCoords: Coordinate[],
  schedule: ProcessedTrip,
  baseDate: Date = new Date(),
  timeZone: string = DEFAULT_AGENCY_TIMEZONE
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

  // Calculate cumulative distances along the shape
  const shapeCumulativeDistances = calculateCumulativeDistances(effectiveShapeCoords);

  // For each stop, find the closest point on the shape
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

  // Now interpolate times for each shape point
  for (let shapeIdx = 0; shapeIdx < effectiveShapeCoords.length; shapeIdx++) {
    const shapeDistance = shapeCumulativeDistances[shapeIdx];

    // Find which two stops this shape point is between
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

    // Interpolate time based on distance along the shape
    const beforeStop = stops[beforeStopMapping.stopIndex];
    const afterStop = stops[afterStopMapping.stopIndex];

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

/**
 * Calculate sunlight-colored segments for a route
 *
 * @param route - The processed route
 * @param schedule - The train schedule
 * @param selectedDate - The date of travel
 * @param shapeCoords - Optional shape coordinates (if not provided, falls back to stop coordinates)
 * @param samplePoints - Number of points to sample (default 100)
 * @returns Array of sunlight segments for rendering
 *
 * @example
 * ```typescript
 * const route = useRoute('96');
 * const schedule = useRouteSchedule('96', 'Emeryville');
 * const segments = calculateRouteSegmentColors(route, schedule, new Date(), shapeCoords);
 *
 * // Render segments on map with different colors based on sunlightPhase
 * segments.forEach(segment => {
 *   const color = segment.sunlightPhase === 'day' ? 'yellow' :
 *                 segment.sunlightPhase === 'night' ? 'blue' :
 *                 segment.sunlightPhase === 'dawn' ? 'orange' : 'purple';
 *   // Draw line from segment.startCoord to segment.endCoord with color
 * });
 * ```
 */
export function calculateRouteSegmentColors(
  _route: ProcessedRoute,
  schedule: ProcessedTrip,
  selectedDate: Date,
  shapeCoords?: Coordinate[],
  samplePoints: number = DEFAULT_SAMPLE_POINTS,
  timeZone: string = DEFAULT_AGENCY_TIMEZONE
): SunlightSegment[] {
  if (schedule.stops.length < 2) {
    console.warn('Schedule must have at least 2 stops');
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

  // Use shape coordinates if provided, otherwise fall back to stop coordinates
  let pathCoords: Coordinate[];
  let timePoints: { coord: Coordinate; time: Date }[];

  if (shapeCoords && shapeCoords.length > 0) {
    // Use shape coordinates with interpolated times (ensure direction matches stops)
    pathCoords = normalizeShapeDirection(shapeCoords, schedule.stops);
    timePoints = mapShapeToSchedule(pathCoords, schedule, selectedDate, timeZone);
  } else {
    // Fall back to stop coordinates
    pathCoords = schedule.stops.map(stop => stop.coordinates);
    timePoints = schedule.stops.map(stop => ({
      coord: stop.coordinates,
      time: gtfsTimeToDate(selectedDate, stop.departureTime, stop.dayOffset, timeZone),
    }));
  }

  if (timePoints.length === 0) {
    console.warn('No time points available for sunlight calculation');
    return [];
  }

  // Sample points evenly along the path
  const cumulativeDistances = calculateCumulativeDistances(pathCoords);
  const totalDistance = cumulativeDistances[cumulativeDistances.length - 1];

  // Determine how many points to sample (either use samplePoints or actual coords if fewer)
  const numSamples = Math.min(samplePoints, pathCoords.length);
  const sampledPoints: { coord: Coordinate; time: Date }[] = [];

  for (let i = 0; i < numSamples; i++) {
    const targetDistance = (i / (numSamples - 1)) * totalDistance;

    // Find the two path points this target distance is between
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

    // Interpolate coordinate
    const segmentDistance = cumulativeDistances[afterIdx] - cumulativeDistances[beforeIdx];
    const fraction = segmentDistance > 0
      ? (targetDistance - cumulativeDistances[beforeIdx]) / segmentDistance
      : 0;

    const coord = interpolateCoordinate(pathCoords[beforeIdx], pathCoords[afterIdx], fraction);

    // Interpolate time using the time points
    const beforeTimePoint = timePoints[beforeIdx];
    const afterTimePoint = timePoints[afterIdx];
    const time = interpolateTime(beforeTimePoint.time, afterTimePoint.time, fraction);

    sampledPoints.push({ coord, time });
  }

  // Create segments from the sampled points
  const segments: SunlightSegment[] = [];

  for (let i = 0; i < sampledPoints.length - 1; i++) {
    const start = sampledPoints[i];
    const end = sampledPoints[i + 1];

    // Calculate sunlight at the midpoint for this segment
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

/**
 * Get sunlight information for a specific coordinate and time
 * Useful for tooltips and debugging
 *
 * @param coord - Coordinate [lat, lng]
 * @param time - Date/time
 * @returns Sunlight phase and intensity
 */
export function getSunlightInfo(coord: Coordinate, time: Date): {
  phase: SunlightPhase;
  intensity: number;
  sunTimes: SunCalc.GetTimesResult;
} {
  const [lat, lng] = coord;
  const phase = calculateSunlightPhase(coord, time);
  const intensity = calculateSunlightIntensity(coord, time);
  const sunTimes = SunCalc.getTimes(time, lat, lng);

  return {
    phase,
    intensity,
    sunTimes,
  };
}
