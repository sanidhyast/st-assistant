// server/index.ts
import cors from "cors";
import express from "express";
import fs4 from "node:fs";
import http from "node:http";
import path4 from "node:path";
import { fileURLToPath } from "node:url";
import { Server } from "socket.io";

// src/engine.ts
var APP_TIMEZONE = "Asia/Kolkata";
var COOLDOWN_MINUTES = 30;
var COOLDOWN_MS = COOLDOWN_MINUTES * 60 * 1e3;
var DEFAULT_TEMPLATES = {
  sleeping: "Hey! ST is sleeping right now. He should be available around [TIME]. He'll get back to you once he's awake.",
  working: "Hey! ST is currently working. He should be available around [TIME]. He'll get back to you when he's free."
};
var DEFAULT_CALL_TEMPLATES = {
  sleeping: "Hey! I noticed your call. ST is currently sleeping and should be available around [TIME]. Please leave a message.",
  working: "Hey! I noticed your call. ST is currently working and should be available around [TIME]. He'll get back to you once he's free."
};
var DEFAULT_CALL_SETTINGS = {
  autoReplyCalls: true,
  rejectWhileSleeping: true,
  rejectWhileWorking: true,
  excludedContacts: []
};
var DEFAULT_DURATIONS = {
  sleeping: 480,
  // 8 hours
  working: 120
  // 2 hours
};
function createInitialSettings() {
  return {
    selectedMode: "available",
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
      excludedContacts: [...DEFAULT_CALL_SETTINGS.excludedContacts]
    },
    whatsappAutomationEnabled: false,
    autoSwitchedNoticeAtMs: null
  };
}
function normalizeContactKey(name) {
  return name.trim().toLowerCase();
}
function normalizePhoneDigits(value) {
  return value.replace(/\D/g, "");
}
function isContactExcludedFromRejection(callSettings, contactName, contactNumberOrId) {
  const nameKey = normalizeContactKey(contactName);
  const rawDigits = normalizePhoneDigits(contactNumberOrId ?? contactName);
  return callSettings.excludedContacts.some((entry) => {
    const entryKey = normalizeContactKey(entry);
    if (!entryKey) return false;
    if (nameKey && entryKey === nameKey) return true;
    const entryDigits = normalizePhoneDigits(entry);
    if (entryDigits.length >= 6 && rawDigits.length >= 6) {
      return rawDigits === entryDigits || rawDigits.endsWith(entryDigits) || entryDigits.endsWith(rawDigits);
    }
    return false;
  });
}
function computeEndTimeMs(startTimeMs, durationMinutes) {
  const safeMinutes = Math.max(1, Math.round(durationMinutes));
  return startTimeMs + safeMinutes * 60 * 1e3;
}
function reconcileSettings(settings, nowMs) {
  if (settings.selectedMode !== "available" && settings.timerArmed && settings.endTimeMs !== null && nowMs >= settings.endTimeMs) {
    return {
      ...settings,
      selectedMode: "available",
      startTimeMs: null,
      endTimeMs: null,
      timerArmed: false,
      autoSwitchedNoticeAtMs: nowMs
    };
  }
  return settings;
}
function getEffectiveStatus(state, nowMs) {
  if (state.selectedMode === "available") {
    return {
      effectiveMode: "available",
      isScheduledFuture: false,
      isEndTimeInPast: false,
      countdownMs: 0,
      progressPercent: 0
    };
  }
  const start = state.startTimeMs ?? nowMs;
  const end = state.endTimeMs ?? computeEndTimeMs(start, state.durationMinutes);
  if (nowMs < start) {
    return {
      effectiveMode: "available",
      isScheduledFuture: true,
      isEndTimeInPast: false,
      countdownMs: start - nowMs,
      progressPercent: 0
    };
  }
  if (nowMs >= end) {
    return {
      effectiveMode: "available",
      isScheduledFuture: false,
      isEndTimeInPast: true,
      countdownMs: 0,
      progressPercent: 100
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
    progressPercent: Math.min(100, Math.max(0, elapsed / total * 100))
  };
}
function selectAvailabilityMode(state, mode, nowMs) {
  if (mode === "available") {
    return {
      ...state,
      selectedMode: "available",
      startTimeMs: null,
      endTimeMs: null,
      timerArmed: false,
      customDurationDraft: null,
      autoSwitchedNoticeAtMs: null
    };
  }
  const hasActiveWindow = state.selectedMode !== "available" && state.startTimeMs !== null && state.endTimeMs !== null && state.endTimeMs > nowMs;
  const durationMinutes = state.selectedMode === "available" ? state.customDurationDraft ?? state.lastDurationByMode[mode] ?? DEFAULT_DURATIONS[mode] : state.lastDurationByMode[mode] || state.durationMinutes;
  const startTimeMs = hasActiveWindow ? state.startTimeMs : state.startTimeMs ?? nowMs;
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
      [mode]: durationMinutes
    },
    autoSwitchedNoticeAtMs: null
  };
}
function updateSchedule(state, updates, nowMs) {
  const durationMinutes = Math.max(
    1,
    Math.min(1440, Math.round(updates.durationMinutes ?? state.durationMinutes))
  );
  const nextStartTimeMs = updates.startTimeMs !== void 0 ? updates.startTimeMs : state.startTimeMs ?? (state.selectedMode !== "available" ? nowMs : null);
  const effectiveStart = nextStartTimeMs ?? nowMs;
  const endTimeMs = computeEndTimeMs(effectiveStart, durationMinutes);
  const nextLastDuration = { ...state.lastDurationByMode };
  if (state.selectedMode !== "available") {
    nextLastDuration[state.selectedMode] = durationMinutes;
  }
  return {
    ...state,
    startTimeMs: nextStartTimeMs,
    durationMinutes,
    endTimeMs: state.selectedMode === "available" ? null : endTimeMs,
    timerArmed: state.selectedMode !== "available" && endTimeMs > nowMs,
    customDurationDraft: state.selectedMode === "available" && updates.durationMinutes !== void 0 ? durationMinutes : state.customDurationDraft,
    lastDurationByMode: nextLastDuration,
    autoSwitchedNoticeAtMs: null
  };
}
function formatTimeShort(timestampMs) {
  return new Intl.DateTimeFormat("en-IN", {
    hour: "numeric",
    minute: "2-digit",
    hour12: true,
    timeZone: APP_TIMEZONE
  }).format(new Date(timestampMs)).replace(/\b(am|pm)\b/gi, (m) => m.toUpperCase());
}
function renderReplyTemplate(template, expectedAvailableMs) {
  const timeText = formatTimeShort(expectedAvailableMs);
  return template.replace(/\[TIME\]/gi, timeText);
}
function evaluateCallDisposition(effectiveMode, callSettings, contactName, contactNumberOrId) {
  if (effectiveMode === "available") {
    return { disposition: "allowed", reason: "available" };
  }
  if (isContactExcludedFromRejection(
    callSettings,
    contactName,
    contactNumberOrId
  )) {
    return { disposition: "allowed", reason: "excluded_contact" };
  }
  const shouldReject = effectiveMode === "sleeping" ? callSettings.rejectWhileSleeping : callSettings.rejectWhileWorking;
  if (shouldReject) {
    return { disposition: "rejected", reason: "auto_rejected" };
  }
  return { disposition: "allowed", reason: "rejection_disabled" };
}

// server/auth.ts
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
var SESSION_COOKIE_NAME = "st_session";
var SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1e3;
var RATE_LIMIT_WINDOW_MS = 15 * 60 * 1e3;
var RATE_LIMIT_MAX_ATTEMPTS = 10;
function sha256Buffer(input) {
  return crypto.createHash("sha256").update(input, "utf8").digest();
}
function constantTimeEqual(a, b) {
  const hashA = sha256Buffer(a);
  const hashB = sha256Buffer(b);
  return crypto.timingSafeEqual(hashA, hashB);
}
function parseCookies(cookieHeader) {
  if (!cookieHeader) return {};
  const result = {};
  for (const part of cookieHeader.split(";")) {
    const eqIndex = part.indexOf("=");
    if (eqIndex <= 0) continue;
    const key = part.slice(0, eqIndex).trim();
    const val = part.slice(eqIndex + 1).trim();
    if (key) {
      try {
        result[key] = decodeURIComponent(val);
      } catch {
        result[key] = val;
      }
    }
  }
  return result;
}
function loadOrCreateSessionSecret(dataDir2) {
  const envSecret = process.env.SESSION_SECRET?.trim();
  if (envSecret && envSecret.length >= 16) {
    return envSecret;
  }
  const secretPath = path.join(dataDir2, ".session-secret");
  if (fs.existsSync(secretPath)) {
    const existing = fs.readFileSync(secretPath, "utf8").trim();
    if (existing.length >= 32) return existing;
  }
  if (!fs.existsSync(dataDir2)) {
    fs.mkdirSync(dataDir2, { recursive: true });
  }
  const generated = crypto.randomBytes(32).toString("hex");
  fs.writeFileSync(secretPath, generated, { mode: 384 });
  return generated;
}
function resolveDashboardPassword() {
  const configured = process.env.DASHBOARD_PASSWORD?.trim();
  if (configured && configured.length > 0) {
    return { password: configured, isGenerated: false };
  }
  const generated = crypto.randomBytes(15).toString("base64url");
  return { password: generated, isGenerated: true };
}
var AuthManager = class {
  constructor(expectedPassword, sessionSecret2) {
    this.expectedPassword = expectedPassword;
    this.sessionSecret = sessionSecret2;
  }
  expectedPassword;
  sessionSecret;
  attemptsByIp = /* @__PURE__ */ new Map();
  verifyPassword(candidate) {
    if (typeof candidate !== "string" || candidate.length === 0) return false;
    return constantTimeEqual(candidate, this.expectedPassword);
  }
  createSessionToken(nowMs = Date.now()) {
    const payload = {
      iat: nowMs,
      exp: nowMs + SESSION_TTL_MS,
      nonce: crypto.randomBytes(12).toString("hex")
    };
    const encoded = Buffer.from(JSON.stringify(payload), "utf8").toString(
      "base64url"
    );
    const sig = crypto.createHmac("sha256", this.sessionSecret).update(encoded).digest("base64url");
    return `${encoded}.${sig}`;
  }
  verifySessionToken(token, nowMs = Date.now()) {
    if (!token) return false;
    const dotIndex = token.indexOf(".");
    if (dotIndex <= 0) return false;
    const encoded = token.slice(0, dotIndex);
    const providedSig = token.slice(dotIndex + 1);
    if (!encoded || !providedSig) return false;
    const expectedSig = crypto.createHmac("sha256", this.sessionSecret).update(encoded).digest("base64url");
    if (!constantTimeEqual(providedSig, expectedSig)) return false;
    try {
      const parsed = JSON.parse(
        Buffer.from(encoded, "base64url").toString("utf8")
      );
      if (typeof parsed.exp !== "number" || typeof parsed.iat !== "number" || nowMs >= parsed.exp) {
        return false;
      }
      return true;
    } catch {
      return false;
    }
  }
  isRequestAuthenticated(cookieHeader) {
    const cookies = parseCookies(cookieHeader);
    return this.verifySessionToken(cookies[SESSION_COOKIE_NAME]);
  }
  checkRateLimit(ip, nowMs = Date.now()) {
    const entry = this.attemptsByIp.get(ip);
    if (!entry || nowMs >= entry.resetAtMs) {
      return { allowed: true, retryAfterSeconds: 0 };
    }
    if (entry.count >= RATE_LIMIT_MAX_ATTEMPTS) {
      return {
        allowed: false,
        retryAfterSeconds: Math.max(
          1,
          Math.ceil((entry.resetAtMs - nowMs) / 1e3)
        )
      };
    }
    return { allowed: true, retryAfterSeconds: 0 };
  }
  recordFailedAttempt(ip, nowMs = Date.now()) {
    const entry = this.attemptsByIp.get(ip);
    if (!entry || nowMs >= entry.resetAtMs) {
      this.attemptsByIp.set(ip, {
        count: 1,
        resetAtMs: nowMs + RATE_LIMIT_WINDOW_MS
      });
    } else {
      entry.count += 1;
    }
    if (this.attemptsByIp.size > 500) {
      for (const [k, v] of this.attemptsByIp.entries()) {
        if (nowMs >= v.resetAtMs) this.attemptsByIp.delete(k);
      }
    }
  }
  clearFailedAttempts(ip) {
    this.attemptsByIp.delete(ip);
  }
  setSessionCookie(req, res, token) {
    const isHttps = req.secure || req.headers["x-forwarded-proto"] === "https";
    res.cookie(SESSION_COOKIE_NAME, token, {
      httpOnly: true,
      sameSite: "lax",
      secure: isHttps,
      maxAge: SESSION_TTL_MS,
      path: "/"
    });
  }
  clearSessionCookie(req, res) {
    const isHttps = req.secure || req.headers["x-forwarded-proto"] === "https";
    res.clearCookie(SESSION_COOKIE_NAME, {
      httpOnly: true,
      sameSite: "lax",
      secure: isHttps,
      path: "/"
    });
  }
  requireAuth = (req, res, next) => {
    if (!this.isRequestAuthenticated(req.headers.cookie)) {
      res.status(401).json({ error: "Unauthorized" });
      return;
    }
    next();
  };
};

// server/db.ts
import fs2 from "node:fs";
import path2 from "node:path";
import { DatabaseSync } from "node:sqlite";
function sanitizeSettings(parsed) {
  const fallback = createInitialSettings();
  if (!parsed || typeof parsed !== "object") return fallback;
  const selectedMode = parsed.selectedMode === "sleeping" || parsed.selectedMode === "working" || parsed.selectedMode === "available" ? parsed.selectedMode : "available";
  const endTimeMs = typeof parsed.endTimeMs === "number" ? parsed.endTimeMs : null;
  return {
    selectedMode,
    startTimeMs: typeof parsed.startTimeMs === "number" ? parsed.startTimeMs : null,
    durationMinutes: typeof parsed.durationMinutes === "number" && parsed.durationMinutes > 0 ? parsed.durationMinutes : DEFAULT_DURATIONS.working,
    endTimeMs,
    timerArmed: typeof parsed.timerArmed === "boolean" ? parsed.timerArmed : selectedMode !== "available" && endTimeMs !== null,
    customDurationDraft: typeof parsed.customDurationDraft === "number" && parsed.customDurationDraft > 0 ? parsed.customDurationDraft : null,
    lastDurationByMode: {
      sleeping: typeof parsed.lastDurationByMode?.sleeping === "number" && parsed.lastDurationByMode.sleeping > 0 ? parsed.lastDurationByMode.sleeping : DEFAULT_DURATIONS.sleeping,
      working: typeof parsed.lastDurationByMode?.working === "number" && parsed.lastDurationByMode.working > 0 ? parsed.lastDurationByMode.working : DEFAULT_DURATIONS.working
    },
    templates: {
      sleeping: typeof parsed.templates?.sleeping === "string" ? parsed.templates.sleeping : DEFAULT_TEMPLATES.sleeping,
      working: typeof parsed.templates?.working === "string" ? parsed.templates.working : DEFAULT_TEMPLATES.working
    },
    callTemplates: {
      sleeping: typeof parsed.callTemplates?.sleeping === "string" ? parsed.callTemplates.sleeping : DEFAULT_CALL_TEMPLATES.sleeping,
      working: typeof parsed.callTemplates?.working === "string" ? parsed.callTemplates.working : DEFAULT_CALL_TEMPLATES.working
    },
    callSettings: {
      autoReplyCalls: typeof parsed.callSettings?.autoReplyCalls === "boolean" ? parsed.callSettings.autoReplyCalls : DEFAULT_CALL_SETTINGS.autoReplyCalls,
      rejectWhileSleeping: typeof parsed.callSettings?.rejectWhileSleeping === "boolean" ? parsed.callSettings.rejectWhileSleeping : DEFAULT_CALL_SETTINGS.rejectWhileSleeping,
      rejectWhileWorking: typeof parsed.callSettings?.rejectWhileWorking === "boolean" ? parsed.callSettings.rejectWhileWorking : DEFAULT_CALL_SETTINGS.rejectWhileWorking,
      excludedContacts: Array.isArray(parsed.callSettings?.excludedContacts) ? parsed.callSettings.excludedContacts.filter(
        (c) => typeof c === "string" && c.trim().length > 0
      ) : [...DEFAULT_CALL_SETTINGS.excludedContacts]
    },
    whatsappAutomationEnabled: typeof parsed.whatsappAutomationEnabled === "boolean" ? parsed.whatsappAutomationEnabled : false,
    autoSwitchedNoticeAtMs: typeof parsed.autoSwitchedNoticeAtMs === "number" ? parsed.autoSwitchedNoticeAtMs : null
  };
}
var AssistantDatabase = class {
  db;
  constructor(dbPath2) {
    const dir = path2.dirname(dbPath2);
    if (!fs2.existsSync(dir)) {
      fs2.mkdirSync(dir, { recursive: true });
    }
    this.db = new DatabaseSync(dbPath2);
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
  getSettings(nowMs = Date.now()) {
    const row = this.db.prepare("SELECT json FROM settings WHERE id = 1").get();
    if (!row) {
      const initial = createInitialSettings();
      this.saveSettings(initial, nowMs);
      return initial;
    }
    try {
      const parsed = JSON.parse(row.json);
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
  saveSettings(settings, nowMs = Date.now()) {
    const clean = sanitizeSettings(settings);
    this.db.prepare(
      `INSERT INTO settings (id, json, updated_at_ms)
         VALUES (1, ?, ?)
         ON CONFLICT(id) DO UPDATE SET json = excluded.json, updated_at_ms = excluded.updated_at_ms`
    ).run(JSON.stringify(clean), nowMs);
    return clean;
  }
  getActiveCooldowns(nowMs = Date.now()) {
    this.pruneExpiredCooldowns(nowMs);
    const rows = this.db.prepare(
      `SELECT contact_key, display_name, last_reply_at_ms, expires_at_ms, last_event_type
         FROM cooldowns
         WHERE expires_at_ms > ?
         ORDER BY expires_at_ms DESC`
    ).all(nowMs);
    return rows.map((row) => ({
      contactKey: row.contact_key,
      displayName: row.display_name,
      lastReplyAtMs: row.last_reply_at_ms,
      expiresAtMs: row.expires_at_ms,
      lastEventType: row.last_event_type ?? void 0
    }));
  }
  pruneExpiredCooldowns(nowMs = Date.now()) {
    const result = this.db.prepare("DELETE FROM cooldowns WHERE expires_at_ms <= ?").run(nowMs);
    return Number(result.changes ?? 0);
  }
  clearCooldown(contactKey) {
    this.db.prepare("DELETE FROM cooldowns WHERE contact_key = ?").run(contactKey);
  }
  clearAllCooldowns() {
    this.db.exec("DELETE FROM cooldowns");
  }
  /**
   * Checks whether `eventId` was already handled, and atomically records it if not.
   * Used for non-replying events so duplicates are still ignored without touching cooldowns.
   */
  markEventIfNew(eventId, nowMs) {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const existing = this.db.prepare("SELECT 1 FROM processed_events WHERE event_id = ?").get(eventId);
      if (existing) {
        this.db.exec("COMMIT");
        return false;
      }
      this.db.prepare(
        "INSERT INTO processed_events (event_id, processed_at_ms) VALUES (?, ?)"
      ).run(eventId, nowMs);
      this.db.exec("COMMIT");
      return true;
    } catch (err) {
      this.db.exec("ROLLBACK");
      throw err;
    }
  }
  /**
   * Atomically verifies deduplication AND reserves the 30-minute per-contact cooldown
   * inside a single SQLite IMMEDIATE transaction to prevent duplicate replies & race conditions.
   */
  tryReserveCooldown(eventId, contactKey, displayName, eventType, nowMs) {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const seen = this.db.prepare("SELECT 1 FROM processed_events WHERE event_id = ?").get(eventId);
      if (seen) {
        this.db.exec("COMMIT");
        return { status: "duplicate" };
      }
      const existing = this.db.prepare(
        `SELECT contact_key, display_name, last_reply_at_ms, expires_at_ms, last_event_type
           FROM cooldowns WHERE contact_key = ?`
      ).get(contactKey);
      if (existing && nowMs - existing.last_reply_at_ms < COOLDOWN_MS) {
        this.db.prepare(
          "INSERT INTO processed_events (event_id, processed_at_ms) VALUES (?, ?)"
        ).run(eventId, nowMs);
        this.db.exec("COMMIT");
        return {
          status: "cooldown",
          remainingMs: COOLDOWN_MS - (nowMs - existing.last_reply_at_ms)
        };
      }
      const expiresAtMs = nowMs + COOLDOWN_MS;
      this.db.prepare(
        `INSERT INTO cooldowns (contact_key, display_name, last_reply_at_ms, expires_at_ms, last_event_type)
           VALUES (?, ?, ?, ?, ?)
           ON CONFLICT(contact_key) DO UPDATE SET
             display_name = excluded.display_name,
             last_reply_at_ms = excluded.last_reply_at_ms,
             expires_at_ms = excluded.expires_at_ms,
             last_event_type = excluded.last_event_type`
      ).run(contactKey, displayName, nowMs, expiresAtMs, eventType);
      this.db.prepare(
        "INSERT INTO processed_events (event_id, processed_at_ms) VALUES (?, ?)"
      ).run(eventId, nowMs);
      this.db.exec("COMMIT");
      return {
        status: "reserved",
        previousRow: existing ?? null
      };
    } catch (err) {
      this.db.exec("ROLLBACK");
      throw err;
    }
  }
  /**
   * Restores previous cooldown state if sending the WhatsApp reply fails.
   */
  rollbackCooldownReservation(contactKey, previousRow) {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      if (previousRow) {
        this.db.prepare(
          `INSERT INTO cooldowns (contact_key, display_name, last_reply_at_ms, expires_at_ms, last_event_type)
             VALUES (?, ?, ?, ?, ?)
             ON CONFLICT(contact_key) DO UPDATE SET
               display_name = excluded.display_name,
               last_reply_at_ms = excluded.last_reply_at_ms,
               expires_at_ms = excluded.expires_at_ms,
               last_event_type = excluded.last_event_type`
        ).run(
          previousRow.contact_key,
          previousRow.display_name,
          previousRow.last_reply_at_ms,
          previousRow.expires_at_ms,
          previousRow.last_event_type
        );
      } else {
        this.db.prepare("DELETE FROM cooldowns WHERE contact_key = ?").run(contactKey);
      }
      this.db.exec("COMMIT");
    } catch (err) {
      this.db.exec("ROLLBACK");
      throw err;
    }
  }
  pruneOldProcessedEvents(olderThanMs) {
    this.db.prepare("DELETE FROM processed_events WHERE processed_at_ms < ?").run(olderThanMs);
  }
  addActivityLog(entry) {
    this.db.prepare(
      `INSERT INTO activity_logs (
          id, timestamp_ms, event_type, contact_label, effective_mode,
          outcome, reply_sent, call_disposition, call_disposition_reason,
          cooldown_remaining_ms, details
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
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
      entry.details ?? null
    );
    this.db.exec(`
      DELETE FROM activity_logs
      WHERE id NOT IN (
        SELECT id FROM activity_logs ORDER BY timestamp_ms DESC LIMIT 100
      )
    `);
  }
  getActivityLogs(limit = 60) {
    const rows = this.db.prepare(
      `SELECT id, timestamp_ms, event_type, contact_label, effective_mode,
                outcome, reply_sent, call_disposition, call_disposition_reason,
                cooldown_remaining_ms, details
         FROM activity_logs
         ORDER BY timestamp_ms DESC
         LIMIT ?`
    ).all(limit);
    return rows.reverse().map((row) => ({
      id: row.id,
      timestampMs: row.timestamp_ms,
      eventType: row.event_type,
      contactLabel: row.contact_label,
      effectiveMode: row.effective_mode,
      outcome: row.outcome,
      replySent: row.reply_sent === 1,
      callDisposition: row.call_disposition ?? void 0,
      callDispositionReason: row.call_disposition_reason ?? void 0,
      cooldownRemainingMs: row.cooldown_remaining_ms ?? void 0,
      details: row.details ?? void 0
    }));
  }
  clearActivityLogs() {
    this.db.exec("DELETE FROM activity_logs");
  }
  close() {
    this.db.close();
  }
};

// server/whatsapp.ts
import fs3 from "node:fs";
import path3 from "node:path";
import {
  Browsers,
  DisconnectReason,
  fetchLatestBaileysVersion,
  makeWASocket,
  useMultiFileAuthState
} from "@whiskeysockets/baileys";
import pino from "pino";
import QRCode from "qrcode";
var silentLogger = pino({ level: "silent" });
var WhatsAppBridge = class {
  constructor(db2, authDataPath2, onStateChanged, onConnectionChanged) {
    this.db = db2;
    this.authDataPath = authDataPath2;
    this.onStateChanged = onStateChanged;
    this.onConnectionChanged = onConnectionChanged;
  }
  db;
  authDataPath;
  onStateChanged;
  onConnectionChanged;
  sock = null;
  lifecycleLock = Promise.resolve();
  contactLocks = /* @__PURE__ */ new Map();
  reconnectTimer = null;
  manualDisconnect = false;
  connection = {
    status: "disconnected",
    qrDataUrl: null,
    accountName: null,
    phoneNumber: null,
    errorMessage: null,
    updatedAtMs: Date.now()
  };
  getConnectionInfo() {
    return { ...this.connection };
  }
  hasSavedSession() {
    const credsFile = path3.join(this.authDataPath, "creds.json");
    return fs3.existsSync(credsFile);
  }
  setConnection(partial) {
    this.connection = {
      ...this.connection,
      ...partial,
      updatedAtMs: Date.now()
    };
    this.onConnectionChanged(this.getConnectionInfo());
  }
  clearReconnectTimer() {
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  }
  runLifecycle(task) {
    const next = this.lifecycleLock.then(task, task);
    this.lifecycleLock = next.then(
      () => void 0,
      () => void 0
    );
    return next;
  }
  withContactLock(contactKey, task) {
    const prev = this.contactLocks.get(contactKey) ?? Promise.resolve();
    const next = prev.then(task, task);
    const cleanup = next.then(
      () => {
        if (this.contactLocks.get(contactKey) === cleanup) {
          this.contactLocks.delete(contactKey);
        }
      },
      () => {
        if (this.contactLocks.get(contactKey) === cleanup) {
          this.contactLocks.delete(contactKey);
        }
      }
    );
    this.contactLocks.set(contactKey, cleanup);
    return next;
  }
  async connect() {
    return this.runLifecycle(async () => {
      this.manualDisconnect = false;
      this.clearReconnectTimer();
      if (this.sock && (this.connection.status === "initializing" || this.connection.status === "qr" || this.connection.status === "authenticated" || this.connection.status === "connected")) {
        return;
      }
      await this.disposeSocket();
      this.setConnection({
        status: "initializing",
        qrDataUrl: null,
        errorMessage: null
      });
      try {
        if (!fs3.existsSync(this.authDataPath)) {
          fs3.mkdirSync(this.authDataPath, { recursive: true, mode: 448 });
        }
        const { state, saveCreds } = await useMultiFileAuthState(
          this.authDataPath
        );
        let version;
        try {
          const latest = await fetchLatestBaileysVersion();
          version = latest.version;
        } catch {
        }
        const sock = makeWASocket({
          ...version ? { version } : {},
          auth: state,
          logger: silentLogger,
          browser: Browsers.ubuntu("ST Assistant"),
          syncFullHistory: false,
          markOnlineOnConnect: false,
          generateHighQualityLinkPreview: false,
          shouldIgnoreJid: (jid) => jid === "status@broadcast" || jid.endsWith("@g.us") || jid.endsWith("@broadcast") || jid.endsWith("@newsletter")
        });
        this.sock = sock;
        this.attachSocketListeners(sock, saveCreds);
      } catch (err) {
        this.sock = null;
        this.setConnection({
          status: "error",
          qrDataUrl: null,
          errorMessage: err instanceof Error ? err.message : "Failed to initialize Baileys WhatsApp socket"
        });
      }
    });
  }
  async disconnect() {
    return this.runLifecycle(async () => {
      this.manualDisconnect = true;
      this.clearReconnectTimer();
      await this.disposeSocket();
      this.setConnection({
        status: "disconnected",
        qrDataUrl: null,
        accountName: null,
        phoneNumber: null,
        errorMessage: null
      });
    });
  }
  async logout() {
    return this.runLifecycle(async () => {
      this.manualDisconnect = true;
      this.clearReconnectTimer();
      if (this.sock) {
        try {
          await this.sock.logout();
        } catch {
        }
      }
      await this.disposeSocket();
      this.wipeAuthDirectory();
      this.setConnection({
        status: "disconnected",
        qrDataUrl: null,
        accountName: null,
        phoneNumber: null,
        errorMessage: null
      });
    });
  }
  async disposeSocket() {
    if (!this.sock) return;
    const current = this.sock;
    this.sock = null;
    try {
      current.end(void 0);
    } catch {
    }
  }
  wipeAuthDirectory() {
    if (!fs3.existsSync(this.authDataPath)) return;
    try {
      fs3.rmSync(this.authDataPath, { recursive: true, force: true });
    } catch {
    }
  }
  attachSocketListeners(sock, saveCreds) {
    sock.ev.on("creds.update", () => {
      void saveCreds();
    });
    sock.ev.on("connection.update", async (update) => {
      if (this.sock !== sock) return;
      const { connection, lastDisconnect, qr } = update;
      if (qr) {
        try {
          const qrDataUrl = await QRCode.toDataURL(qr, {
            margin: 2,
            scale: 5,
            color: { dark: "#090a0d", light: "#f4f5f7" }
          });
          this.setConnection({
            status: "qr",
            qrDataUrl,
            errorMessage: null
          });
        } catch {
          this.setConnection({
            status: "error",
            qrDataUrl: null,
            errorMessage: "Failed to generate QR code"
          });
        }
      }
      if (connection === "connecting" && !qr) {
        this.setConnection({
          status: "initializing",
          errorMessage: null
        });
      }
      if (connection === "open") {
        const userId = sock.user?.id || "";
        const digits = userId.split(":")[0].split("@")[0];
        this.setConnection({
          status: "connected",
          qrDataUrl: null,
          accountName: sock.user?.name || "Personal Account",
          phoneNumber: digits ? `+${digits}` : null,
          errorMessage: null
        });
      }
      if (connection === "close") {
        this.sock = null;
        const statusCode = lastDisconnect?.error?.output?.statusCode;
        const isLoggedOut = statusCode === DisconnectReason.loggedOut;
        if (this.manualDisconnect) {
          this.setConnection({
            status: "disconnected",
            qrDataUrl: null,
            accountName: null,
            phoneNumber: null,
            errorMessage: null
          });
          return;
        }
        if (isLoggedOut) {
          this.wipeAuthDirectory();
          this.setConnection({
            status: "disconnected",
            qrDataUrl: null,
            accountName: null,
            phoneNumber: null,
            errorMessage: "Logged out from WhatsApp. Click Connect to scan QR."
          });
          return;
        }
        this.setConnection({
          status: "initializing",
          qrDataUrl: null,
          errorMessage: null
        });
        this.clearReconnectTimer();
        this.reconnectTimer = setTimeout(() => {
          void this.connect();
        }, 1500);
      }
    });
    sock.ev.on("messages.upsert", ({ messages, type }) => {
      if (this.sock !== sock || type !== "notify") return;
      for (const msg of messages) {
        void this.handleIncomingMessage(sock, msg);
      }
    });
    sock.ev.on("call", (calls) => {
      if (this.sock !== sock) return;
      for (const call of calls) {
        void this.handleIncomingCall(sock, call);
      }
    });
  }
  isPersonalJid(jid) {
    if (!jid) return false;
    if (jid === "status@broadcast" || jid.endsWith("@g.us") || jid.endsWith("@broadcast") || jid.endsWith("@newsletter")) {
      return false;
    }
    return jid.endsWith("@s.whatsapp.net") || jid.endsWith("@lid");
  }
  async handleIncomingMessage(sock, msg) {
    if (this.sock !== sock) return;
    try {
      const remoteJid = msg.key?.remoteJid;
      if (!this.isPersonalJid(remoteJid) || msg.key?.fromMe || !msg.message) {
        return;
      }
      const contactKey = remoteJid;
      const eventId = `msg:${msg.key.id || `${remoteJid}:${String(msg.messageTimestamp ?? Date.now())}`}`;
      const contactLabel = msg.pushName?.trim() || remoteJid.split("@")[0] || "Contact";
      await this.withContactLock(contactKey, async () => {
        const nowMs = Date.now();
        const currentSettings = reconcileSettings(
          this.db.getSettings(nowMs),
          nowMs
        );
        this.db.saveSettings(currentSettings, nowMs);
        const effective = getEffectiveStatus(currentSettings, nowMs);
        if (!currentSettings.whatsappAutomationEnabled) {
          if (!this.db.markEventIfNew(eventId, nowMs)) return;
          this.recordActivity({
            id: eventId,
            timestampMs: nowMs,
            eventType: "message",
            contactLabel,
            effectiveMode: effective.effectiveMode,
            outcome: "suppressed_disabled",
            replySent: false,
            details: "Master automation switch is off"
          });
          return;
        }
        if (effective.effectiveMode === "available") {
          if (!this.db.markEventIfNew(eventId, nowMs)) return;
          this.recordActivity({
            id: eventId,
            timestampMs: nowMs,
            eventType: "message",
            contactLabel,
            effectiveMode: "available",
            outcome: "suppressed_available",
            replySent: false,
            details: "Available mode \u2014 no automatic reply sent"
          });
          return;
        }
        const reservation = this.db.tryReserveCooldown(
          eventId,
          contactKey,
          contactLabel,
          "message",
          nowMs
        );
        if (reservation.status === "duplicate") return;
        if (reservation.status === "cooldown") {
          this.recordActivity({
            id: eventId,
            timestampMs: nowMs,
            eventType: "message",
            contactLabel,
            effectiveMode: effective.effectiveMode,
            outcome: "suppressed_cooldown",
            replySent: false,
            cooldownRemainingMs: reservation.remainingMs,
            details: "Skipped \u2014 30m contact cooldown active"
          });
          return;
        }
        const awayMode = effective.effectiveMode;
        const expectedAvailableMs = this.resolveExpectedAvailableMs(
          currentSettings,
          nowMs
        );
        const replyText = renderReplyTemplate(
          currentSettings.templates[awayMode],
          expectedAvailableMs
        );
        try {
          await sock.sendMessage(
            remoteJid,
            { text: replyText },
            { quoted: msg }
          );
          this.recordActivity({
            id: eventId,
            timestampMs: nowMs,
            eventType: "message",
            contactLabel,
            effectiveMode: awayMode,
            outcome: "replied",
            replySent: true,
            details: `Sent ${awayMode} auto-reply`
          });
        } catch (err) {
          this.db.rollbackCooldownReservation(
            contactKey,
            reservation.previousRow
          );
          this.recordActivity({
            id: eventId,
            timestampMs: nowMs,
            eventType: "message",
            contactLabel,
            effectiveMode: awayMode,
            outcome: "error",
            replySent: false,
            details: err instanceof Error ? err.message : "Failed to send reply"
          });
        }
      });
    } catch {
    }
  }
  async handleIncomingCall(sock, call) {
    if (this.sock !== sock) return;
    try {
      if (!call || call.status !== "offer" || call.isGroup || !this.isPersonalJid(call.from)) {
        return;
      }
      const contactKey = call.from;
      const eventType = call.isVideo ? "video_call" : "voice_call";
      const eventId = `call:${call.id}`;
      const contactNumber = call.from.split("@")[0] || call.from;
      const contactLabel = contactNumber;
      await this.withContactLock(contactKey, async () => {
        const nowMs = Date.now();
        const currentSettings = reconcileSettings(
          this.db.getSettings(nowMs),
          nowMs
        );
        this.db.saveSettings(currentSettings, nowMs);
        const effective = getEffectiveStatus(currentSettings, nowMs);
        if (!currentSettings.whatsappAutomationEnabled) {
          if (!this.db.markEventIfNew(eventId, nowMs)) return;
          this.recordActivity({
            id: eventId,
            timestampMs: nowMs,
            eventType,
            contactLabel,
            effectiveMode: effective.effectiveMode,
            outcome: "suppressed_disabled",
            replySent: false,
            callDisposition: "allowed",
            details: "Master automation switch is off \u2014 call left undisturbed"
          });
          return;
        }
        if (effective.effectiveMode === "available") {
          if (!this.db.markEventIfNew(eventId, nowMs)) return;
          this.recordActivity({
            id: eventId,
            timestampMs: nowMs,
            eventType,
            contactLabel,
            effectiveMode: "available",
            outcome: "suppressed_available",
            replySent: false,
            callDisposition: "allowed",
            callDispositionReason: "available",
            details: "Available mode \u2014 call allowed without reply"
          });
          return;
        }
        const awayMode = effective.effectiveMode;
        const callEval = evaluateCallDisposition(
          awayMode,
          currentSettings.callSettings,
          contactLabel,
          contactNumber
        );
        let rejectionNote = "";
        if (callEval.disposition === "rejected") {
          try {
            await sock.rejectCall(call.id, call.from);
            rejectionNote = `Call auto-rejected (${awayMode})`;
          } catch (err) {
            rejectionNote = `Call reject attempted (${err instanceof Error ? err.message : "unsupported"})`;
          }
        } else if (callEval.reason === "excluded_contact") {
          rejectionNote = "Excluded contact \u2014 call allowed";
        } else {
          rejectionNote = `Auto-reject disabled for ${awayMode}`;
        }
        if (!currentSettings.callSettings.autoReplyCalls) {
          if (!this.db.markEventIfNew(eventId, nowMs)) return;
          this.recordActivity({
            id: eventId,
            timestampMs: nowMs,
            eventType,
            contactLabel,
            effectiveMode: awayMode,
            outcome: "suppressed_call_replies_off",
            replySent: false,
            callDisposition: callEval.disposition,
            callDispositionReason: callEval.reason,
            details: `${rejectionNote}; call auto-replies disabled`
          });
          return;
        }
        const reservation = this.db.tryReserveCooldown(
          eventId,
          contactKey,
          contactLabel,
          eventType,
          nowMs
        );
        if (reservation.status === "duplicate") return;
        if (reservation.status === "cooldown") {
          this.recordActivity({
            id: eventId,
            timestampMs: nowMs,
            eventType,
            contactLabel,
            effectiveMode: awayMode,
            outcome: "suppressed_cooldown",
            replySent: false,
            callDisposition: callEval.disposition,
            callDispositionReason: callEval.reason,
            cooldownRemainingMs: reservation.remainingMs,
            details: `${rejectionNote}; reply skipped (30m cooldown)`
          });
          return;
        }
        const expectedAvailableMs = this.resolveExpectedAvailableMs(
          currentSettings,
          nowMs
        );
        const replyText = renderReplyTemplate(
          currentSettings.callTemplates[awayMode],
          expectedAvailableMs
        );
        try {
          await sock.sendMessage(contactKey, { text: replyText });
          this.recordActivity({
            id: eventId,
            timestampMs: nowMs,
            eventType,
            contactLabel,
            effectiveMode: awayMode,
            outcome: "replied",
            replySent: true,
            callDisposition: callEval.disposition,
            callDispositionReason: callEval.reason,
            details: `${rejectionNote}; sent ${awayMode} call reply`
          });
        } catch (err) {
          this.db.rollbackCooldownReservation(
            contactKey,
            reservation.previousRow
          );
          this.recordActivity({
            id: eventId,
            timestampMs: nowMs,
            eventType,
            contactLabel,
            effectiveMode: awayMode,
            outcome: "error",
            replySent: false,
            callDisposition: callEval.disposition,
            callDispositionReason: callEval.reason,
            details: `${rejectionNote}; reply failed: ${err instanceof Error ? err.message : "unknown error"}`
          });
        }
      });
    } catch {
    }
  }
  resolveExpectedAvailableMs(settings, nowMs) {
    return settings.endTimeMs ?? computeEndTimeMs(settings.startTimeMs ?? nowMs, settings.durationMinutes);
  }
  recordActivity(entry) {
    this.db.addActivityLog(entry);
    this.onStateChanged();
  }
};

// server/index.ts
if (typeof process.loadEnvFile === "function") {
  try {
    process.loadEnvFile();
  } catch {
  }
}
var __filename = fileURLToPath(import.meta.url);
var __dirname = path4.dirname(__filename);
var projectRoot = fs4.existsSync(path4.resolve(__dirname, "..", "package.json")) ? path4.resolve(__dirname, "..") : process.cwd();
var HOST = process.env.HOST || "0.0.0.0";
var PORT = Number(process.env.SERVER_PORT || process.env.PORT || 3001);
var DEV_ORIGINS = [
  "http://localhost:5173",
  "http://127.0.0.1:5173",
  "http://localhost:4173",
  "http://127.0.0.1:4173"
];
var dataDir = path4.join(projectRoot, "server", "data");
var dbPath = path4.join(dataDir, "st-assistant.db");
var authDataPath = path4.join(projectRoot, ".baileys_auth");
var distPath = path4.join(projectRoot, "dist");
var db = new AssistantDatabase(dbPath);
var sessionSecret = loadOrCreateSessionSecret(dataDir);
var { password: dashboardPassword, isGenerated } = resolveDashboardPassword();
var auth = new AuthManager(dashboardPassword, sessionSecret);
if (isGenerated) {
  console.warn(
    `[ST Assistant] WARNING: DASHBOARD_PASSWORD env var is not set. Temporary dashboard password: ${dashboardPassword}`
  );
}
var app = express();
app.set("trust proxy", 1);
app.disable("x-powered-by");
app.use((_req, res, next) => {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("X-Frame-Options", "DENY");
  res.setHeader("Referrer-Policy", "no-referrer");
  next();
});
app.use(
  cors({
    origin: (origin, callback) => {
      if (!origin || DEV_ORIGINS.includes(origin)) {
        callback(null, true);
        return;
      }
      callback(null, false);
    },
    credentials: true,
    methods: ["GET", "POST"]
  })
);
app.use(express.json({ limit: "64kb" }));
var httpServer = http.createServer(app);
var io = new Server(httpServer, {
  cors: {
    origin: DEV_ORIGINS,
    credentials: true,
    methods: ["GET", "POST"]
  }
});
io.use((socket, next) => {
  if (!auth.isRequestAuthenticated(socket.request.headers.cookie)) {
    next(new Error("UNAUTHORIZED"));
    return;
  }
  next();
});
function buildSyncPayload(nowMs = Date.now()) {
  const settings = db.getSettings(nowMs);
  const liveCooldowns = db.getActiveCooldowns(nowMs);
  const activityLogs = db.getActivityLogs(60);
  return {
    settings,
    connection: bridge.getConnectionInfo(),
    liveCooldowns,
    activityLogs
  };
}
function broadcastSync() {
  io.emit("state:sync", buildSyncPayload(Date.now()));
}
var bridge = new WhatsAppBridge(
  db,
  authDataPath,
  () => broadcastSync(),
  (connectionInfo) => {
    io.emit("whatsapp:connection", connectionInfo);
  }
);
app.get("/api/health", (_req, res) => {
  res.json({
    ok: true,
    timezone: "Asia/Kolkata",
    whatsappStatus: bridge.getConnectionInfo().status
  });
});
app.get("/api/auth/me", (req, res) => {
  res.json({
    authenticated: auth.isRequestAuthenticated(req.headers.cookie)
  });
});
app.post("/api/auth/login", (req, res) => {
  const ip = req.ip || req.socket.remoteAddress || "unknown";
  const rate = auth.checkRateLimit(ip);
  if (!rate.allowed) {
    res.setHeader("Retry-After", String(rate.retryAfterSeconds));
    res.status(429).json({
      error: `Too many failed attempts. Try again in ${rate.retryAfterSeconds}s.`
    });
    return;
  }
  const submitted = typeof req.body?.password === "string" ? req.body.password : "";
  if (!auth.verifyPassword(submitted)) {
    auth.recordFailedAttempt(ip);
    res.status(401).json({ error: "Invalid dashboard password." });
    return;
  }
  auth.clearFailedAttempts(ip);
  const token = auth.createSessionToken();
  auth.setSessionCookie(req, res, token);
  res.json({ authenticated: true });
});
app.post("/api/auth/logout", (req, res) => {
  auth.clearSessionCookie(req, res);
  res.json({ authenticated: false });
});
io.on("connection", (socket) => {
  socket.emit("state:sync", buildSyncPayload(Date.now()));
  socket.on(
    "settings:selectMode",
    (payload, ack) => {
      if (payload?.mode !== "available" && payload?.mode !== "sleeping" && payload?.mode !== "working") {
        ack?.(false);
        return;
      }
      const nowMs = Date.now();
      const current = db.getSettings(nowMs);
      const next = selectAvailabilityMode(current, payload.mode, nowMs);
      db.saveSettings(next, nowMs);
      broadcastSync();
      ack?.(true);
    }
  );
  socket.on(
    "settings:updateSchedule",
    (payload, ack) => {
      const nowMs = Date.now();
      const current = db.getSettings(nowMs);
      const next = updateSchedule(current, payload ?? {}, nowMs);
      db.saveSettings(next, nowMs);
      broadcastSync();
      ack?.(true);
    }
  );
  socket.on(
    "settings:updateTemplate",
    (payload) => {
      if (payload?.mode !== "sleeping" && payload?.mode !== "working" || typeof payload?.value !== "string") {
        return;
      }
      const nowMs = Date.now();
      const current = db.getSettings(nowMs);
      const next = payload.kind === "call" ? {
        ...current,
        callTemplates: {
          ...current.callTemplates,
          [payload.mode]: payload.value
        }
      } : {
        ...current,
        templates: {
          ...current.templates,
          [payload.mode]: payload.value
        }
      };
      db.saveSettings(next, nowMs);
      broadcastSync();
    }
  );
  socket.on("settings:updateCallSettings", (updates) => {
    if (!updates || typeof updates !== "object") return;
    const nowMs = Date.now();
    const current = db.getSettings(nowMs);
    const next = {
      ...current,
      callSettings: {
        ...current.callSettings,
        ...updates
      }
    };
    db.saveSettings(next, nowMs);
    broadcastSync();
  });
  socket.on("settings:setAutomationEnabled", (enabled) => {
    const nowMs = Date.now();
    const current = db.getSettings(nowMs);
    const next = {
      ...current,
      whatsappAutomationEnabled: Boolean(enabled)
    };
    db.saveSettings(next, nowMs);
    broadcastSync();
  });
  socket.on("settings:dismissNotice", () => {
    const nowMs = Date.now();
    const current = db.getSettings(nowMs);
    db.saveSettings({ ...current, autoSwitchedNoticeAtMs: null }, nowMs);
    broadcastSync();
  });
  socket.on("whatsapp:connect", () => {
    void bridge.connect();
  });
  socket.on("whatsapp:disconnect", () => {
    void bridge.disconnect();
  });
  socket.on("whatsapp:logout", () => {
    void bridge.logout();
  });
  socket.on("cooldowns:clearOne", (contactKey) => {
    if (typeof contactKey !== "string") return;
    db.clearCooldown(contactKey);
    broadcastSync();
  });
  socket.on("cooldowns:clearAll", () => {
    db.clearAllCooldowns();
    broadcastSync();
  });
  socket.on("logs:clear", () => {
    db.clearActivityLogs();
    broadcastSync();
  });
});
if (fs4.existsSync(distPath)) {
  app.use(
    express.static(distPath, {
      maxAge: "1h",
      etag: true
    })
  );
  app.get("/{*splat}", (req, res, next) => {
    if (req.path.startsWith("/api") || req.path.startsWith("/socket.io")) {
      next();
      return;
    }
    res.sendFile(path4.join(distPath, "index.html"));
  });
}
var lastActiveCooldownCount = db.getActiveCooldowns(Date.now()).length;
var ticker = setInterval(() => {
  const nowMs = Date.now();
  const current = db.getSettings(nowMs);
  const reconciled = reconcileSettings(current, nowMs);
  const pruned = db.pruneExpiredCooldowns(nowMs);
  const activeCount = db.getActiveCooldowns(nowMs).length;
  if (reconciled !== current) {
    db.saveSettings(reconciled, nowMs);
    broadcastSync();
  } else if (pruned > 0 || activeCount !== lastActiveCooldownCount) {
    lastActiveCooldownCount = activeCount;
    broadcastSync();
  }
}, 1e3);
var cleanupTicker = setInterval(() => {
  db.pruneOldProcessedEvents(Date.now() - 6 * 60 * 60 * 1e3);
}, 30 * 60 * 1e3);
httpServer.listen(PORT, HOST, () => {
  console.log(
    `[ST Assistant] Server listening on http://${HOST}:${PORT} (Asia/Kolkata)`
  );
  if (bridge.hasSavedSession()) {
    console.log(
      "[ST Assistant] Found saved Baileys auth session \u2014 reconnecting..."
    );
    void bridge.connect();
  }
});
async function shutdown() {
  clearInterval(ticker);
  clearInterval(cleanupTicker);
  await bridge.disconnect();
  db.close();
  httpServer.close(() => {
    process.exit(0);
  });
}
process.on("SIGINT", () => {
  void shutdown();
});
process.on("SIGTERM", () => {
  void shutdown();
});
