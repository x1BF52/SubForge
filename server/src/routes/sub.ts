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
import { formatUserinfoHeader } from '../parsers/subscription.js';
import { getOrBuildProfileCache } from '../services/cache.js';
import { composeProfile } from '../services/composer.js';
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

function checkSubRateLimit(ip: string): boolean {
  const now = Date.now();
  pruneMapBySize(subRateMap, MAX_SUB_RATE_IPS);
  const timestamps = (subRateMap.get(ip) || []).filter((t) => now - t < SUB_WINDOW_MS);
  if (timestamps.length >= SUB_MAX_PER_MIN) {
    subRateMap.set(ip, timestamps);
    return false;
  }
  timestamps.push(now);
  subRateMap.set(ip, timestamps);
  return true;
}

function timingSafeStringEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a);
  const bufB = Buffer.from(b);
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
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
  resolved: ResolvedTokenTarget,
  requestedFormat: string,
): Response {
  const start = Date.now();
  const ip = getClientIp(c);
  const ua = (c.req.header('user-agent') || '').slice(0, 240);
  const format = requestedFormat === 'base64' ? 'base64' : 'mihomo';
  const { profile, managedToken, rejectReason } = resolved;

  if (!checkSubRateLimit(ip)) {
    return c.text('Too Many Requests', 429);
  }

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

  const cached = getOrBuildProfileCache(profile.id, () => composeProfile(profile));
  const composed = cached.composed;
  const etag = format === 'base64' ? cached.etagBase64 : cached.etagMihomo;

  const ifNoneMatch = (c.req.header('if-none-match') || '').trim();
  if (ifNoneMatch && ifNoneMatch === etag) {
    insertAuditLog({
      profile_id: profile.id,
      profile_name: profile.name,
      format,
      status: 304,
      ip,
      ua,
      node_count: composed.activeNodes.length,
      rule_count: format === 'base64' ? 0 : composed.ruleCount,
      duration_ms: Date.now() - start,
      message: `${tokenTag}Not Modified (ETag cache hit)`,
    });
    return new Response(null, {
      status: 304,
      headers: {
        ETag: etag,
        'Cache-Control': 'no-cache',
      },
    });
  }

  const bodyStr = format === 'base64' ? composed.base64 : composed.yaml;
  const contentType =
    format === 'base64' ? 'text/plain; charset=utf-8' : 'text/yaml; charset=utf-8';
  const ext = format === 'base64' ? 'txt' : 'yaml';
  const safeFilename = encodeURIComponent(`${profile.slug}.${ext}`);

  const headers: Record<string, string> = {
    'Content-Type': contentType,
    'Content-Disposition': `attachment; filename="${profile.slug}.${ext}"; filename*=UTF-8''${safeFilename}`,
    'Profile-Update-Interval': String(profile.update_interval || 24),
    ETag: etag,
    'Cache-Control': 'no-cache',
  };

  if (composed.userinfo) {
    const uiHeader = formatUserinfoHeader(composed.userinfo);
    if (uiHeader) {
      headers['Subscription-Userinfo'] = uiHeader;
    }
  }

  const acceptEncoding = c.req.header('accept-encoding') || '';
  const preCompressed = format === 'base64' ? cached.gzipBase64 : cached.gzipMihomo;
  let payload: string | Uint8Array = bodyStr;
  if (acceptEncoding.includes('gzip') && preCompressed) {
    payload = preCompressed;
    headers['Content-Encoding'] = 'gzip';
    headers['Vary'] = 'Accept-Encoding';
  }

  insertAuditLog({
    profile_id: profile.id,
    profile_name: profile.name,
    format,
    status: 200,
    ip,
    ua,
    node_count: composed.activeNodes.length,
    rule_count: format === 'base64' ? 0 : composed.ruleCount,
    duration_ms: Date.now() - start,
    message: `${tokenTag}${composed.issues.length > 0 ? `${composed.issues.length} warnings` : 'OK'}`,
  });

  return new Response(payload, { status: 200, headers });
}

// Unified short format: /sub?token=xxx&format=mihomo|base64
subRoutes.get('/', (c) => {
  const token = c.req.query('token') || '';
  const queryFormat = (c.req.query('format') || '').toLowerCase();
  const format = queryFormat === 'base64' ? 'base64' : 'mihomo';
  return serveProfile(c, resolveTokenConstantTime(token), format);
});

// Primary format: /sub/:token/:filename (e.g. /sub/xxx/main.yaml or /sub/xxx/main.txt)
subRoutes.get('/:token/:filename', (c) => {
  const token = c.req.param('token');
  const filename = c.req.param('filename') || '';
  const queryFormat = (c.req.query('format') || '').toLowerCase();
  const format =
    queryFormat || (filename.toLowerCase().endsWith('.txt') ? 'base64' : 'mihomo');

  return serveProfile(c, resolveTokenConstantTime(token), format);
});

// Alternate format: /sub/:slug?token=xxx&format=mihomo|base64
subRoutes.get('/:slug', (c) => {
  const rawSlug = c.req.param('slug');
  const slug = rawSlug.replace(/\.(yaml|yml|txt)$/i, '');
  const token = c.req.query('token') || '';
  const queryFormat = (c.req.query('format') || '').toLowerCase();
  const format = queryFormat || (rawSlug.toLowerCase().endsWith('.txt') ? 'base64' : 'mihomo');

  if (!token) {
    return serveProfile(c, { profile: null, managedToken: null }, format);
  }
  const profile = getProfileBySlug(slug);
  if (!profile) {
    return serveProfile(c, { profile: null, managedToken: null }, format);
  }
  return serveProfile(c, resolveTokenConstantTime(token, profile.id), format);
});
