import { Hono } from 'hono';
import {
  clearAlertEvents,
  getDatabaseFileSizeBytes,
  getDb,
  getSetting,
  listAlertEvents,
  listAuditLogs,
  listChainProxies,
  listCustomNodes,
  listCustomRules,
  listProfiles,
  listProxyGroups,
  listRulesetMetadata,
  listSubscriptions,
  setSetting,
} from '../db/index.js';
import { sendTestAlert } from '../services/alerts.js';
import { getCacheStats } from '../services/cache.js';
import { getSubscriptionUnavailableReason, processSubscriptionNodes } from '../services/composer.js';

export const systemRoutes = new Hono();

systemRoutes.get('/dashboard', (c) => {
  const subs = listSubscriptions();
  const customNodes = listCustomNodes();
  const chains = listChainProxies();
  const rulesets = listRulesetMetadata();
  const customRules = listCustomRules();
  const groups = listProxyGroups();
  const profiles = listProfiles();
  const logs = listAuditLogs(20);

  let totalSubNodes = 0;
  const subSummaries = subs.map((s) => {
    const filteredCount = processSubscriptionNodes(s).nodes.length;
    const unavailableReason = getSubscriptionUnavailableReason(s);
    if (s.enabled && !unavailableReason) totalSubNodes += filteredCount;
    return {
      id: s.id,
      name: s.name,
      enabled: s.enabled,
      raw_node_count: s.raw_node_count,
      filtered_node_count: filteredCount,
      auto_exclude_expired: s.auto_exclude_expired,
      unavailable_reason: unavailableReason,
      userinfo: s.userinfo,
      last_sync_at: s.last_sync_at,
      last_status: s.last_status,
      last_error: s.last_error,
    };
  });

  const totalCachedRules = rulesets
    .filter((r) => r.enabled)
    .reduce((acc, r) => acc + r.rule_count, 0);

  const mem = process.memoryUsage();
  const cacheStats = getCacheStats();
  const dbBytes = getDatabaseFileSizeBytes();

  return c.json({
    stats: {
      subscriptions: subs.length,
      enabledSubscriptions: subs.filter((s) => s.enabled).length,
      subNodes: totalSubNodes,
      customNodes: customNodes.filter((n) => n.enabled).length,
      chains: chains.filter((ch) => ch.enabled).length,
      rulesets: rulesets.filter((r) => r.enabled).length,
      unsyncedRulesets: rulesets.filter((r) => r.enabled && r.rule_count === 0).length,
      cachedRules: totalCachedRules,
      customRules: customRules.filter((r) => r.enabled).length,
      groups: groups.filter((g) => g.enabled).length,
      profiles: profiles.length,
    },
    runtime: {
      rssMB: Math.round((mem.rss / 1024 / 1024) * 10) / 10,
      heapUsedMB: Math.round((mem.heapUsed / 1024 / 1024) * 10) / 10,
      uptimeSec: Math.floor(process.uptime()),
      dbSizeKB: Math.round(dbBytes / 1024),
      cacheEntries: cacheStats.entries,
      cacheBytesKB: Math.round(cacheStats.totalBytes / 1024),
      lastComposeMs: cacheStats.lastComposeMs,
      eventLoopLagP95Ms: cacheStats.eventLoopLagP95Ms,
    },
    alerts: listAlertEvents(20),
    subscriptions: subSummaries,
    recentLogs: logs,
  });
});

systemRoutes.delete('/alerts', (c) => {
  clearAlertEvents();
  return c.json({ ok: true });
});

systemRoutes.post('/alerts/test', async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as { webhookUrl?: string };
  try {
    await sendTestAlert(body.webhookUrl !== undefined ? String(body.webhookUrl) : undefined);
    return c.json({ ok: true });
  } catch (err) {
    return c.json({ error: err instanceof Error ? err.message : '发送测试通知失败' }, 400);
  }
});

systemRoutes.get('/logs', (c) => {
  const raw = Number(c.req.query('limit') || 100);
  const limit = Number.isFinite(raw) ? Math.max(1, Math.min(Math.floor(raw), 500)) : 100;
  return c.json({ items: listAuditLogs(limit) });
});

systemRoutes.delete('/logs', (c) => {
  getDb().exec('DELETE FROM audit_logs');
  return c.json({ ok: true });
});

systemRoutes.get('/settings', (c) => {
  return c.json({
    global_proxy: getSetting('global_proxy', ''),
    github_mirror: getSetting('github_mirror', ''),
    alert_webhook_url: getSetting('alert_webhook_url', ''),
    auto_sync_interval_min: Number(getSetting('auto_sync_interval_min', '360')),
    ruleset_sync_interval_min: Number(getSetting('ruleset_sync_interval_min', '1440')),
  });
});

function validateOptionalUrl(raw: string, allowedProtocols: string[]): string | null {
  if (!raw) return null;
  try {
    const u = new URL(raw);
    if (!allowedProtocols.includes(u.protocol)) {
      return `不支持的协议: ${u.protocol}`;
    }
    return null;
  } catch {
    return `无效的 URL: ${raw}`;
  }
}

systemRoutes.put('/settings', async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
  if (body.global_proxy !== undefined) {
    const proxy = String(body.global_proxy).trim();
    const err = validateOptionalUrl(proxy, ['http:', 'https:', 'socks5:', 'socks5h:', 'socks4:', 'socks:']);
    if (err) return c.json({ error: `全局抓取代理格式无效 (${err})` }, 400);
    setSetting('global_proxy', proxy);
  }
  if (body.github_mirror !== undefined) {
    const mirror = String(body.github_mirror).trim();
    const err = validateOptionalUrl(mirror, ['http:', 'https:']);
    if (err) return c.json({ error: `GitHub 镜像前缀格式无效 (${err})` }, 400);
    setSetting('github_mirror', mirror);
  }
  if (body.alert_webhook_url !== undefined) {
    const hook = String(body.alert_webhook_url).trim();
    const err = validateOptionalUrl(hook, ['http:', 'https:']);
    if (err) return c.json({ error: `告警 Webhook 格式无效 (${err})` }, 400);
    setSetting('alert_webhook_url', hook);
  }
  if (body.auto_sync_interval_min !== undefined) {
    const val = Math.max(0, Math.min(10080, Number(body.auto_sync_interval_min) || 0));
    setSetting('auto_sync_interval_min', String(val));
  }
  if (body.ruleset_sync_interval_min !== undefined) {
    const val = Math.max(0, Math.min(43200, Number(body.ruleset_sync_interval_min) || 0));
    setSetting('ruleset_sync_interval_min', String(val));
  }
  return c.json({ ok: true });
});

systemRoutes.get('/backup', (c) => {
  const includeCache = c.req.query('includeCache') === '1';
  const rawSubs = getDb().prepare('SELECT * FROM subscriptions').all() as Record<string, unknown>[];
  const rawRulesets = getDb().prepare('SELECT * FROM rulesets').all() as Record<string, unknown>[];

  const subscriptions = includeCache
    ? rawSubs
    : rawSubs.map((row) => ({
        ...row,
        cached_nodes: '[]',
        node_fingerprints: '{}',
        userinfo: '{}',
        raw_node_count: 0,
        last_sync_at: null,
        last_status: 'never',
      }));
  const rulesets = includeCache
    ? rawRulesets
    : rawRulesets.map((row) => ({ ...row, cached_rules: '[]', rule_count: 0, last_sync_at: null, last_status: 'never' }));

  const backup = {
    version: 1,
    includeCache,
    exportedAt: new Date().toISOString(),
    settings: {
      base_template_yaml: getSetting('base_template_yaml', ''),
      global_proxy: getSetting('global_proxy', ''),
      github_mirror: getSetting('github_mirror', ''),
      alert_webhook_url: getSetting('alert_webhook_url', ''),
      auto_sync_interval_min: getSetting('auto_sync_interval_min', '360'),
      ruleset_sync_interval_min: getSetting('ruleset_sync_interval_min', '1440'),
    },
    subscriptions,
    custom_nodes: getDb().prepare('SELECT * FROM custom_nodes').all(),
    chain_proxies: getDb().prepare('SELECT * FROM chain_proxies').all(),
    rulesets,
    custom_rules: getDb().prepare('SELECT * FROM custom_rules').all(),
    proxy_groups: getDb().prepare('SELECT * FROM proxy_groups').all(),
    profiles: getDb().prepare('SELECT * FROM profiles').all(),
    profile_tokens: getDb().prepare('SELECT * FROM profile_tokens').all(),
  };

  c.header('Cache-Control', 'no-store');
  const suffix = includeCache ? 'full' : 'config';
  c.header('Content-Disposition', `attachment; filename="subforge-backup-${suffix}-${Date.now()}.json"`);
  return c.json(backup);
});

systemRoutes.post('/restore', async (c) => {
  const body = (await c.req.json().catch(() => null)) as Record<string, unknown> | null;
  if (!body || body.version !== 1) {
    return c.json({ error: '无效的备份文件格式（需要 version: 1）' }, 400);
  }

  const db = getDb();
  const tables = [
    'subscriptions',
    'custom_nodes',
    'chain_proxies',
    'rulesets',
    'custom_rules',
    'proxy_groups',
    'profiles',
    'profile_tokens',
  ] as const;

  const allowedColumns: Record<string, Set<string>> = {};
  for (const t of tables) {
    const cols = db.prepare(`PRAGMA table_info(${t})`).all() as { name: string }[];
    allowedColumns[t] = new Set(cols.map((col) => col.name));
  }

  db.exec('BEGIN IMMEDIATE');
  try {
    if (body.settings && typeof body.settings === 'object') {
      const s = body.settings as Record<string, unknown>;
      if (typeof s.base_template_yaml === 'string') {
        setSetting('base_template_yaml', s.base_template_yaml);
      }
      if (typeof s.global_proxy === 'string') {
        const proxy = s.global_proxy.trim();
        const err = validateOptionalUrl(proxy, ['http:', 'https:', 'socks5:', 'socks5h:', 'socks4:', 'socks:']);
        if (err) throw new Error(`全局抓取代理格式无效 (${err})`);
        setSetting('global_proxy', proxy);
      }
      if (typeof s.github_mirror === 'string') {
        const mirror = s.github_mirror.trim();
        const err = validateOptionalUrl(mirror, ['http:', 'https:']);
        if (err) throw new Error(`GitHub 镜像前缀格式无效 (${err})`);
        setSetting('github_mirror', mirror);
      }
      if (typeof s.alert_webhook_url === 'string') {
        const hook = s.alert_webhook_url.trim();
        const err = validateOptionalUrl(hook, ['http:', 'https:']);
        if (err) throw new Error(`告警 Webhook 格式无效 (${err})`);
        setSetting('alert_webhook_url', hook);
      }
      if (s.auto_sync_interval_min !== undefined) {
        const v = Math.max(0, Math.min(10080, Number(s.auto_sync_interval_min) || 0));
        setSetting('auto_sync_interval_min', String(v));
      }
      if (s.ruleset_sync_interval_min !== undefined) {
        const v = Math.max(0, Math.min(43200, Number(s.ruleset_sync_interval_min) || 0));
        setSetting('ruleset_sync_interval_min', String(v));
      }
    }

    const requiredNonEmptyByTable: Record<string, string[]> = {
      subscriptions: ['id', 'name', 'url'],
      custom_nodes: ['id', 'name', 'proxy_json'],
      chain_proxies: ['id', 'name', 'landing_key', 'dialer_proxy'],
      rulesets: ['id', 'name', 'url', 'target'],
      custom_rules: ['id', 'rule_type', 'payload', 'target'],
      proxy_groups: ['id', 'name', 'type'],
      profiles: ['id', 'name', 'slug', 'token'],
      profile_tokens: ['id', 'profile_id', 'name', 'token'],
    };

    const jsonArrayColumns: Record<string, string[]> = {
      subscriptions: ['rename_rules', 'cached_nodes'],
      custom_nodes: ['tags'],
      rulesets: ['cached_rules'],
      proxy_groups: ['include_sources', 'static_proxies'],
      profiles: [
        'source_ids',
        'source_order',
        'node_order',
        'pinned_keys',
        'excluded_keys',
        'ruleset_ids',
        'excluded_custom_rule_ids',
        'group_ids',
      ],
    };
    const jsonObjectColumns: Record<string, string[]> = {
      subscriptions: ['userinfo', 'node_fingerprints'],
      custom_nodes: ['proxy_json'],
      chain_proxies: ['override_json'],
    };

    for (const table of tables) {
      const rows = body[table];
      if (!Array.isArray(rows)) {
        // When restoring a legacy backup that has profiles but no profile_tokens, clear stale tokens
        if (table === 'profile_tokens' && Array.isArray(body.profiles)) {
          db.exec('DELETE FROM "profile_tokens"');
        }
        continue;
      }
      if (rows.length > 20000) {
        throw new Error(`表 ${table} 行数超出上限 (20000)`);
      }
      db.exec(`DELETE FROM "${table}"`);
      for (const row of rows) {
        if (!row || typeof row !== 'object' || Array.isArray(row)) {
          throw new Error(`表 ${table} 包含非对象记录`);
        }
        const record = row as Record<string, unknown>;
        for (const reqField of requiredNonEmptyByTable[table] || []) {
          const val = record[reqField];
          if (typeof val !== 'string' || !val.trim()) {
            throw new Error(`表 ${table} 缺少必填字段 "${reqField}"`);
          }
        }
        for (const col of jsonArrayColumns[table] || []) {
          if (record[col] !== undefined && record[col] !== null) {
            const parsed = typeof record[col] === 'string' ? JSON.parse(record[col] as string) : record[col];
            if (!Array.isArray(parsed)) {
              throw new Error(`表 ${table} 字段 "${col}" 必须是 JSON 数组`);
            }
          }
        }
        for (const col of jsonObjectColumns[table] || []) {
          if (record[col] !== undefined && record[col] !== null) {
            const parsed = typeof record[col] === 'string' ? JSON.parse(record[col] as string) : record[col];
            if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
              throw new Error(`表 ${table} 字段 "${col}" 必须是 JSON 对象`);
            }
          }
        }
        const entries = Object.entries(record).filter(([k]) => allowedColumns[table].has(k));
        if (entries.length === 0) continue;
        // Snapshots are not included in backup and CASCADE-deleted with profiles; clear dangling pinned_snapshot_id
        const sanitizedEntries: [string, unknown][] =
          table === 'profiles'
            ? entries.map(([k, v]): [string, unknown] => (k === 'pinned_snapshot_id' ? [k, null] : [k, v]))
            : entries;
        const colNames = sanitizedEntries.map(([k]) => `"${k.replace(/"/g, '""')}"`).join(', ');
        const placeholders = sanitizedEntries.map(() => '?').join(', ');
        const values = sanitizedEntries.map(([, v]) =>
          v === null || v === undefined ? null : typeof v === 'object' ? JSON.stringify(v) : v,
        );
        db.prepare(`INSERT INTO "${table}" (${colNames}) VALUES (${placeholders})`).run(
          ...(values as (string | number | null)[]),
        );
      }
    }

    db.exec('COMMIT');
    return c.json({ ok: true });
  } catch (err) {
    db.exec('ROLLBACK');
    return c.json(
      { error: `恢复失败: ${err instanceof Error ? err.message : String(err)}` },
      400,
    );
  }
});
