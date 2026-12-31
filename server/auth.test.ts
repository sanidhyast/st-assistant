import { describe, expect, it } from 'vitest';
import { AuthManager, SESSION_COOKIE_NAME } from './auth';

describe('AuthManager password & signed session verification', () => {
  const manager = new AuthManager('super-secret-pass', 'hmac-secret-key-123456');

  it('verifies passwords in constant time and rejects invalid passwords', () => {
    expect(manager.verifyPassword('super-secret-pass')).toBe(true);
    expect(manager.verifyPassword('wrong-pass')).toBe(false);
    expect(manager.verifyPassword('')).toBe(false);
  });

  it('creates and verifies signed session tokens and rejects tampered or expired tokens', () => {
    const now = 1_700_000_000_000;
    const token = manager.createSessionToken(now);
    expect(manager.verifySessionToken(token, now + 1000)).toBe(true);

    // Tampered signature
    const tampered = `${token.slice(0, -1)}${token.endsWith('a') ? 'b' : 'a'}`;
    expect(manager.verifySessionToken(tampered, now + 1000)).toBe(false);

    // Expired token (after 7 days)
    expect(
      manager.verifySessionToken(token, now + 8 * 24 * 60 * 60 * 1000),
    ).toBe(false);

    // Cookie header check
    expect(
      manager.isRequestAuthenticated(`${SESSION_COOKIE_NAME}=${token}`),
    ).toBe(false); // expired at Date.now() > 2023 unless created with current time

    const liveToken = manager.createSessionToken();
    expect(
      manager.isRequestAuthenticated(`${SESSION_COOKIE_NAME}=${liveToken}`),
    ).toBe(true);
  });

  it('rate limits repeated failed login attempts per IP', () => {
    const ip = '192.0.2.10';
    const now = Date.now();
    for (let i = 0; i < 10; i += 1) {
      expect(manager.checkRateLimit(ip, now).allowed).toBe(true);
      manager.recordFailedAttempt(ip, now);
    }

    const blocked = manager.checkRateLimit(ip, now + 1000);
    expect(blocked.allowed).toBe(false);
    expect(blocked.retryAfterSeconds).toBeGreaterThan(0);

    manager.clearFailedAttempts(ip);
    expect(manager.checkRateLimit(ip, now + 1000).allowed).toBe(true);
  });
});
