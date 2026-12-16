import { Hono } from 'hono';
import { getCookie } from 'hono/cookie';
import {
  attachSessionCookie,
  checkLoginRateLimit,
  clearLoginFailures,
  clearSessionCookie,
  createSession,
  destroySession,
  getClientIp,
  isPasswordConfigured,
  recordLoginFailure,
  releaseScryptSlot,
  releaseSetupLock,
  requireAuth,
  SESSION_COOKIE_NAME,
  setAdminPassword,
  tryAcquireScryptSlot,
  tryAcquireSetupLock,
  validateSession,
  verifyPasswordAsync,
} from '../auth/auth.js';
import { config } from '../config.js';
import { getSetting } from '../db/index.js';

export const authRoutes = new Hono();

authRoutes.get('/status', (c) => {
  const configured = isPasswordConfigured();
  const sessionId = getCookie(c, SESSION_COOKIE_NAME);
  const authenticated = config.disableAuth ? true : validateSession(sessionId);
  return c.json({
    disableAuth: config.disableAuth,
    configured,
    authenticated,
  });
});

authRoutes.post('/setup', async (c) => {
  if (config.disableAuth) {
    return c.json({ error: '内置鉴权已关闭' }, 400);
  }
  const ip = getClientIp(c);
  const rate = checkLoginRateLimit(ip);
  if (!rate.allowed) {
    return c.json({ error: `操作过于频繁，请在 ${rate.retryAfterSec} 秒后重试` }, 429);
  }
  if (isPasswordConfigured()) {
    return c.json({ error: '管理员密码已初始化，请直接登录' }, 400);
  }
  const body = (await c.req.json().catch(() => ({}))) as {
    password?: string;
    setupToken?: string;
  };
  const password = String(body.password || '');
  if (password.length < 6 || password.trim().length < 6) {
    return c.json({ error: '密码长度至少 6 位（不含首尾空白）' }, 400);
  }

  const lock = tryAcquireSetupLock(String(body.setupToken || ''));
  if (lock === 'busy') {
    return c.json({ error: '正在初始化中，请稍候' }, 409);
  }
  if (lock === 'invalid') {
    recordLoginFailure(ip);
    return c.json({ error: '初始化口令 (Setup Token) 不正确，请查看容器启动日志' }, 403);
  }

  let succeeded = false;
  try {
    if (isPasswordConfigured()) {
      return c.json({ error: '管理员密码已初始化，请直接登录' }, 400);
    }
    await setAdminPassword(password);
    succeeded = true;
    clearLoginFailures(ip);
    const ua = c.req.header('user-agent') || '';
    const session = createSession(ip, ua, true);
    attachSessionCookie(c, session.id, session.maxAgeSec);
    return c.json({ ok: true });
  } finally {
    releaseSetupLock(succeeded);
  }
});

authRoutes.post('/login', async (c) => {
  if (config.disableAuth) {
    return c.json({ ok: true });
  }
  if (!isPasswordConfigured()) {
    return c.json({ error: '尚未设置管理员密码' }, 400);
  }

  const ip = getClientIp(c);
  const rate = checkLoginRateLimit(ip);
  if (!rate.allowed) {
    return c.json(
      { error: `登录失败次数过多，请在 ${rate.retryAfterSec} 秒后重试` },
      429,
    );
  }

  if (!tryAcquireScryptSlot()) {
    return c.json({ error: '认证服务繁忙，请稍后重试' }, 429);
  }

  try {
    const body = (await c.req.json().catch(() => ({}))) as {
      password?: string;
      remember?: boolean;
    };
    const password = String(body.password || '');
    const storedHash = getSetting('password_hash', '');

    if (!(await verifyPasswordAsync(password, storedHash))) {
      recordLoginFailure(ip);
      return c.json({ error: '密码错误' }, 401);
    }

    clearLoginFailures(ip);
    const ua = c.req.header('user-agent') || '';
    const session = createSession(ip, ua, Boolean(body.remember));
    attachSessionCookie(c, session.id, session.maxAgeSec);
    return c.json({ ok: true });
  } finally {
    releaseScryptSlot();
  }
});

authRoutes.post('/logout', (c) => {
  const sessionId = getCookie(c, SESSION_COOKIE_NAME);
  destroySession(sessionId);
  clearSessionCookie(c);
  return c.json({ ok: true });
});

authRoutes.post('/change-password', requireAuth, async (c) => {
  if (config.disableAuth) {
    return c.json({ error: '内置鉴权已关闭' }, 400);
  }
  const ip = getClientIp(c);
  const rate = checkLoginRateLimit(ip);
  if (!rate.allowed) {
    return c.json({ error: `尝试次数过多，请在 ${rate.retryAfterSec} 秒后重试` }, 429);
  }

  if (!tryAcquireScryptSlot()) {
    return c.json({ error: '认证服务繁忙，请稍后重试' }, 429);
  }

  try {
    const body = (await c.req.json().catch(() => ({}))) as {
      currentPassword?: string;
      newPassword?: string;
    };
    const currentPassword = String(body.currentPassword || '');
    const newPassword = String(body.newPassword || '');
    if (newPassword.length < 6 || newPassword.trim().length < 6) {
      return c.json({ error: '新密码长度至少 6 位（不含首尾空白）' }, 400);
    }
    const storedHash = getSetting('password_hash', '');
    if (!(await verifyPasswordAsync(currentPassword, storedHash))) {
      recordLoginFailure(ip);
      return c.json({ error: '当前密码不正确' }, 400);
    }

    clearLoginFailures(ip);
    await setAdminPassword(newPassword);
    const ua = c.req.header('user-agent') || '';
    const session = createSession(ip, ua, true);
    attachSessionCookie(c, session.id, session.maxAgeSec);
    return c.json({ ok: true });
  } finally {
    releaseScryptSlot();
  }
});
