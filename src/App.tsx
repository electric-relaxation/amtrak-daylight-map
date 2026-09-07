import { useMemo, useState } from 'react';
import { GTFSDataProvider } from './contexts/GTFSDataContext';
import USMap from './components/USMap';
import AllRoutesLayer from './components/AllRoutesLayer';
import StopMarkersLayer from './components/StopMarkersLayer';
import DateControls from './components/DateControls';
import DirectionControls from './components/DirectionControls';
import CategoryControls from './components/CategoryControls';
import StopModeControls from './components/StopModeControls';
import ControlPanel from './components/ControlPanel';
import { useAppSettings } from './hooks/useAppSettings';
import { useDarkMode } from './hooks/useDarkMode';
import { useIsMobile } from './hooks/useIsMobile';
import { useGTFSData } from './hooks/useGTFSData';

function AppContent() {
  const {
    settings,
    setSelectedDate,
    setEastWestDirection,
    setNorthSouthDirection,
    toggleCategoryVisibility,
    setStopDisplayMode,
  } = useAppSettings();
  const isDark = useDarkMode();
  const isMobile = useIsMobile();
  const { routes, schedules } = useGTFSData();
  const [isDateDragging, setIsDateDragging] = useState(false);

  // Compute visible stop IDs based on route category visibility
  const visibleStopIds = useMemo(() => {
    const stopIds = new Set<string>();

    for (const route of routes) {
      // Apply same category filter as AllRoutesLayer
      const category = route.category;
      if (category === 'Long-Distance' && !settings.categoryVisibility['Long-Distance']) continue;
      if (category === 'State-Supported' && !settings.categoryVisibility['State-Supported']) continue;
      if (category === 'Northeast Corridor' && !settings.categoryVisibility['Northeast Corridor']) continue;
      if (category === 'Thruway' || category === 'Commuter') continue;

      // Get all schedules for this route and collect stop IDs
      const routeSchedules = schedules.get(route.routeId) || [];
      for (const schedule of routeSchedules) {
        for (const stop of schedule.stops) {
          stopIds.add(stop.stopId);
        }
      }
    }

    return stopIds;
  }, [routes, schedules, settings.categoryVisibility]);

  return (
    <div className="w-full h-full relative">
      {/* Map with US state boundaries */}
      <USMap>
        {/* Route layers with sunlight coloring */}
        <AllRoutesLayer
          selectedDate={settings.selectedDate}
          globalSettings={settings}
          isDateDragging={isDateDragging}
        />
        {/* Stop markers layer */}
        <StopMarkersLayer
          displayMode={settings.stopDisplayMode}
          visibleStopIds={visibleStopIds}
          isDark={isDark}
        />
      </USMap>

        {/* Title */}
        <div style={{ position: 'fixed', top: 16, left: 16, zIndex: 9999, userSelect: 'none', WebkitUserSelect: 'none' }}>
          <h1 style={{
            margin: 0,
            fontSize: 28,
            fontWeight: 'bold',
            color: isDark ? '#9ca3af' : '#4b5563',
            textShadow: isDark ? '0 1px 3px rgba(0,0,0,0.5)' : '0 1px 2px rgba(255,255,255,0.8)',
          }}>
            Amtrak Daylight Map
          </h1>
        </div>

        {/* Control panels container */}
        {isMobile ? (
          /* Mobile: Stack vertically at bottom, full width */
          <div style={{
            position: 'fixed',
            bottom: 0,
            left: 0,
            right: 0,
            zIndex: 9999,
            display: 'flex',
            flexDirection: 'column',
            gap: 8,
            padding: 10,
            paddingBottom: 'max(10px, env(safe-area-inset-bottom))',
            userSelect: 'none',
            WebkitUserSelect: 'none',
          }}>
            {/* Settings panel first (on top when stacked) */}
            <ControlPanel title="Settings" isDark={isDark} defaultExpanded={false}>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
                <CategoryControls
                  categoryVisibility={settings.categoryVisibility}
                  onToggle={toggleCategoryVisibility}
                  isDark={isDark}
                />
                <DirectionControls
                  eastWestDirection={settings.globalEastWestDirection}
                  northSouthDirection={settings.globalNorthSouthDirection}
                  onEastWestChange={setEastWestDirection}
                  onNorthSouthChange={setNorthSouthDirection}
                  isDark={isDark}
                />
                <StopModeControls
                  stopDisplayMode={settings.stopDisplayMode}
                  onChange={setStopDisplayMode}
                  isDark={isDark}
                />
              </div>
            </ControlPanel>

            {/* Date controls panel */}
            <ControlPanel
              title={settings.selectedDate.toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric' }).replace(',', '')}
              isDark={isDark}
              defaultExpanded={true}
            >
              <DateControls
                selectedDate={settings.selectedDate}
                onDateChange={setSelectedDate}
                isDark={isDark}
                onDragChange={setIsDateDragging}
              />
            </ControlPanel>
          </div>
        ) : (
          /* Desktop: Side by side at bottom corners */
          <>
            {/* Date controls panel - bottom left */}
            <div style={{
              position: 'fixed',
              bottom: 10,
              left: 10,
              zIndex: 9999,
              width: 340,
              userSelect: 'none',
              WebkitUserSelect: 'none'
            }}>
              <ControlPanel
                title={settings.selectedDate.toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric' }).replace(',', '')}
                isDark={isDark}
                defaultExpanded={true}
              >
                <DateControls
                  selectedDate={settings.selectedDate}
                  onDateChange={setSelectedDate}
                  isDark={isDark}
                  onDragChange={setIsDateDragging}
                />
              </ControlPanel>
            </div>

            {/* Settings panel - bottom right */}
            <div style={{
              position: 'fixed',
              bottom: 10,
              right: 10,
              zIndex: 9999,
              width: 280,
              userSelect: 'none',
              WebkitUserSelect: 'none',
            }}>
              <ControlPanel title="Settings" isDark={isDark} defaultExpanded={true}>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
                  <CategoryControls
                    categoryVisibility={settings.categoryVisibility}
                    onToggle={toggleCategoryVisibility}
                    isDark={isDark}
                  />
                  <DirectionControls
                    eastWestDirection={settings.globalEastWestDirection}
                    northSouthDirection={settings.globalNorthSouthDirection}
                    onEastWestChange={setEastWestDirection}
                    onNorthSouthChange={setNorthSouthDirection}
                    isDark={isDark}
                  />
                  <StopModeControls
                    stopDisplayMode={settings.stopDisplayMode}
                    onChange={setStopDisplayMode}
                    isDark={isDark}
                  />
                </div>
              </ControlPanel>
            </div>
          </>
        )}
      </div>
  );
}

function App() {
  return (
    <GTFSDataProvider>
      <AppContent />
    </GTFSDataProvider>
  );
}

export default App;
