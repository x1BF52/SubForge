import zlib from 'node:zlib';
import { Hono } from 'hono';
import yaml from 'js-yaml';
import {
  deleteProfileSnapshots,
  deleteProfileTokensByProfile,
  genId,
  genToken,
  getDb,
  getProfile,
  getProfileSnapshotById,
  isTokenInUse,
  listProfiles,
  listProfileSnapshots,
} from '../db/index.js';
import { computeSnapshotDiff } from '../services/cache.js';
import { composeProfile, loadComposeContextData } from '../services/composer.js';
import { analyzeRulePipeline, simulateRuleMatch } from '../services/ruleMatcher.js';

const VALID_SORT_MODES = new Set(['none', 'region_natural', 'name_natural']);
const VALID_UDP_MODES = new Set(['inherit', 'true', 'false']);

export const profileRoutes = new Hono();

function sanitizeSlug(input: string): string {
  return input
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
}

profileRoutes.get('/', (c) => {
  return c.json({ items: listProfiles() });
});

profileRoutes.post('/', async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
  const name = String(body.name || '').trim();
  const slug = sanitizeSlug(String(body.slug || name || `profile-${Date.now()}`));
  if (!name || !slug) {
    return c.json({ error: '名称和英文标识 (slug) 不能为空' }, 400);
  }
  const autoSortMode = String(body.auto_sort_mode || 'region_natural');
  if (!VALID_SORT_MODES.has(autoSortMode)) {
    return c.json({ error: '无效的自动排序模式' }, 400);
  }
  const forceUdp = String(body.force_udp || 'inherit');
  if (!VALID_UDP_MODES.has(forceUdp)) {
    return c.json({ error: '无效的全局 UDP 模式' }, 400);
  }
  const customBaseYaml = String(body.custom_base_yaml || '');
  if (customBaseYaml.trim()) {
    try {
      const parsed = yaml.load(customBaseYaml);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        return c.json({ error: '自定义基础 YAML 根节点必须是对象' }, 400);
      }
    } catch (err) {
      return c.json(
        { error: `自定义基础 YAML 语法错误: ${err instanceof Error ? err.message : String(err)}` },
        400,
      );
    }
  }

  const nodeIncludeRegex = String(body.node_include_regex || '').trim();
  const nodeExcludeRegex = String(body.node_exclude_regex || '').trim();
  for (const [label, pat] of [
    ['节点包含正则', nodeIncludeRegex],
    ['节点排除正则', nodeExcludeRegex],
  ] as const) {
    if (pat) {
      if (pat.length > 256) return c.json({ error: `${label}过长（上限 256 字符）` }, 400);
      try {
        new RegExp(pat, 'i');
      } catch {
        return c.json({ error: `${label}语法无效` }, 400);
      }
    }
  }

  const now = Date.now();
  const id = genId('prof');
  let token = genToken();
  while (isTokenInUse(token)) token = genToken();

  const baseYamlMode = body.base_yaml_mode === 'merge' ? 'merge' : 'replace';
  const excludedCrIds = Array.isArray(body.excluded_custom_rule_ids)
    ? body.excluded_custom_rule_ids.map(String)
    : [];

  try {
    getDb()
      .prepare(`
        INSERT INTO profiles (
          id, name, slug, token, enabled, source_ids, include_custom_nodes, include_chains,
          include_custom_rules, excluded_custom_rule_ids, node_include_regex, node_exclude_regex,
          source_order, auto_sort_mode, node_order, pinned_keys, excluded_keys,
          ruleset_ids, group_ids, aggregate_userinfo, update_interval, custom_base_yaml,
          base_yaml_mode, final_target, strip_group_emoji, strip_node_emoji, force_no_resolve,
          force_udp, dedupe_nodes, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `)
      .run(
        id,
        name,
        slug,
        token,
        body.enabled === false ? 0 : 1,
        JSON.stringify(Array.isArray(body.source_ids) ? body.source_ids : []),
        body.include_custom_nodes === false ? 0 : 1,
        body.include_chains === false ? 0 : 1,
        body.include_custom_rules === false ? 0 : 1,
        JSON.stringify(excludedCrIds),
        nodeIncludeRegex,
        nodeExcludeRegex,
        JSON.stringify(
          Array.isArray(body.source_order) ? body.source_order : ['chains', 'custom'],
        ),
        autoSortMode,
        JSON.stringify(Array.isArray(body.node_order) ? body.node_order : []),
        JSON.stringify(Array.isArray(body.pinned_keys) ? body.pinned_keys : []),
        JSON.stringify(Array.isArray(body.excluded_keys) ? body.excluded_keys : []),
        JSON.stringify(Array.isArray(body.ruleset_ids) ? body.ruleset_ids : []),
        JSON.stringify(Array.isArray(body.group_ids) ? body.group_ids : []),
        body.aggregate_userinfo === false ? 0 : 1,
        Math.max(1, Math.min(720, Number(body.update_interval) || 24)),
        customBaseYaml,
        baseYamlMode,
        String(body.final_target || '🚀 节点选择'),
        body.strip_group_emoji ? 1 : 0,
        body.strip_node_emoji ? 1 : 0,
        body.force_no_resolve ? 1 : 0,
        forceUdp,
        body.dedupe_nodes ? 1 : 0,
        now,
        now,
      );
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (msg.includes('UNIQUE')) {
      return c.json({ error: `标识 slug "${slug}" 已存在，请换一个` }, 409);
    }
    throw err;
  }

  return c.json({ item: getProfile(id) }, 201);
});

profileRoutes.put('/:id', async (c) => {
  const id = c.req.param('id');
  const existing = getProfile(id);
  if (!existing) return c.json({ error: '方案不存在' }, 404);

  const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
  const name = body.name !== undefined ? String(body.name).trim() : existing.name;
  const slug = body.slug !== undefined ? sanitizeSlug(String(body.slug)) : existing.slug;
  if (!name || !slug) return c.json({ error: '名称和标识不能为空' }, 400);

  const customBaseYaml =
    body.custom_base_yaml !== undefined ? String(body.custom_base_yaml) : existing.custom_base_yaml;
  if (customBaseYaml.trim()) {
    try {
      const parsed = yaml.load(customBaseYaml);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        return c.json({ error: '自定义基础 YAML 根节点必须是对象' }, 400);
      }
    } catch (err) {
      return c.json(
        { error: `自定义基础 YAML 语法错误: ${err instanceof Error ? err.message : String(err)}` },
        400,
      );
    }
  }

  const autoSortMode =
    body.auto_sort_mode !== undefined ? String(body.auto_sort_mode) : existing.auto_sort_mode;
  if (!VALID_SORT_MODES.has(autoSortMode)) {
    return c.json({ error: '无效的自动排序模式' }, 400);
  }
  const forceUdp = body.force_udp !== undefined ? String(body.force_udp) : existing.force_udp;
  if (!VALID_UDP_MODES.has(forceUdp)) {
    return c.json({ error: '无效的全局 UDP 模式' }, 400);
  }

  const nodeIncludeRegex =
    body.node_include_regex !== undefined
      ? String(body.node_include_regex).trim()
      : existing.node_include_regex;
  const nodeExcludeRegex =
    body.node_exclude_regex !== undefined
      ? String(body.node_exclude_regex).trim()
      : existing.node_exclude_regex;
  for (const [label, pat] of [
    ['节点包含正则', nodeIncludeRegex],
    ['节点排除正则', nodeExcludeRegex],
  ] as const) {
    if (pat) {
      if (pat.length > 256) return c.json({ error: `${label}过长（上限 256 字符）` }, 400);
      try {
        new RegExp(pat, 'i');
      } catch {
        return c.json({ error: `${label}语法无效` }, 400);
      }
    }
  }

  const baseYamlMode =
    body.base_yaml_mode !== undefined
      ? body.base_yaml_mode === 'merge'
        ? 'merge'
        : 'replace'
      : existing.base_yaml_mode || 'replace';
  const excludedCrIds = Array.isArray(body.excluded_custom_rule_ids)
    ? body.excluded_custom_rule_ids.map(String)
    : existing.excluded_custom_rule_ids || [];

  try {
    getDb()
      .prepare(`
        UPDATE profiles
        SET name = ?, slug = ?, enabled = ?, source_ids = ?, include_custom_nodes = ?,
            include_chains = ?, include_custom_rules = ?, excluded_custom_rule_ids = ?,
            node_include_regex = ?, node_exclude_regex = ?,
            source_order = ?, auto_sort_mode = ?, node_order = ?,
            pinned_keys = ?, excluded_keys = ?, ruleset_ids = ?, group_ids = ?,
            aggregate_userinfo = ?, update_interval = ?, custom_base_yaml = ?, base_yaml_mode = ?,
            final_target = ?, strip_group_emoji = ?, strip_node_emoji = ?,
            force_no_resolve = ?, force_udp = ?, dedupe_nodes = ?, updated_at = ?
        WHERE id = ?
      `)
      .run(
        name,
        slug,
        body.enabled !== undefined ? (body.enabled ? 1 : 0) : existing.enabled ? 1 : 0,
        JSON.stringify(Array.isArray(body.source_ids) ? body.source_ids : existing.source_ids),
        body.include_custom_nodes !== undefined
          ? body.include_custom_nodes
            ? 1
            : 0
          : existing.include_custom_nodes
            ? 1
            : 0,
        body.include_chains !== undefined
          ? body.include_chains
            ? 1
            : 0
          : existing.include_chains
            ? 1
            : 0,
        body.include_custom_rules !== undefined
          ? body.include_custom_rules
            ? 1
            : 0
          : existing.include_custom_rules
            ? 1
            : 0,
        JSON.stringify(excludedCrIds),
        nodeIncludeRegex,
        nodeExcludeRegex,
        JSON.stringify(
          Array.isArray(body.source_order) ? body.source_order : existing.source_order,
        ),
        autoSortMode,
        JSON.stringify(Array.isArray(body.node_order) ? body.node_order : existing.node_order),
        JSON.stringify(Array.isArray(body.pinned_keys) ? body.pinned_keys : existing.pinned_keys),
        JSON.stringify(
          Array.isArray(body.excluded_keys) ? body.excluded_keys : existing.excluded_keys,
        ),
        JSON.stringify(Array.isArray(body.ruleset_ids) ? body.ruleset_ids : existing.ruleset_ids),
        JSON.stringify(Array.isArray(body.group_ids) ? body.group_ids : existing.group_ids),
        body.aggregate_userinfo !== undefined
          ? body.aggregate_userinfo
            ? 1
            : 0
          : existing.aggregate_userinfo
            ? 1
            : 0,
        body.update_interval !== undefined
          ? Math.max(1, Math.min(720, Number(body.update_interval) || 24))
          : existing.update_interval,
        customBaseYaml,
        baseYamlMode,
        body.final_target !== undefined ? String(body.final_target) : existing.final_target,
        body.strip_group_emoji !== undefined
          ? body.strip_group_emoji
            ? 1
            : 0
          : existing.strip_group_emoji
            ? 1
            : 0,
        body.strip_node_emoji !== undefined
          ? body.strip_node_emoji
            ? 1
            : 0
          : existing.strip_node_emoji
            ? 1
            : 0,
        body.force_no_resolve !== undefined
          ? body.force_no_resolve
            ? 1
            : 0
          : existing.force_no_resolve
            ? 1
            : 0,
        forceUdp,
        body.dedupe_nodes !== undefined
          ? body.dedupe_nodes
            ? 1
            : 0
          : existing.dedupe_nodes
            ? 1
            : 0,
        Date.now(),
        id,
      );
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (msg.includes('UNIQUE')) {
      return c.json({ error: `标识 slug "${slug}" 已存在` }, 409);
    }
    throw err;
  }

  return c.json({ item: getProfile(id) });
});

profileRoutes.delete('/:id', (c) => {
  const id = c.req.param('id');
  const db = getDb();
  db.exec('BEGIN IMMEDIATE');
  try {
    const res = db.prepare('DELETE FROM profiles WHERE id = ?').run(id);
    if (res.changes === 0) {
      db.exec('ROLLBACK');
      return c.json({ error: '方案不存在' }, 404);
    }
    deleteProfileTokensByProfile(id);
    deleteProfileSnapshots(id);
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
  return c.json({ ok: true });
});

profileRoutes.post('/:id/reset-token', (c) => {
  const id = c.req.param('id');
  if (!getProfile(id)) return c.json({ error: '方案不存在' }, 404);
  let newToken = genToken();
  while (isTokenInUse(newToken)) newToken = genToken();
  getDb()
    .prepare('UPDATE profiles SET token = ?, updated_at = ? WHERE id = ?')
    .run(newToken, Date.now(), id);
  return c.json({ item: getProfile(id) });
});

profileRoutes.get('/:id/nodes', (c) => {
  const id = c.req.param('id');
  const profile = getProfile(id);
  if (!profile) return c.json({ error: '方案不存在' }, 404);

  const composed = composeProfile(profile, loadComposeContextData({ skipRulesets: true }));
  return c.json({
    total: composed.nodes.length,
    activeCount: composed.activeNodes.length,
    issues: composed.issues,
    nodes: composed.nodes.map((n) => ({
      stableKey: n.stableKey,
      sourceId: n.sourceId,
      sourceName: n.sourceName,
      originalName: n.originalName,
      name: n.proxy.name,
      type: n.proxy.type,
      server: n.proxy.server,
      port: n.proxy.port,
      dialerProxy: typeof n.proxy['dialer-proxy'] === 'string' ? n.proxy['dialer-proxy'] : '',
      pinned: n.pinned,
      excluded: n.excluded,
      isChain: n.isChain,
    })),
  });
});

profileRoutes.put('/:id/order', async (c) => {
  const id = c.req.param('id');
  const existing = getProfile(id);
  if (!existing) return c.json({ error: '方案不存在' }, 404);

  const body = (await c.req.json().catch(() => ({}))) as {
    source_order?: string[];
    auto_sort_mode?: string;
    node_order?: string[];
    pinned_keys?: string[];
    excluded_keys?: string[];
  };

  const autoSortMode =
    body.auto_sort_mode !== undefined ? String(body.auto_sort_mode) : existing.auto_sort_mode;
  if (!VALID_SORT_MODES.has(autoSortMode)) {
    return c.json({ error: '无效的自动排序模式' }, 400);
  }

  getDb()
    .prepare(`
      UPDATE profiles
      SET source_order = ?, auto_sort_mode = ?, node_order = ?, pinned_keys = ?, excluded_keys = ?, updated_at = ?
      WHERE id = ?
    `)
    .run(
      JSON.stringify(
        Array.isArray(body.source_order) ? body.source_order : existing.source_order,
      ),
      autoSortMode,
      JSON.stringify(Array.isArray(body.node_order) ? body.node_order : existing.node_order),
      JSON.stringify(Array.isArray(body.pinned_keys) ? body.pinned_keys : existing.pinned_keys),
      JSON.stringify(
        Array.isArray(body.excluded_keys) ? body.excluded_keys : existing.excluded_keys,
      ),
      Date.now(),
      id,
    );

  return c.json({ item: getProfile(id) });
});

profileRoutes.get('/:id/preview', (c) => {
  const id = c.req.param('id');
  const profile = getProfile(id);
  if (!profile) return c.json({ error: '方案不存在' }, 404);

  const composed = composeProfile(profile);
  const full = c.req.query('full') === '1';
  const maxChars = full ? 5_000_000 : 120_000;
  const truncated = composed.yaml.length > maxChars;

  return c.json({
    nodeCount: composed.activeNodes.length,
    groupCount: composed.groupNames.length,
    ruleCount: composed.ruleCount,
    byteLength: Buffer.byteLength(composed.yaml, 'utf8'),
    truncated,
    issues: composed.issues,
    yaml: truncated ? composed.yaml.slice(0, maxChars) : composed.yaml,
  });
});

profileRoutes.get('/:id/rule-pipeline', (c) => {
  const id = c.req.param('id');
  const profile = getProfile(id);
  if (!profile) return c.json({ error: '方案不存在' }, 404);
  return c.json(analyzeRulePipeline(profile));
});

profileRoutes.post('/:id/simulate-rule', async (c) => {
  const id = c.req.param('id');
  const profile = getProfile(id);
  if (!profile) return c.json({ error: '方案不存在' }, 404);

  const body = (await c.req.json().catch(() => ({}))) as {
    query?: string;
    queryType?: string;
    port?: number | string;
    network?: string;
    process?: string;
  };
  const query = String(body.query || '').trim();
  if (!query) return c.json({ error: '请输入要测试的域名、IP 或进程名' }, 400);

  const rawPort = body.port !== undefined && body.port !== '' ? Number(body.port) : undefined;
  const port =
    rawPort !== undefined && Number.isInteger(rawPort) && rawPort >= 1 && rawPort <= 65535
      ? rawPort
      : undefined;
  const rawNet = typeof body.network === 'string' ? body.network.trim().toLowerCase() : '';
  const network = rawNet === 'tcp' || rawNet === 'udp' ? rawNet : undefined;
  const processName = typeof body.process === 'string' && body.process.trim() ? body.process.trim() : undefined;

  return c.json(
    simulateRuleMatch(profile, query, {
      queryType: body.queryType,
      port,
      network,
      process: processName,
    }),
  );
});

profileRoutes.get('/:id/snapshots', (c) => {
  const id = c.req.param('id');
  const profile = getProfile(id);
  if (!profile) return c.json({ error: '方案不存在' }, 404);

  const snaps = listProfileSnapshots(id);
  const items = snaps.map((snap, idx) => {
    const prev = snaps[idx + 1];
    const diff = prev ? computeSnapshotDiff(prev.summary, snap.summary) : null;
    return {
      id: snap.id,
      content_hash: snap.content_hash,
      node_count: snap.node_count,
      group_count: snap.group_count,
      rule_count: snap.rule_count,
      byte_length: snap.byte_length,
      created_at: snap.created_at,
      diff,
    };
  });
  return c.json({
    items,
    pinned_snapshot_id: profile.pinned_snapshot_id ?? null,
  });
});

profileRoutes.post('/:id/snapshots/:snapId/pin', (c) => {
  const id = c.req.param('id');
  const snapId = Number(c.req.param('snapId'));
  const profile = getProfile(id);
  if (!profile || !Number.isInteger(snapId)) return c.json({ error: '快照不存在' }, 404);

  const snap = getProfileSnapshotById(id, snapId);
  if (!snap?.yaml_gzip) return c.json({ error: '快照不存在' }, 404);

  getDb()
    .prepare('UPDATE profiles SET pinned_snapshot_id = ?, updated_at = ? WHERE id = ?')
    .run(snapId, Date.now(), id);
  return c.json({ ok: true, pinned_snapshot_id: snapId });
});

profileRoutes.delete('/:id/snapshots/pin', (c) => {
  const id = c.req.param('id');
  if (!getProfile(id)) return c.json({ error: '方案不存在' }, 404);
  getDb()
    .prepare('UPDATE profiles SET pinned_snapshot_id = NULL, updated_at = ? WHERE id = ?')
    .run(Date.now(), id);
  return c.json({ ok: true, pinned_snapshot_id: null });
});

profileRoutes.get('/:id/snapshots/:snapId/yaml', (c) => {
  const id = c.req.param('id');
  const snapId = Number(c.req.param('snapId'));
  const profile = getProfile(id);
  if (!profile || !Number.isInteger(snapId)) return c.json({ error: '快照不存在' }, 404);

  const snap = getProfileSnapshotById(id, snapId);
  if (!snap?.yaml_gzip) return c.json({ error: '快照不存在' }, 404);

  const yamlText = zlib.gunzipSync(snap.yaml_gzip).toString('utf8');
  const safeSlug = sanitizeSlug(profile.slug) || 'profile';
  const download = c.req.query('download') === '1';
  if (download) {
    c.header(
      'Content-Disposition',
      `attachment; filename="${safeSlug}-snap-${snap.id}.yaml"`,
    );
  }
  return c.text(yamlText, 200, { 'Content-Type': 'text/yaml; charset=utf-8' });
});

profileRoutes.get('/:id/export-rules', (c) => {
  const id = c.req.param('id');
  const profile = getProfile(id);
  if (!profile) return c.json({ error: '方案不存在' }, 404);

  const format = (c.req.query('format') || 'yaml').toLowerCase();
  const composed = composeProfile(profile);
  if (format === 'txt') {
    c.header('Content-Disposition', `attachment; filename="${profile.slug}-rules.txt"`);
    return c.text(composed.finalRules.join('\n'), 200, {
      'Content-Type': 'text/plain; charset=utf-8',
    });
  }
  const yamlStr = yaml.dump({ rules: composed.finalRules }, { lineWidth: -1, noRefs: true });
  c.header('Content-Disposition', `attachment; filename="${profile.slug}-rules.yaml"`);
  return c.text(yamlStr, 200, { 'Content-Type': 'text/yaml; charset=utf-8' });
});
