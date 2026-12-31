import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  COOLDOWN_MS,
  createInitialSettings,
  DEFAULT_CALL_SETTINGS,
  DEFAULT_CALL_TEMPLATES,
  DEFAULT_DURATIONS,
  DEFAULT_TEMPLATES,
  reconcileSettings,
} from '../src/engine';
import {
  CallDisposition,
  CallDispositionReason,
  ContactCooldown,
  IncomingEventType,
  LiveActivityOutcome,
  SharedAssistantSettings,
  WhatsAppActivityLog,
} from '../src/types';

export interface StoredCooldownRow {
  contact_key: string;
  display_name: string;
  last_reply_at_ms: number;
  expires_at_ms: number;
  last_event_type: IncomingEventType | null;
}

export type CooldownReservationResult =
  | { status: 'duplicate' }
  | { status: 'cooldown'; remainingMs: number }
  | { status: 'reserved'; previousRow: StoredCooldownRow | null };

function sanitizeSettings(
  parsed: Partial<SharedAssistantSettings> | null | undefined,
): SharedAssistantSettings {
  const fallback = createInitialSettings();
  if (!parsed || typeof parsed !== 'object') return fallback;

  const selectedMode =
    parsed.selectedMode === 'sleeping' ||
    parsed.selectedMode === 'working' ||
    parsed.selectedMode === 'available'
      ? parsed.selectedMode
      : 'available';

  const endTimeMs = typeof parsed.endTimeMs === 'number' ? parsed.endTimeMs : null;

  return {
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
    autoSwitchedNoticeAtMs:
      typeof parsed.autoSwitchedNoticeAtMs === 'number'
        ? parsed.autoSwitchedNoticeAtMs
        : null,
  };
}

export class AssistantDatabase {
  private db: DatabaseSync;

  constructor(dbPath: string) {
    const dir = path.dirname(dbPath);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
    this.db = new DatabaseSync(dbPath);
    this.db.exec(`
      PRAGMA journal_mode = DELETE;
      PRAGMA synchronous = NORMAL;
      PRAGMA temp_store = MEMORY;
      PRAGMA cache_size = -2000;
      PRAGMA busy_timeout = 5000;

      CREATE TABLE IF NOT EXISTS settings (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        json TEXT NOT NULL,
        updated_at_ms INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS cooldowns (
        contact_key TEXT PRIMARY KEY,
        display_name TEXT NOT NULL,
        last_reply_at_ms INTEGER NOT NULL,
        expires_at_ms INTEGER NOT NULL,
        last_event_type TEXT
      );

      CREATE TABLE IF NOT EXISTS activity_logs (
        id TEXT PRIMARY KEY,
        timestamp_ms INTEGER NOT NULL,
        event_type TEXT NOT NULL,
        contact_label TEXT NOT NULL,
        effective_mode TEXT NOT NULL,
        outcome TEXT NOT NULL,
        reply_sent INTEGER NOT NULL,
        call_disposition TEXT,
        call_disposition_reason TEXT,
        cooldown_remaining_ms INTEGER,
        details TEXT
      );

      CREATE TABLE IF NOT EXISTS processed_events (
        event_id TEXT PRIMARY KEY,
        processed_at_ms INTEGER NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_activity_logs_ts ON activity_logs (timestamp_ms DESC);
      CREATE INDEX IF NOT EXISTS idx_processed_events_ts ON processed_events (processed_at_ms);
    `);
  }

  getSettings(nowMs: number = Date.now()): SharedAssistantSettings {
    const row = this.db
      .prepare('SELECT json FROM settings WHERE id = 1')
      .get() as { json: string } | undefined;

    if (!row) {
      const initial = createInitialSettings();
      this.saveSettings(initial, nowMs);
      return initial;
    }

    try {
      const parsed = JSON.parse(row.json) as Partial<SharedAssistantSettings>;
      const sanitized = sanitizeSettings(parsed);
      const reconciled = reconcileSettings(sanitized, nowMs);
      if (reconciled !== sanitized) {
        this.saveSettings(reconciled, nowMs);
      }
      return reconciled;
    } catch {
      const initial = createInitialSettings();
      this.saveSettings(initial, nowMs);
      return initial;
    }
  }

  saveSettings(
    settings: SharedAssistantSettings,
    nowMs: number = Date.now(),
  ): SharedAssistantSettings {
    const clean = sanitizeSettings(settings);
    this.db
      .prepare(
        `INSERT INTO settings (id, json, updated_at_ms)
         VALUES (1, ?, ?)
         ON CONFLICT(id) DO UPDATE SET json = excluded.json, updated_at_ms = excluded.updated_at_ms`,
      )
      .run(JSON.stringify(clean), nowMs);
    return clean;
  }

  getActiveCooldowns(nowMs: number = Date.now()): ContactCooldown[] {
    this.pruneExpiredCooldowns(nowMs);
    const rows = this.db
      .prepare(
        `SELECT contact_key, display_name, last_reply_at_ms, expires_at_ms, last_event_type
         FROM cooldowns
         WHERE expires_at_ms > ?
         ORDER BY expires_at_ms DESC`,
      )
      .all(nowMs) as unknown as StoredCooldownRow[];

    return rows.map((row) => ({
      contactKey: row.contact_key,
      displayName: row.display_name,
      lastReplyAtMs: row.last_reply_at_ms,
      expiresAtMs: row.expires_at_ms,
      lastEventType: row.last_event_type ?? undefined,
    }));
  }

  pruneExpiredCooldowns(nowMs: number = Date.now()): number {
    const result = this.db
      .prepare('DELETE FROM cooldowns WHERE expires_at_ms <= ?')
      .run(nowMs);
    return Number(result.changes ?? 0);
  }

  clearCooldown(contactKey: string): void {
    this.db
      .prepare('DELETE FROM cooldowns WHERE contact_key = ?')
      .run(contactKey);
  }

  clearAllCooldowns(): void {
    this.db.exec('DELETE FROM cooldowns');
  }

  /**
   * Checks whether `eventId` was already handled, and atomically records it if not.
   * Used for non-replying events so duplicates are still ignored without touching cooldowns.
   */
  markEventIfNew(eventId: string, nowMs: number): boolean {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const existing = this.db
        .prepare('SELECT 1 FROM processed_events WHERE event_id = ?')
        .get(eventId);
      if (existing) {
        this.db.exec('COMMIT');
        return false;
      }
      this.db
        .prepare(
          'INSERT INTO processed_events (event_id, processed_at_ms) VALUES (?, ?)',
        )
        .run(eventId, nowMs);
      this.db.exec('COMMIT');
      return true;
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }
  }

  /**
   * Atomically verifies deduplication AND reserves the 30-minute per-contact cooldown
   * inside a single SQLite IMMEDIATE transaction to prevent duplicate replies & race conditions.
   */
  tryReserveCooldown(
    eventId: string,
    contactKey: string,
    displayName: string,
    eventType: IncomingEventType,
    nowMs: number,
  ): CooldownReservationResult {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const seen = this.db
        .prepare('SELECT 1 FROM processed_events WHERE event_id = ?')
        .get(eventId);
      if (seen) {
        this.db.exec('COMMIT');
        return { status: 'duplicate' };
      }

      const existing = this.db
        .prepare(
          `SELECT contact_key, display_name, last_reply_at_ms, expires_at_ms, last_event_type
           FROM cooldowns WHERE contact_key = ?`,
        )
        .get(contactKey) as StoredCooldownRow | undefined;

      if (existing && nowMs - existing.last_reply_at_ms < COOLDOWN_MS) {
        this.db
          .prepare(
            'INSERT INTO processed_events (event_id, processed_at_ms) VALUES (?, ?)',
          )
          .run(eventId, nowMs);
        this.db.exec('COMMIT');
        return {
          status: 'cooldown',
          remainingMs: COOLDOWN_MS - (nowMs - existing.last_reply_at_ms),
        };
      }

      const expiresAtMs = nowMs + COOLDOWN_MS;
      this.db
        .prepare(
          `INSERT INTO cooldowns (contact_key, display_name, last_reply_at_ms, expires_at_ms, last_event_type)
           VALUES (?, ?, ?, ?, ?)
           ON CONFLICT(contact_key) DO UPDATE SET
             display_name = excluded.display_name,
             last_reply_at_ms = excluded.last_reply_at_ms,
             expires_at_ms = excluded.expires_at_ms,
             last_event_type = excluded.last_event_type`,
        )
        .run(contactKey, displayName, nowMs, expiresAtMs, eventType);

      this.db
        .prepare(
          'INSERT INTO processed_events (event_id, processed_at_ms) VALUES (?, ?)',
        )
        .run(eventId, nowMs);

      this.db.exec('COMMIT');
      return {
        status: 'reserved',
        previousRow: existing ?? null,
      };
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }
  }

  /**
   * Restores previous cooldown state if sending the WhatsApp reply fails.
   */
  rollbackCooldownReservation(
    contactKey: string,
    previousRow: StoredCooldownRow | null,
  ): void {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      if (previousRow) {
        this.db
          .prepare(
            `INSERT INTO cooldowns (contact_key, display_name, last_reply_at_ms, expires_at_ms, last_event_type)
             VALUES (?, ?, ?, ?, ?)
             ON CONFLICT(contact_key) DO UPDATE SET
               display_name = excluded.display_name,
               last_reply_at_ms = excluded.last_reply_at_ms,
               expires_at_ms = excluded.expires_at_ms,
               last_event_type = excluded.last_event_type`,
          )
          .run(
            previousRow.contact_key,
            previousRow.display_name,
            previousRow.last_reply_at_ms,
            previousRow.expires_at_ms,
            previousRow.last_event_type,
          );
      } else {
        this.db
          .prepare('DELETE FROM cooldowns WHERE contact_key = ?')
          .run(contactKey);
      }
      this.db.exec('COMMIT');
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }
  }

  pruneOldProcessedEvents(olderThanMs: number): void {
    this.db
      .prepare('DELETE FROM processed_events WHERE processed_at_ms < ?')
      .run(olderThanMs);
  }

  addActivityLog(entry: WhatsAppActivityLog): void {
    this.db
      .prepare(
        `INSERT INTO activity_logs (
          id, timestamp_ms, event_type, contact_label, effective_mode,
          outcome, reply_sent, call_disposition, call_disposition_reason,
          cooldown_remaining_ms, details
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        entry.id,
        entry.timestampMs,
        entry.eventType,
        entry.contactLabel,
        entry.effectiveMode,
        entry.outcome,
        entry.replySent ? 1 : 0,
        entry.callDisposition ?? null,
        entry.callDispositionReason ?? null,
        entry.cooldownRemainingMs ?? null,
        entry.details ?? null,
      );

    // Keep last 100 log entries for compact disk/RAM footprint (512 MB disk / 256 MB RAM)
    this.db.exec(`
      DELETE FROM activity_logs
      WHERE id NOT IN (
        SELECT id FROM activity_logs ORDER BY timestamp_ms DESC LIMIT 100
      )
    `);
  }

  getActivityLogs(limit: number = 60): WhatsAppActivityLog[] {
    const rows = this.db
      .prepare(
        `SELECT id, timestamp_ms, event_type, contact_label, effective_mode,
                outcome, reply_sent, call_disposition, call_disposition_reason,
                cooldown_remaining_ms, details
         FROM activity_logs
         ORDER BY timestamp_ms DESC
         LIMIT ?`,
      )
      .all(limit) as Array<{
      id: string;
      timestamp_ms: number;
      event_type: IncomingEventType;
      contact_label: string;
      effective_mode: 'available' | 'sleeping' | 'working';
      outcome: LiveActivityOutcome;
      reply_sent: number;
      call_disposition: CallDisposition | null;
      call_disposition_reason: CallDispositionReason | null;
      cooldown_remaining_ms: number | null;
      details: string | null;
    }>;

    return rows.reverse().map((row) => ({
      id: row.id,
      timestampMs: row.timestamp_ms,
      eventType: row.event_type,
      contactLabel: row.contact_label,
      effectiveMode: row.effective_mode,
      outcome: row.outcome,
      replySent: row.reply_sent === 1,
      callDisposition: row.call_disposition ?? undefined,
      callDispositionReason: row.call_disposition_reason ?? undefined,
      cooldownRemainingMs: row.cooldown_remaining_ms ?? undefined,
      details: row.details ?? undefined,
    }));
  }

  clearActivityLogs(): void {
    this.db.exec('DELETE FROM activity_logs');
  }

  close(): void {
    this.db.close();
  }
}
