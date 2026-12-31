import {
  createInitialState,
  DEFAULT_CALL_SETTINGS,
  DEFAULT_CALL_TEMPLATES,
  DEFAULT_DURATIONS,
  DEFAULT_TEMPLATES,
  reconcileState,
} from './engine';
import { DashboardState, SimulatedMessage } from './types';

export const STORAGE_KEY = 'st_assistant_dashboard_v1';

function normalizeStoredMessages(rawMessages: unknown): SimulatedMessage[] {
  if (!Array.isArray(rawMessages)) return [];
  return rawMessages
    .filter((item): item is SimulatedMessage => Boolean(item && typeof item === 'object'))
    .map((item) => ({
      ...item,
      eventType:
        item.eventType === 'voice_call' ||
        item.eventType === 'video_call' ||
        item.eventType === 'message'
          ? item.eventType
          : 'message',
    }));
}

export function loadDashboardState(
  storage: Pick<Storage, 'getItem'> | undefined = typeof window !== 'undefined'
    ? window.localStorage
    : undefined,
  nowMs: number = Date.now(),
): DashboardState {
  const fallback = createInitialState();
  if (!storage) return fallback;

  try {
    const raw = storage.getItem(STORAGE_KEY);
    if (!raw) return fallback;

    const parsed = JSON.parse(raw) as Partial<DashboardState>;
    if (!parsed || typeof parsed !== 'object') return fallback;

    const selectedMode =
      parsed.selectedMode === 'sleeping' ||
      parsed.selectedMode === 'working' ||
      parsed.selectedMode === 'available'
        ? parsed.selectedMode
        : 'available';

    const endTimeMs =
      typeof parsed.endTimeMs === 'number' ? parsed.endTimeMs : null;

    const merged: DashboardState = {
      selectedMode,
      startTimeMs:
        typeof parsed.startTimeMs === 'number' ? parsed.startTimeMs : null,
      durationMinutes:
        typeof parsed.durationMinutes === 'number' && parsed.durationMinutes > 0
          ? parsed.durationMinutes
          : DEFAULT_DURATIONS.working,
      endTimeMs,
      timerArmed:
        typeof parsed.timerArmed === 'boolean'
          ? parsed.timerArmed
          : selectedMode !== 'available' && endTimeMs !== null,
      customDurationDraft:
        typeof parsed.customDurationDraft === 'number' &&
        parsed.customDurationDraft > 0
          ? parsed.customDurationDraft
          : null,
      lastDurationByMode: {
        sleeping:
          typeof parsed.lastDurationByMode?.sleeping === 'number' &&
          parsed.lastDurationByMode.sleeping > 0
            ? parsed.lastDurationByMode.sleeping
            : DEFAULT_DURATIONS.sleeping,
        working:
          typeof parsed.lastDurationByMode?.working === 'number' &&
          parsed.lastDurationByMode.working > 0
            ? parsed.lastDurationByMode.working
            : DEFAULT_DURATIONS.working,
      },
      templates: {
        sleeping:
          typeof parsed.templates?.sleeping === 'string'
            ? parsed.templates.sleeping
            : DEFAULT_TEMPLATES.sleeping,
        working:
          typeof parsed.templates?.working === 'string'
            ? parsed.templates.working
            : DEFAULT_TEMPLATES.working,
      },
      callTemplates: {
        sleeping:
          typeof parsed.callTemplates?.sleeping === 'string'
            ? parsed.callTemplates.sleeping
            : DEFAULT_CALL_TEMPLATES.sleeping,
        working:
          typeof parsed.callTemplates?.working === 'string'
            ? parsed.callTemplates.working
            : DEFAULT_CALL_TEMPLATES.working,
      },
      callSettings: {
        autoReplyCalls:
          typeof parsed.callSettings?.autoReplyCalls === 'boolean'
            ? parsed.callSettings.autoReplyCalls
            : DEFAULT_CALL_SETTINGS.autoReplyCalls,
        rejectWhileSleeping:
          typeof parsed.callSettings?.rejectWhileSleeping === 'boolean'
            ? parsed.callSettings.rejectWhileSleeping
            : DEFAULT_CALL_SETTINGS.rejectWhileSleeping,
        rejectWhileWorking:
          typeof parsed.callSettings?.rejectWhileWorking === 'boolean'
            ? parsed.callSettings.rejectWhileWorking
            : DEFAULT_CALL_SETTINGS.rejectWhileWorking,
        excludedContacts: Array.isArray(parsed.callSettings?.excludedContacts)
          ? parsed.callSettings.excludedContacts.filter(
              (c): c is string => typeof c === 'string' && c.trim().length > 0,
            )
          : [...DEFAULT_CALL_SETTINGS.excludedContacts],
      },
      whatsappAutomationEnabled:
        typeof parsed.whatsappAutomationEnabled === 'boolean'
          ? parsed.whatsappAutomationEnabled
          : false,
      cooldowns:
        parsed.cooldowns && typeof parsed.cooldowns === 'object'
          ? parsed.cooldowns
          : {},
      messages: normalizeStoredMessages(parsed.messages),
      autoSwitchedNoticeAtMs:
        typeof parsed.autoSwitchedNoticeAtMs === 'number'
          ? parsed.autoSwitchedNoticeAtMs
          : null,
    };

    return reconcileState(merged, nowMs);
  } catch {
    return fallback;
  }
}

export function saveDashboardState(
  state: DashboardState,
  storage: Pick<Storage, 'setItem'> | undefined = typeof window !== 'undefined'
    ? window.localStorage
    : undefined,
): void {
  if (!storage) return;
  try {
    storage.setItem(STORAGE_KEY, JSON.stringify(state));
  } catch {
    // Ignore storage quota errors in restricted browsing modes
  }
}
