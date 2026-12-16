import { getSetting, insertAlertEvent } from '../db/index.js';
import { assertSafeFetchTarget } from './fetcher.js';

const DEDUPE_WINDOW_MS = 6 * 60 * 60 * 1000; // 6 hours
const lastAlertSent = new Map<string, number>();

export interface AlertInput {
  key: string;
  level: 'info' | 'warning' | 'error';
  title: string;
  message: string;
  force?: boolean;
}

function buildWebhookPayload(url: string, level: string, title: string, message: string): string {
  const lower = url.toLowerCase();
  // Support Bark (api.day.app or /push)
  if (lower.includes('day.app') || lower.endsWith('/push')) {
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
  await assertSafeFetchTarget(trimmed, false);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8000);
  try {
    const res = await fetch(trimmed, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'User-Agent': 'SubForge/1.0',
      },
      body: buildWebhookPayload(trimmed, level, title, message),
      redirect: 'manual',
      signal: controller.signal,
    });
    if (res.status >= 400) {
      throw new Error(`Webhook 返回 HTTP ${res.status}`);
    }
  } finally {
    clearTimeout(timer);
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
  if (lastAlertSent.size > 500) {
    lastAlertSent.clear();
  }
  lastAlertSent.set(input.key, now);

  try {
    insertAlertEvent(input.level, input.title, input.message);
  } catch (err) {
    console.error('[alerts] failed to record alert:', err);
  }

  const webhookUrl = getSetting('alert_webhook_url', '').trim();
  if (webhookUrl) {
    void postWebhook(webhookUrl, input.level, input.title, input.message).catch((err) => {
      console.error('[alerts] webhook delivery failed:', err instanceof Error ? err.message : String(err));
    });
  }
}

export async function sendTestAlert(overrideUrl?: string): Promise<void> {
  const webhookUrl = (overrideUrl ?? getSetting('alert_webhook_url', '')).trim();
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
