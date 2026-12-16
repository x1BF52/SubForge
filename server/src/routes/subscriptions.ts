import { Hono } from 'hono';
import { DEFAULT_EXCLUDE_REGEX } from '../db/defaults.js';
import { genId, getDb, getSubscription, listSubscriptions } from '../db/index.js';
import { NONE_SENTINEL, processSubscriptionNodes } from '../services/composer.js';
import { syncAllSubscriptions, syncSubscription } from '../services/sync.js';

const VALID_OVERRIDES = new Set(['inherit', 'true', 'false']);
const VALID_GROUP_TYPES = new Set(['select', 'url-test', 'fallback', 'load-balance']);

function validateOptionalProxyUrl(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  try {
    const u = new URL(trimmed);
    const allowed = ['http:', 'https:', 'socks5:', 'socks5h:', 'socks4:', 'socks:'];
    if (!allowed.includes(u.protocol)) return `不支持的代理协议 ${u.protocol}`;
    return null;
  } catch {
    return '代理地址格式无效';
  }
}

function sanitizeRenameRules(raw: unknown) {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === 'object'))
    .map((item) => ({
      pattern: String(item.pattern || '').trim(),
      replacement: String(item.replacement || ''),
    }))
    .filter((r) => r.pattern.length > 0);
}

export const subscriptionRoutes = new Hono();

subscriptionRoutes.get('/', (c) => {
  const subs = listSubscriptions().map((s) => {
    const processed = processSubscriptionNodes(s);
    return {
      ...s,
      cached_nodes: undefined,
      filtered_node_count: processed.nodes.length,
    };
  });
  return c.json({ items: subs, defaultExcludeRegex: DEFAULT_EXCLUDE_REGEX });
});

subscriptionRoutes.post('/', async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
  const name = String(body.name || '').trim();
  const url = String(body.url || '').trim();
  if (!name || !url) {
    return c.json({ error: '名称和订阅链接不能为空' }, 400);
  }
  try {
    const u = new URL(url);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') {
      return c.json({ error: '订阅链接必须为 http 或 https' }, 400);
    }
  } catch {
    return c.json({ error: '订阅链接格式无效' }, 400);
  }

  const now = Date.now();
  const id = genId('sub');
  const maxOrderRow = getDb()
    .prepare('SELECT COALESCE(MAX(sort_order), -1) AS m FROM subscriptions')
    .get() as { m: number };

  const udpOverride = String(body.udp_override || 'inherit');
  const skipCertOverride = String(body.skip_cert_override || 'inherit');
  const autoGroupType = String(body.auto_group_type || 'select');
  if (!VALID_OVERRIDES.has(udpOverride) || !VALID_OVERRIDES.has(skipCertOverride)) {
    return c.json({ error: '无效的覆写选项' }, 400);
  }
  if (!VALID_GROUP_TYPES.has(autoGroupType)) {
    return c.json({ error: '无效的机场策略组类型' }, 400);
  }
  const fetchProxy = String(body.fetch_proxy || '').trim();
  const proxyErr = validateOptionalProxyUrl(fetchProxy);
  if (proxyErr) {
    return c.json({ error: `抓取代理配置无效: ${proxyErr}` }, 400);
  }

  getDb()
    .prepare(`
      INSERT INTO subscriptions (
        id, name, url, enabled, user_agent, fetch_proxy, prefix,
        include_regex, exclude_regex, rename_rules, udp_override, skip_cert_override,
        auto_group, auto_group_type, auto_group_name, auto_exclude_expired,
        sort_order, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `)
    .run(
      id,
      name,
      url,
      body.enabled === false ? 0 : 1,
      String(body.user_agent || 'clash-verge/v2.2.3').trim(),
      fetchProxy,
      String(body.prefix ?? `[${name}] `),
      String(body.include_regex || '').trim(),
      String(body.exclude_regex ?? DEFAULT_EXCLUDE_REGEX).trim(),
      JSON.stringify(sanitizeRenameRules(body.rename_rules)),
      udpOverride,
      skipCertOverride,
      body.auto_group === false ? 0 : 1,
      autoGroupType,
      String(body.auto_group_name || '').trim(),
      body.auto_exclude_expired === false ? 0 : 1,
      maxOrderRow.m + 1,
      now,
      now,
    );

  // Automatically sync on create if requested (default true)
  let syncResult = null;
  if (body.syncNow !== false) {
    syncResult = await syncSubscription(id);
  }

  const created = getSubscription(id)!;
  return c.json(
    {
      item: { ...created, cached_nodes: undefined },
      sync: syncResult
        ? { ok: syncResult.ok, nodeCount: syncResult.nodeCount, error: syncResult.error }
        : null,
    },
    201,
  );
});

subscriptionRoutes.put('/:id', async (c) => {
  const id = c.req.param('id');
  const existing = getSubscription(id);
  if (!existing) return c.json({ error: '订阅不存在' }, 404);

  const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
  const name = body.name !== undefined ? String(body.name).trim() : existing.name;
  const url = body.url !== undefined ? String(body.url).trim() : existing.url;
  if (!name || !url) return c.json({ error: '名称和订阅链接不能为空' }, 400);
  try {
    const u = new URL(url);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') {
      return c.json({ error: '订阅链接必须为 http 或 https' }, 400);
    }
  } catch {
    return c.json({ error: '订阅链接格式无效' }, 400);
  }

  const udpOverride =
    body.udp_override !== undefined ? String(body.udp_override) : existing.udp_override;
  const skipCertOverride =
    body.skip_cert_override !== undefined
      ? String(body.skip_cert_override)
      : existing.skip_cert_override;
  const autoGroupType =
    body.auto_group_type !== undefined ? String(body.auto_group_type) : existing.auto_group_type;
  if (!VALID_OVERRIDES.has(udpOverride) || !VALID_OVERRIDES.has(skipCertOverride)) {
    return c.json({ error: '无效的覆写选项' }, 400);
  }
  if (!VALID_GROUP_TYPES.has(autoGroupType)) {
    return c.json({ error: '无效的机场策略组类型' }, 400);
  }
  const fetchProxy =
    body.fetch_proxy !== undefined ? String(body.fetch_proxy).trim() : existing.fetch_proxy;
  const proxyErr = validateOptionalProxyUrl(fetchProxy);
  if (proxyErr) {
    return c.json({ error: `抓取代理配置无效: ${proxyErr}` }, 400);
  }

  getDb()
    .prepare(`
      UPDATE subscriptions
      SET name = ?, url = ?, enabled = ?, user_agent = ?, fetch_proxy = ?, prefix = ?,
          include_regex = ?, exclude_regex = ?, rename_rules = ?,
          udp_override = ?, skip_cert_override = ?,
          auto_group = ?, auto_group_type = ?, auto_group_name = ?, auto_exclude_expired = ?,
          updated_at = ?
      WHERE id = ?
    `)
    .run(
      name,
      url,
      body.enabled !== undefined ? (body.enabled ? 1 : 0) : existing.enabled ? 1 : 0,
      body.user_agent !== undefined ? String(body.user_agent).trim() : existing.user_agent,
      fetchProxy,
      body.prefix !== undefined ? String(body.prefix) : existing.prefix,
      body.include_regex !== undefined ? String(body.include_regex) : existing.include_regex,
      body.exclude_regex !== undefined ? String(body.exclude_regex) : existing.exclude_regex,
      JSON.stringify(
        body.rename_rules !== undefined
          ? sanitizeRenameRules(body.rename_rules)
          : existing.rename_rules,
      ),
      udpOverride,
      skipCertOverride,
      body.auto_group !== undefined ? (body.auto_group ? 1 : 0) : existing.auto_group ? 1 : 0,
      autoGroupType,
      body.auto_group_name !== undefined
        ? String(body.auto_group_name).trim()
        : existing.auto_group_name,
      body.auto_exclude_expired !== undefined
        ? body.auto_exclude_expired
          ? 1
          : 0
        : existing.auto_exclude_expired
          ? 1
          : 0,
      Date.now(),
      id,
    );

  const updated = getSubscription(id)!;
  return c.json({ item: { ...updated, cached_nodes: undefined } });
});

subscriptionRoutes.delete('/:id', (c) => {
  const id = c.req.param('id');
  const db = getDb();
  db.exec('BEGIN IMMEDIATE');
  try {
    const res = db.prepare('DELETE FROM subscriptions WHERE id = ?').run(id);
    if (res.changes === 0) {
      db.exec('ROLLBACK');
      return c.json({ error: '订阅不存在' }, 404);
    }
    const profiles = db.prepare('SELECT id, source_ids, source_order FROM profiles').all() as {
      id: string;
      source_ids: string;
      source_order: string;
    }[];
    const upd = db.prepare(
      'UPDATE profiles SET source_ids = ?, source_order = ?, updated_at = ? WHERE id = ?',
    );
    const now = Date.now();
    for (const p of profiles) {
      try {
        const srcIds = JSON.parse(p.source_ids || '[]') as unknown;
        const srcOrder = JSON.parse(p.source_order || '[]') as unknown;
        const hasInIds = Array.isArray(srcIds) && srcIds.includes(id);
        const hasInOrder = Array.isArray(srcOrder) && srcOrder.includes(id);
        if (!hasInIds && !hasInOrder) continue;
        const nextIds = hasInIds
          ? (() => {
              const filtered = (srcIds as string[]).filter((x) => x !== id);
              return filtered.length === 0 ? [NONE_SENTINEL] : filtered;
            })()
          : srcIds;
        const nextOrder = hasInOrder
          ? (srcOrder as string[]).filter((x) => x !== id)
          : srcOrder;
        upd.run(JSON.stringify(nextIds), JSON.stringify(nextOrder), now, p.id);
      } catch {
        // ignore malformed json
      }
    }
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
  return c.json({ ok: true });
});

subscriptionRoutes.post('/sync-all', async (c) => {
  const results = await syncAllSubscriptions(true);
  return c.json({
    results: results.map((r) => ({
      id: r.subscription.id,
      name: r.subscription.name,
      ok: r.ok,
      nodeCount: r.nodeCount,
      error: r.error,
    })),
  });
});

subscriptionRoutes.post('/:id/sync', async (c) => {
  const id = c.req.param('id');
  const existing = getSubscription(id);
  if (!existing) return c.json({ error: '订阅不存在' }, 404);
  const res = await syncSubscription(id);
  return c.json({
    ok: res.ok,
    nodeCount: res.nodeCount,
    addedCount: res.addedCount || 0,
    removedCount: res.removedCount || 0,
    detectedFormat: res.detectedFormat,
    error: res.error,
    item: { ...res.subscription, cached_nodes: undefined },
  });
});

subscriptionRoutes.get('/:id/nodes', (c) => {
  const id = c.req.param('id');
  const sub = getSubscription(id);
  if (!sub) return c.json({ error: '订阅不存在' }, 404);

  const processed = processSubscriptionNodes(sub);
  const protocolCounts: Record<string, number> = {};
  for (const item of processed.nodes) {
    const t = item.proxy.type || 'unknown';
    protocolCounts[t] = (protocolCounts[t] || 0) + 1;
  }

  return c.json({
    rawCount: sub.cached_nodes.length,
    filteredCount: processed.nodes.length,
    protocolCounts,
    issues: processed.issues,
    nodes: processed.nodes.map((n) => ({
      originalName: n.originalName,
      name: n.proxy.name,
      type: n.proxy.type,
      server: n.proxy.server,
      port: n.proxy.port,
      udp: n.proxy.udp,
    })),
  });
});
