import crypto from 'node:crypto';
import { getConnInfo } from '@hono/node-server/conninfo';
import type { Context, Next } from 'hono';
import { deleteCookie, getCookie, setCookie } from 'hono/cookie';
import { config } from '../config.js';
import { getDb, getSetting, setSetting } from '../db/index.js';

export const SESSION_COOKIE_NAME = 'subforge_session';
const DEFAULT_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const REMEMBER_TTL_MS = 30 * 24 * 60 * 60 * 1000;

interface LoginAttemptState {
  failures: number;
  lockedUntil: number;
  lastAttempt: number;
}

const loginAttempts = new Map<string, LoginAttemptState>();
const MAX_FAILURES = 5;
const LOCKOUT_MS = 15 * 60 * 1000;
const MAX_RATE_ENTRIES = 5000;

let runtimeSetupToken: string | null = null;
let setupLock = false;
let activeScryptOps = 0;
const MAX_CONCURRENT_SCRYPT = 8;

export function ensureSetupToken(): string {
  if (!runtimeSetupToken) {
    runtimeSetupToken = process.env.SETUP_TOKEN?.trim() || crypto.randomBytes(12).toString('hex');
  }
  return runtimeSetupToken;
}

export function tryAcquireSetupLock(candidateToken: string): 'ok' | 'busy' | 'invalid' {
  if (setupLock) return 'busy';
  const expected = ensureSetupToken();
  const a = Buffer.from(candidateToken.trim());
  const b = Buffer.from(expected);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    return 'invalid';
  }
  setupLock = true;
  return 'ok';
}

export function releaseSetupLock(consumed: boolean): void {
  if (consumed) {
    runtimeSetupToken = null;
  }
  setupLock = false;
}

export function tryAcquireScryptSlot(): boolean {
  if (activeScryptOps >= MAX_CONCURRENT_SCRYPT) return false;
  activeScryptOps++;
  return true;
}

export function releaseScryptSlot(): void {
  activeScryptOps = Math.max(0, activeScryptOps - 1);
}

function pruneLoginAttempts(now: number): void {
  if (loginAttempts.size <= MAX_RATE_ENTRIES) return;
  for (const [ip, state] of loginAttempts) {
    if (now - state.lastAttempt > LOCKOUT_MS && state.lockedUntil <= now) {
      loginAttempts.delete(ip);
    }
    if (loginAttempts.size <= MAX_RATE_ENTRIES / 2) break;
  }
  while (loginAttempts.size > MAX_RATE_ENTRIES) {
    const oldestKey = loginAttempts.keys().next().value;
    if (!oldestKey) break;
    loginAttempts.delete(oldestKey);
  }
}

export function getClientIp(c: Context): string {
  if (config.trustProxy) {
    const cfIp = c.req.header('cf-connecting-ip');
    if (cfIp) return cfIp.trim().slice(0, 64);
    const realIp = c.req.header('x-real-ip');
    if (realIp) return realIp.trim().slice(0, 64);
    const xff = c.req.header('x-forwarded-for');
    if (xff) {
      // Use the rightmost entry appended by the trusted reverse proxy to prevent client XFF spoofing
      const parts = xff
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
      if (parts.length > 0) return parts[parts.length - 1].slice(0, 64);
    }
  }
  try {
    const info = getConnInfo(c);
    if (info?.remote?.address) {
      return info.remote.address.replace(/^::ffff:/, '');
    }
  } catch {
    // app.request() in unit tests has no live socket
  }
  return '127.0.0.1';
}

export function hashPasswordAsync(password: string): Promise<string> {
  const salt = crypto.randomBytes(16).toString('hex');
  return new Promise((resolve, reject) => {
    crypto.scrypt(password, salt, 64, (err, derivedKey) => {
      if (err) reject(err);
      else resolve(`scrypt$${salt}$${derivedKey.toString('hex')}`);
    });
  });
}

export function verifyPasswordAsync(password: string, stored: string): Promise<boolean> {
  const parts = stored.split('$');
  if (parts.length !== 3 || parts[0] !== 'scrypt') return Promise.resolve(false);
  const [, salt, expectedHex] = parts;
  return new Promise((resolve) => {
    crypto.scrypt(password, salt, 64, (err, actualBuf) => {
      if (err) {
        resolve(false);
        return;
      }
      const expectedBuf = Buffer.from(expectedHex, 'hex');
      if (actualBuf.length !== expectedBuf.length) {
        resolve(false);
        return;
      }
      resolve(crypto.timingSafeEqual(actualBuf, expectedBuf));
    });
  });
}

export function isPasswordConfigured(): boolean {
  if (config.disableAuth) return true;
  return Boolean(getSetting('password_hash'));
}

export async function setAdminPassword(newPassword: string): Promise<void> {
  const hashed = await hashPasswordAsync(newPassword);
  setSetting('password_hash', hashed);
  // Invalidate all existing sessions on password change
  getDb().exec('DELETE FROM sessions');
}

export function checkLoginRateLimit(ip: string): { allowed: boolean; retryAfterSec?: number } {
  const now = Date.now();
  const state = loginAttempts.get(ip);
  if (!state) return { allowed: true };
  if (state.lockedUntil > now) {
    return { allowed: false, retryAfterSec: Math.ceil((state.lockedUntil - now) / 1000) };
  }
  if (now - state.lastAttempt > LOCKOUT_MS) {
    loginAttempts.delete(ip);
  }
  return { allowed: true };
}

export function recordLoginFailure(ip: string): void {
  const now = Date.now();
  pruneLoginAttempts(now);
  const prev = loginAttempts.get(ip);
  const failures = (prev && now - prev.lastAttempt <= LOCKOUT_MS ? prev.failures : 0) + 1;
  loginAttempts.set(ip, {
    failures,
    lastAttempt: now,
    lockedUntil: failures >= MAX_FAILURES ? now + LOCKOUT_MS : 0,
  });
}

export function clearLoginFailures(ip: string): void {
  loginAttempts.delete(ip);
}

export function createSession(ip: string, ua: string, remember = false): {
  id: string;
  expiresAt: number;
  maxAgeSec: number;
} {
  const id = crypto.randomBytes(32).toString('base64url');
  const now = Date.now();
  const ttl = remember ? REMEMBER_TTL_MS : DEFAULT_TTL_MS;
  const expiresAt = now + ttl;
  getDb()
    .prepare('INSERT INTO sessions (id, created_at, expires_at, ip, ua) VALUES (?, ?, ?, ?, ?)')
    .run(id, now, expiresAt, ip, ua.slice(0, 300));
  getDb().prepare('DELETE FROM sessions WHERE expires_at < ?').run(now);
  return { id, expiresAt, maxAgeSec: Math.floor(ttl / 1000) };
}

export function validateSession(sessionId: string | undefined): boolean {
  if (!sessionId) return false;
  const row = getDb()
    .prepare('SELECT id, expires_at FROM sessions WHERE id = ?')
    .get(sessionId) as { id: string; expires_at: number } | undefined;
  if (!row) return false;
  if (row.expires_at < Date.now()) {
    getDb().prepare('DELETE FROM sessions WHERE id = ?').run(sessionId);
    return false;
  }
  return true;
}

export function destroySession(sessionId: string | undefined): void {
  if (!sessionId) return;
  getDb().prepare('DELETE FROM sessions WHERE id = ?').run(sessionId);
}

export function attachSessionCookie(c: Context, sessionId: string, maxAgeSec: number): void {
  const proto = config.trustProxy ? c.req.header('x-forwarded-proto') || '' : '';
  const nativeTls = Boolean(config.tlsCertFile && config.tlsKeyFile);
  const isSecure = config.cookieSecure || nativeTls || proto.toLowerCase() === 'https';
  setCookie(c, SESSION_COOKIE_NAME, sessionId, {
    httpOnly: true,
    sameSite: 'Lax',
    secure: isSecure,
    path: '/',
    maxAge: maxAgeSec,
  });
}

export function clearSessionCookie(c: Context): void {
  deleteCookie(c, SESSION_COOKIE_NAME, { path: '/' });
}

export async function requireAuth(c: Context, next: Next): Promise<Response | void> {
  if (config.disableAuth) {
    return next();
  }
  const sessionId = getCookie(c, SESSION_COOKIE_NAME);
  if (!validateSession(sessionId)) {
    return c.json({ error: 'Unauthorized', code: 'UNAUTHORIZED' }, 401);
  }
  return next();
}

export async function verifyCsrfOrigin(c: Context, next: Next): Promise<Response | void> {
  const method = c.req.method.toUpperCase();
  if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') {
    return next();
  }
  const secFetchSite = (c.req.header('sec-fetch-site') || '').toLowerCase();
  if (secFetchSite === 'cross-site') {
    return c.json({ error: 'Forbidden: cross-site request rejected' }, 403);
  }
  const expectedHost =
    (config.trustProxy ? c.req.header('x-forwarded-host') : undefined) ||
    c.req.header('host') ||
    '';
  const origin = c.req.header('origin');
  if (origin) {
    try {
      const originHost = new URL(origin).host;
      if (expectedHost && originHost.toLowerCase() !== expectedHost.toLowerCase()) {
        return c.json({ error: 'Forbidden: cross-origin request rejected' }, 403);
      }
    } catch {
      return c.json({ error: 'Forbidden: invalid Origin header' }, 403);
    }
  } else {
    const referer = c.req.header('referer');
    if (referer) {
      try {
        const refHost = new URL(referer).host;
        if (expectedHost && refHost.toLowerCase() !== expectedHost.toLowerCase()) {
          return c.json({ error: 'Forbidden: cross-origin referer rejected' }, 403);
        }
      } catch {
        return c.json({ error: 'Forbidden: invalid Referer header' }, 403);
      }
    }
  }
  return next();
}
