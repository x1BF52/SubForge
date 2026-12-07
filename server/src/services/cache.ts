import crypto from 'node:crypto';
import zlib from 'node:zlib';
import type { ComposedResult } from '../types.js';

interface CachedProfileEntry {
  version: number;
  composed: ComposedResult;
  etagMihomo: string;
  etagBase64: string;
  gzipMihomo: Uint8Array | null;
  gzipBase64: Uint8Array | null;
}

let configVersion = 1;
const profileCache = new Map<string, CachedProfileEntry>();
const MAX_CACHED_PROFILES = 32;

export function bumpConfigVersion(): void {
  configVersion++;
  profileCache.clear();
}

export function getConfigVersion(): number {
  return configVersion;
}

function makeEtag(content: string): string {
  const hash = crypto.createHash('sha1').update(content).digest('base64url').slice(0, 16);
  return `"v${configVersion}-${hash}"`;
}

export function getOrBuildProfileCache(
  profileId: string,
  builder: () => ComposedResult,
): CachedProfileEntry {
  const existing = profileCache.get(profileId);
  if (existing && existing.version === configVersion) {
    return existing;
  }

  const composed = builder();
  const entry: CachedProfileEntry = {
    version: configVersion,
    composed,
    etagMihomo: makeEtag(composed.yaml),
    etagBase64: makeEtag(composed.base64),
    gzipMihomo:
      composed.yaml.length > 1024
        ? new Uint8Array(zlib.gzipSync(Buffer.from(composed.yaml, 'utf8'), { level: 6 }))
        : null,
    gzipBase64:
      composed.base64.length > 1024
        ? new Uint8Array(zlib.gzipSync(Buffer.from(composed.base64, 'utf8'), { level: 6 }))
        : null,
  };

  if (profileCache.size >= MAX_CACHED_PROFILES) {
    const oldest = profileCache.keys().next().value;
    if (oldest) profileCache.delete(oldest);
  }
  profileCache.set(profileId, entry);
  return entry;
}
