import { Hono } from 'hono';
import yaml from 'js-yaml';
import { DEFAULT_BASE_TEMPLATE_YAML } from '../db/defaults.js';
import {
  genId,
  getDb,
  getProxyGroup,
  getSetting,
  listProxyGroups,
  setSetting,
} from '../db/index.js';
import { BUILTIN_TARGETS, NONE_SENTINEL } from '../services/composer.js';

const VALID_GROUP_TYPES = new Set(['select', 'url-test', 'fallback', 'load-balance']);

function parseBoundedInt(raw: unknown, fallback: number, min: number, max: number): number {
  if (raw === undefined || raw === null || raw === '') return fallback;
  const n = Number(raw);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, Math.floor(n)));
}

export const groupRoutes = new Hono();

groupRoutes.get('/groups', (c) => {
  return c.json({ items: listProxyGroups() });
});

groupRoutes.post('/groups', async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
  const name = String(body.name || '').trim();
  const type = String(body.type || 'select').trim();
  if (!name) return c.json({ error: '策略组名称不能为空' }, 400);
  if (BUILTIN_TARGETS.has(name.toUpperCase())) {
    return c.json({ error: `策略组名称不能与内置策略 "${name}" 重名` }, 400);
  }
  if (listProxyGroups().some((g) => g.name === name)) {
    return c.json({ error: `策略组 "${name}" 已存在` }, 409);
  }
  if (!VALID_GROUP_TYPES.has(type)) {
    return c.json({ error: '不支持的策略组类型' }, 400);
  }

  const maxOrderRow = getDb()
    .prepare('SELECT COALESCE(MAX(sort_order), -1) AS m FROM proxy_groups')
    .get() as { m: number };
  const id = genId('grp');

  getDb()
    .prepare(`
      INSERT INTO proxy_groups (
        id, name, type, include_sources, filter_regex, exclude_regex, static_proxies,
        include_all_proxies, url, interval, tolerance, lazy, strategy, enabled, sort_order, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `)
    .run(
      id,
      name,
      type,
      JSON.stringify(Array.isArray(body.include_sources) ? body.include_sources : []),
      String(body.filter_regex || ''),
      String(body.exclude_regex || ''),
      JSON.stringify(Array.isArray(body.static_proxies) ? body.static_proxies : []),
      body.include_all_proxies ? 1 : 0,
      String(body.url || 'https://www.gstatic.com/generate_204'),
      parseBoundedInt(body.interval, 300, 10, 86400),
      parseBoundedInt(body.tolerance, 50, 0, 5000),
      body.lazy === false ? 0 : 1,
      String(body.strategy || 'consistent-hashing'),
      body.enabled === false ? 0 : 1,
      maxOrderRow.m + 1,
      Date.now(),
    );

  return c.json({ item: getProxyGroup(id) }, 201);
});

groupRoutes.put('/groups/reorder', async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as { ids?: string[] };
  const ids = Array.isArray(body.ids) ? body.ids : [];
  const db = getDb();
  const stmt = db.prepare('UPDATE proxy_groups SET sort_order = ? WHERE id = ?');
  db.exec('BEGIN IMMEDIATE');
  try {
    ids.forEach((id, idx) => stmt.run(idx, String(id)));
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
  return c.json({ ok: true });
});

groupRoutes.put('/groups/:id', async (c) => {
  const id = c.req.param('id');
  const existing = getProxyGroup(id);
  if (!existing) return c.json({ error: '策略组不存在' }, 404);

  const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
  const name = body.name !== undefined ? String(body.name).trim() : existing.name;
  const type = body.type !== undefined ? String(body.type).trim() : existing.type;
  if (!name) return c.json({ error: '策略组名称不能为空' }, 400);
  if (BUILTIN_TARGETS.has(name.toUpperCase())) {
    return c.json({ error: `策略组名称不能与内置策略 "${name}" 重名` }, 400);
  }
  if (listProxyGroups().some((g) => g.id !== id && g.name === name)) {
    return c.json({ error: `策略组 "${name}" 已存在` }, 409);
  }
  if (!VALID_GROUP_TYPES.has(type)) {
    return c.json({ error: '不支持的策略组类型' }, 400);
  }

  const db = getDb();
  let cascadedReferences = 0;

  db.exec('BEGIN IMMEDIATE');
  try {
    db.prepare(`
      UPDATE proxy_groups
      SET name = ?, type = ?, include_sources = ?, filter_regex = ?, exclude_regex = ?,
          static_proxies = ?, include_all_proxies = ?, url = ?, interval = ?,
          tolerance = ?, lazy = ?, strategy = ?, enabled = ?
      WHERE id = ?
    `).run(
      name,
      type,
      JSON.stringify(
        Array.isArray(body.include_sources) ? body.include_sources : existing.include_sources,
      ),
      body.filter_regex !== undefined ? String(body.filter_regex) : existing.filter_regex,
      body.exclude_regex !== undefined ? String(body.exclude_regex) : existing.exclude_regex,
      JSON.stringify(
        Array.isArray(body.static_proxies) ? body.static_proxies : existing.static_proxies,
      ),
      body.include_all_proxies !== undefined
        ? body.include_all_proxies
          ? 1
          : 0
        : existing.include_all_proxies
          ? 1
          : 0,
      body.url !== undefined ? String(body.url) : existing.url,
      body.interval !== undefined ? parseBoundedInt(body.interval, existing.interval, 10, 86400) : existing.interval,
      body.tolerance !== undefined ? parseBoundedInt(body.tolerance, existing.tolerance, 0, 5000) : existing.tolerance,
      body.lazy !== undefined ? (body.lazy ? 1 : 0) : existing.lazy ? 1 : 0,
      body.strategy !== undefined ? String(body.strategy) : existing.strategy,
      body.enabled !== undefined ? (body.enabled ? 1 : 0) : existing.enabled ? 1 : 0,
      id,
    );

    // Cascade group rename across rules, rulesets, chains, custom nodes, profiles, and other groups' static_proxies
    if (name !== existing.name) {
      cascadedReferences += Number(
        db.prepare('UPDATE custom_rules SET target = ? WHERE target = ?').run(name, existing.name).changes || 0,
      );
      cascadedReferences += Number(
        db.prepare('UPDATE rulesets SET target = ? WHERE target = ?').run(name, existing.name).changes || 0,
      );
      cascadedReferences += Number(
        db.prepare('UPDATE chain_proxies SET dialer_proxy = ? WHERE dialer_proxy = ?').run(name, existing.name).changes || 0,
      );
      cascadedReferences += Number(
        db.prepare('UPDATE custom_nodes SET dialer_proxy = ? WHERE dialer_proxy = ?').run(name, existing.name).changes || 0,
      );
      cascadedReferences += Number(
        db.prepare('UPDATE profiles SET final_target = ? WHERE final_target = ?').run(name, existing.name).changes || 0,
      );

      const allGroups = db
        .prepare('SELECT id, static_proxies FROM proxy_groups')
        .all() as { id: string; static_proxies: string }[];
      const updStatic = db.prepare('UPDATE proxy_groups SET static_proxies = ? WHERE id = ?');
      for (const g of allGroups) {
        try {
          const list = JSON.parse(g.static_proxies || '[]') as unknown;
          if (Array.isArray(list) && list.includes(existing.name)) {
            const updated = list.map((x) => (x === existing.name ? name : x));
            updStatic.run(JSON.stringify(updated), g.id);
            cascadedReferences++;
          }
        } catch {
          // ignore malformed json
        }
      }
    }

    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }

  return c.json({ item: getProxyGroup(id), cascadedReferences });
});

groupRoutes.delete('/groups/:id', (c) => {
  const id = c.req.param('id');
  const existing = getProxyGroup(id);
  if (!existing) return c.json({ error: '策略组不存在' }, 404);

  const db = getDb();
  db.exec('BEGIN IMMEDIATE');
  try {
    db.prepare('DELETE FROM proxy_groups WHERE id = ?').run(id);

    // Clean up deleted group id from profiles.group_ids (preserve explicit empty via NONE_SENTINEL)
    const profiles = db.prepare('SELECT id, group_ids FROM profiles').all() as {
      id: string;
      group_ids: string;
    }[];
    const updProf = db.prepare('UPDATE profiles SET group_ids = ?, updated_at = ? WHERE id = ?');
    const now = Date.now();
    for (const p of profiles) {
      try {
        const list = JSON.parse(p.group_ids || '[]') as unknown;
        if (!Array.isArray(list) || !list.includes(id)) continue;
        const filtered = list.filter((x) => x !== id);
        const next = filtered.length === 0 ? [NONE_SENTINEL] : filtered;
        updProf.run(JSON.stringify(next), now, p.id);
      } catch {
        // ignore malformed json
      }
    }

    // Remove deleted group name from other groups' static_proxies
    const otherGroups = db.prepare('SELECT id, static_proxies FROM proxy_groups').all() as {
      id: string;
      static_proxies: string;
    }[];
    const updStatic = db.prepare('UPDATE proxy_groups SET static_proxies = ? WHERE id = ?');
    for (const g of otherGroups) {
      try {
        const list = JSON.parse(g.static_proxies || '[]') as unknown;
        if (!Array.isArray(list) || !list.includes(existing.name)) continue;
        updStatic.run(JSON.stringify(list.filter((x) => x !== existing.name)), g.id);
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

// --- Base Mihomo YAML Template ---

groupRoutes.get('/template', (c) => {
  const content = getSetting('base_template_yaml', DEFAULT_BASE_TEMPLATE_YAML);
  return c.json({ yaml: content, defaultYaml: DEFAULT_BASE_TEMPLATE_YAML });
});

groupRoutes.put('/template', async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as { yaml?: string };
  const content = String(body.yaml || '').trim();
  if (!content) return c.json({ error: '模板内容不能为空' }, 400);

  try {
    const parsed = yaml.load(content);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return c.json({ error: '模板根节点必须是 YAML 映射对象' }, 400);
    }
  } catch (err) {
    return c.json(
      { error: `YAML 语法错误: ${err instanceof Error ? err.message : String(err)}` },
      400,
    );
  }

  setSetting('base_template_yaml', content);
  return c.json({ ok: true });
});

groupRoutes.post('/template/reset', (c) => {
  setSetting('base_template_yaml', DEFAULT_BASE_TEMPLATE_YAML);
  return c.json({ yaml: DEFAULT_BASE_TEMPLATE_YAML });
});
