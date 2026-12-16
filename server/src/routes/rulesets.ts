import { Hono } from 'hono';
import yaml from 'js-yaml';
import { RULESET_CATALOG } from '../db/catalog.js';
import {
  genId,
  getDb,
  getRuleset,
  listCustomRules,
  listProfiles,
  listRulesetMetadata,
} from '../db/index.js';
import { splitRuleFields, validateCustomRuleInput } from '../parsers/ruleset.js';
import { parseSubconverterIni } from '../parsers/subconverterIni.js';
import { NONE_SENTINEL } from '../services/composer.js';
import { syncAllRulesets, syncRuleset } from '../services/sync.js';

const VALID_FORMATS = new Set(['auto', 'classical', 'domain', 'ipcidr', 'list']);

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

function removeIdFromProfileArray(
  db: ReturnType<typeof getDb>,
  column: 'ruleset_ids' | 'excluded_custom_rule_ids',
  targetId: string,
  useNoneSentinelOnEmpty: boolean,
): void {
  const rows = db.prepare(`SELECT id, ${column} AS arr FROM profiles`).all() as {
    id: string;
    arr: string;
  }[];
  const upd = db.prepare(`UPDATE profiles SET ${column} = ?, updated_at = ? WHERE id = ?`);
  const now = Date.now();
  for (const row of rows) {
    try {
      const list = JSON.parse(row.arr || '[]') as unknown;
      if (!Array.isArray(list) || !list.includes(targetId)) continue;
      const filtered = list.filter((x) => x !== targetId);
      const next =
        useNoneSentinelOnEmpty && filtered.length === 0 ? [NONE_SENTINEL] : filtered;
      upd.run(JSON.stringify(next), now, row.id);
    } catch {
      // ignore malformed json
    }
  }
}

function getGlobalFlowBounds(): { minFlow: number; maxFlow: number } {
  const db = getDb();
  const cr = db
    .prepare('SELECT MIN(flow_order) AS minF, MAX(flow_order) AS maxF FROM custom_rules')
    .get() as { minF: number | null; maxF: number | null };
  const rs = db
    .prepare('SELECT MIN(flow_order) AS minF, MAX(flow_order) AS maxF FROM rulesets')
    .get() as { minF: number | null; maxF: number | null };

  const mins = [cr.minF, rs.minF].filter((v): v is number => v !== null && Number.isFinite(v));
  const maxs = [cr.maxF, rs.maxF].filter((v): v is number => v !== null && Number.isFinite(v));
  return {
    minFlow: mins.length > 0 ? Math.min(...mins) : 1000,
    maxFlow: maxs.length > 0 ? Math.max(...maxs) : 200000,
  };
}

export const rulesetRoutes = new Hono();

rulesetRoutes.get('/rulesets/catalog', (c) => {
  const existingUrls = new Set(listRulesetMetadata().map((r) => r.url.trim()));
  return c.json({
    items: RULESET_CATALOG.map((item) => ({
      ...item,
      alreadyAdded: existingUrls.has(item.url),
    })),
  });
});

rulesetRoutes.get('/rulesets', (c) => {
  const items = listRulesetMetadata().map((rs) => ({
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
  const fetchProxy = String(body.fetch_proxy || '').trim();
  const proxyErr = validateOptionalProxyUrl(fetchProxy);
  if (proxyErr) {
    return c.json({ error: `抓取代理配置无效: ${proxyErr}` }, 400);
  }

  const now = Date.now();
  const id = genId('rs');
  const maxOrderRow = getDb()
    .prepare('SELECT COALESCE(MAX(sort_order), -1) AS m FROM rulesets')
    .get() as { m: number };
  const { maxFlow } = getGlobalFlowBounds();

  getDb()
    .prepare(`
      INSERT INTO rulesets (
        id, name, url, target, format, enabled, use_mirror, fetch_proxy, no_resolve,
        sort_order, flow_order, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `)
    .run(
      id,
      name,
      url,
      target,
      format,
      body.enabled === false ? 0 : 1,
      body.use_mirror === false ? 0 : 1,
      fetchProxy,
      body.no_resolve === false ? 0 : 1,
      maxOrderRow.m + 1,
      maxFlow + 10,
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
  const ids = Array.isArray(body.ids) ? body.ids.map(String) : [];
  if (ids.length === 0) return c.json({ ok: true });

  const db = getDb();
  const getRow = db.prepare('SELECT flow_order FROM rulesets WHERE id = ?');
  const stmt = db.prepare('UPDATE rulesets SET sort_order = ?, flow_order = ? WHERE id = ?');

  db.exec('BEGIN IMMEDIATE');
  try {
    const valid: { id: string; flow: number }[] = [];
    const seen = new Set<string>();
    for (const id of ids) {
      if (seen.has(id)) continue;
      const row = getRow.get(id) as { flow_order: number } | undefined;
      if (row) {
        seen.add(id);
        valid.push({ id, flow: Number(row.flow_order) });
      }
    }
    const rawSlots = valid.map((v) => v.flow).sort((a, b) => a - b);
    const slots: number[] = [];
    for (const s of rawSlots) {
      const prev = slots[slots.length - 1];
      slots.push(prev !== undefined && s <= prev ? prev + 1 : s);
    }
    valid.forEach((v, idx) => {
      stmt.run(idx, slots[idx] ?? 100000 + idx * 10, v.id);
    });
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
  return c.json({ ok: true });
});

// Unified interleaved pipeline reorder across custom rules ('cr:<id>') and rulesets ('rs:<id>')
// Preserves the existing sorted flow_order slots of the submitted items so hidden items in other profiles never collide
rulesetRoutes.put('/rule-pipeline/reorder', async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as { itemKeys?: string[] };
  const keys = Array.isArray(body.itemKeys) ? body.itemKeys.map(String) : [];
  if (keys.length === 0) return c.json({ error: 'itemKeys 不能为空' }, 400);

  const db = getDb();
  const getCrFlow = db.prepare('SELECT flow_order FROM custom_rules WHERE id = ?');
  const getRsFlow = db.prepare('SELECT flow_order FROM rulesets WHERE id = ?');
  const updCr = db.prepare('UPDATE custom_rules SET flow_order = ? WHERE id = ?');
  const updRs = db.prepare('UPDATE rulesets SET flow_order = ? WHERE id = ?');

  db.exec('BEGIN TRANSACTION');
  try {
    const validEntries: { kind: 'cr' | 'rs'; id: string; currentFlow: number }[] = [];
    const seen = new Set<string>();
    for (const key of keys) {
      if (seen.has(key)) continue;
      if (key.startsWith('cr:')) {
        const id = key.slice(3);
        const row = getCrFlow.get(id) as { flow_order: number } | undefined;
        if (row) {
          seen.add(key);
          validEntries.push({ kind: 'cr', id, currentFlow: Number(row.flow_order) });
        }
      } else if (key.startsWith('rs:')) {
        const id = key.slice(3);
        const row = getRsFlow.get(id) as { flow_order: number } | undefined;
        if (row) {
          seen.add(key);
          validEntries.push({ kind: 'rs', id, currentFlow: Number(row.flow_order) });
        }
      }
    }

    // Collect and strictly-monotonize existing slots so hidden rulesets keep their relative positions
    const rawSlots = validEntries.map((e) => e.currentFlow).sort((a, b) => a - b);
    const slots: number[] = [];
    for (const slot of rawSlots) {
      const prev = slots[slots.length - 1];
      slots.push(prev !== undefined && slot <= prev ? prev + 1 : slot);
    }

    validEntries.forEach((entry, idx) => {
      const nextFlow = slots[idx] ?? (idx + 1) * 10;
      if (entry.kind === 'cr') {
        updCr.run(nextFlow, entry.id);
      } else {
        updRs.run(nextFlow, entry.id);
      }
    });

    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
  return c.json({ ok: true });
});

// One-click subconverter .ini template importer (groups + interleaved custom rules & remote rulesets)
rulesetRoutes.post('/rulesets/import-ini', async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as {
    content?: string;
    replaceGroups?: boolean;
    replaceRules?: boolean;
    syncNow?: boolean;
    dryRun?: boolean;
    resetProfileFilters?: boolean;
    updateFinalTarget?: boolean;
  };
  const content = String(body.content || '').trim();
  if (!content) return c.json({ error: '请粘贴或上传 .ini 模板内容' }, 400);

  const parsed = parseSubconverterIni(content);
  if (parsed.groups.length === 0 && parsed.flowItems.length === 0) {
    return c.json({ error: '未能从 .ini 内容中识别出任何策略组或规则' }, 400);
  }

  const existingProfiles = listProfiles();
  if (body.dryRun === true) {
    const replaceGroups = body.replaceGroups !== false;
    const replaceRules = body.replaceRules !== false;
    const resetProfileFilters = body.resetProfileFilters === true;
    const willUpdateFinalTarget =
      body.updateFinalTarget !== undefined
        ? Boolean(body.updateFinalTarget)
        : existingProfiles.length <= 1;
    c.header('X-SubForge-No-Bump', '1');
    return c.json({
      preview: true,
      importedGroups: parsed.groups.length,
      importedCustomRules: parsed.flowItems.filter((i) => i.kind === 'custom_rule').length,
      importedRulesets: parsed.flowItems.filter((i) => i.kind === 'ruleset').length,
      finalTarget: parsed.finalTarget,
      willUpdateFinalTarget,
      replaceGroups,
      replaceRules,
      resetProfileFilters,
      warnings: parsed.warnings,
      groupNames: parsed.groups.map((g) => g.name),
      rulesetNames: parsed.flowItems
        .filter((i): i is Extract<typeof i, { kind: 'ruleset' }> => i.kind === 'ruleset')
        .map((i) => i.name),
      affectedProfiles: existingProfiles.map((p) => ({
        id: p.id,
        name: p.name,
        slug: p.slug,
        currentFinalTarget: p.final_target,
        hasCustomGroupFilter: p.group_ids.length > 0,
        hasCustomRulesetFilter: p.ruleset_ids.length > 0,
        hasExcludedCustomRules: (p.excluded_custom_rule_ids || []).length > 0,
      })),
    });
  }

  const replaceGroups = body.replaceGroups !== false;
  const replaceRules = body.replaceRules !== false;
  const resetProfileFilters = body.resetProfileFilters === true;
  const shouldUpdateFinalTarget =
    body.updateFinalTarget !== undefined
      ? Boolean(body.updateFinalTarget)
      : existingProfiles.length <= 1;
  const now = Date.now();
  const db = getDb();

  const createdRulesetIds: string[] = [];
  const remapWarnings: string[] = [];

  db.exec('BEGIN IMMEDIATE');
  try {
    // Capture old IDs -> names/urls/signatures before replacement so multi-profile filters can be remapped safely
    const oldGroupNameById = new Map<string, string>();
    for (const row of db.prepare('SELECT id, name FROM proxy_groups').all() as {
      id: string;
      name: string;
    }[]) {
      oldGroupNameById.set(row.id, row.name);
    }

    const oldRulesetById = new Map<string, { name: string; url: string }>();
    for (const row of db.prepare('SELECT id, name, url FROM rulesets').all() as {
      id: string;
      name: string;
      url: string;
    }[]) {
      oldRulesetById.set(row.id, { name: row.name, url: row.url });
    }

    const oldCustomRuleSigById = new Map<string, string>();
    for (const row of db
      .prepare('SELECT id, rule_type, payload, target FROM custom_rules')
      .all() as { id: string; rule_type: string; payload: string; target: string }[]) {
      oldCustomRuleSigById.set(
        row.id,
        `${row.rule_type.toUpperCase()}|${row.payload.toLowerCase()}|${row.target}`,
      );
    }

    const newGroupIdByName = new Map<string, string>();
    if (parsed.groups.length > 0) {
      if (replaceGroups) {
        db.exec('DELETE FROM proxy_groups');
      }
      for (const row of db.prepare('SELECT id, name FROM proxy_groups').all() as {
        id: string;
        name: string;
      }[]) {
        newGroupIdByName.set(row.name, row.id);
      }

      const maxG = db
        .prepare('SELECT COALESCE(MAX(sort_order), -1) AS m FROM proxy_groups')
        .get() as { m: number };
      let gOrder = maxG.m + 1;

      const insertGroup = db.prepare(`
        INSERT INTO proxy_groups (
          id, name, type, include_sources, filter_regex, exclude_regex, static_proxies,
          include_all_proxies, url, interval, tolerance, lazy, strategy, enabled, sort_order, created_at
        ) VALUES (?, ?, ?, '[]', ?, ?, ?, ?, ?, ?, ?, 1, ?, 1, ?, ?)
      `);

      for (const g of parsed.groups) {
        if (newGroupIdByName.has(g.name)) continue;
        const gId = genId('grp');
        newGroupIdByName.set(g.name, gId);
        insertGroup.run(
          gId,
          g.name,
          g.type,
          g.filter_regex,
          g.exclude_regex,
          JSON.stringify(g.static_proxies),
          g.include_all_proxies ? 1 : 0,
          g.url,
          g.interval,
          g.tolerance,
          g.strategy,
          gOrder++,
          now,
        );
      }
    }

    const newRulesetIdByUrl = new Map<string, string>();
    const newRulesetIdByName = new Map<string, string>();
    const newCustomRuleIdBySig = new Map<string, string>();

    if (parsed.flowItems.length > 0) {
      if (replaceRules) {
        db.exec('DELETE FROM custom_rules');
        db.exec('DELETE FROM rulesets');
      } else {
        for (const row of db.prepare('SELECT id, name, url FROM rulesets').all() as {
          id: string;
          name: string;
          url: string;
        }[]) {
          newRulesetIdByUrl.set(row.url, row.id);
          newRulesetIdByName.set(row.name, row.id);
        }
        for (const row of db
          .prepare('SELECT id, rule_type, payload, target FROM custom_rules')
          .all() as { id: string; rule_type: string; payload: string; target: string }[]) {
          newCustomRuleIdBySig.set(
            `${row.rule_type.toUpperCase()}|${row.payload.toLowerCase()}|${row.target}`,
            row.id,
          );
        }
      }

      const maxFlowCr = db
        .prepare('SELECT COALESCE(MAX(flow_order), 0) AS m FROM custom_rules')
        .get() as { m: number };
      const maxFlowRs = db
        .prepare('SELECT COALESCE(MAX(flow_order), 0) AS m FROM rulesets')
        .get() as { m: number };
      const baseFlowOffset = replaceRules ? 0 : Math.max(maxFlowCr.m, maxFlowRs.m);

      const maxCrSort = db
        .prepare('SELECT COALESCE(MAX(sort_order), -1) AS m FROM custom_rules')
        .get() as { m: number };
      const maxRsSort = db
        .prepare('SELECT COALESCE(MAX(sort_order), -1) AS m FROM rulesets')
        .get() as { m: number };
      let crSort = maxCrSort.m + 1;
      let rsSort = maxRsSort.m + 1;

      const insertCr = db.prepare(`
        INSERT INTO custom_rules (id, rule_type, payload, target, no_resolve, position, comment, enabled, sort_order, flow_order, created_at)
        VALUES (?, ?, ?, ?, ?, 'top', ?, 1, ?, ?, ?)
      `);
      const insertRs = db.prepare(`
        INSERT INTO rulesets (id, name, url, target, format, enabled, use_mirror, fetch_proxy, no_resolve, cached_rules, rule_count, last_status, sort_order, flow_order, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, 1, 1, '', ?, '[]', 0, 'never', ?, ?, ?, ?)
      `);

      for (const item of parsed.flowItems) {
        const flowOrder = baseFlowOffset + item.flow_order;
        if (item.kind === 'custom_rule') {
          const crId = genId('cr');
          insertCr.run(
            crId,
            item.rule_type,
            item.payload,
            item.target,
            item.no_resolve ? 1 : 0,
            item.comment,
            crSort++,
            flowOrder,
            now,
          );
          const sig = `${item.rule_type.toUpperCase()}|${item.payload.toLowerCase()}|${item.target}`;
          if (!newCustomRuleIdBySig.has(sig)) newCustomRuleIdBySig.set(sig, crId);
        } else {
          const rsId = genId('rs');
          insertRs.run(
            rsId,
            item.name,
            item.url,
            item.target,
            item.format,
            item.no_resolve ? 1 : 0,
            rsSort++,
            flowOrder,
            now,
            now,
          );
          createdRulesetIds.push(rsId);
          newRulesetIdByUrl.set(item.url, rsId);
          if (!newRulesetIdByName.has(item.name)) newRulesetIdByName.set(item.name, rsId);
        }
      }
    }

    // Safely update profiles: remap group_ids/ruleset_ids/excluded_custom_rule_ids instead of blindly wiping multi-profile filters
    const updateProfileStmt = db.prepare(`
      UPDATE profiles
      SET final_target = ?, group_ids = ?, ruleset_ids = ?, excluded_custom_rule_ids = ?, updated_at = ?
      WHERE id = ?
    `);

    for (const p of existingProfiles) {
      let nextGroupIds = p.group_ids;
      let nextRulesetIds = p.ruleset_ids;
      let nextExcludedCrIds = p.excluded_custom_rule_ids || [];
      let nextFinalTarget = p.final_target;
      let changed = false;

      if (replaceGroups && parsed.groups.length > 0) {
        if (resetProfileFilters) {
          if (p.group_ids.length > 0) {
            nextGroupIds = [];
            changed = true;
          }
        } else if (p.group_ids.length > 0 && !p.group_ids.includes(NONE_SENTINEL)) {
          const remapped = Array.from(
            new Set(
              p.group_ids
                .map((oldId) => {
                  const oldName = oldGroupNameById.get(oldId);
                  return oldName ? newGroupIdByName.get(oldName) : undefined;
                })
                .filter((id): id is string => Boolean(id)),
            ),
          );
          if (remapped.length > 0) {
            nextGroupIds = remapped;
          } else {
            nextGroupIds = [];
            remapWarnings.push(
              `方案「${p.name}」原筛选的策略组在导入模板中均不存在，已重置为全部启用策略组`,
            );
          }
          changed = true;
        }
      }

      if (replaceRules && parsed.flowItems.length > 0) {
        if (resetProfileFilters) {
          if (p.ruleset_ids.length > 0) {
            nextRulesetIds = [];
            changed = true;
          }
          if (nextExcludedCrIds.length > 0) {
            nextExcludedCrIds = [];
            changed = true;
          }
        } else {
          if (p.ruleset_ids.length > 0 && !p.ruleset_ids.includes(NONE_SENTINEL)) {
            const remapped = Array.from(
              new Set(
                p.ruleset_ids
                  .map((oldId) => {
                    const oldRs = oldRulesetById.get(oldId);
                    if (!oldRs) return undefined;
                    return newRulesetIdByUrl.get(oldRs.url) || newRulesetIdByName.get(oldRs.name);
                  })
                  .filter((id): id is string => Boolean(id)),
              ),
            );
            if (remapped.length > 0) {
              nextRulesetIds = remapped;
            } else {
              nextRulesetIds = [];
              remapWarnings.push(
                `方案「${p.name}」原筛选的规则集在导入模板中均不存在，已重置为全部启用规则集`,
              );
            }
            changed = true;
          }

          if (nextExcludedCrIds.length > 0) {
            nextExcludedCrIds = Array.from(
              new Set(
                nextExcludedCrIds
                  .map((oldId) => {
                    const sig = oldCustomRuleSigById.get(oldId);
                    return sig ? newCustomRuleIdBySig.get(sig) : undefined;
                  })
                  .filter((id): id is string => Boolean(id)),
              ),
            );
            changed = true;
          }
        }
      }

      if (parsed.finalTarget && shouldUpdateFinalTarget && p.final_target !== parsed.finalTarget) {
        nextFinalTarget = parsed.finalTarget;
        changed = true;
      }

      if (changed) {
        updateProfileStmt.run(
          nextFinalTarget,
          JSON.stringify(nextGroupIds),
          JSON.stringify(nextRulesetIds),
          JSON.stringify(nextExcludedCrIds),
          now,
          p.id,
        );
      }
    }

    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }

  let syncSummary: { ok: number; total: number; failed: string[] } | null = null;
  if (body.syncNow && createdRulesetIds.length > 0) {
    let ok = 0;
    const failed: string[] = [];
    for (const rsId of createdRulesetIds) {
      const res = await syncRuleset(rsId);
      if (res.ok) ok++;
      else failed.push(`${res.ruleset.name}: ${res.error || '拉取失败'}`);
    }
    syncSummary = { ok, total: createdRulesetIds.length, failed };
  }

  return c.json(
    {
      importedGroups: parsed.groups.length,
      importedCustomRules: parsed.flowItems.filter((i) => i.kind === 'custom_rule').length,
      importedRulesets: createdRulesetIds.length,
      finalTarget: parsed.finalTarget,
      warnings: [...parsed.warnings, ...remapWarnings],
      sync: syncSummary,
    },
    201,
  );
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
  const fetchProxy =
    body.fetch_proxy !== undefined ? String(body.fetch_proxy).trim() : existing.fetch_proxy;
  const proxyErr = validateOptionalProxyUrl(fetchProxy);
  if (proxyErr) {
    return c.json({ error: `抓取代理配置无效: ${proxyErr}` }, 400);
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
      fetchProxy,
      body.no_resolve !== undefined ? (body.no_resolve ? 1 : 0) : existing.no_resolve ? 1 : 0,
      Date.now(),
      id,
    );

  const updated = getRuleset(id)!;
  return c.json({ item: { ...updated, cached_rules: undefined } });
});

rulesetRoutes.delete('/rulesets/:id', (c) => {
  const id = c.req.param('id');
  const db = getDb();
  db.exec('BEGIN IMMEDIATE');
  try {
    const res = db.prepare('DELETE FROM rulesets WHERE id = ?').run(id);
    if (res.changes === 0) {
      db.exec('ROLLBACK');
      return c.json({ error: '规则集不存在' }, 404);
    }
    removeIdFromProfileArray(db, 'ruleset_ids', id, true);
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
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
  const position = body.position === 'bottom' ? 'bottom' : 'top';
  const { minFlow, maxFlow } = getGlobalFlowBounds();
  const flowOrder = position === 'bottom' ? maxFlow + 10 : minFlow - 10;

  getDb()
    .prepare(`
      INSERT INTO custom_rules (id, rule_type, payload, target, no_resolve, position, comment, enabled, sort_order, flow_order, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `)
    .run(
      id,
      ruleType,
      payload,
      target,
      body.no_resolve ? 1 : 0,
      position,
      String(body.comment || '').trim(),
      body.enabled === false ? 0 : 1,
      maxOrderRow.m + 1,
      flowOrder,
      Date.now(),
    );

  return c.json({ items: listCustomRules() }, 201);
});

function parseCustomRulesInput(rawText: string): {
  parsed: { rule_type: string; payload: string; target: string; no_resolve: boolean; comment: string }[];
  skipped: number;
} {
  let rawLines: string[] = [];

  // Support Clash YAML with `rules:` array or top-level YAML array
  if (/^\s*rules\s*:/m.test(rawText)) {
    try {
      const loaded = yaml.load(rawText);
      if (loaded && typeof loaded === 'object' && Array.isArray((loaded as Record<string, unknown>).rules)) {
        rawLines = (loaded as { rules: unknown[] }).rules.filter(
          (x): x is string => typeof x === 'string',
        );
      }
    } catch {
      // Fallback to line-by-line
    }
  }
  if (rawLines.length === 0) {
    rawLines = rawText.split(/\r?\n/);
  }

  const parsed: {
    rule_type: string;
    payload: string;
    target: string;
    no_resolve: boolean;
    comment: string;
  }[] = [];
  let skipped = 0;

  for (const raw of rawLines) {
    const trimmed = raw.trim().replace(/^-\s*/, '').replace(/^['"]|['"]$/g, '');
    if (!trimmed || trimmed.startsWith('#') || trimmed === 'rules:') continue;
    // Only treat '#' preceded by whitespace as inline comment so regex payloads containing '#' stay intact
    const commentMatch = trimmed.match(/\s+#(.*)$/);
    const rulePart = commentMatch ? trimmed.slice(0, commentMatch.index).trim() : trimmed;
    const commentPart = commentMatch ? commentMatch[1] : '';
    const parts = splitRuleFields(rulePart);
    if (parts.length < 3) {
      skipped++;
      continue;
    }
    const ruleType = parts[0].toUpperCase();
    const isRegexRule =
      ruleType === 'DOMAIN-REGEX' ||
      ruleType === 'PROCESS-NAME-REGEX' ||
      ruleType === 'PROCESS-PATH-REGEX';

    let payload: string;
    let target: string;
    let noResolve = false;
    if (isRegexRule && parts.length > 3) {
      // Preserve commas inside regex quantifiers (e.g. DOMAIN-REGEX,^a{1,3}\.example\.com$,DIRECT)
      const tail = [...parts.slice(1)];
      if (tail.length >= 2 && tail[tail.length - 1].toLowerCase() === 'no-resolve') {
        noResolve = true;
        tail.pop();
      }
      target = tail.pop() || '';
      payload = tail.join(',');
    } else {
      payload = parts[1];
      target = parts[2];
      noResolve = parts.slice(3).some((p) => p.toLowerCase() === 'no-resolve');
    }
    if (validateCustomRuleInput(ruleType, payload, target)) {
      skipped++;
      continue;
    }
    parsed.push({
      rule_type: ruleType,
      payload,
      target,
      no_resolve: noResolve,
      comment: commentPart.trim(),
    });
  }

  return { parsed, skipped };
}

rulesetRoutes.post('/custom-rules/bulk', async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as {
    text?: string;
    mode?: 'append' | 'replace';
    position?: 'top' | 'bottom';
  };
  const mode = body.mode === 'replace' ? 'replace' : 'append';
  const position = body.position === 'bottom' ? 'bottom' : 'top';
  const { parsed, skipped } = parseCustomRulesInput(String(body.text || ''));
  if (mode === 'replace' && parsed.length === 0) {
    return c.json({ error: '未解析出任何有效规则，已取消替换操作', skipped }, 400);
  }

  const db = getDb();
  const now = Date.now();
  db.exec('BEGIN IMMEDIATE');
  try {
    if (mode === 'replace') {
      db.prepare('DELETE FROM custom_rules WHERE position = ?').run(position);
    }
    const maxOrderRow = db
      .prepare('SELECT COALESCE(MAX(sort_order), -1) AS m FROM custom_rules')
      .get() as { m: number };
    let order = maxOrderRow.m + 1;
    const { minFlow, maxFlow } = getGlobalFlowBounds();
    let flowBase =
      position === 'bottom'
        ? maxFlow + 10
        : minFlow - parsed.length * 10;

    const insert = db.prepare(`
      INSERT INTO custom_rules (id, rule_type, payload, target, no_resolve, position, comment, enabled, sort_order, flow_order, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?)
    `);

    for (const r of parsed) {
      insert.run(
        genId('cr'),
        r.rule_type,
        r.payload,
        r.target,
        r.no_resolve ? 1 : 0,
        position,
        r.comment,
        order++,
        flowBase,
        now,
      );
      flowBase += 10;
    }
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }

  return c.json({ added: parsed.length, skipped, items: listCustomRules() }, 201);
});

rulesetRoutes.get('/custom-rules/export', (c) => {
  const format = (c.req.query('format') || 'yaml').toLowerCase();
  const rules = listCustomRules().filter((r) => r.enabled);
  const lines = rules.map((r) => {
    const base = `${r.rule_type},${r.payload},${r.target}${r.no_resolve ? ',no-resolve' : ''}`;
    return r.comment ? `${base} # ${r.comment}` : base;
  });

  if (format === 'txt') {
    c.header('Content-Disposition', 'attachment; filename="subforge-custom-rules.txt"');
    return c.text(lines.join('\n'), 200, { 'Content-Type': 'text/plain; charset=utf-8' });
  }

  const yamlStr = yaml.dump(
    {
      rules: rules.map(
        (r) => `${r.rule_type},${r.payload},${r.target}${r.no_resolve ? ',no-resolve' : ''}`,
      ),
    },
    { lineWidth: -1, noRefs: true },
  );
  c.header('Content-Disposition', 'attachment; filename="subforge-custom-rules.yaml"');
  return c.text(yamlStr, 200, { 'Content-Type': 'text/yaml; charset=utf-8' });
});

rulesetRoutes.put('/custom-rules/reorder', async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as { ids?: string[] };
  const ids = Array.isArray(body.ids) ? body.ids.map(String) : [];
  if (ids.length === 0) return c.json({ ok: true });

  const db = getDb();
  const getRow = db.prepare('SELECT flow_order FROM custom_rules WHERE id = ?');
  const stmt = db.prepare('UPDATE custom_rules SET sort_order = ?, flow_order = ? WHERE id = ?');

  db.exec('BEGIN IMMEDIATE');
  try {
    const valid: { id: string; flow: number }[] = [];
    const seen = new Set<string>();
    for (const id of ids) {
      if (seen.has(id)) continue;
      const row = getRow.get(id) as { flow_order: number } | undefined;
      if (row) {
        seen.add(id);
        valid.push({ id, flow: Number(row.flow_order) });
      }
    }
    const rawSlots = valid.map((v) => v.flow).sort((a, b) => a - b);
    const slots: number[] = [];
    for (const s of rawSlots) {
      const prev = slots[slots.length - 1];
      slots.push(prev !== undefined && s <= prev ? prev + 1 : s);
    }
    valid.forEach((v, idx) => {
      stmt.run(idx, slots[idx] ?? 1000 + idx * 10, v.id);
    });
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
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

  const position =
    body.position !== undefined
      ? body.position === 'bottom'
        ? 'bottom'
        : 'top'
      : existing.position === 'bottom'
        ? 'bottom'
        : 'top';

  const { minFlow, maxFlow } = getGlobalFlowBounds();
  const nextFlowOrder =
    body.position !== undefined && position !== existing.position
      ? position === 'bottom'
        ? maxFlow + 10
        : minFlow - 10
      : Number(existing.flow_order || 1000);

  getDb()
    .prepare(`
      UPDATE custom_rules
      SET rule_type = ?, payload = ?, target = ?, no_resolve = ?, position = ?, comment = ?, enabled = ?, flow_order = ?
      WHERE id = ?
    `)
    .run(
      ruleType,
      payload,
      target,
      body.no_resolve !== undefined ? (body.no_resolve ? 1 : 0) : Number(existing.no_resolve),
      position,
      body.comment !== undefined ? String(body.comment).trim() : String(existing.comment || ''),
      body.enabled !== undefined ? (body.enabled ? 1 : 0) : Number(existing.enabled),
      nextFlowOrder,
      id,
    );
  return c.json({ items: listCustomRules() });
});

rulesetRoutes.delete('/custom-rules/:id', (c) => {
  const id = c.req.param('id');
  const db = getDb();
  db.exec('BEGIN IMMEDIATE');
  try {
    const res = db.prepare('DELETE FROM custom_rules WHERE id = ?').run(id);
    if (res.changes === 0) {
      db.exec('ROLLBACK');
      return c.json({ error: '规则不存在' }, 404);
    }
    removeIdFromProfileArray(db, 'excluded_custom_rule_ids', id, false);
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
  return c.json({ ok: true });
});
