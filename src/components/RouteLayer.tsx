import { useMemo, useEffect, useRef, useState } from 'react';
import { Source, Layer } from 'react-map-gl/maplibre';
import type { LineLayerSpecification, ExpressionSpecification } from 'maplibre-gl';
import { useGTFSData } from '../hooks/useGTFSData';
import type { ProcessedRoute, ProcessedTrip, SunlightPhase, SunlightSegment } from '../types';
import { getRouteSegments } from '../utils/sunlightWorkerClient';

interface RouteLayerProps {
  route: ProcessedRoute;
  schedule: ProcessedTrip;
  selectedDate: Date;
  isDateDragging?: boolean;
  isVisible?: boolean;
}

/**
 * Get color based on sunlight phase and intensity
 */
function getSunlightColor(phase: SunlightPhase, intensity: number): string {
  const clampedIntensity = Math.max(0, Math.min(1, intensity));

  switch (phase) {
    case 'dawn': {
      const dawnRed = Math.floor(168 + (255 - 168) * clampedIntensity);
      const dawnGreen = Math.floor(85 + (100 - 85) * clampedIntensity);
      const dawnBlue = Math.floor(247 - 247 * clampedIntensity);
      return `rgb(${dawnRed}, ${dawnGreen}, ${dawnBlue})`;
    }

    case 'day': {
      const dayRed = Math.floor(200 + (255 - 200) * clampedIntensity);
      const dayGreen = Math.floor(180 + (215 - 180) * clampedIntensity);
      const dayBlue = 0;
      return `rgb(${dayRed}, ${dayGreen}, ${dayBlue})`;
    }

    case 'dusk': {
      const duskRed = 255;
      const duskGreen = Math.floor(100 + (149 - 100) * clampedIntensity);
      const duskBlue = 0;
      return `rgb(${duskRed}, ${duskGreen}, ${duskBlue})`;
    }

    case 'night':
      return 'rgba(0, 77, 153, 1)';

    default:
      return 'rgb(128, 128, 128)';
  }
}

/**
 * RouteLayer component
 * Renders a single train route on the map with sunlight-based gradient coloring using MapLibre
 */
const RouteLayer = ({
  route,
  schedule,
  selectedDate,
  isDateDragging = false,
  isVisible = true,
}: RouteLayerProps) => {
  const { rawData } = useGTFSData();
  const agencyTimezone = useMemo(() => {
    const agencies = rawData?.agencies ?? [];
    return (
      agencies.find(a => a.agency_id === '51')?.agency_timezone ||
      agencies[0]?.agency_timezone ||
      'America/New_York'
    );
  }, [rawData?.agencies]);

  // Get actual shape coordinates from GTFS data
  const shapeCoords = useMemo(() => {
    if (!schedule.shapeId || !rawData?.shapes) {
      return undefined;
    }

    return rawData.shapes
      .filter(s => s.shape_id === schedule.shapeId)
      .sort((a, b) => a.shape_pt_sequence - b.shape_pt_sequence)
      .map(s => [s.shape_pt_lat, s.shape_pt_lon] as [number, number]);
  }, [schedule.shapeId, rawData?.shapes]);

  const normalizedShapeCoords = useMemo(() => {
    if (!shapeCoords || shapeCoords.length === 0) return shapeCoords;
    if (schedule.stops.length < 2) return shapeCoords;

    const firstStop = schedule.stops[0];
    const lastStop = schedule.stops[schedule.stops.length - 1];

    let firstIdx = 0;
    let lastIdx = 0;
    let firstMin = Infinity;
    let lastMin = Infinity;

    for (let i = 0; i < shapeCoords.length; i++) {
      const [lat, lon] = shapeCoords[i];
      const dFirst =
        Math.abs(firstStop.coordinates[0] - lat) +
        Math.abs(firstStop.coordinates[1] - lon);
      if (dFirst < firstMin) {
        firstMin = dFirst;
        firstIdx = i;
      }

      const dLast =
        Math.abs(lastStop.coordinates[0] - lat) +
        Math.abs(lastStop.coordinates[1] - lon);
      if (dLast < lastMin) {
        lastMin = dLast;
        lastIdx = i;
      }
    }

    if (firstIdx > lastIdx) {
      return [...shapeCoords].reverse();
    }

    return shapeCoords;
  }, [shapeCoords, schedule.stops]);

  const requestRef = useRef(0);
  const [segments, setSegments] = useState<SunlightSegment[]>([]);
  const samplePoints = isDateDragging ? 40 : 100;

  // Calculate sunlight segments in worker
  useEffect(() => {
    let isActive = true;
    const requestId = ++requestRef.current;
    getRouteSegments({
      schedule,
      selectedDate,
      shapeCoords,
      samplePoints,
      timeZone: agencyTimezone,
    }).then(result => {
      if (isActive && requestId === requestRef.current) {
        setSegments(result);
      }
    });

    return () => {
      isActive = false;
    };
  }, [schedule, selectedDate, shapeCoords, agencyTimezone, samplePoints]);

  // Create GeoJSON LineString from full route geometry (stable regardless of sampling)
  const geojsonData = useMemo(() => {
    const coords = normalizedShapeCoords && normalizedShapeCoords.length > 0
      ? normalizedShapeCoords
      : schedule.stops.map(stop => stop.coordinates);

    if (coords.length < 2) return null;

    const coordinates: [number, number][] = coords.map(coord => [coord[1], coord[0]]);

    return {
      type: 'Feature' as const,
      properties: {
        routeId: route.routeId,
        routeName: route.routeName,
      },
      geometry: {
        type: 'LineString' as const,
        coordinates,
      },
    };
  }, [normalizedShapeCoords, schedule.stops, route.routeId, route.routeName]);

  // Build the line-gradient expression for MapLibre
  const lineGradient = useMemo((): ExpressionSpecification | undefined => {
    if (segments.length === 0) return undefined;

    // Build gradient stops: position (0-1) and color
    const stops: (number | string)[] = [];

    for (let i = 0; i < segments.length; i++) {
      const segment = segments[i];
      const position = i / segments.length;
      const color = getSunlightColor(segment.sunlightPhase, segment.sunlightIntensity);

      stops.push(position);
      stops.push(color);
    }

    // Add final position
    const lastSegment = segments[segments.length - 1];
    stops.push(1);
    stops.push(getSunlightColor(lastSegment.sunlightPhase, lastSegment.sunlightIntensity));

    return [
      'interpolate',
      ['linear'],
      ['line-progress'],
      ...stops
    ] as ExpressionSpecification;
  }, [segments]);

  // Layer style for the route line
  const lineLayer: LineLayerSpecification = useMemo(() => ({
    id: `route-${route.routeId}`,
    type: 'line',
    source: `route-source-${route.routeId}`,
    layout: {
      'line-cap': 'round',
      'line-join': 'round',
    },
    paint: {
      'line-width': 5,
      'line-opacity': isVisible ? 0.9 : 0,
      ...(lineGradient ? { 'line-gradient': lineGradient } : { 'line-color': '#888888' }),
    },
  }), [route.routeId, isVisible, lineGradient]);

  if (!isVisible || !schedule || schedule.stops.length < 2 || !geojsonData) {
    return null;
  }

  return (
    <Source
      id={`route-source-${route.routeId}`}
      type="geojson"
      data={geojsonData}
      lineMetrics={true} // Required for line-gradient
    >
      <Layer {...lineLayer} />
    </Source>
  );
};

export default RouteLayer;
