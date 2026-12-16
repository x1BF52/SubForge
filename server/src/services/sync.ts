import {
  getDb,
  getRuleset,
  getSetting,
  getSubscription,
  listDueRulesetIds,
  listDueSubscriptionIds,
  listRulesetIds,
  listSubscriptionIds,
} from '../db/index.js';
import { mergeNodeFingerprints } from '../db/fingerprint.js';
import { parseRulesetContent } from '../parsers/ruleset.js';
import { parseSubscriptionContent, parseUserinfoHeader } from '../parsers/subscription.js';
import type { RulesetRecord, SubscriptionRecord } from '../types.js';
import { emitAlert } from './alerts.js';
import { bumpConfigVersion } from './cache.js';
import { fetchText } from './fetcher.js';

function sanitizeErrorMessage(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err);
  // Redact credentials and query strings in HTTP/SOCKS URLs
  return raw
    .replace(/((?:https?|socks5?h?):\/\/)([^\s/?#]+)([^\s]*)/gi, '$1[redacted-host]')
    .replace(/[^\s/@:]+:[^\s/@]+@/g, '[redacted-auth]@')
    .slice(0, 500);
}

const inFlightSubSyncs = new Map<string, Promise<SyncSubscriptionResult>>();
const inFlightRsSyncs = new Map<string, Promise<SyncRulesetResult>>();

// Exponential backoff for background scheduler retries: 5m -> 15m -> 1h -> 3h
const BACKOFF_STEPS_MS = [5 * 60_000, 15 * 60_000, 60 * 60_000, 180 * 60_000];
const retryBackoff = new Map<string, { failures: number; nextRetryAt: number }>();

function recordSyncFailure(key: string): number {
  const prev = retryBackoff.get(key);
  const failures = (prev?.failures || 0) + 1;
  const delay = BACKOFF_STEPS_MS[Math.min(failures - 1, BACKOFF_STEPS_MS.length - 1)];
  retryBackoff.set(key, { failures, nextRetryAt: Date.now() + delay });
  return failures;
}

function clearSyncBackoff(key: string): void {
  retryBackoff.delete(key);
}

function isInBackoff(key: string, now: number): boolean {
  const state = retryBackoff.get(key);
  return Boolean(state && now < state.nextRetryAt);
}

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

    // Abnormal node-count shrinkage protection for subscriptions (e.g. upstream error page parsed as 1 bogus node)
    if (
      sub.cached_nodes.length >= 10 &&
      nodes.length < Math.max(3, Math.floor(sub.cached_nodes.length * 0.1))
    ) {
      const shrinkMsg = `节点数量异常骤降（原 ${sub.cached_nodes.length} 个 → 新 ${nodes.length} 个），已拒绝覆盖并保留上次缓存`;
      emitAlert({
        key: `sub-shrink:${id}`,
        level: 'error',
        title: `机场「${sub.name}」节点数异常骤降被拦截`,
        message: shrinkMsg,
      });
      throw new Error(shrinkMsg);
    }

    const prevNames = new Set(sub.cached_nodes.map((n) => n.name));
    const nextNames = new Set(nodes.map((n) => n.name));
    let addedCount = 0;
    let removedCount = 0;
    for (const name of nextNames) if (!prevNames.has(name)) addedCount++;
    for (const name of prevNames) if (!nextNames.has(name)) removedCount++;

    const parsedUserinfo = parseUserinfoHeader(res.headers['subscription-userinfo']);
    // Full-replace userinfo when upstream returns a valid header so stale expire/total fields don't linger
    const mergedUserinfo =
      Object.keys(parsedUserinfo).length > 0 ? parsedUserinfo : sub.userinfo;

    // Guard against concurrent URL edit while fetch was in flight
    const latest = getSubscription(id);
    if (!latest || latest.url !== sub.url) {
      return {
        ok: false,
        subscription: latest || sub,
        nodeCount: (latest || sub).cached_nodes.length,
        error: '同步期间订阅地址已变更，已放弃写入旧结果',
      };
    }

    const nextNodesJson = JSON.stringify(nodes);
    const prevNodesJson = JSON.stringify(sub.cached_nodes);
    const nextUserinfoJson = JSON.stringify(mergedUserinfo);
    const prevUserinfoJson = JSON.stringify(sub.userinfo);
    const nextFingerprintsJson = JSON.stringify(
      mergeNodeFingerprints(latest.node_fingerprints, id, nodes),
    );
    const contentChanged = nextNodesJson !== prevNodesJson || nextUserinfoJson !== prevUserinfoJson;

    const writeNow = Date.now();
    getDb()
      .prepare(`
        UPDATE subscriptions
        SET cached_nodes = ?, node_fingerprints = ?, raw_node_count = ?, userinfo = ?, last_sync_at = ?, last_status = 'ok', last_error = '', updated_at = ?
        WHERE id = ?
      `)
      .run(nextNodesJson, nextFingerprintsJson, nodes.length, nextUserinfoJson, writeNow, writeNow, id);

    clearSyncBackoff(`sub:${id}`);
    if (contentChanged) {
      bumpConfigVersion();
    }

    // Emit proactive expiry / quota alerts
    if (mergedUserinfo.expire && mergedUserinfo.expire > 0) {
      const expMs = mergedUserinfo.expire > 1e12 ? mergedUserinfo.expire : mergedUserinfo.expire * 1000;
      const daysLeft = (expMs - now) / 86_400_000;
      if (daysLeft <= 0) {
        emitAlert({
          key: `sub-expired:${id}`,
          level: 'error',
          title: `机场「${sub.name}」已到期`,
          message: `订阅已过期${sub.auto_exclude_expired !== false ? '，系统已自动剔除其节点与流量统计' : ''}，请及时续费。`,
        });
      } else if (daysLeft <= 3) {
        emitAlert({
          key: `sub-expiring:${id}`,
          level: 'warning',
          title: `机场「${sub.name}」即将到期`,
          message: `剩余约 ${Math.max(1, Math.ceil(daysLeft))} 天到期，请提前留意续费。`,
        });
      }
    }
    if (mergedUserinfo.total && mergedUserinfo.total > 0) {
      const used = (mergedUserinfo.upload || 0) + (mergedUserinfo.download || 0);
      const ratio = used / mergedUserinfo.total;
      if (ratio >= 1) {
        emitAlert({
          key: `sub-exhausted:${id}`,
          level: 'error',
          title: `机场「${sub.name}」流量已耗尽`,
          message: `已用流量达到总额度 100%${sub.auto_exclude_expired !== false ? '，已自动剔除节点直至重置' : ''}。`,
        });
      } else if (ratio >= 0.95) {
        emitAlert({
          key: `sub-low-quota:${id}`,
          level: 'warning',
          title: `机场「${sub.name}」流量告急`,
          message: `已使用 ${(ratio * 100).toFixed(1)}% 流量，请注意剩余额度。`,
        });
      }
    }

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
    const failCount = recordSyncFailure(`sub:${id}`);
    if (failCount >= 2) {
      emitAlert({
        key: `sub-sync-fail:${id}`,
        level: 'warning',
        title: `机场「${sub.name}」连续同步失败 (${failCount} 次)`,
        message: `最近错误：${message}（已保留上次可用节点缓存并自动退避重试）`,
      });
    }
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
  const ids = listSubscriptionIds(onlyEnabled);
  const results: SyncSubscriptionResult[] = [];
  for (const id of ids) {
    results.push(await syncSubscription(id));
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

    // Abnormal shrinkage protection for large rulesets (e.g. upstream returned error page with a few parseable lines)
    if (rs.rule_count >= 100 && rules.length < Math.max(50, Math.floor(rs.rule_count * 0.1))) {
      const shrinkMsg = `规则数量异常骤降（原 ${rs.rule_count} 条 → 新 ${rules.length} 条），已拒绝覆盖并保留上次缓存`;
      emitAlert({
        key: `rs-shrink:${id}`,
        level: 'error',
        title: `规则集「${rs.name}」异常骤降被拦截`,
        message: shrinkMsg,
      });
      throw new Error(shrinkMsg);
    }

    // Guard against concurrent URL/format edit while fetch was in flight
    const latest = getDb()
      .prepare('SELECT url, format FROM rulesets WHERE id = ?')
      .get(id) as { url: string; format: string } | undefined;
    if (!latest || latest.url !== rs.url || latest.format !== rs.format) {
      return {
        ok: false,
        ruleset: getRuleset(id) || rs,
        ruleCount: rs.rule_count,
        error: '同步期间规则集配置已变更，已放弃写入旧结果',
      };
    }

    const nextRulesJson = JSON.stringify(rules);
    const prevRulesJson = JSON.stringify(rs.cached_rules);
    const contentChanged = nextRulesJson !== prevRulesJson;

    getDb()
      .prepare(`
        UPDATE rulesets
        SET cached_rules = ?, rule_count = ?, last_sync_at = ?, last_status = 'ok', last_error = '', updated_at = ?
        WHERE id = ?
      `)
      .run(nextRulesJson, rules.length, now, now, id);

    clearSyncBackoff(`rs:${id}`);
    if (contentChanged) {
      bumpConfigVersion();
    }

    return {
      ok: true,
      ruleset: getRuleset(id)!,
      ruleCount: rules.length,
    };
  } catch (err) {
    const message = sanitizeErrorMessage(err);
    const failCount = recordSyncFailure(`rs:${id}`);
    if (failCount >= 2) {
      emitAlert({
        key: `rs-sync-fail:${id}`,
        level: 'warning',
        title: `规则集「${rs.name}」连续同步失败 (${failCount} 次)`,
        message: `最近错误：${message}（已保留上次规则缓存并自动退避重试）`,
      });
    }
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
  const ids = listRulesetIds(onlyEnabled);
  const results: SyncRulesetResult[] = [];
  for (const id of ids) {
    results.push(await syncRuleset(id));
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
        const dueSubIds = listDueSubscriptionIds(current - subIntervalMin * 60_000);
        for (const id of dueSubIds) {
          if (isInBackoff(`sub:${id}`, current)) continue;
          await syncSubscription(id);
        }
      }

      if (rsIntervalMin > 0) {
        const dueRsIds = listDueRulesetIds(current - rsIntervalMin * 60_000);
        for (const id of dueRsIds) {
          if (isInBackoff(`rs:${id}`, current)) continue;
          await syncRuleset(id);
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
