import { fetch as undiciFetch } from 'undici';
import { getSetting, insertAlertEvent } from '../db/index.js';
import { assertSafeFetchTarget, createSsrfSafeAgent } from './fetcher.js';

const DEDUPE_WINDOW_MS = 6 * 60 * 60 * 1000; // 6 hours
const lastAlertSent = new Map<string, number>();
const lastWebhookSent = new Map<string, number>();

export interface AlertInput {
  key: string;
  level: 'info' | 'warning' | 'error';
  title: string;
  message: string;
  force?: boolean;
}

function pruneExpiredMap(map: Map<string, number>, now: number): void {
  if (map.size <= 500) return;
  for (const [k, ts] of map.entries()) {
    if (now - ts >= DEDUPE_WINDOW_MS) map.delete(k);
  }
  if (map.size > 500) {
    const excess = map.size - 400;
    let dropped = 0;
    for (const k of map.keys()) {
      map.delete(k);
      if (++dropped >= excess) break;
    }
  }
}

function isBarkUrl(rawUrl: string): boolean {
  try {
    const u = new URL(rawUrl);
    const host = u.hostname.toLowerCase();
    return host === 'api.day.app' || host.endsWith('.day.app') || u.pathname.replace(/\/+$/, '').endsWith('/push');
  } catch {
    return false;
  }
}

function buildWebhookPayload(url: string, level: string, title: string, message: string): string {
  if (isBarkUrl(url)) {
    return JSON.stringify({
      title: `[SubForge] ${title}`,
      body: message,
      group: 'SubForge',
    });
  }
  // Support Discord / Slack / Generic JSON webhook (includes text/content + structured fields)
  return JSON.stringify({
    source: 'SubForge',
    level,
    title,
    message,
    text: `[SubForge · ${level.toUpperCase()}] ${title}\n${message}`,
    content: `[SubForge · ${level.toUpperCase()}] ${title}\n${message}`,
    timestamp: new Date().toISOString(),
  });
}

async function postWebhook(webhookUrl: string, level: string, title: string, message: string): Promise<void> {
  const trimmed = webhookUrl.trim();
  if (!trimmed) return;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8000);
  const dispatcher = createSsrfSafeAgent(0);
  try {
    await assertSafeFetchTarget(trimmed, false);
    const res = await undiciFetch(trimmed, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'User-Agent': 'SubForge/1.0',
      },
      body: buildWebhookPayload(trimmed, level, title, message),
      redirect: 'manual',
      dispatcher,
      signal: controller.signal,
    });
    // Always consume/cancel body to prevent undici socket pool leaks
    await res.body?.cancel().catch(() => {});
    if (!res.ok) {
      throw new Error(`Webhook 返回 HTTP ${res.status}`);
    }
  } finally {
    clearTimeout(timer);
    dispatcher.close().catch(() => {});
  }
}

export function emitAlert(input: AlertInput): void {
  const now = Date.now();
  if (!input.force) {
    const prev = lastAlertSent.get(input.key);
    if (prev && now - prev < DEDUPE_WINDOW_MS) {
      return;
    }
  }
  pruneExpiredMap(lastAlertSent, now);
  lastAlertSent.set(input.key, now);

  try {
    insertAlertEvent(input.level, input.title, input.message);
  } catch (err) {
    console.error('[alerts] failed to record alert:', err);
  }

  const webhookUrl = getSetting('alert_webhook_url', '').trim();
  if (webhookUrl) {
    const prevHook = lastWebhookSent.get(input.key);
    if (!input.force && prevHook && now - prevHook < DEDUPE_WINDOW_MS) {
      return;
    }
    void postWebhook(webhookUrl, input.level, input.title, input.message)
      .then(() => {
        const doneAt = Date.now();
        pruneExpiredMap(lastWebhookSent, doneAt);
        lastWebhookSent.set(input.key, doneAt);
      })
      .catch((err) => {
        console.error('[alerts] webhook delivery failed:', err instanceof Error ? err.message : String(err));
      });
  }
}

export async function sendTestAlert(overrideUrl?: string): Promise<void> {
  const webhookUrl = ((overrideUrl && overrideUrl.trim()) || getSetting('alert_webhook_url', '')).trim();
  if (!webhookUrl) {
    throw new Error('请先填写告警 Webhook / Bark 地址');
  }
  await postWebhook(
    webhookUrl,
    'info',
    '测试通知',
    'SubForge 告警推送通道连通正常！后续发生同步连续失败、机场到期或配置回退兜底时将通过此通道提醒。',
  );
}
