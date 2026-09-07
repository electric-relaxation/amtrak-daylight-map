import { useMemo } from 'react';
import type { StopDisplayMode } from '../types';

interface StopModeControlsProps {
  stopDisplayMode: StopDisplayMode;
  onChange: (mode: StopDisplayMode) => void;
  isDark?: boolean;
}

const MODES: { key: StopDisplayMode; label: string }[] = [
  { key: 'none', label: 'None' },
  { key: 'major', label: 'Major Cities' },
  { key: 'all', label: 'All Stops' },
  { key: 'dynamic', label: 'Dynamic (Zoom)' },
];

export default function StopModeControls({
  stopDisplayMode,
  onChange,
  isDark = true,
}: StopModeControlsProps) {
  const colors = useMemo(() => ({
    text: isDark ? '#e5e7eb' : '#1f2937',
    textMuted: isDark ? '#9ca3af' : '#6b7280',
    radioAccent: '#3b82f6',
  }), [isDark]);

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
      <label style={{
        display: 'block',
        fontSize: 11,
        fontWeight: 500,
        color: colors.textMuted,
        marginBottom: 2,
        textTransform: 'uppercase',
        letterSpacing: '0.5px',
      }}>
        Stop Markers
      </label>
      {MODES.map(({ key, label }) => (
        <label
          key={key}
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: 8,
            cursor: 'pointer',
            fontSize: 13,
            color: colors.text,
          }}
        >
          <input
            type="radio"
            name="stopDisplayMode"
            value={key}
            checked={stopDisplayMode === key}
            onChange={() => onChange(key)}
            style={{
              width: 16,
              height: 16,
              cursor: 'pointer',
              accentColor: colors.radioAccent,
            }}
          />
          {label}
        </label>
      ))}
    </div>
  );
}
