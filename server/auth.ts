import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { NextFunction, Request, Response } from 'express';

export const SESSION_COOKIE_NAME = 'st_session';
const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const RATE_LIMIT_WINDOW_MS = 15 * 60 * 1000;
const RATE_LIMIT_MAX_ATTEMPTS = 10;

interface SessionPayload {
  iat: number;
  exp: number;
  nonce: string;
}

interface RateLimitEntry {
  count: number;
  resetAtMs: number;
}

function sha256Buffer(input: string): Buffer {
  return crypto.createHash('sha256').update(input, 'utf8').digest();
}

export function constantTimeEqual(a: string, b: string): boolean {
  const hashA = sha256Buffer(a);
  const hashB = sha256Buffer(b);
  return crypto.timingSafeEqual(hashA, hashB);
}

export function parseCookies(
  cookieHeader: string | undefined,
): Record<string, string> {
  if (!cookieHeader) return {};
  const result: Record<string, string> = {};
  for (const part of cookieHeader.split(';')) {
    const eqIndex = part.indexOf('=');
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

export function loadOrCreateSessionSecret(dataDir: string): string {
  const envSecret = process.env.SESSION_SECRET?.trim();
  if (envSecret && envSecret.length >= 16) {
    return envSecret;
  }

  const secretPath = path.join(dataDir, '.session-secret');
  if (fs.existsSync(secretPath)) {
    const existing = fs.readFileSync(secretPath, 'utf8').trim();
    if (existing.length >= 32) return existing;
  }

  if (!fs.existsSync(dataDir)) {
    fs.mkdirSync(dataDir, { recursive: true });
  }
  const generated = crypto.randomBytes(32).toString('hex');
  fs.writeFileSync(secretPath, generated, { mode: 0o600 });
  return generated;
}

export function resolveDashboardPassword(): {
  password: string;
  isGenerated: boolean;
} {
  const configured = process.env.DASHBOARD_PASSWORD?.trim();
  if (configured && configured.length > 0) {
    return { password: configured, isGenerated: false };
  }
  const generated = crypto.randomBytes(15).toString('base64url');
  return { password: generated, isGenerated: true };
}

export class AuthManager {
  private attemptsByIp = new Map<string, RateLimitEntry>();

  constructor(
    private readonly expectedPassword: string,
    private readonly sessionSecret: string,
  ) {}

  verifyPassword(candidate: string): boolean {
    if (typeof candidate !== 'string' || candidate.length === 0) return false;
    return constantTimeEqual(candidate, this.expectedPassword);
  }

  createSessionToken(nowMs: number = Date.now()): string {
    const payload: SessionPayload = {
      iat: nowMs,
      exp: nowMs + SESSION_TTL_MS,
      nonce: crypto.randomBytes(12).toString('hex'),
    };
    const encoded = Buffer.from(JSON.stringify(payload), 'utf8').toString(
      'base64url',
    );
    const sig = crypto
      .createHmac('sha256', this.sessionSecret)
      .update(encoded)
      .digest('base64url');
    return `${encoded}.${sig}`;
  }

  verifySessionToken(
    token: string | undefined,
    nowMs: number = Date.now(),
  ): boolean {
    if (!token) return false;
    const dotIndex = token.indexOf('.');
    if (dotIndex <= 0) return false;

    const encoded = token.slice(0, dotIndex);
    const providedSig = token.slice(dotIndex + 1);
    if (!encoded || !providedSig) return false;

    const expectedSig = crypto
      .createHmac('sha256', this.sessionSecret)
      .update(encoded)
      .digest('base64url');

    if (!constantTimeEqual(providedSig, expectedSig)) return false;

    try {
      const parsed = JSON.parse(
        Buffer.from(encoded, 'base64url').toString('utf8'),
      ) as Partial<SessionPayload>;
      if (
        typeof parsed.exp !== 'number' ||
        typeof parsed.iat !== 'number' ||
        nowMs >= parsed.exp
      ) {
        return false;
      }
      return true;
    } catch {
      return false;
    }
  }

  isRequestAuthenticated(cookieHeader: string | undefined): boolean {
    const cookies = parseCookies(cookieHeader);
    return this.verifySessionToken(cookies[SESSION_COOKIE_NAME]);
  }

  checkRateLimit(
    ip: string,
    nowMs: number = Date.now(),
  ): { allowed: boolean; retryAfterSeconds: number } {
    const entry = this.attemptsByIp.get(ip);
    if (!entry || nowMs >= entry.resetAtMs) {
      return { allowed: true, retryAfterSeconds: 0 };
    }
    if (entry.count >= RATE_LIMIT_MAX_ATTEMPTS) {
      return {
        allowed: false,
        retryAfterSeconds: Math.max(
          1,
          Math.ceil((entry.resetAtMs - nowMs) / 1000),
        ),
      };
    }
    return { allowed: true, retryAfterSeconds: 0 };
  }

  recordFailedAttempt(ip: string, nowMs: number = Date.now()): void {
    const entry = this.attemptsByIp.get(ip);
    if (!entry || nowMs >= entry.resetAtMs) {
      this.attemptsByIp.set(ip, {
        count: 1,
        resetAtMs: nowMs + RATE_LIMIT_WINDOW_MS,
      });
    } else {
      entry.count += 1;
    }

    // Keep rate-limit map bounded for low memory
    if (this.attemptsByIp.size > 500) {
      for (const [k, v] of this.attemptsByIp.entries()) {
        if (nowMs >= v.resetAtMs) this.attemptsByIp.delete(k);
      }
    }
  }

  clearFailedAttempts(ip: string): void {
    this.attemptsByIp.delete(ip);
  }

  setSessionCookie(req: Request, res: Response, token: string): void {
    const isHttps =
      req.secure || req.headers['x-forwarded-proto'] === 'https';
    res.cookie(SESSION_COOKIE_NAME, token, {
      httpOnly: true,
      sameSite: 'lax',
      secure: isHttps,
      maxAge: SESSION_TTL_MS,
      path: '/',
    });
  }

  clearSessionCookie(req: Request, res: Response): void {
    const isHttps =
      req.secure || req.headers['x-forwarded-proto'] === 'https';
    res.clearCookie(SESSION_COOKIE_NAME, {
      httpOnly: true,
      sameSite: 'lax',
      secure: isHttps,
      path: '/',
    });
  }

  requireAuth = (req: Request, res: Response, next: NextFunction): void => {
    if (!this.isRequestAuthenticated(req.headers.cookie)) {
      res.status(401).json({ error: 'Unauthorized' });
      return;
    }
    next();
  };
}
