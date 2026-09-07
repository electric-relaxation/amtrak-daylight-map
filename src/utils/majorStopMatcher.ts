import type { GTFSStop } from '../types';
import majorStopsRaw from '../data/major_stops.txt?raw';

/**
 * Parse the comma-separated city names from major_stops.txt
 */
function parseMajorCities(): string[] {
  return majorStopsRaw
    .split(',')
    .map(s => s.trim())
    .filter(s => s.length > 0);
}

/**
 * Normalize a stop or city name for fuzzy matching.
 * Handles common suffixes and known typos in the source data.
 */
function normalizeName(name: string): string {
  return name
    .toLowerCase()
    // Remove common station suffixes
    .replace(/\s+(amtrak\s*)?(station|transportation center|union station|depot|terminal).*$/i, '')
    // Handle known typos in major_stops.txt
    .replace(/washinton/i, 'washington')
    .replace(/cincinatti/i, 'cincinnati')
    // Remove "dc" suffix for Washington
    .replace(/washington\s*dc/i, 'washington')
    // Handle multi-word cities - normalize spacing
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Create a Set of stop IDs that match the major cities list.
 * Uses fuzzy matching: a stop matches if its normalized name
 * starts with or contains the normalized city name.
 */
export function createMajorStopSet(
  allStops: Map<string, GTFSStop>
): Set<string> {
  const cities = parseMajorCities();
  const normalizedCities = cities.map(normalizeName);
  const majorStopIds = new Set<string>();

  for (const stop of allStops.values()) {
    const normalizedStopName = normalizeName(stop.stop_name);

    for (const cityName of normalizedCities) {
      // Match if stop name starts with city name, or city name is contained in stop name
      if (normalizedStopName.startsWith(cityName) ||
          normalizedStopName.includes(cityName)) {
        majorStopIds.add(stop.stop_id);
        break;
      }
    }
  }

  return majorStopIds;
}
