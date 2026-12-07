import { Hono } from 'hono';
import {
  genId,
  getDb,
  getRuleset,
  listCustomRules,
  listRulesets,
} from '../db/index.js';
import { validateCustomRuleInput } from '../parsers/ruleset.js';
import { syncAllRulesets, syncRuleset } from '../services/sync.js';

const VALID_FORMATS = new Set(['auto', 'classical', 'domain', 'ipcidr', 'list']);

export const rulesetRoutes = new Hono();

rulesetRoutes.get('/rulesets', (c) => {
  const items = listRulesets().map((rs) => ({
    ...rs,
    cached_rules: undefined,
  }));
  return c.json({ items });
});

rulesetRoutes.post('/rulesets', async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
  const name = String(body.name || '').trim();
  const url = String(body.url || '').trim();
  const target = String(body.target || '').trim();
  if (!name || !url || !target) {
    return c.json({ error: '名称、规则集 URL 和策略目标不能为空' }, 400);
  }
  try {
    const u = new URL(url);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') {
      return c.json({ error: 'URL 必须为 http 或 https' }, 400);
    }
  } catch {
    return c.json({ error: 'URL 格式无效' }, 400);
  }

  const format = String(body.format || 'auto');
  if (!VALID_FORMATS.has(format)) {
    return c.json({ error: '不支持的规则集格式' }, 400);
  }

  const now = Date.now();
  const id = genId('rs');
  const maxOrderRow = getDb()
    .prepare('SELECT COALESCE(MAX(sort_order), -1) AS m FROM rulesets')
    .get() as { m: number };

  getDb()
    .prepare(`
      INSERT INTO rulesets (
        id, name, url, target, format, enabled, use_mirror, fetch_proxy, no_resolve,
        sort_order, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `)
    .run(
      id,
      name,
      url,
      target,
      format,
      body.enabled === false ? 0 : 1,
      body.use_mirror === false ? 0 : 1,
      String(body.fetch_proxy || '').trim(),
      body.no_resolve === false ? 0 : 1,
      maxOrderRow.m + 1,
      now,
      now,
    );

  let syncResult = null;
  if (body.syncNow !== false) {
    syncResult = await syncRuleset(id);
  }

  const item = getRuleset(id)!;
  return c.json(
    {
      item: { ...item, cached_rules: undefined },
      sync: syncResult
        ? { ok: syncResult.ok, ruleCount: syncResult.ruleCount, error: syncResult.error }
        : null,
    },
    201,
  );
});

rulesetRoutes.put('/rulesets/reorder', async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as { ids?: string[] };
  const ids = Array.isArray(body.ids) ? body.ids : [];
  const stmt = getDb().prepare('UPDATE rulesets SET sort_order = ? WHERE id = ?');
  ids.forEach((id, idx) => stmt.run(idx, String(id)));
  return c.json({ ok: true });
});

rulesetRoutes.put('/rulesets/:id', async (c) => {
  const id = c.req.param('id');
  const existing = getRuleset(id);
  if (!existing) return c.json({ error: '规则集不存在' }, 404);

  const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
  const name = body.name !== undefined ? String(body.name).trim() : existing.name;
  const url = body.url !== undefined ? String(body.url).trim() : existing.url;
  const target = body.target !== undefined ? String(body.target).trim() : existing.target;
  const format = body.format !== undefined ? String(body.format) : existing.format;
  if (!name || !url || !target) {
    return c.json({ error: '名称、规则集 URL 和策略目标不能为空' }, 400);
  }
  try {
    const u = new URL(url);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') {
      return c.json({ error: 'URL 必须为 http 或 https' }, 400);
    }
  } catch {
    return c.json({ error: 'URL 格式无效' }, 400);
  }
  if (!VALID_FORMATS.has(format)) {
    return c.json({ error: '不支持的规则集格式' }, 400);
  }

  getDb()
    .prepare(`
      UPDATE rulesets
      SET name = ?, url = ?, target = ?, format = ?, enabled = ?, use_mirror = ?,
          fetch_proxy = ?, no_resolve = ?, updated_at = ?
      WHERE id = ?
    `)
    .run(
      name,
      url,
      target,
      format,
      body.enabled !== undefined ? (body.enabled ? 1 : 0) : existing.enabled ? 1 : 0,
      body.use_mirror !== undefined ? (body.use_mirror ? 1 : 0) : existing.use_mirror ? 1 : 0,
      body.fetch_proxy !== undefined ? String(body.fetch_proxy).trim() : existing.fetch_proxy,
      body.no_resolve !== undefined ? (body.no_resolve ? 1 : 0) : existing.no_resolve ? 1 : 0,
      Date.now(),
      id,
    );

  const updated = getRuleset(id)!;
  return c.json({ item: { ...updated, cached_rules: undefined } });
});

rulesetRoutes.delete('/rulesets/:id', (c) => {
  const id = c.req.param('id');
  const res = getDb().prepare('DELETE FROM rulesets WHERE id = ?').run(id);
  if (res.changes === 0) return c.json({ error: '规则集不存在' }, 404);
  return c.json({ ok: true });
});

rulesetRoutes.post('/rulesets/sync-all', async (c) => {
  const results = await syncAllRulesets(true);
  return c.json({
    results: results.map((r) => ({
      id: r.ruleset.id,
      name: r.ruleset.name,
      ok: r.ok,
      ruleCount: r.ruleCount,
      error: r.error,
    })),
  });
});

rulesetRoutes.post('/rulesets/:id/sync', async (c) => {
  const id = c.req.param('id');
  if (!getRuleset(id)) return c.json({ error: '规则集不存在' }, 404);
  const res = await syncRuleset(id);
  return c.json({
    ok: res.ok,
    ruleCount: res.ruleCount,
    error: res.error,
    item: { ...res.ruleset, cached_rules: undefined },
  });
});

rulesetRoutes.get('/rulesets/:id/preview', (c) => {
  const id = c.req.param('id');
  const rs = getRuleset(id);
  if (!rs) return c.json({ error: '规则集不存在' }, 404);
  const rawLimit = Number(c.req.query('limit') || 200);
  const limit = Number.isFinite(rawLimit) ? Math.max(1, Math.min(Math.floor(rawLimit), 1000)) : 200;
  return c.json({
    total: rs.cached_rules.length,
    sample: rs.cached_rules.slice(0, limit),
  });
});

// --- Custom top rules ---

rulesetRoutes.get('/custom-rules', (c) => {
  return c.json({ items: listCustomRules() });
});

rulesetRoutes.post('/custom-rules', async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
  const ruleType = String(body.rule_type || 'DOMAIN-SUFFIX').trim().toUpperCase();
  const payload = String(body.payload || '').trim();
  const target = String(body.target || '').trim();
  const errMsg = validateCustomRuleInput(ruleType, payload, target);
  if (errMsg) {
    return c.json({ error: errMsg }, 400);
  }

  const maxOrderRow = getDb()
    .prepare('SELECT COALESCE(MAX(sort_order), -1) AS m FROM custom_rules')
    .get() as { m: number };
  const id = genId('cr');
  getDb()
    .prepare(`
      INSERT INTO custom_rules (id, rule_type, payload, target, no_resolve, comment, enabled, sort_order, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `)
    .run(
      id,
      ruleType,
      payload,
      target,
      body.no_resolve ? 1 : 0,
      String(body.comment || '').trim(),
      body.enabled === false ? 0 : 1,
      maxOrderRow.m + 1,
      Date.now(),
    );

  return c.json({ items: listCustomRules() }, 201);
});

rulesetRoutes.post('/custom-rules/bulk', async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as { text?: string };
  const lines = String(body.text || '').split(/\r?\n/);
  const maxOrderRow = getDb()
    .prepare('SELECT COALESCE(MAX(sort_order), -1) AS m FROM custom_rules')
    .get() as { m: number };
  let order = maxOrderRow.m + 1;
  const now = Date.now();

  const insert = getDb().prepare(`
    INSERT INTO custom_rules (id, rule_type, payload, target, no_resolve, comment, enabled, sort_order, created_at)
    VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?)
  `);

  let added = 0;
  for (const raw of lines) {
    const trimmed = raw.trim().replace(/^-\s*/, '').replace(/^['"]|['"]$/g, '');
    if (!trimmed || trimmed.startsWith('#')) continue;
    const [rulePart, commentPart] = trimmed.split('#');
    const parts = rulePart.split(',').map((s) => s.trim()).filter(Boolean);
    if (parts.length < 3) continue;
    const ruleType = parts[0].toUpperCase();
    const payload = parts[1];
    const target = parts[2];
    if (validateCustomRuleInput(ruleType, payload, target)) continue;
    const noResolve = parts.slice(3).some((p) => p.toLowerCase() === 'no-resolve');
    insert.run(
      genId('cr'),
      ruleType,
      payload,
      target,
      noResolve ? 1 : 0,
      (commentPart || '').trim(),
      order++,
      now,
    );
    added++;
  }

  return c.json({ added, items: listCustomRules() }, 201);
});

rulesetRoutes.put('/custom-rules/reorder', async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as { ids?: string[] };
  const ids = Array.isArray(body.ids) ? body.ids : [];
  const stmt = getDb().prepare('UPDATE custom_rules SET sort_order = ? WHERE id = ?');
  ids.forEach((id, idx) => stmt.run(idx, String(id)));
  return c.json({ ok: true });
});

rulesetRoutes.put('/custom-rules/:id', async (c) => {
  const id = c.req.param('id');
  const existing = getDb().prepare('SELECT * FROM custom_rules WHERE id = ?').get(id) as
    | Record<string, unknown>
    | undefined;
  if (!existing) return c.json({ error: '规则不存在' }, 404);

  const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
  const ruleType =
    body.rule_type !== undefined
      ? String(body.rule_type).trim().toUpperCase()
      : String(existing.rule_type);
  const payload =
    body.payload !== undefined ? String(body.payload).trim() : String(existing.payload);
  const target = body.target !== undefined ? String(body.target).trim() : String(existing.target);
  const errMsg = validateCustomRuleInput(ruleType, payload, target);
  if (errMsg) return c.json({ error: errMsg }, 400);

  getDb()
    .prepare(`
      UPDATE custom_rules
      SET rule_type = ?, payload = ?, target = ?, no_resolve = ?, comment = ?, enabled = ?
      WHERE id = ?
    `)
    .run(
      ruleType,
      payload,
      target,
      body.no_resolve !== undefined ? (body.no_resolve ? 1 : 0) : Number(existing.no_resolve),
      body.comment !== undefined ? String(body.comment).trim() : String(existing.comment || ''),
      body.enabled !== undefined ? (body.enabled ? 1 : 0) : Number(existing.enabled),
      id,
    );
  return c.json({ items: listCustomRules() });
});

rulesetRoutes.delete('/custom-rules/:id', (c) => {
  const id = c.req.param('id');
  const res = getDb().prepare('DELETE FROM custom_rules WHERE id = ?').run(id);
  if (res.changes === 0) return c.json({ error: '规则不存在' }, 404);
  return c.json({ ok: true });
});
