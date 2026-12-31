import { describe, expect, it } from 'vitest';
import {
  COOLDOWN_MS,
  createInitialState,
  DEFAULT_CALL_TEMPLATES,
  DEFAULT_TEMPLATES,
  formatCountdown,
  formatTimeShort,
  getEffectiveStatus,
  reconcileState,
  selectAvailabilityMode,
  simulateIncomingEvent,
  simulateIncomingMessage,
  updateSchedule,
} from './engine';
import { loadDashboardState, saveDashboardState } from './storage';

function createMemoryStorage() {
  const map = new Map<string, string>();
  return {
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => {
      map.set(key, value);
    },
  };
}

describe('ST Assistant engine & persistence', () => {
  const baseNow = new Date(2026, 11, 31, 6, 0, 0).getTime();

  it('starts in available mode with exact default message and call templates', () => {
    const state = createInitialState();
    expect(state.selectedMode).toBe('available');
    expect(state.templates.sleeping).toBe(
      "Hey! ST is sleeping right now. He should be available around [TIME]. He'll get back to you once he's awake.",
    );
    expect(state.templates.working).toBe(
      "Hey! ST is currently working. He should be available around [TIME]. He'll get back to you when he's free.",
    );
    expect(state.callTemplates.sleeping).toBe(
      'Hey! I noticed your call. ST is currently sleeping and should be available around [TIME]. Please leave a message.',
    );
    expect(state.callTemplates.working).toBe(
      "Hey! I noticed your call. ST is currently working and should be available around [TIME]. He'll get back to you once he's free.",
    );
  });

  it('calculates expected availability, countdown, and auto-switches to available on end', () => {
    let state = createInitialState();
    state = selectAvailabilityMode(state, 'working', baseNow);
    state = updateSchedule(state, { durationMinutes: 90 }, baseNow);

    expect(state.endTimeMs).toBe(baseNow + 90 * 60_000);

    const mid = getEffectiveStatus(state, baseNow + 30 * 60_000);
    expect(mid.effectiveMode).toBe('working');
    expect(formatCountdown(mid.countdownMs)).toBe('01:00:00');

    const expired = reconcileState(state, baseNow + 90 * 60_000);
    expect(expired.selectedMode).toBe('available');
    expect(expired.endTimeMs).toBeNull();
    expect(expired.autoSwitchedNoticeAtMs).toBe(baseNow + 90 * 60_000);
  });

  it('handles future-scheduled start times accurately', () => {
    let state = createInitialState();
    const futureStart = baseNow + 60 * 60_000;
    state = updateSchedule(
      state,
      { startTimeMs: futureStart, durationMinutes: 120 },
      baseNow,
    );
    state = selectAvailabilityMode(state, 'sleeping', baseNow);

    const beforeStart = getEffectiveStatus(state, baseNow + 15 * 60_000);
    expect(beforeStart.effectiveMode).toBe('available');
    expect(beforeStart.isScheduledFuture).toBe(true);
    expect(formatCountdown(beforeStart.countdownMs)).toBe('00:45:00');

    const during = getEffectiveStatus(state, futureStart + 30 * 60_000);
    expect(during.effectiveMode).toBe('sleeping');
    expect(during.isScheduledFuture).toBe(false);
    expect(formatCountdown(during.countdownMs)).toBe('01:30:00');
  });

  it('allows calls and sends no auto-reply in available mode', () => {
    const state = createInitialState();
    const voice = simulateIncomingEvent(state, 'voice_call', 'Alex', '', baseNow);
    expect(voice.entry.callDisposition).toBe('allowed');
    expect(voice.entry.callDispositionReason).toBe('available');
    expect(voice.entry.outcome).toBe('suppressed_available');
    expect(voice.entry.replyText).toBeNull();

    const video = simulateIncomingEvent(
      voice.nextState,
      'video_call',
      'Maya',
      '',
      baseNow + 1000,
    );
    expect(video.entry.callDisposition).toBe('allowed');
    expect(video.entry.outcome).toBe('suppressed_available');
    expect(Object.keys(video.nextState.cooldowns)).toHaveLength(0);
  });

  it('enforces call rejection toggles, excluded contacts, and autoReplyCalls toggle', () => {
    let state = createInitialState();
    state = {
      ...state,
      callSettings: {
        autoReplyCalls: true,
        rejectWhileSleeping: true,
        rejectWhileWorking: false,
        excludedContacts: ['Mom'],
      },
    };
    state = selectAvailabilityMode(state, 'sleeping', baseNow);
    state = updateSchedule(state, { durationMinutes: 480 }, baseNow);
    const expectedTime = formatTimeShort(state.endTimeMs!);

    // Regular contact voice call while sleeping -> rejected + call auto-reply sent
    const alexCall = simulateIncomingEvent(state, 'voice_call', 'Alex', '', baseNow);
    state = alexCall.nextState;
    expect(alexCall.entry.callDisposition).toBe('rejected');
    expect(alexCall.entry.callDispositionReason).toBe('auto_rejected');
    expect(alexCall.entry.outcome).toBe('replied');
    expect(alexCall.entry.replyText).toBe(
      DEFAULT_CALL_TEMPLATES.sleeping.replace('[TIME]', expectedTime),
    );

    // Excluded contact (case-insensitive) video call while sleeping -> allowed + call auto-reply sent
    const momCall = simulateIncomingEvent(state, 'video_call', 'mom', '', baseNow + 2000);
    state = momCall.nextState;
    expect(momCall.entry.callDisposition).toBe('allowed');
    expect(momCall.entry.callDispositionReason).toBe('excluded_contact');
    expect(momCall.entry.outcome).toBe('replied');

    // Working mode with rejectWhileWorking: false and autoReplyCalls: false
    state = selectAvailabilityMode(state, 'working', baseNow + 5000);
    state = {
      ...state,
      callSettings: {
        ...state.callSettings,
        autoReplyCalls: false,
      },
    };
    const samCall = simulateIncomingEvent(
      state,
      'voice_call',
      'Sam',
      '',
      baseNow + 10_000,
    );
    expect(samCall.entry.callDisposition).toBe('allowed');
    expect(samCall.entry.callDispositionReason).toBe('rejection_disabled');
    expect(samCall.entry.outcome).toBe('suppressed_disabled');
    expect(samCall.entry.replyText).toBeNull();
  });

  it('maintains a shared 30-minute per-contact cooldown across messages, voice calls, and video calls', () => {
    let state = createInitialState();
    state = selectAvailabilityMode(state, 'working', baseNow);
    state = updateSchedule(state, { durationMinutes: 120 }, baseNow);
    const expectedTime = formatTimeShort(state.endTimeMs!);

    // 1. Alex sends incoming message -> gets message auto-reply
    const msg1 = simulateIncomingMessage(state, 'Alex', 'Hey?', baseNow);
    state = msg1.nextState;
    expect(msg1.entry.outcome).toBe('replied');
    expect(msg1.entry.replyText).toBe(
      DEFAULT_TEMPLATES.working.replace('[TIME]', expectedTime),
    );

    // 2. Alex makes a voice call 10m later -> rejected, NO auto-reply due to shared cooldown
    const call1 = simulateIncomingEvent(
      state,
      'voice_call',
      'alex',
      '',
      baseNow + 10 * 60_000,
    );
    state = call1.nextState;
    expect(call1.entry.callDisposition).toBe('rejected');
    expect(call1.entry.outcome).toBe('suppressed_cooldown');
    expect(call1.entry.cooldownRemainingMs).toBe(20 * 60_000);

    // 3. Maya makes a video call at 10m -> separate contact, gets call auto-reply
    const mayaVideo = simulateIncomingEvent(
      state,
      'video_call',
      'Maya',
      '',
      baseNow + 10 * 60_000,
    );
    state = mayaVideo.nextState;
    expect(mayaVideo.entry.outcome).toBe('replied');
    expect(mayaVideo.entry.replyText).toBe(
      DEFAULT_CALL_TEMPLATES.working.replace('[TIME]', expectedTime),
    );

    // 4. Maya sends a message 5m later (t=15m) -> suppressed by cooldown started by her video call
    const mayaMsg = simulateIncomingMessage(
      state,
      'Maya',
      'Did you see my call?',
      baseNow + 15 * 60_000,
    );
    state = mayaMsg.nextState;
    expect(mayaMsg.entry.outcome).toBe('suppressed_cooldown');
    expect(mayaMsg.entry.cooldownRemainingMs).toBe(25 * 60_000);

    // 5. Alex makes a video call right at 30m -> cooldown expired, receives call auto-reply
    const alexVideoAfter = simulateIncomingEvent(
      state,
      'video_call',
      'Alex',
      '',
      baseNow + COOLDOWN_MS,
    );
    expect(alexVideoAfter.entry.outcome).toBe('replied');
  });

  it('persists call settings, call templates, cooldowns, and events in LocalStorage', () => {
    const storage = createMemoryStorage();
    let state = createInitialState();
    state = {
      ...state,
      callSettings: {
        autoReplyCalls: false,
        rejectWhileSleeping: false,
        rejectWhileWorking: true,
        excludedContacts: ['Mom', 'Boss'],
      },
      callTemplates: {
        ...state.callTemplates,
        working: 'Custom call reply until [TIME]',
      },
    };
    state = selectAvailabilityMode(state, 'working', baseNow);
    state = updateSchedule(state, { durationMinutes: 60 }, baseNow);
    state = simulateIncomingEvent(
      state,
      'video_call',
      'Sam',
      '',
      baseNow + 1000,
    ).nextState;

    saveDashboardState(state, storage);

    const reloaded = loadDashboardState(storage, baseNow + 20 * 60_000);
    expect(reloaded.selectedMode).toBe('working');
    expect(reloaded.callSettings).toEqual(state.callSettings);
    expect(reloaded.callTemplates.working).toBe('Custom call reply until [TIME]');
    expect(reloaded.messages).toHaveLength(1);
    expect(reloaded.messages[0].eventType).toBe('video_call');
    expect(reloaded.messages[0].callDisposition).toBe('rejected');

    const reloadedAfter = loadDashboardState(storage, baseNow + 65 * 60_000);
    expect(reloadedAfter.selectedMode).toBe('available');
    expect(reloadedAfter.callSettings.excludedContacts).toEqual(['Mom', 'Boss']);
  });
});
