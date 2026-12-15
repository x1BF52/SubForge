import {
  getDb,
  getRuleset,
  getSetting,
  getSubscription,
  listRulesets,
  listSubscriptions,
} from '../db/index.js';
import { parseRulesetContent } from '../parsers/ruleset.js';
import { parseSubscriptionContent, parseUserinfoHeader } from '../parsers/subscription.js';
import type { RulesetRecord, SubscriptionRecord } from '../types.js';
import { bumpConfigVersion } from './cache.js';
import { fetchText } from './fetcher.js';

function sanitizeErrorMessage(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err);
  // Redact query strings / credentials in URLs if present in error messages
  return raw.replace(/(https?:\/\/)([^\s/?#]+)([^\s]*)/gi, '$1[redacted-host]').slice(0, 500);
}

const inFlightSubSyncs = new Map<string, Promise<SyncSubscriptionResult>>();
const inFlightRsSyncs = new Map<string, Promise<SyncRulesetResult>>();

export interface SyncSubscriptionResult {
  ok: boolean;
  subscription: SubscriptionRecord;
  nodeCount: number;
  addedCount?: number;
  removedCount?: number;
  detectedFormat?: string;
  error?: string;
}

async function doSyncSubscription(id: string): Promise<SyncSubscriptionResult> {
  const sub = getSubscription(id);
  if (!sub) {
    throw new Error(`Subscription not found: ${id}`);
  }

  const globalProxy = getSetting('global_proxy', '');
  const effectiveProxy = sub.fetch_proxy || globalProxy;
  const now = Date.now();

  try {
    const res = await fetchText(sub.url, {
      userAgent: sub.user_agent || 'clash-verge/v2.2.3',
      proxyUrl: effectiveProxy,
    });

    if (res.status < 200 || res.status >= 300) {
      throw new Error(`HTTP ${res.status}`);
    }

    const { nodes, detectedFormat } = parseSubscriptionContent(res.text);
    if (nodes.length === 0) {
      throw new Error('未解析出任何有效节点（已保留上次缓存）');
    }

    const prevNames = new Set(sub.cached_nodes.map((n) => n.name));
    const nextNames = new Set(nodes.map((n) => n.name));
    let addedCount = 0;
    let removedCount = 0;
    for (const name of nextNames) if (!prevNames.has(name)) addedCount++;
    for (const name of prevNames) if (!nextNames.has(name)) removedCount++;

    const parsedUserinfo = parseUserinfoHeader(res.headers['subscription-userinfo']);
    const mergedUserinfo =
      Object.keys(parsedUserinfo).length > 0
        ? { ...(sub.userinfo || {}), ...parsedUserinfo }
        : sub.userinfo;

    getDb()
      .prepare(`
        UPDATE subscriptions
        SET cached_nodes = ?, raw_node_count = ?, userinfo = ?, last_sync_at = ?, last_status = 'ok', last_error = '', updated_at = ?
        WHERE id = ?
      `)
      .run(
        JSON.stringify(nodes),
        nodes.length,
        JSON.stringify(mergedUserinfo),
        now,
        now,
        id,
      );

    bumpConfigVersion();

    return {
      ok: true,
      subscription: getSubscription(id)!,
      nodeCount: nodes.length,
      addedCount,
      removedCount,
      detectedFormat,
    };
  } catch (err) {
    const message = sanitizeErrorMessage(err);
    getDb()
      .prepare(`
        UPDATE subscriptions
        SET last_status = 'error', last_error = ?, updated_at = ?
        WHERE id = ?
      `)
      .run(message, now, id);

    return {
      ok: false,
      subscription: getSubscription(id)!,
      nodeCount: sub.cached_nodes.length,
      error: message,
    };
  }
}

export function syncSubscription(id: string): Promise<SyncSubscriptionResult> {
  const existing = inFlightSubSyncs.get(id);
  if (existing) return existing;
  const p = doSyncSubscription(id).finally(() => inFlightSubSyncs.delete(id));
  inFlightSubSyncs.set(id, p);
  return p;
}

export async function syncAllSubscriptions(onlyEnabled = true): Promise<SyncSubscriptionResult[]> {
  const subs = listSubscriptions().filter((s) => !onlyEnabled || s.enabled);
  const results: SyncSubscriptionResult[] = [];
  for (const sub of subs) {
    results.push(await syncSubscription(sub.id));
  }
  return results;
}

export interface SyncRulesetResult {
  ok: boolean;
  ruleset: RulesetRecord;
  ruleCount: number;
  error?: string;
}

async function doSyncRuleset(id: string): Promise<SyncRulesetResult> {
  const rs = getRuleset(id);
  if (!rs) {
    throw new Error(`Ruleset not found: ${id}`);
  }

  const globalProxy = getSetting('global_proxy', '');
  const githubMirror = getSetting('github_mirror', '');
  const effectiveProxy = rs.fetch_proxy || globalProxy;
  const now = Date.now();

  try {
    const res = await fetchText(rs.url, {
      userAgent: 'SubForge/1.0',
      proxyUrl: effectiveProxy,
      githubMirror,
      useMirror: rs.use_mirror,
    });

    if (res.status < 200 || res.status >= 300) {
      throw new Error(`HTTP ${res.status}`);
    }

    const rules = parseRulesetContent(res.text, rs.format);
    if (rules.length === 0) {
      throw new Error('未解析出任何有效规则（已保留上次缓存）');
    }

    getDb()
      .prepare(`
        UPDATE rulesets
        SET cached_rules = ?, rule_count = ?, last_sync_at = ?, last_status = 'ok', last_error = '', updated_at = ?
        WHERE id = ?
      `)
      .run(JSON.stringify(rules), rules.length, now, now, id);

    bumpConfigVersion();

    return {
      ok: true,
      ruleset: getRuleset(id)!,
      ruleCount: rules.length,
    };
  } catch (err) {
    const message = sanitizeErrorMessage(err);
    getDb()
      .prepare(`
        UPDATE rulesets
        SET last_status = 'error', last_error = ?, updated_at = ?
        WHERE id = ?
      `)
      .run(message, now, id);

    return {
      ok: false,
      ruleset: getRuleset(id)!,
      ruleCount: rs.rule_count,
      error: message,
    };
  }
}

export function syncRuleset(id: string): Promise<SyncRulesetResult> {
  const existing = inFlightRsSyncs.get(id);
  if (existing) return existing;
  const p = doSyncRuleset(id).finally(() => inFlightRsSyncs.delete(id));
  inFlightRsSyncs.set(id, p);
  return p;
}

export async function syncAllRulesets(onlyEnabled = true): Promise<SyncRulesetResult[]> {
  const rulesets = listRulesets().filter((r) => !onlyEnabled || r.enabled);
  const results: SyncRulesetResult[] = [];
  for (const rs of rulesets) {
    results.push(await syncRuleset(rs.id));
  }
  return results;
}

let schedulerTimer: NodeJS.Timeout | null = null;
let syncRunning = false;

export function startBackgroundScheduler(): void {
  if (schedulerTimer) return;

  schedulerTimer = setInterval(async () => {
    if (syncRunning) return;
    syncRunning = true;
    try {
      const current = Date.now();
      const subIntervalMin = Math.max(0, Number(getSetting('auto_sync_interval_min', '360')) || 0);
      const rsIntervalMin = Math.max(0, Number(getSetting('ruleset_sync_interval_min', '1440')) || 0);

      if (subIntervalMin > 0) {
        const staleSubs = listSubscriptions().filter(
          (s) => s.enabled && (!s.last_sync_at || current - s.last_sync_at >= subIntervalMin * 60_000),
        );
        for (const s of staleSubs) {
          await syncSubscription(s.id);
        }
      }

      if (rsIntervalMin > 0) {
        const staleRulesets = listRulesets().filter(
          (r) => r.enabled && (!r.last_sync_at || current - r.last_sync_at >= rsIntervalMin * 60_000),
        );
        for (const r of staleRulesets) {
          await syncRuleset(r.id);
        }
      }
    } catch (err) {
      console.error('[scheduler] sync error:', err);
    } finally {
      syncRunning = false;
    }
  }, 60_000);
  schedulerTimer.unref();
}

export function stopBackgroundScheduler(): void {
  if (schedulerTimer) {
    clearInterval(schedulerTimer);
    schedulerTimer = null;
  }
}
