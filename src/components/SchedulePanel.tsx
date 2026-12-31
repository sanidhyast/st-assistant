import { CalendarClock, RotateCcw } from 'lucide-react';
import {
  computeEndTimeMs,
  formatCountdown,
  formatDayLabel,
  formatDurationLabel,
  formatTimeShort,
  fromDateTimeLocalValue,
  toDateTimeLocalValue,
} from '../engine';
import { DashboardState, EffectiveStatus } from '../types';

interface SchedulePanelProps {
  state: DashboardState;
  effective: EffectiveStatus;
  nowMs: number;
  onUpdateSchedule: (updates: {
    startTimeMs?: number | null;
    durationMinutes?: number;
  }) => void;
}

const DURATION_PRESETS = [
  { label: '15m', minutes: 15 },
  { label: '30m', minutes: 30 },
  { label: '1h', minutes: 60 },
  { label: '2h', minutes: 120 },
  { label: '4h', minutes: 240 },
  { label: '8h', minutes: 480 },
];

export function SchedulePanel({
  state,
  effective,
  nowMs,
  onUpdateSchedule,
}: SchedulePanelProps) {
  const effectiveStartMs = state.startTimeMs ?? nowMs;
  const computedEndMs = computeEndTimeMs(
    effectiveStartMs,
    state.durationMinutes,
  );
  const hours = Math.floor(state.durationMinutes / 60);
  const minutes = state.durationMinutes % 60;

  const handleHoursChange = (nextHoursRaw: string) => {
    const parsed = Math.max(0, Math.min(24, Number(nextHoursRaw) || 0));
    const nextTotal = Math.max(1, Math.min(1440, parsed * 60 + minutes));
    onUpdateSchedule({ durationMinutes: nextTotal });
  };

  const handleMinutesChange = (nextMinutesRaw: string) => {
    const parsed = Math.max(0, Math.min(59, Number(nextMinutesRaw) || 0));
    const nextTotal = Math.max(1, Math.min(1440, hours * 60 + parsed));
    onUpdateSchedule({ durationMinutes: nextTotal });
  };

  return (
    <section className="card" aria-label="Schedule settings">
      <div className="card-header">
        <div className="card-title-group">
          <CalendarClock size={17} color="#9ca3af" />
          <div>
            <h3 className="card-title">Schedule &amp; Duration</h3>
            <p className="card-subtitle">
              Choose start time and duration to calculate expected availability
            </p>
          </div>
        </div>
        <button
          type="button"
          className="ghost-btn"
          onClick={() => onUpdateSchedule({ startTimeMs: nowMs })}
        >
          <RotateCcw size={12} />
          Set Start to Now
        </button>
      </div>

      <div className="field-grid">
        <div className="field">
          <div className="field-label-row">
            <label className="field-label" htmlFor="start-time-input">
              Start Time
            </label>
          </div>
          <input
            id="start-time-input"
            type="datetime-local"
            className="input mono"
            value={toDateTimeLocalValue(effectiveStartMs)}
            onChange={(e) => {
              const parsed = fromDateTimeLocalValue(e.target.value);
              if (parsed !== null) {
                onUpdateSchedule({ startTimeMs: parsed });
              }
            }}
          />
        </div>

        <div className="field">
          <div className="field-label-row">
            <span className="field-label">Duration</span>
            <span className="field-label mono">
              {formatDurationLabel(state.durationMinutes)}
            </span>
          </div>
          <div className="duration-inputs">
            <div className="unit-input-wrap">
              <input
                aria-label="Duration hours"
                type="number"
                min={0}
                max={24}
                className="input mono"
                value={hours}
                onChange={(e) => handleHoursChange(e.target.value)}
              />
              <span className="unit-suffix">hr</span>
            </div>
            <div className="unit-input-wrap">
              <input
                aria-label="Duration minutes"
                type="number"
                min={0}
                max={59}
                className="input mono"
                value={minutes}
                onChange={(e) => handleMinutesChange(e.target.value)}
              />
              <span className="unit-suffix">min</span>
            </div>
          </div>
        </div>
      </div>

      <div className="chip-row" aria-label="Duration presets">
        {DURATION_PRESETS.map((preset) => (
          <button
            key={preset.minutes}
            type="button"
            className={`chip-btn mono ${
              state.durationMinutes === preset.minutes ? 'active' : ''
            }`}
            onClick={() => onUpdateSchedule({ durationMinutes: preset.minutes })}
          >
            {preset.label}
          </button>
        ))}
      </div>

      <div className="schedule-summary-bar">
        <div>
          <div className="summary-metric-label">Expected Availability</div>
          <div className="summary-metric-value mono" data-testid="expected-time">
            {formatTimeShort(computedEndMs)} · {formatDayLabel(computedEndMs, nowMs)}
          </div>
        </div>

        <div style={{ textAlign: 'right' }}>
          <div className="summary-metric-label">
            {state.selectedMode === 'available'
              ? 'Preview Countdown'
              : effective.isScheduledFuture
                ? 'Starts In'
                : 'Remaining'}
          </div>
          <div className="summary-metric-value mono">
            {state.selectedMode === 'available'
              ? formatCountdown(Math.max(0, computedEndMs - effectiveStartMs))
              : effective.isEndTimeInPast
                ? '00:00:00'
                : formatCountdown(effective.countdownMs)}
          </div>
        </div>
      </div>

      {state.selectedMode !== 'available' && effective.isEndTimeInPast && (
        <div className="warning-banner">
          <span>
            End time ({formatTimeShort(computedEndMs)}) is in the past. Increase
            duration or reset start time to Now.
          </span>
          <button
            type="button"
            className="ghost-btn"
            onClick={() => onUpdateSchedule({ startTimeMs: nowMs })}
          >
            Reset to Now
          </button>
        </div>
      )}
    </section>
  );
}
