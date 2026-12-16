import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { config } from '../config.js';
import type {
  AuditLogRecord,
  AutoSortMode,
  ChainProxyRecord,
  CustomNodeRecord,
  CustomRuleRecord,
  ProfileRecord,
  ProfileTokenRecord,
  ProxyGroupRecord,
  ProxyGroupType,
  ProxyNode,
  RenameRule,
  RulesetRecord,
  SubscriptionRecord,
  SubscriptionUserinfo,
} from '../types.js';
import {
  DEFAULT_BASE_TEMPLATE_YAML,
  DEFAULT_PROXY_GROUPS,
  DEFAULT_RULESETS,
} from './defaults.js';
import { mergeNodeFingerprints } from './fingerprint.js';

let dbInstance: DatabaseSync | null = null;
let currentDbPath = '';

export function getDatabaseFileSizeBytes(): number {
  if (!currentDbPath || currentDbPath === ':memory:') return 0;
  try {
    let total = fs.statSync(currentDbPath).size;
    for (const suffix of ['-wal', '-shm']) {
      try {
        total += fs.statSync(currentDbPath + suffix).size;
      } catch {
        // Ignore if WAL/SHM absent
      }
    }
    return total;
  } catch {
    return 0;
  }
}

export function genId(prefix = ''): string {
  const rand = crypto.randomBytes(8).toString('hex');
  return prefix ? `${prefix}_${rand}` : rand;
}

export function genToken(): string {
  return crypto.randomBytes(24).toString('base64url');
}

function safeJsonParse<T>(raw: unknown, fallback: T): T {
  if (typeof raw !== 'string' || !raw) return fallback;
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (Array.isArray(fallback) && !Array.isArray(parsed)) return fallback;
    if (!Array.isArray(fallback) && typeof fallback === 'object' && fallback !== null) {
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return fallback;
    }
    return parsed as T;
  } catch {
    return fallback;
  }
}

export function initDatabase(dbPath?: string): DatabaseSync {
  if (dbInstance && !dbPath) return dbInstance;
  if (dbInstance && dbPath) {
    try {
      dbInstance.close();
    } catch {
      // ignore close errors during test re-init
    }
    dbInstance = null;
  }
  const resolvedPath = dbPath || path.join(config.dataDir, 'subforge.db');
  currentDbPath = resolvedPath;
  if (resolvedPath !== ':memory:') {
    fs.mkdirSync(path.dirname(resolvedPath), { recursive: true, mode: 0o700 });
  }
  const db = new DatabaseSync(resolvedPath);
  if (resolvedPath !== ':memory:') {
    try {
      fs.chmodSync(resolvedPath, 0o600);
    } catch {
      // Ignore on filesystems that don't support POSIX chmod
    }
  }
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA foreign_keys = ON;
    PRAGMA busy_timeout = 5000;

    CREATE TABLE IF NOT EXISTS kv_settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS sessions (
      id TEXT PRIMARY KEY,
      created_at INTEGER NOT NULL,
      expires_at INTEGER NOT NULL,
      ip TEXT DEFAULT '',
      ua TEXT DEFAULT ''
    );

    CREATE TABLE IF NOT EXISTS subscriptions (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      url TEXT NOT NULL,
      enabled INTEGER NOT NULL DEFAULT 1,
      user_agent TEXT NOT NULL DEFAULT 'clash-verge/v2.2.3',
      fetch_proxy TEXT DEFAULT '',
      prefix TEXT DEFAULT '',
      include_regex TEXT DEFAULT '',
      exclude_regex TEXT DEFAULT '',
      rename_rules TEXT DEFAULT '[]',
      udp_override TEXT DEFAULT 'inherit',
      skip_cert_override TEXT DEFAULT 'inherit',
      cached_nodes TEXT DEFAULT '[]',
      raw_node_count INTEGER DEFAULT 0,
      userinfo TEXT DEFAULT '{}',
      last_sync_at INTEGER,
      last_status TEXT DEFAULT 'never',
      last_error TEXT DEFAULT '',
      sort_order INTEGER DEFAULT 0,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS custom_nodes (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      enabled INTEGER NOT NULL DEFAULT 1,
      proxy_json TEXT NOT NULL,
      source_uri TEXT DEFAULT '',
      dialer_proxy TEXT DEFAULT '',
      tags TEXT DEFAULT '[]',
      sort_order INTEGER DEFAULT 0,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS chain_proxies (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      enabled INTEGER NOT NULL DEFAULT 1,
      landing_key TEXT NOT NULL,
      dialer_proxy TEXT NOT NULL,
      override_json TEXT DEFAULT '{}',
      sort_order INTEGER DEFAULT 0,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS rulesets (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      url TEXT NOT NULL,
      target TEXT NOT NULL,
      format TEXT NOT NULL DEFAULT 'auto',
      enabled INTEGER NOT NULL DEFAULT 1,
      use_mirror INTEGER NOT NULL DEFAULT 1,
      fetch_proxy TEXT DEFAULT '',
      no_resolve INTEGER NOT NULL DEFAULT 1,
      cached_rules TEXT DEFAULT '[]',
      rule_count INTEGER DEFAULT 0,
      last_sync_at INTEGER,
      last_status TEXT DEFAULT 'never',
      last_error TEXT DEFAULT '',
      sort_order INTEGER DEFAULT 0,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS custom_rules (
      id TEXT PRIMARY KEY,
      rule_type TEXT NOT NULL,
      payload TEXT NOT NULL,
      target TEXT NOT NULL,
      no_resolve INTEGER NOT NULL DEFAULT 0,
      comment TEXT DEFAULT '',
      enabled INTEGER NOT NULL DEFAULT 1,
      sort_order INTEGER DEFAULT 0,
      created_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS proxy_groups (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      type TEXT NOT NULL,
      include_sources TEXT DEFAULT '[]',
      filter_regex TEXT DEFAULT '',
      exclude_regex TEXT DEFAULT '',
      static_proxies TEXT DEFAULT '[]',
      include_all_proxies INTEGER NOT NULL DEFAULT 0,
      url TEXT DEFAULT 'https://www.gstatic.com/generate_204',
      interval INTEGER DEFAULT 300,
      tolerance INTEGER DEFAULT 50,
      lazy INTEGER NOT NULL DEFAULT 1,
      strategy TEXT DEFAULT 'consistent-hashing',
      enabled INTEGER NOT NULL DEFAULT 1,
      sort_order INTEGER DEFAULT 0,
      created_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS profiles (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      slug TEXT NOT NULL UNIQUE,
      token TEXT NOT NULL UNIQUE,
      enabled INTEGER NOT NULL DEFAULT 1,
      source_ids TEXT DEFAULT '[]',
      include_custom_nodes INTEGER NOT NULL DEFAULT 1,
      include_chains INTEGER NOT NULL DEFAULT 1,
      source_order TEXT DEFAULT '["chains","custom"]',
      auto_sort_mode TEXT DEFAULT 'none',
      node_order TEXT DEFAULT '[]',
      pinned_keys TEXT DEFAULT '[]',
      excluded_keys TEXT DEFAULT '[]',
      ruleset_ids TEXT DEFAULT '[]',
      group_ids TEXT DEFAULT '[]',
      aggregate_userinfo INTEGER NOT NULL DEFAULT 1,
      update_interval INTEGER DEFAULT 24,
      custom_base_yaml TEXT DEFAULT '',
      final_target TEXT DEFAULT '🚀 节点选择',
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS profile_tokens (
      id TEXT PRIMARY KEY,
      profile_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      token TEXT NOT NULL UNIQUE,
      enabled INTEGER NOT NULL DEFAULT 1,
      expires_at INTEGER,
      note TEXT DEFAULT '',
      hit_count INTEGER NOT NULL DEFAULT 0,
      last_used_at INTEGER,
      last_ip TEXT DEFAULT '',
      last_ua TEXT DEFAULT '',
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS audit_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      profile_id TEXT DEFAULT '',
      profile_name TEXT DEFAULT '',
      format TEXT NOT NULL,
      status INTEGER NOT NULL,
      ip TEXT DEFAULT '',
      ua TEXT DEFAULT '',
      node_count INTEGER DEFAULT 0,
      rule_count INTEGER DEFAULT 0,
      duration_ms INTEGER DEFAULT 0,
      message TEXT DEFAULT '',
      created_at INTEGER NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_audit_logs_created ON audit_logs(created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_sessions_expires ON sessions(expires_at);
    CREATE INDEX IF NOT EXISTS idx_profile_tokens_profile ON profile_tokens(profile_id);

    CREATE TABLE IF NOT EXISTS profile_snapshots (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      profile_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
      content_hash TEXT NOT NULL,
      node_count INTEGER NOT NULL DEFAULT 0,
      group_count INTEGER NOT NULL DEFAULT 0,
      rule_count INTEGER NOT NULL DEFAULT 0,
      byte_length INTEGER NOT NULL DEFAULT 0,
      yaml_gzip BLOB NOT NULL,
      summary_json TEXT NOT NULL DEFAULT '{}',
      userinfo_header TEXT DEFAULT '',
      created_at INTEGER NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_profile_snapshots_prof ON profile_snapshots(profile_id, created_at DESC);

    CREATE TABLE IF NOT EXISTS alert_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      level TEXT NOT NULL DEFAULT 'warning',
      title TEXT NOT NULL,
      message TEXT NOT NULL,
      created_at INTEGER NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_alert_events_created ON alert_events(created_at DESC);
  `);

  runSchemaMigrations(db);

  dbInstance = db;
  seedInitialData(db);

  // Initialize password hash once from ADMIN_PASSWORD env if not already stored
  if (config.adminPassword) {
    const existingHash = db
      .prepare("SELECT value FROM kv_settings WHERE key = 'password_hash'")
      .get() as { value: string } | undefined;
    if (!existingHash?.value) {
      const salt = crypto.randomBytes(16).toString('hex');
      const hash = crypto.scryptSync(config.adminPassword, salt, 64).toString('hex');
      db.prepare('INSERT INTO kv_settings (key, value) VALUES (?, ?)').run(
        'password_hash',
        `scrypt$${salt}$${hash}`,
      );
    }
  }

  return db;
}

export function closeDatabase(): void {
  if (dbInstance) {
    try {
      dbInstance.exec('PRAGMA wal_checkpoint(TRUNCATE);');
    } catch {
      // ignore for :memory:
    }
    try {
      dbInstance.close();
    } catch {
      // ignore
    }
    dbInstance = null;
  }
}

export function getDb(): DatabaseSync {
  if (!dbInstance) {
    return initDatabase();
  }
  return dbInstance;
}

export function getSetting(key: string, fallback = ''): string {
  const row = getDb()
    .prepare('SELECT value FROM kv_settings WHERE key = ?')
    .get(key) as { value: string } | undefined;
  return row ? row.value : fallback;
}

export function setSetting(key: string, value: string): void {
  getDb()
    .prepare(
      'INSERT INTO kv_settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
    )
    .run(key, value);
}

function runSchemaMigrations(db: DatabaseSync): void {
  const ensureColumn = (table: string, col: string, ddl: string) => {
    const cols = db.prepare(`PRAGMA table_info("${table}")`).all() as { name: string }[];
    if (!cols.some((c) => c.name === col)) {
      db.exec(`ALTER TABLE "${table}" ADD COLUMN ${ddl}`);
    }
  };

  // Subscriptions: per-airport dedicated proxy-group tab & expiry options
  ensureColumn('subscriptions', 'auto_group', 'auto_group INTEGER NOT NULL DEFAULT 1');
  ensureColumn('subscriptions', 'auto_group_type', "auto_group_type TEXT NOT NULL DEFAULT 'select'");
  ensureColumn('subscriptions', 'auto_group_name', "auto_group_name TEXT DEFAULT ''");
  ensureColumn(
    'subscriptions',
    'auto_exclude_expired',
    'auto_exclude_expired INTEGER NOT NULL DEFAULT 1',
  );
  ensureColumn('subscriptions', 'node_fingerprints', "node_fingerprints TEXT NOT NULL DEFAULT '{}'");

  // Backfill node_fingerprints for existing subscriptions with cached_nodes so rename-fallback works immediately
  const subsToBackfill = db
    .prepare(
      "SELECT id, cached_nodes, node_fingerprints FROM subscriptions WHERE cached_nodes != '[]' AND (node_fingerprints IS NULL OR node_fingerprints = '' OR node_fingerprints = '{}')",
    )
    .all() as { id: string; cached_nodes: string; node_fingerprints: string }[];
  if (subsToBackfill.length > 0) {
    const updateFp = db.prepare('UPDATE subscriptions SET node_fingerprints = ? WHERE id = ?');
    for (const row of subsToBackfill) {
      const nodes = safeJsonParse<ProxyNode[]>(row.cached_nodes, []);
      if (nodes.length > 0) {
        updateFp.run(JSON.stringify(mergeNodeFingerprints({}, row.id, nodes)), row.id);
      }
    }
  }

  // Profiles: output tweak controls (emoji toggle, global no-resolve / udp / dedupe)
  ensureColumn('profiles', 'strip_group_emoji', 'strip_group_emoji INTEGER NOT NULL DEFAULT 0');
  ensureColumn('profiles', 'strip_node_emoji', 'strip_node_emoji INTEGER NOT NULL DEFAULT 0');
  ensureColumn('profiles', 'force_no_resolve', 'force_no_resolve INTEGER NOT NULL DEFAULT 0');
  ensureColumn('profiles', 'force_udp', "force_udp TEXT NOT NULL DEFAULT 'inherit'");
  ensureColumn('profiles', 'dedupe_nodes', 'dedupe_nodes INTEGER NOT NULL DEFAULT 0');
  ensureColumn('profiles', 'include_custom_rules', 'include_custom_rules INTEGER NOT NULL DEFAULT 1');
  ensureColumn('profiles', 'node_include_regex', "node_include_regex TEXT NOT NULL DEFAULT ''");
  ensureColumn('profiles', 'node_exclude_regex', "node_exclude_regex TEXT NOT NULL DEFAULT ''");
  ensureColumn('profiles', 'base_yaml_mode', "base_yaml_mode TEXT NOT NULL DEFAULT 'replace'");
  ensureColumn(
    'profiles',
    'excluded_custom_rule_ids',
    "excluded_custom_rule_ids TEXT NOT NULL DEFAULT '[]'",
  );
  ensureColumn('profiles', 'pinned_snapshot_id', 'pinned_snapshot_id INTEGER');

  // Custom rules: top (before rulesets) vs bottom (after rulesets, before MATCH)
  ensureColumn('custom_rules', 'position', "position TEXT NOT NULL DEFAULT 'top'");

  // Unified interleaved rule pipeline order across custom_rules and rulesets (transactional)
  const crCols = db.prepare('PRAGMA table_info("custom_rules")').all() as { name: string }[];
  if (!crCols.some((c) => c.name === 'flow_order')) {
    db.exec('BEGIN IMMEDIATE');
    try {
      db.exec('ALTER TABLE "custom_rules" ADD COLUMN flow_order INTEGER NOT NULL DEFAULT 0');
      db.exec(`
        UPDATE custom_rules
        SET flow_order = CASE WHEN position = 'bottom' THEN 200000 + sort_order ELSE 1000 + sort_order END
      `);
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
  }
  const rsCols = db.prepare('PRAGMA table_info("rulesets")').all() as { name: string }[];
  if (!rsCols.some((c) => c.name === 'flow_order')) {
    db.exec('BEGIN IMMEDIATE');
    try {
      db.exec('ALTER TABLE "rulesets" ADD COLUMN flow_order INTEGER NOT NULL DEFAULT 100000');
      db.exec('UPDATE rulesets SET flow_order = 100000 + sort_order * 10');
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
  }
}

function seedInitialData(db: DatabaseSync): void {
  const initialized = db
    .prepare("SELECT value FROM kv_settings WHERE key = 'initialized'")
    .get() as { value: string } | undefined;

  if (initialized?.value === '1') return;

  const now = Date.now();
  const upsertSetting = db.prepare(
    'INSERT OR IGNORE INTO kv_settings (key, value) VALUES (?, ?)',
  );
  upsertSetting.run('base_template_yaml', DEFAULT_BASE_TEMPLATE_YAML);
  upsertSetting.run('global_proxy', config.defaultFetchProxy);
  upsertSetting.run('github_mirror', config.defaultGithubMirror);
  upsertSetting.run('auto_sync_interval_min', '360');
  upsertSetting.run('ruleset_sync_interval_min', '1440');

  const insertRuleset = db.prepare(`
    INSERT INTO rulesets (id, name, url, target, format, enabled, use_mirror, fetch_proxy, no_resolve, cached_rules, rule_count, last_status, sort_order, flow_order, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, 1, '', ?, '[]', 0, 'never', ?, ?, ?, ?)
  `);
  DEFAULT_RULESETS.forEach((rs, idx) => {
    insertRuleset.run(
      genId('rs'),
      rs.name,
      rs.url,
      rs.target,
      rs.format,
      rs.enabled ? 1 : 0,
      rs.no_resolve ? 1 : 0,
      idx,
      100000 + idx * 10,
      now,
      now,
    );
  });

  const insertGroup = db.prepare(`
    INSERT INTO proxy_groups (id, name, type, include_sources, filter_regex, exclude_regex, static_proxies, include_all_proxies, url, interval, tolerance, lazy, strategy, enabled, sort_order, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'https://www.gstatic.com/generate_204', 300, 50, 1, 'consistent-hashing', 1, ?, ?)
  `);
  DEFAULT_PROXY_GROUPS.forEach((g, idx) => {
    insertGroup.run(
      genId('grp'),
      g.name,
      g.type,
      JSON.stringify(g.include_sources),
      g.filter_regex,
      g.exclude_regex,
      JSON.stringify(g.static_proxies),
      g.include_all_proxies ? 1 : 0,
      idx,
      now,
    );
  });

  // Create default main profile
  db.prepare(`
    INSERT INTO profiles (id, name, slug, token, enabled, source_ids, include_custom_nodes, include_chains, source_order, auto_sort_mode, node_order, pinned_keys, excluded_keys, ruleset_ids, group_ids, aggregate_userinfo, update_interval, custom_base_yaml, final_target, created_at, updated_at)
    VALUES (?, '主力配置', 'main', ?, 1, '[]', 1, 1, '["chains","custom"]', 'region_natural', '[]', '[]', '[]', '[]', '[]', 1, 24, '', '🚀 节点选择', ?, ?)
  `).run(genId('prof'), genToken(), now, now);

  upsertSetting.run('initialized', '1');
}

// --- Row mappers ---

export function listSubscriptions(): SubscriptionRecord[] {
  const rows = getDb()
    .prepare('SELECT * FROM subscriptions ORDER BY sort_order ASC, created_at ASC')
    .all() as Record<string, unknown>[];
  return rows.map(mapSubscription);
}

export function getSubscription(id: string): SubscriptionRecord | null {
  const row = getDb()
    .prepare('SELECT * FROM subscriptions WHERE id = ?')
    .get(id) as Record<string, unknown> | undefined;
  return row ? mapSubscription(row) : null;
}

function mapSubscription(row: Record<string, unknown>): SubscriptionRecord {
  return {
    id: String(row.id),
    name: String(row.name),
    url: String(row.url),
    enabled: Boolean(row.enabled),
    user_agent: String(row.user_agent || 'clash-verge/v2.2.3'),
    fetch_proxy: String(row.fetch_proxy || ''),
    prefix: String(row.prefix || ''),
    include_regex: String(row.include_regex || ''),
    exclude_regex: String(row.exclude_regex || ''),
    rename_rules: safeJsonParse<RenameRule[]>(row.rename_rules, []),
    udp_override: (row.udp_override as SubscriptionRecord['udp_override']) || 'inherit',
    skip_cert_override:
      (row.skip_cert_override as SubscriptionRecord['skip_cert_override']) || 'inherit',
    auto_group: row.auto_group === undefined ? true : Boolean(row.auto_group),
    auto_group_type: (row.auto_group_type as ProxyGroupType) || 'select',
    auto_group_name: String(row.auto_group_name || ''),
    auto_exclude_expired:
      row.auto_exclude_expired === undefined ? true : Boolean(row.auto_exclude_expired),
    cached_nodes: safeJsonParse<ProxyNode[]>(row.cached_nodes, []),
    node_fingerprints: safeJsonParse<Record<string, string>>(row.node_fingerprints, {}),
    raw_node_count: Number(row.raw_node_count || 0),
    userinfo: safeJsonParse<SubscriptionUserinfo>(row.userinfo, {}),
    last_sync_at: row.last_sync_at ? Number(row.last_sync_at) : null,
    last_status: (row.last_status as SubscriptionRecord['last_status']) || 'never',
    last_error: String(row.last_error || ''),
    sort_order: Number(row.sort_order || 0),
    created_at: Number(row.created_at),
    updated_at: Number(row.updated_at),
  };
}

export function listCustomNodes(): CustomNodeRecord[] {
  const rows = getDb()
    .prepare('SELECT * FROM custom_nodes ORDER BY sort_order ASC, created_at ASC')
    .all() as Record<string, unknown>[];
  return rows.map(mapCustomNode);
}

export function getCustomNode(id: string): CustomNodeRecord | null {
  const row = getDb()
    .prepare('SELECT * FROM custom_nodes WHERE id = ?')
    .get(id) as Record<string, unknown> | undefined;
  return row ? mapCustomNode(row) : null;
}

function mapCustomNode(row: Record<string, unknown>): CustomNodeRecord {
  return {
    id: String(row.id),
    name: String(row.name),
    enabled: Boolean(row.enabled),
    proxy: safeJsonParse<ProxyNode>(row.proxy_json, {
      name: String(row.name),
      type: 'ss',
      server: '',
      port: 443,
    }),
    source_uri: String(row.source_uri || ''),
    dialer_proxy: String(row.dialer_proxy || ''),
    tags: safeJsonParse<string[]>(row.tags, []),
    sort_order: Number(row.sort_order || 0),
    created_at: Number(row.created_at),
    updated_at: Number(row.updated_at),
  };
}

export function listChainProxies(): ChainProxyRecord[] {
  const rows = getDb()
    .prepare('SELECT * FROM chain_proxies ORDER BY sort_order ASC, created_at ASC')
    .all() as Record<string, unknown>[];
  return rows.map(mapChainProxy);
}

export function getChainProxy(id: string): ChainProxyRecord | null {
  const row = getDb()
    .prepare('SELECT * FROM chain_proxies WHERE id = ?')
    .get(id) as Record<string, unknown> | undefined;
  return row ? mapChainProxy(row) : null;
}

function mapChainProxy(row: Record<string, unknown>): ChainProxyRecord {
  return {
    id: String(row.id),
    name: String(row.name),
    enabled: Boolean(row.enabled),
    landing_key: String(row.landing_key),
    dialer_proxy: String(row.dialer_proxy),
    override_json: safeJsonParse<Record<string, unknown>>(row.override_json, {}),
    sort_order: Number(row.sort_order || 0),
    created_at: Number(row.created_at),
    updated_at: Number(row.updated_at),
  };
}

const RULESET_META_COLS = `
  id, name, url, target, format, enabled, use_mirror, fetch_proxy, no_resolve,
  rule_count, last_sync_at, last_status, last_error, sort_order, flow_order, created_at, updated_at
`;

export function listRulesetMetadata(): RulesetRecord[] {
  const rows = getDb()
    .prepare(`SELECT ${RULESET_META_COLS} FROM rulesets ORDER BY flow_order ASC, sort_order ASC, created_at ASC`)
    .all() as Record<string, unknown>[];
  return rows.map((row) => mapRuleset(row, false));
}

export function listRulesets(onlyIds?: string[]): RulesetRecord[] {
  if (Array.isArray(onlyIds) && onlyIds.length > 0) {
    const placeholders = onlyIds.map(() => '?').join(', ');
    const rows = getDb()
      .prepare(
        `SELECT * FROM rulesets WHERE id IN (${placeholders}) ORDER BY flow_order ASC, sort_order ASC, created_at ASC`,
      )
      .all(...onlyIds) as Record<string, unknown>[];
    return rows.map((row) => mapRuleset(row, true));
  }
  const rows = getDb()
    .prepare('SELECT * FROM rulesets ORDER BY flow_order ASC, sort_order ASC, created_at ASC')
    .all() as Record<string, unknown>[];
  return rows.map((row) => mapRuleset(row, true));
}

export function listEnabledRulesets(onlyIds?: string[]): RulesetRecord[] {
  if (Array.isArray(onlyIds) && onlyIds.length > 0) {
    const placeholders = onlyIds.map(() => '?').join(', ');
    const rows = getDb()
      .prepare(
        `SELECT * FROM rulesets WHERE enabled = 1 AND id IN (${placeholders}) ORDER BY flow_order ASC, sort_order ASC, created_at ASC`,
      )
      .all(...onlyIds) as Record<string, unknown>[];
    return rows.map((row) => mapRuleset(row, true));
  }
  const rows = getDb()
    .prepare('SELECT * FROM rulesets WHERE enabled = 1 ORDER BY flow_order ASC, sort_order ASC, created_at ASC')
    .all() as Record<string, unknown>[];
  return rows.map((row) => mapRuleset(row, true));
}

export function listSubscriptionIds(onlyEnabled = true): string[] {
  const sql = onlyEnabled
    ? 'SELECT id FROM subscriptions WHERE enabled = 1 ORDER BY sort_order ASC, created_at ASC'
    : 'SELECT id FROM subscriptions ORDER BY sort_order ASC, created_at ASC';
  return (getDb().prepare(sql).all() as { id: string }[]).map((r) => String(r.id));
}

export function listRulesetIds(onlyEnabled = true): string[] {
  const sql = onlyEnabled
    ? 'SELECT id FROM rulesets WHERE enabled = 1 ORDER BY flow_order ASC, sort_order ASC, created_at ASC'
    : 'SELECT id FROM rulesets ORDER BY flow_order ASC, sort_order ASC, created_at ASC';
  return (getDb().prepare(sql).all() as { id: string }[]).map((r) => String(r.id));
}

export function listDueSubscriptionIds(staleBeforeMs: number): string[] {
  const rows = getDb()
    .prepare(
      'SELECT id FROM subscriptions WHERE enabled = 1 AND (last_sync_at IS NULL OR last_sync_at <= ?) ORDER BY sort_order ASC, created_at ASC',
    )
    .all(staleBeforeMs) as { id: string }[];
  return rows.map((r) => String(r.id));
}

export function listDueRulesetIds(staleBeforeMs: number): string[] {
  const rows = getDb()
    .prepare(
      'SELECT id FROM rulesets WHERE enabled = 1 AND (last_sync_at IS NULL OR last_sync_at <= ?) ORDER BY flow_order ASC, sort_order ASC, created_at ASC',
    )
    .all(staleBeforeMs) as { id: string }[];
  return rows.map((r) => String(r.id));
}

export function getRuleset(id: string): RulesetRecord | null {
  const row = getDb()
    .prepare('SELECT * FROM rulesets WHERE id = ?')
    .get(id) as Record<string, unknown> | undefined;
  return row ? mapRuleset(row, true) : null;
}

function mapRuleset(row: Record<string, unknown>, includeCachedRules = true): RulesetRecord {
  return {
    id: String(row.id),
    name: String(row.name),
    url: String(row.url),
    target: String(row.target),
    format: (row.format as RulesetRecord['format']) || 'auto',
    enabled: Boolean(row.enabled),
    use_mirror: Boolean(row.use_mirror),
    fetch_proxy: String(row.fetch_proxy || ''),
    no_resolve: Boolean(row.no_resolve),
    cached_rules: includeCachedRules ? safeJsonParse<string[]>(row.cached_rules, []) : [],
    rule_count: Number(row.rule_count || 0),
    last_sync_at: row.last_sync_at ? Number(row.last_sync_at) : null,
    last_status: (row.last_status as RulesetRecord['last_status']) || 'never',
    last_error: String(row.last_error || ''),
    sort_order: Number(row.sort_order || 0),
    flow_order: Number(row.flow_order ?? 100000 + Number(row.sort_order || 0) * 10),
    created_at: Number(row.created_at),
    updated_at: Number(row.updated_at),
  };
}

export function listCustomRules(): CustomRuleRecord[] {
  const rows = getDb()
    .prepare('SELECT * FROM custom_rules ORDER BY flow_order ASC, sort_order ASC, created_at ASC')
    .all() as Record<string, unknown>[];
  return rows.map((row) => ({
    id: String(row.id),
    rule_type: String(row.rule_type),
    payload: String(row.payload),
    target: String(row.target),
    no_resolve: Boolean(row.no_resolve),
    position: row.position === 'bottom' ? 'bottom' : 'top',
    comment: String(row.comment || ''),
    enabled: Boolean(row.enabled),
    sort_order: Number(row.sort_order || 0),
    flow_order: Number(row.flow_order ?? Number(row.sort_order || 0)),
    created_at: Number(row.created_at),
  }));
}

export function listProxyGroups(): ProxyGroupRecord[] {
  const rows = getDb()
    .prepare('SELECT * FROM proxy_groups ORDER BY sort_order ASC, created_at ASC')
    .all() as Record<string, unknown>[];
  return rows.map(mapProxyGroup);
}

export function getProxyGroup(id: string): ProxyGroupRecord | null {
  const row = getDb()
    .prepare('SELECT * FROM proxy_groups WHERE id = ?')
    .get(id) as Record<string, unknown> | undefined;
  return row ? mapProxyGroup(row) : null;
}

function mapProxyGroup(row: Record<string, unknown>): ProxyGroupRecord {
  return {
    id: String(row.id),
    name: String(row.name),
    type: (row.type as ProxyGroupType) || 'select',
    include_sources: safeJsonParse<string[]>(row.include_sources, []),
    filter_regex: String(row.filter_regex || ''),
    exclude_regex: String(row.exclude_regex || ''),
    static_proxies: safeJsonParse<string[]>(row.static_proxies, []),
    include_all_proxies: Boolean(row.include_all_proxies),
    url: String(row.url || 'https://www.gstatic.com/generate_204'),
    interval: Number(row.interval || 300),
    tolerance: Number(row.tolerance || 50),
    lazy: Boolean(row.lazy),
    strategy: String(row.strategy || 'consistent-hashing'),
    enabled: Boolean(row.enabled),
    sort_order: Number(row.sort_order || 0),
    created_at: Number(row.created_at),
  };
}

export function listProfiles(): ProfileRecord[] {
  const rows = getDb()
    .prepare('SELECT * FROM profiles ORDER BY created_at ASC')
    .all() as Record<string, unknown>[];
  return rows.map(mapProfile);
}

export function getProfile(id: string): ProfileRecord | null {
  const row = getDb()
    .prepare('SELECT * FROM profiles WHERE id = ?')
    .get(id) as Record<string, unknown> | undefined;
  return row ? mapProfile(row) : null;
}

export function getProfileByToken(token: string): ProfileRecord | null {
  const row = getDb()
    .prepare('SELECT * FROM profiles WHERE token = ?')
    .get(token) as Record<string, unknown> | undefined;
  return row ? mapProfile(row) : null;
}

export function getProfileBySlug(slug: string): ProfileRecord | null {
  const row = getDb()
    .prepare('SELECT * FROM profiles WHERE slug = ?')
    .get(slug) as Record<string, unknown> | undefined;
  return row ? mapProfile(row) : null;
}

function mapProfile(row: Record<string, unknown>): ProfileRecord {
  return {
    id: String(row.id),
    name: String(row.name),
    slug: String(row.slug),
    token: String(row.token),
    enabled: Boolean(row.enabled),
    source_ids: safeJsonParse<string[]>(row.source_ids, []),
    include_custom_nodes: Boolean(row.include_custom_nodes),
    include_chains: Boolean(row.include_chains),
    include_custom_rules: row.include_custom_rules === undefined ? true : Boolean(row.include_custom_rules),
    excluded_custom_rule_ids: safeJsonParse<string[]>(row.excluded_custom_rule_ids, []),
    node_include_regex: String(row.node_include_regex || ''),
    node_exclude_regex: String(row.node_exclude_regex || ''),
    source_order: safeJsonParse<string[]>(row.source_order, ['chains', 'custom']),
    auto_sort_mode: (row.auto_sort_mode as AutoSortMode) || 'none',
    node_order: safeJsonParse<string[]>(row.node_order, []),
    pinned_keys: safeJsonParse<string[]>(row.pinned_keys, []),
    excluded_keys: safeJsonParse<string[]>(row.excluded_keys, []),
    ruleset_ids: safeJsonParse<string[]>(row.ruleset_ids, []),
    group_ids: safeJsonParse<string[]>(row.group_ids, []),
    aggregate_userinfo: Boolean(row.aggregate_userinfo),
    update_interval: Number(row.update_interval || 24),
    custom_base_yaml: String(row.custom_base_yaml || ''),
    base_yaml_mode: row.base_yaml_mode === 'merge' ? 'merge' : 'replace',
    final_target: String(row.final_target || '🚀 节点选择'),
    strip_group_emoji: Boolean(row.strip_group_emoji),
    strip_node_emoji: Boolean(row.strip_node_emoji),
    force_no_resolve: Boolean(row.force_no_resolve),
    force_udp: (row.force_udp as ProfileRecord['force_udp']) || 'inherit',
    dedupe_nodes: Boolean(row.dedupe_nodes),
    pinned_snapshot_id: row.pinned_snapshot_id ? Number(row.pinned_snapshot_id) : null,
    created_at: Number(row.created_at),
    updated_at: Number(row.updated_at),
  };
}

function mapProfileToken(row: Record<string, unknown>): ProfileTokenRecord {
  return {
    id: String(row.id),
    profile_id: String(row.profile_id),
    name: String(row.name),
    token: String(row.token),
    enabled: Boolean(row.enabled),
    expires_at: row.expires_at ? Number(row.expires_at) : null,
    note: String(row.note || ''),
    hit_count: Number(row.hit_count || 0),
    last_used_at: row.last_used_at ? Number(row.last_used_at) : null,
    last_ip: String(row.last_ip || ''),
    last_ua: String(row.last_ua || ''),
    created_at: Number(row.created_at),
    updated_at: Number(row.updated_at),
  };
}

export function listProfileTokens(): ProfileTokenRecord[] {
  const rows = getDb()
    .prepare('SELECT * FROM profile_tokens ORDER BY created_at DESC')
    .all() as Record<string, unknown>[];
  return rows.map(mapProfileToken);
}

export function getProfileToken(id: string): ProfileTokenRecord | null {
  const row = getDb()
    .prepare('SELECT * FROM profile_tokens WHERE id = ?')
    .get(id) as Record<string, unknown> | undefined;
  return row ? mapProfileToken(row) : null;
}

export function isTokenInUse(
  token: string,
  excludeProfileId?: string,
  excludeTokenId?: string,
): boolean {
  const pRow = excludeProfileId
    ? getDb()
        .prepare('SELECT 1 FROM profiles WHERE token = ? AND id != ? LIMIT 1')
        .get(token, excludeProfileId)
    : getDb().prepare('SELECT 1 FROM profiles WHERE token = ? LIMIT 1').get(token);
  if (pRow) return true;

  const tRow = excludeTokenId
    ? getDb()
        .prepare('SELECT 1 FROM profile_tokens WHERE token = ? AND id != ? LIMIT 1')
        .get(token, excludeTokenId)
    : getDb().prepare('SELECT 1 FROM profile_tokens WHERE token = ? LIMIT 1').get(token);
  return Boolean(tRow);
}

export function recordProfileTokenHit(id: string, ip: string, ua: string): void {
  getDb()
    .prepare(`
      UPDATE profile_tokens
      SET hit_count = hit_count + 1, last_used_at = ?, last_ip = ?, last_ua = ?
      WHERE id = ?
    `)
    .run(Date.now(), ip, ua, id);
}

export function deleteProfileTokensByProfile(profileId: string): void {
  getDb().prepare('DELETE FROM profile_tokens WHERE profile_id = ?').run(profileId);
}

export function insertAuditLog(entry: Omit<AuditLogRecord, 'id' | 'created_at'>): void {
  getDb()
    .prepare(`
      INSERT INTO audit_logs (profile_id, profile_name, format, status, ip, ua, node_count, rule_count, duration_ms, message, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `)
    .run(
      entry.profile_id,
      entry.profile_name,
      entry.format,
      entry.status,
      entry.ip,
      entry.ua,
      entry.node_count,
      entry.rule_count,
      entry.duration_ms,
      entry.message,
      Date.now(),
    );

  // Keep latest 500 audit logs using indexed threshold deletion
  getDb().exec(`
    DELETE FROM audit_logs WHERE id <= (
      SELECT id FROM audit_logs ORDER BY id DESC LIMIT 1 OFFSET 500
    )
  `);
}

export function listAuditLogs(limit = 50): AuditLogRecord[] {
  const rows = getDb()
    .prepare('SELECT * FROM audit_logs ORDER BY id DESC LIMIT ?')
    .all(limit) as Record<string, unknown>[];
  return rows.map((r) => ({
    id: Number(r.id),
    profile_id: String(r.profile_id || ''),
    profile_name: String(r.profile_name || ''),
    format: String(r.format || 'mihomo'),
    status: Number(r.status),
    ip: String(r.ip || ''),
    ua: String(r.ua || ''),
    node_count: Number(r.node_count || 0),
    rule_count: Number(r.rule_count || 0),
    duration_ms: Number(r.duration_ms || 0),
    message: String(r.message || ''),
    created_at: Number(r.created_at),
  }));
}

export interface ProfileSnapshotSummary {
  nodeNames: string[];
  groupNames: string[];
  ruleCount: number;
  fakeIpRange?: string;
  allowLan?: boolean | null;
  ipv6?: boolean | null;
}

export interface ProfileSnapshotRecord {
  id: number;
  profile_id: string;
  content_hash: string;
  node_count: number;
  group_count: number;
  rule_count: number;
  byte_length: number;
  yaml_gzip?: Uint8Array;
  summary: ProfileSnapshotSummary;
  userinfo_header: string;
  created_at: number;
}

function mapSnapshot(row: Record<string, unknown>, includeBlob: boolean): ProfileSnapshotRecord {
  const summary = safeJsonParse<ProfileSnapshotSummary>(row.summary_json, {
    nodeNames: [],
    groupNames: [],
    ruleCount: 0,
  });
  return {
    id: Number(row.id),
    profile_id: String(row.profile_id),
    content_hash: String(row.content_hash),
    node_count: Number(row.node_count || 0),
    group_count: Number(row.group_count || 0),
    rule_count: Number(row.rule_count || 0),
    byte_length: Number(row.byte_length || 0),
    ...(includeBlob && row.yaml_gzip
      ? { yaml_gzip: new Uint8Array(row.yaml_gzip as Uint8Array) }
      : {}),
    summary,
    userinfo_header: String(row.userinfo_header || ''),
    created_at: Number(row.created_at),
  };
}

export function saveProfileSnapshot(input: {
  profile_id: string;
  content_hash: string;
  node_count: number;
  group_count: number;
  rule_count: number;
  byte_length: number;
  yaml_gzip: Uint8Array;
  summary: ProfileSnapshotSummary;
  userinfo_header: string;
}): void {
  const db = getDb();
  const latest = db
    .prepare(
      'SELECT id, content_hash FROM profile_snapshots WHERE profile_id = ? ORDER BY id DESC LIMIT 1',
    )
    .get(input.profile_id) as { id: number; content_hash: string } | undefined;

  if (latest && latest.content_hash === input.content_hash) {
    return;
  }

  db.prepare(`
    INSERT INTO profile_snapshots (
      profile_id, content_hash, node_count, group_count, rule_count, byte_length,
      yaml_gzip, summary_json, userinfo_header, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    input.profile_id,
    input.content_hash,
    input.node_count,
    input.group_count,
    input.rule_count,
    input.byte_length,
    input.yaml_gzip,
    JSON.stringify(input.summary),
    input.userinfo_header,
    Date.now(),
  );

  // Retain at most 3 latest snapshots per profile (+ any currently pinned rollback snapshot)
  db.prepare(`
    DELETE FROM profile_snapshots
    WHERE profile_id = ?
      AND id NOT IN (
        SELECT id FROM profile_snapshots WHERE profile_id = ? ORDER BY id DESC LIMIT 3
      )
      AND id NOT IN (
        SELECT pinned_snapshot_id FROM profiles WHERE id = ? AND pinned_snapshot_id IS NOT NULL
      )
  `).run(input.profile_id, input.profile_id, input.profile_id);
}

export function listProfileSnapshots(profileId: string): ProfileSnapshotRecord[] {
  const rows = getDb()
    .prepare(`
      SELECT id, profile_id, content_hash, node_count, group_count, rule_count,
             byte_length, summary_json, userinfo_header, created_at
      FROM profile_snapshots
      WHERE profile_id = ?
      ORDER BY id DESC
      LIMIT 4
    `)
    .all(profileId) as Record<string, unknown>[];
  return rows.map((r) => mapSnapshot(r, false));
}

export function getLatestProfileSnapshot(profileId: string): ProfileSnapshotRecord | null {
  const row = getDb()
    .prepare('SELECT * FROM profile_snapshots WHERE profile_id = ? ORDER BY id DESC LIMIT 1')
    .get(profileId) as Record<string, unknown> | undefined;
  return row ? mapSnapshot(row, true) : null;
}

export function getProfileSnapshotById(
  profileId: string,
  snapId: number,
): ProfileSnapshotRecord | null {
  const row = getDb()
    .prepare('SELECT * FROM profile_snapshots WHERE profile_id = ? AND id = ? LIMIT 1')
    .get(profileId, snapId) as Record<string, unknown> | undefined;
  return row ? mapSnapshot(row, true) : null;
}

export function deleteProfileSnapshots(profileId: string): void {
  getDb().prepare('DELETE FROM profile_snapshots WHERE profile_id = ?').run(profileId);
}

export interface AlertEventRecord {
  id: number;
  level: 'info' | 'warning' | 'error';
  title: string;
  message: string;
  created_at: number;
}

export function insertAlertEvent(
  level: 'info' | 'warning' | 'error',
  title: string,
  message: string,
): void {
  const db = getDb();
  db.prepare(
    'INSERT INTO alert_events (level, title, message, created_at) VALUES (?, ?, ?, ?)',
  ).run(level, title.slice(0, 120), message.slice(0, 600), Date.now());

  db.exec(`
    DELETE FROM alert_events WHERE id <= (
      SELECT id FROM alert_events ORDER BY id DESC LIMIT 1 OFFSET 100
    )
  `);
}

export function listAlertEvents(limit = 20): AlertEventRecord[] {
  const rows = getDb()
    .prepare('SELECT * FROM alert_events ORDER BY id DESC LIMIT ?')
    .all(limit) as Record<string, unknown>[];
  return rows.map((r) => ({
    id: Number(r.id),
    level: (r.level as AlertEventRecord['level']) || 'warning',
    title: String(r.title || ''),
    message: String(r.message || ''),
    created_at: Number(r.created_at),
  }));
}

export function clearAlertEvents(): void {
  getDb().exec('DELETE FROM alert_events');
}
