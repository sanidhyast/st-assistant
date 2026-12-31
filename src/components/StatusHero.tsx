import { Briefcase, CheckCircle2, Moon, X } from 'lucide-react';
import {
  formatCountdown,
  formatDayLabel,
  formatDurationLabel,
  formatTimeShort,
} from '../engine';
import { AvailabilityMode, DashboardState, EffectiveStatus } from '../types';

interface StatusHeroProps {
  state: DashboardState;
  effective: EffectiveStatus;
  nowMs: number;
  onSelectMode: (mode: AvailabilityMode) => void;
  onDismissNotice: () => void;
  onStartNow: () => void;
}

const MODE_OPTIONS: Array<{
  mode: AvailabilityMode;
  label: string;
  desc: string;
  icon: typeof CheckCircle2;
}> = [
  {
    mode: 'available',
    label: 'Available',
    desc: 'No auto-replies sent',
    icon: CheckCircle2,
  },
  {
    mode: 'sleeping',
    label: 'Sleeping',
    desc: 'Sleep reply + timer',
    icon: Moon,
  },
  {
    mode: 'working',
    label: 'Working',
    desc: 'Focus reply + timer',
    icon: Briefcase,
  },
];

export function StatusHero({
  state,
  effective,
  nowMs,
  onSelectMode,
  onDismissNotice,
  onStartNow,
}: StatusHeroProps) {
  const displayMode = effective.effectiveMode;
  const modeLabel =
    displayMode === 'available'
      ? 'Available'
      : displayMode === 'sleeping'
        ? 'Sleeping'
        : 'Working';

  const expectedAvailableMs = state.endTimeMs;

  let description =
    'ST is free right now. Incoming messages do not trigger automatic replies.';
  if (effective.isScheduledFuture && state.startTimeMs && expectedAvailableMs) {
    const scheduledLabel =
      state.selectedMode === 'sleeping' ? 'Sleeping' : 'Working';
    description = `Currently Available. ${scheduledLabel} is scheduled for ${formatTimeShort(
      state.startTimeMs,
    )} (${formatDayLabel(state.startTimeMs, nowMs)}) until ${formatTimeShort(
      expectedAvailableMs,
    )}.`;
  } else if (displayMode === 'sleeping') {
    description =
      'Sleep mode is active. First-time or post-cooldown contacts receive your sleeping auto-reply.';
  } else if (displayMode === 'working') {
    description =
      'Deep work mode is active. Contacts receive your working auto-reply (30m cooldown per contact).';
  }

  return (
    <section
      className="card status-hero"
      data-mode={displayMode}
      aria-label="Availability status"
    >
      <div className="hero-top">
        <div>
          <span className={`status-badge ${displayMode}`}>
            <span className="pulse-dot" />
            {effective.isScheduledFuture ? 'Available · Scheduled' : modeLabel}
          </span>
          <h2 className="hero-mode-title">{modeLabel}</h2>
          <p className="hero-description">{description}</p>
        </div>

        <div className="hero-countdown-box">
          {state.selectedMode !== 'available' &&
          !effective.isEndTimeInPast &&
          expectedAvailableMs ? (
            <>
              <div className="countdown-label">
                {effective.isScheduledFuture
                  ? `Starts ${state.selectedMode} in`
                  : 'Available in'}
              </div>
              <div className="countdown-digits mono" data-testid="live-countdown">
                {formatCountdown(effective.countdownMs)}
              </div>
              <div className="countdown-sub">
                Expected free at{' '}
                <strong className="mono">
                  {formatTimeShort(expectedAvailableMs)}
                </strong>{' '}
                · {formatDayLabel(expectedAvailableMs, nowMs)}
              </div>
            </>
          ) : (
            <>
              <div className="countdown-label">Live Timer</div>
              <div className="countdown-digits mono">--:--:--</div>
              <div className="countdown-sub">Ready for incoming messages</div>
            </>
          )}
        </div>
      </div>

      {displayMode !== 'available' && expectedAvailableMs && state.startTimeMs && (
        <div className="hero-progress-wrap">
          <div className="progress-track">
            <div
              className={`progress-fill ${displayMode}`}
              style={{ width: `${effective.progressPercent.toFixed(1)}%` }}
            />
          </div>
          <div className="hero-meta-row">
            <span>
              Started {formatTimeShort(state.startTimeMs)} ·{' '}
              {formatDurationLabel(state.durationMinutes)}
            </span>
            <span>Auto-switches to Available at {formatTimeShort(expectedAvailableMs)}</span>
          </div>
        </div>
      )}

      {effective.isScheduledFuture && (
        <div className="warning-banner">
          <span>
            Scheduled session hasn&apos;t started yet ({state.selectedMode}).
          </span>
          <button type="button" className="ghost-btn" onClick={onStartNow}>
            Start Now
          </button>
        </div>
      )}

      {state.autoSwitchedNoticeAtMs && state.selectedMode === 'available' && (
        <div className="notice-banner" role="status">
          <span>
            Timer completed at {formatTimeShort(state.autoSwitchedNoticeAtMs)} —
            automatically switched back to Available.
          </span>
          <button
            type="button"
            className="ghost-btn"
            onClick={onDismissNotice}
            aria-label="Dismiss notice"
          >
            <X size={13} />
          </button>
        </div>
      )}

      <div className="mode-selector-grid" role="group" aria-label="Select availability mode">
        {MODE_OPTIONS.map(({ mode, label, desc, icon: Icon }) => {
          const isSelected = state.selectedMode === mode;
          return (
            <button
              key={mode}
              type="button"
              className={`mode-btn ${isSelected ? `active-${mode}` : ''}`}
              aria-pressed={isSelected}
              onClick={() => onSelectMode(mode)}
            >
              <div className="mode-btn-top">
                <span className="mode-btn-name">{label}</span>
                <Icon size={17} />
              </div>
              <span className="mode-btn-desc">{desc}</span>
            </button>
          );
        })}
      </div>
    </section>
  );
}
