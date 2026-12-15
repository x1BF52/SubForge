import crypto from 'node:crypto';
import zlib from 'node:zlib';
import { formatUserinfoHeader } from '../parsers/subscription.js';
import type { ComposedResult } from '../types.js';

export interface CachedPayload {
  etag: string;
  gzip: Uint8Array | null;
  raw: Uint8Array | null;
}

export interface CachedProfileEntry {
  version: number;
  expiresAt: number | null;
  nodeCount: number;
  ruleCount: number;
  issueCount: number;
  userinfoHeader: string;
  mihomo: CachedPayload;
  base64: CachedPayload;
}

let configVersion = 1;
const profileCache = new Map<string, CachedProfileEntry>();
const MAX_CACHED_PROFILES = 16;

export function bumpConfigVersion(): void {
  configVersion++;
  profileCache.clear();
}

function makeEtag(buf: Buffer): string {
  const hash = crypto.createHash('sha1').update(buf).digest('base64url').slice(0, 16);
  return `"v${configVersion}-${hash}"`;
}

function packPayload(content: string): CachedPayload {
  const buf = Buffer.from(content, 'utf8');
  const etag = makeEtag(buf);
  if (buf.length > 1024) {
    // Store only compressed bytes in memory to minimize RSS on large inlined rulesets
    return {
      etag,
      gzip: new Uint8Array(zlib.gzipSync(buf, { level: 6 })),
      raw: null,
    };
  }
  return {
    etag,
    gzip: null,
    raw: new Uint8Array(buf),
  };
}

export function decodeCachedPayload(payload: CachedPayload): Uint8Array {
  if (payload.raw) return payload.raw;
  if (payload.gzip) return new Uint8Array(zlib.gunzipSync(payload.gzip));
  return new Uint8Array(0);
}

export function getOrBuildProfileCache(
  profileId: string,
  builder: () => ComposedResult,
): CachedProfileEntry {
  const now = Date.now();
  const existing = profileCache.get(profileId);
  if (
    existing &&
    existing.version === configVersion &&
    (!existing.expiresAt || now < existing.expiresAt)
  ) {
    // Refresh LRU position
    profileCache.delete(profileId);
    profileCache.set(profileId, existing);
    return existing;
  }

  const startVersion = configVersion;
  const composed = builder();
  const entry: CachedProfileEntry = {
    version: startVersion,
    expiresAt: composed.nextExpireAt ?? null,
    nodeCount: composed.activeNodes.length,
    ruleCount: composed.ruleCount,
    issueCount: composed.issues.length,
    userinfoHeader: composed.userinfo ? formatUserinfoHeader(composed.userinfo) : '',
    mihomo: packPayload(composed.yaml),
    base64: packPayload(composed.base64),
  };

  // Only store if no config mutation invalidated the cache while building
  if (configVersion === startVersion) {
    if (profileCache.size >= MAX_CACHED_PROFILES) {
      const oldest = profileCache.keys().next().value;
      if (oldest) profileCache.delete(oldest);
    }
    profileCache.set(profileId, entry);
  }
  return entry;
}
