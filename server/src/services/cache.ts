import crypto from 'node:crypto';
import { monitorEventLoopDelay, performance } from 'node:perf_hooks';
import zlib from 'node:zlib';
import yaml from 'js-yaml';
import {
  getLatestProfileSnapshot,
  getProfileSnapshotById,
  saveProfileSnapshot,
  type ProfileSnapshotSummary,
} from '../db/index.js';
import { formatUserinfoHeader } from '../parsers/subscription.js';
import type { ComposedResult, ProfileRecord } from '../types.js';
import { emitAlert } from './alerts.js';

export interface CachedPayload {
  etag: string;
  gzip: Uint8Array | null;
  raw: Uint8Array | null;
}

export interface CachedDeliveryEntry {
  version: number;
  expiresAt: number | null;
  nodeCount: number;
  ruleCount: number;
  issueCount: number;
  userinfoHeader: string;
  payload: CachedPayload;
  usedFallback?: boolean;
  fallbackReason?: string;
  pinnedSnapshotId?: number;
}

export interface SnapshotDiff {
  addedNodes: string[];
  removedNodes: string[];
  addedGroups: string[];
  removedGroups: string[];
  ruleDelta: number;
  templateChanges: string[];
}

let configVersion = 1;
const deliveryCache = new Map<string, CachedDeliveryEntry>();
const MAX_CACHED_ENTRIES = 24;
let lastComposeMs = 0;

const elMonitor = monitorEventLoopDelay({ resolution: 20 });
elMonitor.enable();

export function bumpConfigVersion(): void {
  configVersion++;
  deliveryCache.clear();
}

export function getCacheStats(): {
  entries: number;
  totalBytes: number;
  lastComposeMs: number;
  eventLoopLagP95Ms: number;
} {
  let totalBytes = 0;
  for (const entry of deliveryCache.values()) {
    totalBytes += entry.payload.gzip?.byteLength || entry.payload.raw?.byteLength || 0;
  }
  const p95Ns = Number(elMonitor.percentile(95) || 0);
  const p95Ms = Number.isFinite(p95Ns) ? Math.round((p95Ns / 1e6) * 10) / 10 : 0;
  return {
    entries: deliveryCache.size,
    totalBytes,
    lastComposeMs: Math.round(lastComposeMs * 10) / 10,
    eventLoopLagP95Ms: p95Ms,
  };
}

function makeHash(buf: Buffer | Uint8Array): string {
  return crypto.createHash('sha1').update(buf).digest('base64url').slice(0, 20);
}

function packPayload(content: string): { payload: CachedPayload; hash: string; byteLength: number } {
  const buf = Buffer.from(content, 'utf8');
  const hash = makeHash(buf);
  const etag = `"${hash}"`;
  if (buf.length > 1024) {
    return {
      hash,
      byteLength: buf.length,
      payload: {
        etag,
        gzip: new Uint8Array(zlib.gzipSync(buf, { level: 6 })),
        raw: null,
      },
    };
  }
  return {
    hash,
    byteLength: buf.length,
    payload: {
      etag,
      gzip: null,
      raw: new Uint8Array(buf),
    },
  };
}

export function decodeCachedPayload(payload: CachedPayload): Uint8Array {
  if (payload.raw) return payload.raw;
  if (payload.gzip) return new Uint8Array(zlib.gunzipSync(payload.gzip));
  return new Uint8Array(0);
}

function extractSummary(composed: ComposedResult): ProfileSnapshotSummary {
  let fakeIpRange: string | undefined;
  let allowLan: boolean | null = null;
  let ipv6: boolean | null = null;
  try {
    // Parse only header lines before `proxies:` for fast summary extraction on 100k+ rule files
    const match = composed.yaml.match(/^(?:---\s*\n)?proxies\s*:/m);
    const proxiesIdx = match?.index ?? -1;
    const headerSlice =
      proxiesIdx > 0
        ? composed.yaml.slice(0, proxiesIdx)
        : proxiesIdx === 0
          ? ''
          : composed.yaml.slice(0, 8192);
    const doc = headerSlice ? (yaml.load(headerSlice) as Record<string, unknown> | null) : null;
    if (doc && typeof doc === 'object') {
      if (typeof doc['allow-lan'] === 'boolean') allowLan = doc['allow-lan'];
      if (typeof doc.ipv6 === 'boolean') ipv6 = doc.ipv6;
      const dns = doc.dns as Record<string, unknown> | undefined;
      if (dns && typeof dns['fake-ip-range'] === 'string') {
        fakeIpRange = dns['fake-ip-range'];
      }
    }
  } catch {
    // Best-effort summary metadata
  }

  return {
    nodeNames: composed.activeNodes.map((n) => n.proxy.name),
    groupNames: composed.groupNames,
    ruleCount: composed.ruleCount,
    fakeIpRange,
    allowLan,
    ipv6,
  };
}

export function computeSnapshotDiff(
  prev: ProfileSnapshotSummary,
  curr: ProfileSnapshotSummary,
): SnapshotDiff {
  const prevNodes = new Set(prev.nodeNames || []);
  const currNodes = new Set(curr.nodeNames || []);
  const prevGroups = new Set(prev.groupNames || []);
  const currGroups = new Set(curr.groupNames || []);

  const addedNodes = (curr.nodeNames || []).filter((n) => !prevNodes.has(n));
  const removedNodes = (prev.nodeNames || []).filter((n) => !currNodes.has(n));
  const addedGroups = (curr.groupNames || []).filter((g) => !prevGroups.has(g));
  const removedGroups = (prev.groupNames || []).filter((g) => !currGroups.has(g));
  const ruleDelta = (curr.ruleCount || 0) - (prev.ruleCount || 0);

  const templateChanges: string[] = [];
  if ((prev.fakeIpRange || '') !== (curr.fakeIpRange || '')) {
    templateChanges.push(`fake-ip-range: ${prev.fakeIpRange || '未设'} → ${curr.fakeIpRange || '未设'}`);
  }
  if (prev.allowLan !== curr.allowLan) {
    templateChanges.push(`allow-lan: ${String(prev.allowLan)} → ${String(curr.allowLan)}`);
  }
  if (prev.ipv6 !== curr.ipv6) {
    templateChanges.push(`ipv6: ${String(prev.ipv6)} → ${String(curr.ipv6)}`);
  }

  return {
    addedNodes,
    removedNodes,
    addedGroups,
    removedGroups,
    ruleDelta,
    templateChanges,
  };
}

function storeEntry(cacheKey: string, startVersion: number, entry: CachedDeliveryEntry): void {
  if (configVersion !== startVersion) return;
  if (!deliveryCache.has(cacheKey) && deliveryCache.size >= MAX_CACHED_ENTRIES) {
    const oldest = deliveryCache.keys().next().value;
    if (oldest) deliveryCache.delete(oldest);
  }
  deliveryCache.set(cacheKey, entry);
}

export function getOrBuildDeliveryCache(
  profile: ProfileRecord,
  format: 'mihomo' | 'base64',
  builder: () => ComposedResult,
): CachedDeliveryEntry {
  const cacheKey = `${profile.id}:${format}`;
  const now = Date.now();
  const existing = deliveryCache.get(cacheKey);
  if (
    existing &&
    existing.version === configVersion &&
    (!existing.expiresAt || now < existing.expiresAt)
  ) {
    deliveryCache.delete(cacheKey);
    deliveryCache.set(cacheKey, existing);
    return existing;
  }

  const startVersion = configVersion;

  // Manual rollback pin: serve the explicitly pinned Mihomo snapshot directly without re-composing
  if (format === 'mihomo' && profile.pinned_snapshot_id) {
    const pinned = getProfileSnapshotById(profile.id, profile.pinned_snapshot_id);
    if (pinned?.yaml_gzip) {
      const pinnedEntry: CachedDeliveryEntry = {
        version: startVersion,
        expiresAt: null,
        nodeCount: pinned.node_count,
        ruleCount: pinned.rule_count,
        issueCount: 0,
        userinfoHeader: pinned.userinfo_header,
        payload: {
          etag: `"${pinned.content_hash}"`,
          gzip: pinned.yaml_gzip,
          raw: null,
        },
        pinnedSnapshotId: pinned.id,
      };
      storeEntry(cacheKey, startVersion, pinnedEntry);
      return pinnedEntry;
    }
  }

  const t0 = performance.now();
  let composed: ComposedResult;
  try {
    composed = builder();
    lastComposeMs = performance.now() - t0;
  } catch (err) {
    lastComposeMs = performance.now() - t0;
    if (format === 'mihomo') {
      const lkg = getLatestProfileSnapshot(profile.id);
      if (lkg?.yaml_gzip) {
        const reason = err instanceof Error ? err.message : String(err);
        emitAlert({
          key: `lkg-exc:${profile.id}:${lkg.content_hash}`,
          level: 'error',
          title: `方案「${profile.name}」合成异常，已自动回退上次有效配置`,
          message: `配置合成抛出异常（${reason}），已自动下发最近一次有效快照（${lkg.node_count} 节点 / ${lkg.rule_count} 规则）以防止设备断网。`,
        });
        const fallbackEntry: CachedDeliveryEntry = {
          version: startVersion,
          expiresAt: Date.now() + 60_000,
          nodeCount: lkg.node_count,
          ruleCount: lkg.rule_count,
          issueCount: 1,
          userinfoHeader: lkg.userinfo_header,
          payload: {
            etag: `"${lkg.content_hash}"`,
            gzip: lkg.yaml_gzip,
            raw: null,
          },
          usedFallback: true,
          fallbackReason: reason,
        };
        storeEntry(cacheKey, startVersion, fallbackEntry);
        return fallbackEntry;
      }
    }
    throw err;
  }

  if (format === 'base64') {
    const packed = packPayload(composed.base64);
    const entry: CachedDeliveryEntry = {
      version: startVersion,
      expiresAt: composed.nextExpireAt ?? null,
      nodeCount: composed.activeNodes.length,
      ruleCount: 0,
      issueCount: composed.issues.length,
      userinfoHeader: composed.userinfo ? formatUserinfoHeader(composed.userinfo) : '',
      payload: packed.payload,
    };
    storeEntry(cacheKey, startVersion, entry);
    return entry;
  }

  // Mihomo YAML delivery with Last-Known-Good (LKG) snapshot fallback protection
  const errorIssues = composed.issues.filter((i) => i.level === 'error');
  const shouldFallback = errorIssues.length > 0;
  if (shouldFallback) {
    const lkg = getLatestProfileSnapshot(profile.id);
    if (lkg?.yaml_gzip) {
      const reason = errorIssues.map((e) => e.message).join('; ');
      emitAlert({
        key: `lkg:${profile.id}:${lkg.content_hash}`,
        level: 'error',
        title: `方案「${profile.name}」合成出错，已自动回退上次有效配置`,
        message: `检测到严重配置错误（${reason}），已自动下发最近一次有效快照（${lkg.node_count} 节点 / ${lkg.rule_count} 规则）以防止设备断网。`,
      });
      const fallbackEntry: CachedDeliveryEntry = {
        version: startVersion,
        expiresAt: composed.nextExpireAt ?? null,
        nodeCount: lkg.node_count,
        ruleCount: lkg.rule_count,
        issueCount: composed.issues.length,
        userinfoHeader: lkg.userinfo_header,
        payload: {
          etag: `"${lkg.content_hash}"`,
          gzip: lkg.yaml_gzip,
          raw: null,
        },
        usedFallback: true,
        fallbackReason: reason,
      };
      storeEntry(cacheKey, startVersion, fallbackEntry);
      return fallbackEntry;
    }
  }

  const packed = packPayload(composed.yaml);
  const userinfoHeader = composed.userinfo ? formatUserinfoHeader(composed.userinfo) : '';

  // Save Last-Known-Good snapshot when composition succeeds without error issues & version did not drift
  if (errorIssues.length === 0 && composed.activeNodes.length > 0 && configVersion === startVersion) {
    try {
      const gzipBlob =
        packed.payload.gzip || new Uint8Array(zlib.gzipSync(Buffer.from(composed.yaml, 'utf8'), { level: 6 }));
      saveProfileSnapshot({
        profile_id: profile.id,
        content_hash: packed.hash,
        node_count: composed.activeNodes.length,
        group_count: composed.groupNames.length,
        rule_count: composed.ruleCount,
        byte_length: packed.byteLength,
        yaml_gzip: gzipBlob,
        summary: extractSummary(composed),
        userinfo_header: userinfoHeader,
      });
    } catch (err) {
      console.error('[snapshot] failed to persist snapshot:', err);
    }
  }

  const entry: CachedDeliveryEntry = {
    version: startVersion,
    expiresAt: composed.nextExpireAt ?? null,
    nodeCount: composed.activeNodes.length,
    ruleCount: composed.ruleCount,
    issueCount: composed.issues.length,
    userinfoHeader,
    payload: packed.payload,
  };
  storeEntry(cacheKey, startVersion, entry);
  return entry;
}
