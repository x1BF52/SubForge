import { Hono } from 'hono';
import yaml from 'js-yaml';
import { genId, getCustomNode, getDb, listCustomNodes } from '../db/index.js';
import { hasSuspiciousYamlAliases, parseSubscriptionContent } from '../parsers/subscription.js';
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

  const uriLines =
    detectedFormat === 'uri-list'
      ? content
          .split(/\r?\n/)
          .map((l) => l.trim())
          .filter((l) => l && !l.startsWith('#'))
      : [];

  const createdIds: string[] = [];
  nodes.forEach((node, idx) => {
    const id = genId('node');
    const cleanNode: ProxyNode = { ...node };
    const nodeDialer = dialerProxy || String(cleanNode['dialer-proxy'] || '');
    delete cleanNode['dialer-proxy'];
    const sourceUri =
      detectedFormat === 'uri-list' && uriLines.length === nodes.length
        ? uriLines[idx].slice(0, 2000)
        : '';

    insert.run(
      id,
      cleanNode.name,
      JSON.stringify(cleanNode),
      sourceUri,
      nodeDialer,
      JSON.stringify(tags),
      order++,
      now,
      now,
    );
    createdIds.push(id);
  });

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
    if (hasSuspiciousYamlAliases(body.proxy_yaml)) {
      return c.json({ error: '节点 YAML 包含过多锚点或别名引用，已拒绝解析' }, 400);
    }
    try {
      const parsed = yaml.load(body.proxy_yaml);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        return c.json({ error: '节点 YAML 必须是单个对象' }, 400);
      }
      const obj = parsed as Record<string, unknown>;
      const portNum = Number(obj.port);
      if (
        typeof obj.type !== 'string' ||
        !obj.type.trim() ||
        typeof obj.server !== 'string' ||
        !obj.server.trim() ||
        !Number.isInteger(portNum) ||
        portNum < 1 ||
        portNum > 65535
      ) {
        return c.json({ error: '节点 YAML 必须包含有效的 type / server / port (1-65535) 字段' }, 400);
      }
      nextProxy = {
        ...(obj as ProxyNode),
        type: obj.type.trim(),
        server: obj.server.trim(),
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
    if (
      typeof obj.type !== 'string' ||
      !obj.type.trim() ||
      typeof obj.server !== 'string' ||
      !obj.server.trim() ||
      !Number.isInteger(portNum) ||
      portNum < 1 ||
      portNum > 65535
    ) {
      return c.json({ error: '节点对象必须包含有效的 type / server / port (1-65535) 字段' }, 400);
    }
    nextProxy = {
      ...body.proxy,
      type: obj.type.trim(),
      server: obj.server.trim(),
      port: portNum,
    };
  }

  const nextName = (body.name !== undefined ? String(body.name).trim() : nextProxy.name) || existing.name;
  nextProxy.name = nextName;
  const nextDialer =
    body.dialer_proxy !== undefined ? String(body.dialer_proxy).trim() : existing.dialer_proxy;
  delete nextProxy['dialer-proxy'];

  let serializedProxy: string;
  try {
    serializedProxy = JSON.stringify(nextProxy);
  } catch {
    return c.json({ error: '节点对象包含循环引用或无法序列化的值' }, 400);
  }

  const db = getDb();
  db.exec('BEGIN IMMEDIATE');
  try {
    db.prepare(`
      UPDATE custom_nodes
      SET name = ?, enabled = ?, proxy_json = ?, dialer_proxy = ?, tags = ?, updated_at = ?
      WHERE id = ?
    `).run(
      nextName,
      body.enabled !== undefined ? (body.enabled ? 1 : 0) : existing.enabled ? 1 : 0,
      serializedProxy,
      nextDialer,
      JSON.stringify(Array.isArray(body.tags) ? body.tags : existing.tags),
      Date.now(),
      id,
    );

    // Cascade custom node rename to dialer_proxy references on chains & other custom nodes
    if (nextName !== existing.name) {
      db.prepare('UPDATE chain_proxies SET dialer_proxy = ? WHERE dialer_proxy = ?').run(
        nextName,
        existing.name,
      );
      db.prepare('UPDATE custom_nodes SET dialer_proxy = ? WHERE dialer_proxy = ?').run(
        nextName,
        existing.name,
      );
    }
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }

  const updated = getCustomNode(id);
  return c.json({ item: updated ? withProxyYaml(updated) : null });
});

nodeRoutes.delete('/:id', (c) => {
  const id = c.req.param('id');
  const res = getDb().prepare('DELETE FROM custom_nodes WHERE id = ?').run(id);
  if (res.changes === 0) return c.json({ error: '节点不存在' }, 404);
  return c.json({ ok: true });
});
