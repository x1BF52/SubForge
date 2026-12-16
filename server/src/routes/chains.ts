import { Hono } from 'hono';
import {
  genId,
  getChainProxy,
  getDb,
  listChainProxies,
  listCustomNodes,
  listProxyGroups,
  listSubscriptions,
} from '../db/index.js';
import { processSubscriptionNodes } from '../services/composer.js';

export const chainRoutes = new Hono();

chainRoutes.get('/', (c) => {
  const chains = listChainProxies();
  // Also return selectable landing nodes and dialer candidates (groups + nodes)
  const landingOptions: { key: string; label: string; group: string; type: string }[] = [];

  for (const cn of listCustomNodes()) {
    if (!cn.enabled) continue;
    landingOptions.push({
      key: `custom:${cn.id}`,
      label: cn.name,
      group: '自建节点',
      type: cn.proxy.type,
    });
  }

  for (const sub of listSubscriptions()) {
    if (!sub.enabled) continue;
    const processed = processSubscriptionNodes(sub);
    const seen = new Map<string, number>();
    for (const item of processed.nodes) {
      const baseKey = `sub:${sub.id}:${item.originalName}`;
      const dup = seen.get(baseKey) || 0;
      seen.set(baseKey, dup + 1);
      const key = dup === 0 ? baseKey : `${baseKey}#${dup + 1}`;
      landingOptions.push({
        key,
        label: item.proxy.name,
        group: sub.name,
        type: item.proxy.type,
      });
    }
  }

  const dialerGroupOptions = listProxyGroups()
    .filter((g) => g.enabled)
    .map((g) => g.name);

  return c.json({
    items: chains,
    landingOptions,
    dialerGroupOptions,
  });
});

const LANDING_KEY_PATTERN = /^(custom:[^\s]+|sub:[^:\s]+:.+)$/;

function sanitizeOverrideJson(raw: unknown): Record<string, unknown> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const cleaned: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (k === '__proto__' || k === 'constructor' || k === 'prototype') continue;
    cleaned[k] = v;
  }
  return cleaned;
}

chainRoutes.post('/', async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
  const name = String(body.name || '').trim();
  const landingKey = String(body.landing_key || '').trim();
  const dialerProxy = String(body.dialer_proxy || '').trim();
  if (!name || !landingKey || !dialerProxy) {
    return c.json({ error: '名称、落地节点、前置中转代理均为必填项' }, 400);
  }
  if (!LANDING_KEY_PATTERN.test(landingKey)) {
    return c.json({ error: '无效的落地节点标识格式' }, 400);
  }

  const now = Date.now();
  const id = genId('chain');
  const maxOrderRow = getDb()
    .prepare('SELECT COALESCE(MAX(sort_order), -1) AS m FROM chain_proxies')
    .get() as { m: number };

  getDb()
    .prepare(`
      INSERT INTO chain_proxies (id, name, enabled, landing_key, dialer_proxy, override_json, sort_order, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `)
    .run(
      id,
      name,
      body.enabled === false ? 0 : 1,
      landingKey,
      dialerProxy,
      JSON.stringify(sanitizeOverrideJson(body.override_json)),
      maxOrderRow.m + 1,
      now,
      now,
    );

  return c.json({ item: getChainProxy(id) }, 201);
});

chainRoutes.put('/:id', async (c) => {
  const id = c.req.param('id');
  const existing = getChainProxy(id);
  if (!existing) return c.json({ error: '链式代理不存在' }, 404);

  const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
  const name = body.name !== undefined ? String(body.name).trim() : existing.name;
  const landingKey =
    body.landing_key !== undefined ? String(body.landing_key).trim() : existing.landing_key;
  const dialerProxy =
    body.dialer_proxy !== undefined ? String(body.dialer_proxy).trim() : existing.dialer_proxy;
  if (!name || !landingKey || !dialerProxy) {
    return c.json({ error: '名称、落地节点、前置中转代理不能为空' }, 400);
  }
  if (!LANDING_KEY_PATTERN.test(landingKey)) {
    return c.json({ error: '无效的落地节点标识格式' }, 400);
  }

  getDb()
    .prepare(`
      UPDATE chain_proxies
      SET name = ?, enabled = ?, landing_key = ?, dialer_proxy = ?, override_json = ?, updated_at = ?
      WHERE id = ?
    `)
    .run(
      name,
      body.enabled !== undefined ? (body.enabled ? 1 : 0) : existing.enabled ? 1 : 0,
      landingKey,
      dialerProxy,
      JSON.stringify(
        body.override_json !== undefined
          ? sanitizeOverrideJson(body.override_json)
          : existing.override_json,
      ),
      Date.now(),
      id,
    );

  return c.json({ item: getChainProxy(id) });
});

chainRoutes.delete('/:id', (c) => {
  const id = c.req.param('id');
  const res = getDb().prepare('DELETE FROM chain_proxies WHERE id = ?').run(id);
  if (res.changes === 0) return c.json({ error: '链式代理不存在' }, 404);
  return c.json({ ok: true });
});
