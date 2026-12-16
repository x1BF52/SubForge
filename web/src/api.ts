type UnauthorizedHandler = () => void;
let onUnauthorized: UnauthorizedHandler | null = null;

export function setUnauthorizedHandler(fn: UnauthorizedHandler) {
  onUnauthorized = fn;
}

export class ApiError extends Error {
  status: number;
  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

export async function api<T = unknown>(
  path: string,
  options: { method?: string; body?: unknown } = {},
): Promise<T> {
  const res = await fetch(path, {
    method: options.method || 'GET',
    credentials: 'same-origin',
    headers: options.body !== undefined ? { 'Content-Type': 'application/json' } : undefined,
    body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
  });

  if (res.status === 401) {
    if (onUnauthorized) onUnauthorized();
    const errBody = await res.json().catch(() => ({ error: '未登录或会话已过期' }));
    throw new ApiError(errBody.error || '未登录', 401);
  }

  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new ApiError((data as { error?: string }).error || `请求失败 (${res.status})`, res.status);
  }
  return data as T;
}

export function formatBytes(bytes?: number): string {
  if (bytes === undefined || bytes === null || Number.isNaN(bytes)) return '-';
  if (bytes < 1024) return `${bytes} B`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let val = bytes / 1024;
  let i = 0;
  while (val >= 1024 && i < units.length - 1) {
    val /= 1024;
    i++;
  }
  return `${val.toFixed(val >= 100 ? 0 : 1)} ${units[i]}`;
}

export function formatTime(ts?: number | null): string {
  if (!ts) return '从未';
  const d = new Date(ts);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function formatExpire(expireSec?: number): string {
  if (!expireSec || expireSec <= 0) return '长期 / 未知';
  const ms = expireSec > 1e12 ? expireSec : expireSec * 1000;
  const days = Math.ceil((ms - Date.now()) / 86_400_000);
  const d = new Date(ms);
  const pad = (n: number) => String(n).padStart(2, '0');
  const dateStr = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  if (days < 0) return `${dateStr} (已过期)`;
  return `${dateStr} (剩 ${days} 天)`;
}

export function getSubExpiryBadge(
  userinfo?: { upload?: number; download?: number; total?: number; expire?: number },
  autoExclude = true,
): { label: string; tone: 'red' | 'amber' } | null {
  if (!userinfo) return null;
  if (userinfo.expire && userinfo.expire > 0) {
    const expMs = userinfo.expire > 1e12 ? userinfo.expire : userinfo.expire * 1000;
    if (expMs <= Date.now()) {
      return autoExclude
        ? { label: '已到期 · 已自动剔除', tone: 'red' }
        : { label: '已到期', tone: 'amber' };
    }
  }
  if (
    userinfo.total &&
    userinfo.total > 0 &&
    (userinfo.upload || 0) + (userinfo.download || 0) >= userinfo.total
  ) {
    return autoExclude
      ? { label: '流量耗尽 · 已自动剔除', tone: 'red' }
      : { label: '流量耗尽', tone: 'amber' };
  }
  return null;
}

export async function copyToClipboard(text: string): Promise<boolean> {
  if (navigator.clipboard && window.isSecureContext) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // Fall through to legacy textarea copy
    }
  }
  try {
    const el = document.createElement('textarea');
    el.value = text;
    el.setAttribute('readonly', '');
    el.style.position = 'fixed';
    el.style.top = '-9999px';
    el.style.left = '-9999px';
    el.style.opacity = '0';
    document.body.appendChild(el);
    el.focus();
    el.select();
    el.setSelectionRange(0, text.length);
    const ok = document.execCommand('copy');
    document.body.removeChild(el);
    return ok;
  } catch {
    return false;
  }
}
