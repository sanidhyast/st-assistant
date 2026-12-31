import {
  AvailabilityMode,
  AwayMode,
  CallDisposition,
  CallDispositionReason,
  CallSettings,
  ContactCooldown,
  DashboardState,
  EffectiveStatus,
  IncomingEventType,
  ReplyTemplates,
  SharedAssistantSettings,
  SimulatedMessage,
} from './types';

export const APP_TIMEZONE = 'Asia/Kolkata';
export const COOLDOWN_MINUTES = 30;
export const COOLDOWN_MS = COOLDOWN_MINUTES * 60 * 1000;

export const DEFAULT_TEMPLATES: ReplyTemplates = {
  sleeping:
    "Hey! ST is sleeping right now. He should be available around [TIME]. He'll get back to you once he's awake.",
  working:
    "Hey! ST is currently working. He should be available around [TIME]. He'll get back to you when he's free.",
};

export const DEFAULT_CALL_TEMPLATES: ReplyTemplates = {
  sleeping:
    'Hey! I noticed your call. ST is currently sleeping and should be available around [TIME]. Please leave a message.',
  working:
    "Hey! I noticed your call. ST is currently working and should be available around [TIME]. He'll get back to you once he's free.",
};

export const DEFAULT_CALL_SETTINGS: CallSettings = {
  autoReplyCalls: true,
  rejectWhileSleeping: true,
  rejectWhileWorking: true,
  excludedContacts: [],
};

export const DEFAULT_DURATIONS: Record<AwayMode, number> = {
  sleeping: 480, // 8 hours
  working: 120, // 2 hours
};

export function createInitialSettings(): SharedAssistantSettings {
  return {
    selectedMode: 'available',
    startTimeMs: null,
    durationMinutes: DEFAULT_DURATIONS.working,
    endTimeMs: null,
    timerArmed: false,
    customDurationDraft: null,
    lastDurationByMode: { ...DEFAULT_DURATIONS },
    templates: { ...DEFAULT_TEMPLATES },
    callTemplates: { ...DEFAULT_CALL_TEMPLATES },
    callSettings: {
      ...DEFAULT_CALL_SETTINGS,
      excludedContacts: [...DEFAULT_CALL_SETTINGS.excludedContacts],
    },
    whatsappAutomationEnabled: false,
    autoSwitchedNoticeAtMs: null,
  };
}

export function createInitialState(): DashboardState {
  return {
    ...createInitialSettings(),
    cooldowns: {},
    messages: [],
  };
}

export function extractSharedSettings(
  state: SharedAssistantSettings,
): SharedAssistantSettings {
  return {
    selectedMode: state.selectedMode,
    startTimeMs: state.startTimeMs,
    durationMinutes: state.durationMinutes,
    endTimeMs: state.endTimeMs,
    timerArmed: state.timerArmed,
    customDurationDraft: state.customDurationDraft,
    lastDurationByMode: { ...state.lastDurationByMode },
    templates: { ...state.templates },
    callTemplates: { ...state.callTemplates },
    callSettings: {
      ...state.callSettings,
      excludedContacts: [...state.callSettings.excludedContacts],
    },
    whatsappAutomationEnabled: state.whatsappAutomationEnabled,
    autoSwitchedNoticeAtMs: state.autoSwitchedNoticeAtMs,
  };
}

export function normalizeContactKey(name: string): string {
  return name.trim().toLowerCase();
}

export function normalizePhoneDigits(value: string): string {
  return value.replace(/\D/g, '');
}

export function isContactExcludedFromRejection(
  callSettings: CallSettings,
  contactName: string,
  contactNumberOrId?: string,
): boolean {
  const nameKey = normalizeContactKey(contactName);
  const rawDigits = normalizePhoneDigits(contactNumberOrId ?? contactName);

  return callSettings.excludedContacts.some((entry) => {
    const entryKey = normalizeContactKey(entry);
    if (!entryKey) return false;
    if (nameKey && entryKey === nameKey) return true;

    const entryDigits = normalizePhoneDigits(entry);
    if (entryDigits.length >= 6 && rawDigits.length >= 6) {
      return (
        rawDigits === entryDigits ||
        rawDigits.endsWith(entryDigits) ||
        entryDigits.endsWith(rawDigits)
      );
    }
    return false;
  });
}

export function computeEndTimeMs(
  startTimeMs: number,
  durationMinutes: number,
): number {
  const safeMinutes = Math.max(1, Math.round(durationMinutes));
  return startTimeMs + safeMinutes * 60 * 1000;
}

/**
 * Reconciles settings (shared schedule timer) against wall-clock time `nowMs`.
 * Automatically switches to 'available' if an armed away session has ended.
 */
export function reconcileSettings<T extends SharedAssistantSettings>(
  settings: T,
  nowMs: number,
): T {
  if (
    settings.selectedMode !== 'available' &&
    settings.timerArmed &&
    settings.endTimeMs !== null &&
    nowMs >= settings.endTimeMs
  ) {
    return {
      ...settings,
      selectedMode: 'available',
      startTimeMs: null,
      endTimeMs: null,
      timerArmed: false,
      autoSwitchedNoticeAtMs: nowMs,
    };
  }
  return settings;
}

/**
 * Reconciles persisted or current state against wall-clock time `nowMs`.
 * - Automatically switches to 'available' if an armed away session has ended.
 * - Prunes expired per-contact cooldowns.
 */
export function reconcileState(
  state: DashboardState,
  nowMs: number,
): DashboardState {
  let cooldownChanged = false;
  const nextCooldowns: Record<string, ContactCooldown> = {};
  for (const [key, entry] of Object.entries(state.cooldowns)) {
    if (entry.expiresAtMs > nowMs && nowMs - entry.lastReplyAtMs < COOLDOWN_MS) {
      nextCooldowns[key] = entry;
    } else {
      cooldownChanged = true;
    }
  }

  const nextSettings = reconcileSettings(state, nowMs);
  if (nextSettings !== state || cooldownChanged) {
    return {
      ...nextSettings,
      cooldowns: nextCooldowns,
    };
  }

  return state;
}

/**
 * Computes real-time effective status, countdown, and progress.
 */
export function getEffectiveStatus(
  state: Pick<
    SharedAssistantSettings,
    'selectedMode' | 'startTimeMs' | 'durationMinutes' | 'endTimeMs'
  >,
  nowMs: number,
): EffectiveStatus {
  if (state.selectedMode === 'available') {
    return {
      effectiveMode: 'available',
      isScheduledFuture: false,
      isEndTimeInPast: false,
      countdownMs: 0,
      progressPercent: 0,
    };
  }

  const start = state.startTimeMs ?? nowMs;
  const end =
    state.endTimeMs ?? computeEndTimeMs(start, state.durationMinutes);

  if (nowMs < start) {
    return {
      effectiveMode: 'available',
      isScheduledFuture: true,
      isEndTimeInPast: false,
      countdownMs: start - nowMs,
      progressPercent: 0,
    };
  }

  if (nowMs >= end) {
    return {
      effectiveMode: 'available',
      isScheduledFuture: false,
      isEndTimeInPast: true,
      countdownMs: 0,
      progressPercent: 100,
    };
  }

  const total = Math.max(1, end - start);
  const elapsed = nowMs - start;
  const remaining = end - nowMs;

  return {
    effectiveMode: state.selectedMode,
    isScheduledFuture: false,
    isEndTimeInPast: false,
    countdownMs: remaining,
    progressPercent: Math.min(100, Math.max(0, (elapsed / total) * 100)),
  };
}

/**
 * Transitions the owner's selected availability mode.
 */
export function selectAvailabilityMode<T extends SharedAssistantSettings>(
  state: T,
  mode: AvailabilityMode,
  nowMs: number,
): T {
  if (mode === 'available') {
    return {
      ...state,
      selectedMode: 'available',
      startTimeMs: null,
      endTimeMs: null,
      timerArmed: false,
      customDurationDraft: null,
      autoSwitchedNoticeAtMs: null,
    };
  }

  const hasActiveWindow =
    state.selectedMode !== 'available' &&
    state.startTimeMs !== null &&
    state.endTimeMs !== null &&
    state.endTimeMs > nowMs;

  const durationMinutes =
    state.selectedMode === 'available'
      ? state.customDurationDraft ??
        state.lastDurationByMode[mode] ??
        DEFAULT_DURATIONS[mode]
      : state.lastDurationByMode[mode] || state.durationMinutes;

  const startTimeMs = hasActiveWindow
    ? state.startTimeMs!
    : state.startTimeMs ?? nowMs;

  const endTimeMs = computeEndTimeMs(startTimeMs, durationMinutes);

  return {
    ...state,
    selectedMode: mode,
    startTimeMs,
    durationMinutes,
    endTimeMs,
    timerArmed: endTimeMs > nowMs,
    customDurationDraft: null,
    lastDurationByMode: {
      ...state.lastDurationByMode,
      [mode]: durationMinutes,
    },
    autoSwitchedNoticeAtMs: null,
  };
}

/**
 * Updates start time and/or duration.
 */
export function updateSchedule<T extends SharedAssistantSettings>(
  state: T,
  updates: { startTimeMs?: number | null; durationMinutes?: number },
  nowMs: number,
): T {
  const durationMinutes = Math.max(
    1,
    Math.min(1440, Math.round(updates.durationMinutes ?? state.durationMinutes)),
  );

  const nextStartTimeMs =
    updates.startTimeMs !== undefined
      ? updates.startTimeMs
      : state.startTimeMs ?? (state.selectedMode !== 'available' ? nowMs : null);

  const effectiveStart = nextStartTimeMs ?? nowMs;
  const endTimeMs = computeEndTimeMs(effectiveStart, durationMinutes);

  const nextLastDuration = { ...state.lastDurationByMode };
  if (state.selectedMode !== 'available') {
    nextLastDuration[state.selectedMode] = durationMinutes;
  }

  return {
    ...state,
    startTimeMs: nextStartTimeMs,
    durationMinutes,
    endTimeMs: state.selectedMode === 'available' ? null : endTimeMs,
    timerArmed: state.selectedMode !== 'available' && endTimeMs > nowMs,
    customDurationDraft:
      state.selectedMode === 'available' &&
      updates.durationMinutes !== undefined
        ? durationMinutes
        : state.customDurationDraft,
    lastDurationByMode: nextLastDuration,
    autoSwitchedNoticeAtMs: null,
  };
}

export function formatTimeShort(timestampMs: number): string {
  return new Intl.DateTimeFormat('en-IN', {
    hour: 'numeric',
    minute: '2-digit',
    hour12: true,
    timeZone: APP_TIMEZONE,
  })
    .format(new Date(timestampMs))
    .replace(/\b(am|pm)\b/gi, (m) => m.toUpperCase());
}

function getDateKeyInKolkata(timestampMs: number): string {
  return new Intl.DateTimeFormat('en-CA', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    timeZone: APP_TIMEZONE,
  }).format(new Date(timestampMs));
}

export function formatDayLabel(timestampMs: number, nowMs: number): string {
  const targetKey = getDateKeyInKolkata(timestampMs);
  const nowKey = getDateKeyInKolkata(nowMs);

  const [ty, tm, td] = targetKey.split('-').map(Number);
  const [ny, nm, nd] = nowKey.split('-').map(Number);

  const targetUtc = Date.UTC(ty, tm - 1, td);
  const todayUtc = Date.UTC(ny, nm - 1, nd);
  const diffDays = Math.round((targetUtc - todayUtc) / 86_400_000);

  if (diffDays === 0) return 'Today';
  if (diffDays === 1) return 'Tomorrow';
  if (diffDays === -1) return 'Yesterday';

  return new Intl.DateTimeFormat('en-IN', {
    month: 'short',
    day: 'numeric',
    timeZone: APP_TIMEZONE,
  }).format(new Date(timestampMs));
}

export function formatCountdown(ms: number): string {
  const totalSeconds = Math.max(0, Math.ceil(ms / 1000));
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;

  return [hours, minutes, seconds]
    .map((unit) => String(unit).padStart(2, '0'))
    .join(':');
}

export function formatDurationLabel(totalMinutes: number): string {
  const hrs = Math.floor(totalMinutes / 60);
  const mins = totalMinutes % 60;
  if (hrs === 0) return `${mins}m`;
  if (mins === 0) return `${hrs}h`;
  return `${hrs}h ${mins}m`;
}

export function renderReplyTemplate(
  template: string,
  expectedAvailableMs: number,
): string {
  const timeText = formatTimeShort(expectedAvailableMs);
  return template.replace(/\[TIME\]/gi, timeText);
}

/**
 * Evaluates whether an incoming voice or video call should be allowed or rejected.
 */
export function evaluateCallDisposition(
  effectiveMode: AvailabilityMode,
  callSettings: CallSettings,
  contactName: string,
  contactNumberOrId?: string,
): { disposition: CallDisposition; reason: CallDispositionReason } {
  if (effectiveMode === 'available') {
    return { disposition: 'allowed', reason: 'available' };
  }

  if (
    isContactExcludedFromRejection(
      callSettings,
      contactName,
      contactNumberOrId,
    )
  ) {
    return { disposition: 'allowed', reason: 'excluded_contact' };
  }

  const shouldReject =
    effectiveMode === 'sleeping'
      ? callSettings.rejectWhileSleeping
      : callSettings.rejectWhileWorking;

  if (shouldReject) {
    return { disposition: 'rejected', reason: 'auto_rejected' };
  }

  return { disposition: 'allowed', reason: 'rejection_disabled' };
}

/**
 * Simulates an incoming message, voice call, or video call from a contact, respecting:
 * - Current effective availability mode (auto-reconciling expired timers)
 * - Call rejection & contact exclusion settings
 * - Editable message & call reply templates with [TIME] substitution
 * - Shared 30-minute per-contact cooldown across messages, voice calls, and video calls
 */
export function simulateIncomingEvent(
  state: DashboardState,
  eventType: IncomingEventType,
  contactNameRaw: string,
  incomingTextRaw: string,
  nowMs: number,
): { nextState: DashboardState; entry: SimulatedMessage } {
  const reconciled = reconcileState(state, nowMs);
  const effective = getEffectiveStatus(reconciled, nowMs);

  const contactName = contactNameRaw.trim() || 'Unknown Contact';
  const contactKey = normalizeContactKey(contactName);
  const isCall = eventType === 'voice_call' || eventType === 'video_call';
  const defaultCallLabel =
    eventType === 'voice_call'
      ? 'Incoming voice call'
      : eventType === 'video_call'
        ? 'Incoming video call'
        : '';
  const incomingText = incomingTextRaw.trim() || defaultCallLabel;
  const id = `${nowMs}-${Math.random().toString(36).slice(2, 8)}`;

  const callEval = isCall
    ? evaluateCallDisposition(
        effective.effectiveMode,
        reconciled.callSettings,
        contactName,
      )
    : undefined;

  if (effective.effectiveMode === 'available') {
    const entry: SimulatedMessage = {
      id,
      eventType,
      contactKey,
      contactName,
      incomingText,
      timestampMs: nowMs,
      effectiveModeAtTime: 'available',
      outcome: 'suppressed_available',
      replyText: null,
      callDisposition: callEval?.disposition,
      callDispositionReason: callEval?.reason,
    };

    return {
      nextState: {
        ...reconciled,
        messages: [...reconciled.messages, entry],
      },
      entry,
    };
  }

  if (isCall && !reconciled.callSettings.autoReplyCalls) {
    const existingCooldown = reconciled.cooldowns[contactKey];
    const remainingMs =
      existingCooldown && nowMs - existingCooldown.lastReplyAtMs < COOLDOWN_MS
        ? COOLDOWN_MS - (nowMs - existingCooldown.lastReplyAtMs)
        : undefined;

    const entry: SimulatedMessage = {
      id,
      eventType,
      contactKey,
      contactName,
      incomingText,
      timestampMs: nowMs,
      effectiveModeAtTime: effective.effectiveMode,
      outcome: 'suppressed_disabled',
      replyText: null,
      cooldownRemainingMs: remainingMs,
      callDisposition: callEval?.disposition,
      callDispositionReason: callEval?.reason,
    };

    return {
      nextState: {
        ...reconciled,
        messages: [...reconciled.messages, entry],
      },
      entry,
    };
  }

  const existingCooldown = reconciled.cooldowns[contactKey];
  if (
    existingCooldown &&
    nowMs - existingCooldown.lastReplyAtMs < COOLDOWN_MS
  ) {
    const remainingMs = COOLDOWN_MS - (nowMs - existingCooldown.lastReplyAtMs);
    const entry: SimulatedMessage = {
      id,
      eventType,
      contactKey,
      contactName,
      incomingText,
      timestampMs: nowMs,
      effectiveModeAtTime: effective.effectiveMode,
      outcome: 'suppressed_cooldown',
      replyText: null,
      cooldownRemainingMs: remainingMs,
      callDisposition: callEval?.disposition,
      callDispositionReason: callEval?.reason,
    };

    return {
      nextState: {
        ...reconciled,
        messages: [...reconciled.messages, entry],
      },
      entry,
    };
  }

  const awayMode: AwayMode = effective.effectiveMode;
  const expectedAvailableMs =
    reconciled.endTimeMs ??
    computeEndTimeMs(
      reconciled.startTimeMs ?? nowMs,
      reconciled.durationMinutes,
    );

  const templateSource = isCall
    ? reconciled.callTemplates[awayMode]
    : reconciled.templates[awayMode];
  const replyText = renderReplyTemplate(templateSource, expectedAvailableMs);

  const entry: SimulatedMessage = {
    id,
    eventType,
    contactKey,
    contactName,
    incomingText,
    timestampMs: nowMs,
    effectiveModeAtTime: awayMode,
    outcome: 'replied',
    replyText,
    callDisposition: callEval?.disposition,
    callDispositionReason: callEval?.reason,
  };

  const nextCooldown: ContactCooldown = {
    contactKey,
    displayName: contactName,
    lastReplyAtMs: nowMs,
    expiresAtMs: nowMs + COOLDOWN_MS,
    lastEventType: eventType,
  };

  return {
    nextState: {
      ...reconciled,
      cooldowns: {
        ...reconciled.cooldowns,
        [contactKey]: nextCooldown,
      },
      messages: [...reconciled.messages, entry],
    },
    entry,
  };
}

/**
 * Convenience wrapper for simulating incoming text messages.
 */
export function simulateIncomingMessage(
  state: DashboardState,
  contactNameRaw: string,
  incomingTextRaw: string,
  nowMs: number,
): { nextState: DashboardState; entry: SimulatedMessage } {
  return simulateIncomingEvent(
    state,
    'message',
    contactNameRaw,
    incomingTextRaw,
    nowMs,
  );
}

/**
 * Formats a timestamp to `YYYY-MM-DDTHH:mm` in Asia/Kolkata (IST) for `<input type="datetime-local">`.
 */
export function toDateTimeLocalValue(timestampMs: number): string {
  const parts = new Intl.DateTimeFormat('en-GB', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
    timeZone: APP_TIMEZONE,
  }).formatToParts(new Date(timestampMs));

  const map = Object.fromEntries(parts.map((p) => [p.type, p.value]));
  const hour = map.hour === '24' ? '00' : map.hour;
  return `${map.year}-${map.month}-${map.day}T${hour}:${map.minute}`;
}

/**
 * Parses a `YYYY-MM-DDTHH:mm` input string as Asia/Kolkata (+05:30) epoch milliseconds.
 */
export function fromDateTimeLocalValue(value: string): number | null {
  if (!value || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(value)) return null;
  const parsed = new Date(`${value}:00+05:30`).getTime();
  return Number.isFinite(parsed) ? parsed : null;
}
