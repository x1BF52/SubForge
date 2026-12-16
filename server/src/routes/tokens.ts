import { Hono } from 'hono';
import {
  genId,
  genToken,
  getDb,
  getProfile,
  getProfileToken,
  isTokenInUse,
  listProfiles,
  listProfileTokens,
} from '../db/index.js';
import type { ProfileRecord, ProfileTokenRecord } from '../types.js';

export const tokenRoutes = new Hono();

const TOKEN_PATTERN = /^[A-Za-z0-9._-]{3,128}$/;

function enrichToken(tok: ProfileTokenRecord, profileMap: Map<string, ProfileRecord>) {
  const prof = profileMap.get(tok.profile_id);
  return {
    ...tok,
    profile_name: prof?.name || '(方案已删除)',
    profile_slug: prof?.slug || 'sub',
    profile_enabled: Boolean(prof?.enabled),
  };
}

function parseExpiresAt(raw: unknown): { value: number | null; error?: string } {
  if (raw === null || raw === undefined || raw === '') return { value: null };
  if (typeof raw !== 'number' && (typeof raw !== 'string' || !/^\d+$/.test(raw.trim()))) {
    return { value: null, error: '无效的过期时间戳' };
  }
  const num = Number(raw);
  if (!Number.isFinite(num) || num <= 0) {
    return { value: null, error: '无效的过期时间戳' };
  }
  return { value: Math.floor(num) };
}

function parseOptionalBool(raw: unknown, fallback: boolean): { value: boolean; error?: string } {
  if (raw === undefined) return { value: fallback };
  if (typeof raw !== 'boolean') return { value: fallback, error: 'enabled 必须为布尔值' };
  return { value: raw };
}

tokenRoutes.get('/', (c) => {
  const profileMap = new Map(listProfiles().map((p) => [p.id, p]));
  const items = listProfileTokens().map((t) => enrichToken(t, profileMap));
  return c.json({ items });
});

tokenRoutes.post('/', async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
  const name = String(body.name || '').trim();
  const profileId = String(body.profile_id || '').trim();
  if (!name) return c.json({ error: 'Token 备注名称不能为空' }, 400);
  if (name.length > 64) return c.json({ error: 'Token 备注名称过长（上限 64 字符）' }, 400);

  const profile = getProfile(profileId);
  if (!profile) return c.json({ error: '所选绑定方案不存在' }, 400);

  const parsedExp = parseExpiresAt(body.expires_at);
  if (parsedExp.error) return c.json({ error: parsedExp.error }, 400);
  const parsedEnabled = parseOptionalBool(body.enabled, true);
  if (parsedEnabled.error) return c.json({ error: parsedEnabled.error }, 400);

  const now = Date.now();
  const id = genId('tok');
  const note = String(body.note || '').trim().slice(0, 200);
  const db = getDb();

  db.exec('BEGIN IMMEDIATE');
  try {
    let token = String(body.token || '').trim();
    if (token) {
      if (!TOKEN_PATTERN.test(token)) {
        db.exec('ROLLBACK');
        return c.json(
          { error: '自定义 Token 仅支持 3~128 位字母、数字、点(.)、下划线(_)或短横线(-)' },
          400,
        );
      }
      if (isTokenInUse(token)) {
        db.exec('ROLLBACK');
        return c.json({ error: '该 Token 已被其他方案或分发凭证占用，请更换' }, 409);
      }
    } else {
      token = genToken();
      while (isTokenInUse(token)) token = genToken();
    }

    db.prepare(`
      INSERT INTO profile_tokens (
        id, profile_id, name, token, enabled, expires_at, note,
        hit_count, last_used_at, last_ip, last_ua, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, 0, NULL, '', '', ?, ?)
    `).run(id, profileId, name, token, parsedEnabled.value ? 1 : 0, parsedExp.value, note, now, now);
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }

  const created = getProfileToken(id)!;
  const profileMap = new Map([[profile.id, profile]]);
  return c.json({ item: enrichToken(created, profileMap) }, 201);
});

tokenRoutes.put('/:id', async (c) => {
  const id = c.req.param('id');
  const existing = getProfileToken(id);
  if (!existing) return c.json({ error: 'Token 不存在' }, 404);

  const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
  const name = body.name !== undefined ? String(body.name).trim() : existing.name;
  if (!name) return c.json({ error: 'Token 备注名称不能为空' }, 400);
  if (name.length > 64) return c.json({ error: 'Token 备注名称过长（上限 64 字符）' }, 400);

  const profileId =
    body.profile_id !== undefined ? String(body.profile_id).trim() : existing.profile_id;
  const profile = getProfile(profileId);
  if (!profile) return c.json({ error: '所选绑定方案不存在' }, 400);

  let expiresAt = existing.expires_at;
  if (body.expires_at !== undefined) {
    const parsedExp = parseExpiresAt(body.expires_at);
    if (parsedExp.error) return c.json({ error: parsedExp.error }, 400);
    expiresAt = parsedExp.value;
  }
  const parsedEnabled = parseOptionalBool(body.enabled, existing.enabled);
  if (parsedEnabled.error) return c.json({ error: parsedEnabled.error }, 400);

  const note =
    body.note !== undefined ? String(body.note).trim().slice(0, 200) : existing.note;

  const db = getDb();
  db.exec('BEGIN IMMEDIATE');
  try {
    let token = existing.token;
    if (body.token !== undefined) {
      const candidate = String(body.token).trim();
      if (!TOKEN_PATTERN.test(candidate)) {
        db.exec('ROLLBACK');
        return c.json(
          { error: '自定义 Token 仅支持 3~128 位字母、数字、点(.)、下划线(_)或短横线(-)' },
          400,
        );
      }
      if (candidate !== existing.token && isTokenInUse(candidate, undefined, id)) {
        db.exec('ROLLBACK');
        return c.json({ error: '该 Token 已被其他方案或分发凭证占用，请更换' }, 409);
      }
      token = candidate;
    }

    db.prepare(`
      UPDATE profile_tokens
      SET profile_id = ?, name = ?, token = ?, enabled = ?, expires_at = ?, note = ?, updated_at = ?
      WHERE id = ?
    `).run(profileId, name, token, parsedEnabled.value ? 1 : 0, expiresAt, note, Date.now(), id);
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }

  const updated = getProfileToken(id)!;
  const profileMap = new Map([[profile.id, profile]]);
  return c.json({ item: enrichToken(updated, profileMap) });
});

tokenRoutes.post('/:id/rotate', (c) => {
  const id = c.req.param('id');
  const existing = getProfileToken(id);
  if (!existing) return c.json({ error: 'Token 不存在' }, 404);

  const db = getDb();
  db.exec('BEGIN IMMEDIATE');
  try {
    let newToken = genToken();
    while (isTokenInUse(newToken)) newToken = genToken();
    db.prepare('UPDATE profile_tokens SET token = ?, updated_at = ? WHERE id = ?').run(
      newToken,
      Date.now(),
      id,
    );
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }

  const updated = getProfileToken(id)!;
  const prof = getProfile(updated.profile_id);
  const profileMap = new Map(prof ? [[prof.id, prof]] : []);
  return c.json({ item: enrichToken(updated, profileMap) });
});

tokenRoutes.delete('/:id', (c) => {
  const id = c.req.param('id');
  const res = getDb().prepare('DELETE FROM profile_tokens WHERE id = ?').run(id);
  if (res.changes === 0) return c.json({ error: 'Token 不存在' }, 404);
  return c.json({ ok: true });
});
