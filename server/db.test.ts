import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { COOLDOWN_MS, createInitialSettings, selectAvailabilityMode } from '../src/engine';
import { AssistantDatabase } from './db';

const tempDirs: string[] = [];

function createTempDb(): AssistantDatabase {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'st-assistant-test-'));
  tempDirs.push(dir);
  return new AssistantDatabase(path.join(dir, 'test.db'));
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      // Ignore Windows handle release delay
    }
  }
});

describe('AssistantDatabase SQLite store & race prevention', () => {
  const baseNow = new Date('2026-12-31T06:00:00+05:30').getTime();

  it('persists settings across database reopens and reconciles expired timers', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'st-assistant-reopen-'));
    tempDirs.push(dir);
    const dbPath = path.join(dir, 'st.db');

    const db1 = new AssistantDatabase(dbPath);
    let settings = createInitialSettings();
    expect(settings.whatsappAutomationEnabled).toBe(false);

    settings = {
      ...selectAvailabilityMode(settings, 'sleeping', baseNow),
      whatsappAutomationEnabled: true,
    };
    db1.saveSettings(settings, baseNow);
    db1.close();

    // Reopen 1 hour later -> still sleeping
    const db2 = new AssistantDatabase(dbPath);
    const mid = db2.getSettings(baseNow + 60 * 60_000);
    expect(mid.selectedMode).toBe('sleeping');
    expect(mid.whatsappAutomationEnabled).toBe(true);
    db2.close();

    // Reopen 9 hours later -> automatically returned to available
    const db3 = new AssistantDatabase(dbPath);
    const expired = db3.getSettings(baseNow + 9 * 60 * 60_000);
    expect(expired.selectedMode).toBe('available');
    db3.close();
  });

  it('atomically reserves shared 30m cooldowns, blocks duplicates, and rolls back on failure', () => {
    const db = createTempDb();

    // 1. First message reserves cooldown
    const res1 = db.tryReserveCooldown(
      'msg:1',
      '919800000001@c.us',
      'Alex',
      'message',
      baseNow,
    );
    expect(res1.status).toBe('reserved');

    // 2. Duplicate event ID is ignored
    const dup = db.tryReserveCooldown(
      'msg:1',
      '919800000001@c.us',
      'Alex',
      'message',
      baseNow + 500,
    );
    expect(dup.status).toBe('duplicate');

    // 3. Call from same contact 10m later hits shared cooldown
    const callInCooldown = db.tryReserveCooldown(
      'call:1',
      '919800000001@c.us',
      'Alex',
      'voice_call',
      baseNow + 10 * 60_000,
    );
    expect(callInCooldown).toEqual({
      status: 'cooldown',
      remainingMs: 20 * 60_000,
    });

    // 4. Separate contact succeeds and rolls back cleanly if send fails
    const resMaya = db.tryReserveCooldown(
      'call:2',
      '919800000002@c.us',
      'Maya',
      'video_call',
      baseNow + 10 * 60_000,
    );
    expect(resMaya.status).toBe('reserved');
    if (resMaya.status === 'reserved') {
      db.rollbackCooldownReservation('919800000002@c.us', resMaya.previousRow);
    }

    // After rollback, Maya is no longer blocked by cooldown
    const mayaRetry = db.tryReserveCooldown(
      'call:3',
      '919800000002@c.us',
      'Maya',
      'video_call',
      baseNow + 10 * 60_000 + 1000,
    );
    expect(mayaRetry.status).toBe('reserved');

    // 5. After 30m, Alex can receive another reply
    const afterCooldown = db.tryReserveCooldown(
      'msg:2',
      '919800000001@c.us',
      'Alex',
      'message',
      baseNow + COOLDOWN_MS,
    );
    expect(afterCooldown.status).toBe('reserved');

    db.close();
  });

  it('stores metadata-only activity logs without private chat bodies', () => {
    const db = createTempDb();
    db.addActivityLog({
      id: 'evt-1',
      timestampMs: baseNow,
      eventType: 'voice_call',
      contactLabel: 'Mom',
      effectiveMode: 'sleeping',
      outcome: 'replied',
      replySent: true,
      callDisposition: 'allowed',
      callDispositionReason: 'excluded_contact',
      details: 'Excluded contact — call allowed; sent sleeping call reply',
    });

    const logs = db.getActivityLogs(10);
    expect(logs).toHaveLength(1);
    expect(logs[0].contactLabel).toBe('Mom');
    expect(logs[0].callDisposition).toBe('allowed');
    db.close();
  });
});
