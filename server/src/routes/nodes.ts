import { Hono } from 'hono';
import yaml from 'js-yaml';
import { genId, getCustomNode, getDb, listCustomNodes } from '../db/index.js';
import { parseSubscriptionContent } from '../parsers/subscription.js';
import type { ProxyNode } from '../types.js';

export const nodeRoutes = new Hono();

function withProxyYaml<T extends { proxy: ProxyNode }>(item: T): T & { proxy_yaml: string } {
  return {
    ...item,
    proxy_yaml: yaml.dump(item.proxy, { lineWidth: -1, noRefs: true, quotingType: '"' }).trim(),
  };
}

nodeRoutes.get('/', (c) => {
  return c.json({ items: listCustomNodes().map(withProxyYaml) });
});

nodeRoutes.post('/import', async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as {
    content?: string;
    dialer_proxy?: string;
    tags?: string[];
  };
  const content = String(body.content || '').trim();
  if (!content) {
    return c.json({ error: '请粘贴分享链接或 Clash proxies YAML' }, 400);
  }

  const { nodes, detectedFormat } = parseSubscriptionContent(content);
  if (nodes.length === 0) {
    return c.json({ error: '未能解析出有效节点，请检查链接格式或 YAML 语法' }, 400);
  }

  const dialerProxy = String(body.dialer_proxy || '').trim();
  const tags = Array.isArray(body.tags) ? body.tags.map(String).filter(Boolean) : [];
  const now = Date.now();
  const maxOrderRow = getDb()
    .prepare('SELECT COALESCE(MAX(sort_order), -1) AS m FROM custom_nodes')
    .get() as { m: number };
  let order = maxOrderRow.m + 1;

  const insert = getDb().prepare(`
    INSERT INTO custom_nodes (id, name, enabled, proxy_json, source_uri, dialer_proxy, tags, sort_order, created_at, updated_at)
    VALUES (?, ?, 1, ?, ?, ?, ?, ?, ?, ?)
  `);

  const createdIds: string[] = [];
  for (const node of nodes) {
    const id = genId('node');
    const cleanNode: ProxyNode = { ...node };
    const nodeDialer = dialerProxy || String(cleanNode['dialer-proxy'] || '');
    delete cleanNode['dialer-proxy'];

    insert.run(
      id,
      cleanNode.name,
      JSON.stringify(cleanNode),
      detectedFormat === 'uri-list' ? content.slice(0, 2000) : '',
      nodeDialer,
      JSON.stringify(tags),
      order++,
      now,
      now,
    );
    createdIds.push(id);
  }

  return c.json(
    {
      imported: createdIds.length,
      detectedFormat,
      items: listCustomNodes().map(withProxyYaml),
    },
    201,
  );
});

nodeRoutes.put('/:id', async (c) => {
  const id = c.req.param('id');
  const existing = getCustomNode(id);
  if (!existing) return c.json({ error: '节点不存在' }, 404);

  const body = (await c.req.json().catch(() => ({}))) as {
    name?: string;
    enabled?: boolean;
    dialer_proxy?: string;
    tags?: string[];
    proxy?: ProxyNode;
    proxy_yaml?: string;
  };

  let nextProxy: ProxyNode = existing.proxy;
  if (typeof body.proxy_yaml === 'string' && body.proxy_yaml.trim()) {
    try {
      const parsed = yaml.load(body.proxy_yaml);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        return c.json({ error: '节点 YAML 必须是单个对象' }, 400);
      }
      const obj = parsed as Record<string, unknown>;
      const portNum = Number(obj.port);
      if (!obj.type || !obj.server || !Number.isInteger(portNum) || portNum < 1 || portNum > 65535) {
        return c.json({ error: '节点 YAML 必须包含有效的 type / server / port (1-65535) 字段' }, 400);
      }
      nextProxy = {
        ...(obj as ProxyNode),
        name: String(body.name || obj.name || existing.name).trim(),
        port: portNum,
      };
    } catch (err) {
      return c.json(
        { error: `YAML 解析失败: ${err instanceof Error ? err.message : String(err)}` },
        400,
      );
    }
  } else if (body.proxy && typeof body.proxy === 'object' && !Array.isArray(body.proxy)) {
    const obj = body.proxy as Record<string, unknown>;
    const portNum = Number(obj.port);
    if (!obj.type || !obj.server || !Number.isInteger(portNum) || portNum < 1 || portNum > 65535) {
      return c.json({ error: '节点对象必须包含有效的 type / server / port (1-65535) 字段' }, 400);
    }
    nextProxy = { ...body.proxy, port: portNum };
  }

  const nextName = (body.name !== undefined ? String(body.name).trim() : nextProxy.name) || existing.name;
  nextProxy.name = nextName;
  const nextDialer =
    body.dialer_proxy !== undefined ? String(body.dialer_proxy).trim() : existing.dialer_proxy;
  delete nextProxy['dialer-proxy'];

  getDb()
    .prepare(`
      UPDATE custom_nodes
      SET name = ?, enabled = ?, proxy_json = ?, dialer_proxy = ?, tags = ?, updated_at = ?
      WHERE id = ?
    `)
    .run(
      nextName,
      body.enabled !== undefined ? (body.enabled ? 1 : 0) : existing.enabled ? 1 : 0,
      JSON.stringify(nextProxy),
      nextDialer,
      JSON.stringify(Array.isArray(body.tags) ? body.tags : existing.tags),
      Date.now(),
      id,
    );

  const updated = getCustomNode(id);
  return c.json({ item: updated ? withProxyYaml(updated) : null });
});

nodeRoutes.delete('/:id', (c) => {
  const id = c.req.param('id');
  const res = getDb().prepare('DELETE FROM custom_nodes WHERE id = ?').run(id);
  if (res.changes === 0) return c.json({ error: '节点不存在' }, 404);
  return c.json({ ok: true });
});
