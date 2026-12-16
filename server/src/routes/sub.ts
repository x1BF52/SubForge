import crypto from 'node:crypto';
import type { Context } from 'hono';
import { Hono } from 'hono';
import { getClientIp } from '../auth/auth.js';
import {
  getProfile,
  getProfileBySlug,
  insertAuditLog,
  listProfiles,
  listProfileTokens,
  recordProfileTokenHit,
} from '../db/index.js';
import { decodeCachedPayload, getOrBuildDeliveryCache } from '../services/cache.js';
import { composeProfile, loadComposeContextData } from '../services/composer.js';
import type { ProfileRecord, ProfileTokenRecord } from '../types.js';

export const subRoutes = new Hono();

// Bounded sliding-window rate limit per IP for /sub/*
const subRateMap = new Map<string, number[]>();
const SUB_WINDOW_MS = 60_000;
const SUB_MAX_PER_MIN = 60;
const MAX_SUB_RATE_IPS = 5000;

// Throttle 404 audit log writes per IP to prevent SQLite write amplification from scanners
const invalidAuditLastLogged = new Map<string, number>();

function pruneMapBySize<T>(map: Map<string, T>, maxSize: number): void {
  if (map.size <= maxSize) return;
  const toDelete = map.size - Math.floor(maxSize / 2);
  let removed = 0;
  for (const key of map.keys()) {
    map.delete(key);
    if (++removed >= toDelete) break;
  }
}

function pruneSubRateMap(now: number): void {
  if (subRateMap.size <= MAX_SUB_RATE_IPS) return;
  for (const [key, list] of subRateMap.entries()) {
    const active = list.filter((t) => now - t < SUB_WINDOW_MS);
    if (active.length === 0) subRateMap.delete(key);
    else subRateMap.set(key, active);
  }
  if (subRateMap.size > MAX_SUB_RATE_IPS) {
    pruneMapBySize(subRateMap, MAX_SUB_RATE_IPS);
  }
}

function checkSubRateLimit(ip: string): boolean {
  const now = Date.now();
  pruneSubRateMap(now);
  const timestamps = (subRateMap.get(ip) || []).filter((t) => now - t < SUB_WINDOW_MS);
  if (timestamps.length >= SUB_MAX_PER_MIN) {
    subRateMap.set(ip, timestamps);
    return false;
  }
  timestamps.push(now);
  subRateMap.set(ip, timestamps);
  return true;
}

function matchesIfNoneMatch(headerValue: string, etag: string): boolean {
  const trimmed = headerValue.trim();
  if (!trimmed) return false;
  if (trimmed === '*') return true;
  const normalize = (tag: string) => tag.trim().replace(/^W\//i, '');
  const target = normalize(etag);
  return trimmed
    .split(',')
    .some((part) => {
      const p = part.trim();
      return p === '*' || normalize(p) === target;
    });
}

function timingSafeStringEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a);
  const bufB = Buffer.from(b);
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

function encodeRfc5987(value: string): string {
  return encodeURIComponent(value).replace(
    /[!'()*]/g,
    (ch) => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`,
  );
}

function sanitizeDisplayName(name: string, fallback: string): string {
  const cleaned = name
    .replace(/[\r\n\0"\\/<>:*?|]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return cleaned || fallback;
}

interface ResolvedTokenTarget {
  profile: ProfileRecord | null;
  managedToken: ProfileTokenRecord | null;
  rejectReason?: string;
}

function resolveTokenConstantTime(token: string, requiredProfileId?: string): ResolvedTokenTarget {
  if (!token) return { profile: null, managedToken: null };

  // Scan both primary profile tokens and managed tokens in constant time
  let matchedProfile: ProfileRecord | null = null;
  for (const p of listProfiles()) {
    if (timingSafeStringEqual(p.token, token)) {
      if (!requiredProfileId || p.id === requiredProfileId) {
        matchedProfile = p;
      }
    }
  }

  let matchedToken: ProfileTokenRecord | null = null;
  for (const t of listProfileTokens()) {
    if (timingSafeStringEqual(t.token, token)) {
      if (!requiredProfileId || t.profile_id === requiredProfileId) {
        matchedToken = t;
      }
    }
  }

  if (matchedToken) {
    const boundProfile = getProfile(matchedToken.profile_id);
    if (!matchedToken.enabled) {
      return {
        profile: boundProfile,
        managedToken: matchedToken,
        rejectReason: `Token disabled (${matchedToken.name})`,
      };
    }
    if (matchedToken.expires_at && Date.now() >= matchedToken.expires_at) {
      return {
        profile: boundProfile,
        managedToken: matchedToken,
        rejectReason: `Token expired (${matchedToken.name})`,
      };
    }
    return { profile: boundProfile, managedToken: matchedToken };
  }

  return { profile: matchedProfile, managedToken: null };
}

function serveProfile(
  c: Context,
  resolveFn: () => ResolvedTokenTarget,
  requestedFormat: string,
): Response {
  const start = Date.now();
  const ip = getClientIp(c);
  const ua = (c.req.header('user-agent') || '').slice(0, 240);
  const format = requestedFormat === 'base64' ? 'base64' : 'mihomo';

  if (!checkSubRateLimit(ip)) {
    return c.text('Too Many Requests', 429);
  }

  const { profile, managedToken, rejectReason } = resolveFn();

  if (rejectReason || !profile || !profile.enabled) {
    // Log at most one invalid/404 attempt per IP per 60s to avoid DB write amplification
    const now = Date.now();
    const lastLogged = invalidAuditLastLogged.get(ip) || 0;
    if (now - lastLogged >= 60_000) {
      pruneMapBySize(invalidAuditLastLogged, MAX_SUB_RATE_IPS);
      invalidAuditLastLogged.set(ip, now);
      insertAuditLog({
        profile_id: profile?.id || '',
        profile_name: profile?.name || 'invalid',
        format,
        status: 404,
        ip,
        ua,
        node_count: 0,
        rule_count: 0,
        duration_ms: Date.now() - start,
        message: rejectReason || (profile ? 'Profile disabled' : 'Invalid token or slug'),
      });
    }
    return c.text('Not Found', 404);
  }

  const tokenTag = managedToken ? `[Token: ${managedToken.name}] ` : '';
  if (managedToken) {
    recordProfileTokenHit(managedToken.id, ip, ua);
  }

  const cached = getOrBuildDeliveryCache(profile, format, () =>
    format === 'base64'
      ? composeProfile(profile, loadComposeContextData({ skipRulesets: true }))
      : composeProfile(profile),
  );
  const cachedPayload = cached.payload;
  const etag = cachedPayload.etag;

  const ext = format === 'base64' ? 'txt' : 'yaml';
  const asciiSlug = profile.slug.replace(/[^a-zA-Z0-9._-]/g, '_') || 'subforge';
  const displayName = sanitizeDisplayName(profile.name, asciiSlug);
  const profileTitleHeader = `base64:${Buffer.from(displayName, 'utf8').toString('base64')}`;
  const updateIntervalHeader = String(profile.update_interval || 24);
  const userinfoHeader = cached.userinfoHeader;

  const ifNoneMatch = (c.req.header('if-none-match') || '').trim();
  if (ifNoneMatch && matchesIfNoneMatch(ifNoneMatch, etag)) {
    insertAuditLog({
      profile_id: profile.id,
      profile_name: profile.name,
      format,
      status: 304,
      ip,
      ua,
      node_count: cached.nodeCount,
      rule_count: format === 'base64' ? 0 : cached.ruleCount,
      duration_ms: Date.now() - start,
      message: `${tokenTag}Not Modified (ETag cache hit)`,
    });
    const notModifiedHeaders: Record<string, string> = {
      ETag: etag,
      'Cache-Control': 'no-cache',
      Vary: 'Accept-Encoding',
      'Profile-Update-Interval': updateIntervalHeader,
      'profile-title': profileTitleHeader,
    };
    if (userinfoHeader) {
      notModifiedHeaders['Subscription-Userinfo'] = userinfoHeader;
    }
    if (cached.usedFallback) {
      notModifiedHeaders['X-SubForge-Fallback'] = 'last-known-good';
    }
    if (cached.pinnedSnapshotId) {
      notModifiedHeaders['X-SubForge-Pinned-Snapshot'] = String(cached.pinnedSnapshotId);
    }
    return new Response(null, {
      status: 304,
      headers: notModifiedHeaders,
    });
  }

  const contentType =
    format === 'base64' ? 'text/plain; charset=utf-8' : 'text/yaml; charset=utf-8';
  const encodedDisplayFilename = encodeRfc5987(`${displayName}.${ext}`);

  const headers: Record<string, string> = {
    'Content-Type': contentType,
    'Content-Disposition': `attachment; filename="${asciiSlug}.${ext}"; filename*=UTF-8''${encodedDisplayFilename}`,
    'Profile-Update-Interval': updateIntervalHeader,
    'profile-title': profileTitleHeader,
    ETag: etag,
    'Cache-Control': 'no-cache',
    Vary: 'Accept-Encoding',
  };

  if (userinfoHeader) {
    headers['Subscription-Userinfo'] = userinfoHeader;
  }
  if (cached.usedFallback) {
    headers['X-SubForge-Fallback'] = 'last-known-good';
  }
  if (cached.pinnedSnapshotId) {
    headers['X-SubForge-Pinned-Snapshot'] = String(cached.pinnedSnapshotId);
  }

  const acceptEncoding = c.req.header('accept-encoding') || '';
  let payload: Uint8Array;
  if (acceptEncoding.includes('gzip') && cachedPayload.gzip) {
    payload = cachedPayload.gzip;
    headers['Content-Encoding'] = 'gzip';
  } else {
    payload = decodeCachedPayload(cachedPayload);
  }

  const statusNote = cached.pinnedSnapshotId
    ? `Pinned Snapshot #${cached.pinnedSnapshotId}`
    : cached.usedFallback
      ? `Fallback: Last Known Good (${cached.fallbackReason || 'compose error'})`
      : cached.issueCount > 0
        ? `${cached.issueCount} warnings`
        : 'OK';

  insertAuditLog({
    profile_id: profile.id,
    profile_name: profile.name,
    format,
    status: 200,
    ip,
    ua,
    node_count: cached.nodeCount,
    rule_count: format === 'base64' ? 0 : cached.ruleCount,
    duration_ms: Date.now() - start,
    message: `${tokenTag}${statusNote}`,
  });

  return new Response(payload, { status: 200, headers });
}

// Unified short format: /sub?token=xxx&format=mihomo|base64
subRoutes.get('/', (c) => {
  const token = c.req.query('token') || '';
  const queryFormat = (c.req.query('format') || '').toLowerCase();
  const format = queryFormat === 'base64' ? 'base64' : 'mihomo';
  return serveProfile(c, () => resolveTokenConstantTime(token), format);
});

// Primary format: /sub/:token/:filename (e.g. /sub/xxx/main.yaml or /sub/xxx/main.txt)
subRoutes.get('/:token/:filename', (c) => {
  const token = c.req.param('token');
  const filename = c.req.param('filename') || '';
  const queryFormat = (c.req.query('format') || '').toLowerCase();
  const format =
    queryFormat || (filename.toLowerCase().endsWith('.txt') ? 'base64' : 'mihomo');

  return serveProfile(c, () => resolveTokenConstantTime(token), format);
});

// Alternate format: /sub/:slug?token=xxx&format=mihomo|base64
subRoutes.get('/:slug', (c) => {
  const rawSlug = c.req.param('slug');
  const slug = rawSlug.replace(/\.(yaml|yml|txt)$/i, '');
  const token = c.req.query('token') || '';
  const queryFormat = (c.req.query('format') || '').toLowerCase();
  const format = queryFormat || (rawSlug.toLowerCase().endsWith('.txt') ? 'base64' : 'mihomo');

  return serveProfile(
    c,
    () => {
      if (!token) return { profile: null, managedToken: null };
      const profile = getProfileBySlug(slug);
      if (!profile) return { profile: null, managedToken: null };
      return resolveTokenConstantTime(token, profile.id);
    },
    format,
  );
});
