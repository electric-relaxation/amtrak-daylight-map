import { useMemo } from 'react';
import { Source, Layer } from 'react-map-gl/maplibre';
import type { CircleLayerSpecification, ExpressionSpecification } from 'maplibre-gl';
import { useGTFSData } from '../hooks/useGTFSData';
import { createMajorStopSet } from '../utils/majorStopMatcher';
import type { StopDisplayMode } from '../types';

interface StopMarkersLayerProps {
  displayMode: StopDisplayMode;
  visibleStopIds: Set<string>;
  isDark?: boolean;
}

/**
 * StopMarkersLayer component
 * Renders stop markers on the map based on display mode and route visibility
 */
export default function StopMarkersLayer({
  displayMode,
  visibleStopIds,
  isDark = true,
}: StopMarkersLayerProps) {
  const { stops } = useGTFSData();

  // Get the set of major stop IDs
  const majorStopIds = useMemo(() => createMajorStopSet(stops), [stops]);

  // Build GeoJSON FeatureCollection from stops
  const geojsonData = useMemo(() => {
    if (displayMode === 'none' || visibleStopIds.size === 0) {
      return null;
    }

    const features = Array.from(stops.values())
      .filter(stop => visibleStopIds.has(stop.stop_id))
      .map(stop => ({
        type: 'Feature' as const,
        properties: {
          stopId: stop.stop_id,
          stopName: stop.stop_name,
          isMajor: majorStopIds.has(stop.stop_id),
        },
        geometry: {
          type: 'Point' as const,
          coordinates: [stop.stop_lon, stop.stop_lat],
        },
      }));

    return {
      type: 'FeatureCollection' as const,
      features,
    };
  }, [stops, majorStopIds, displayMode, visibleStopIds]);

  // Filter expression based on display mode
  const filterExpression = useMemo((): ExpressionSpecification | boolean => {
    switch (displayMode) {
      case 'none':
        return ['==', 1, 0] as ExpressionSpecification; // Never show
      case 'major':
        return ['==', ['get', 'isMajor'], true] as ExpressionSpecification;
      case 'all':
        return true; // Show all
      case 'dynamic':
        // Show major at all zooms, others only at zoom >= 5.5
        return [
          'any',
          ['==', ['get', 'isMajor'], true],
          ['>=', ['zoom'], 5.5]
        ] as ExpressionSpecification;
      default:
        return true;
    }
  }, [displayMode]);

  // Circle layer style
  const circleLayer: CircleLayerSpecification = useMemo(() => ({
    id: 'stop-markers',
    type: 'circle',
    source: 'stops',
    filter: filterExpression as ExpressionSpecification,
    paint: {
      // Radius: major stops are larger, scales with zoom
      'circle-radius': [
        'interpolate', ['linear'], ['zoom'],
        3, ['case', ['get', 'isMajor'], 3, 2],
        6, ['case', ['get', 'isMajor'], 5, 3],
        10, ['case', ['get', 'isMajor'], 7, 5],
      ] as ExpressionSpecification,
      // Fill color
      'circle-color': isDark ? '#d1d5db' : '#ffffff',
      // Stroke width: major stops have thicker stroke
      'circle-stroke-width': [
        'case',
        ['get', 'isMajor'], 2,
        1.5
      ] as ExpressionSpecification,
      // Stroke color
      'circle-stroke-color': isDark ? '#1f2937' : '#374151',
      'circle-opacity': 0.9,
    },
  }), [filterExpression, isDark]);

  if (displayMode === 'none' || !geojsonData || geojsonData.features.length === 0) {
    return null;
  }

  return (
    <Source id="stops" type="geojson" data={geojsonData}>
      <Layer {...circleLayer} />
    </Source>
  );
}
