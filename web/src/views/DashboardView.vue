<script setup lang="ts">
import { inject, onMounted, ref } from 'vue';
import { Activity, AlertTriangle, BellRing, RefreshCw, Trash2 } from 'lucide-vue-next';
import { api, formatBytes, formatExpire, formatTime, getSubExpiryBadge } from '../api';
import Badge from '../components/Badge.vue';
import type { AuditLogItem, SubscriptionUserinfo } from '../types';

const emit = defineEmits<{
  navigate: [key: 'subscriptions' | 'nodes' | 'rules' | 'groups' | 'profiles' | 'settings'];
}>();

const notify = inject<(text: string, type?: 'success' | 'error' | 'info') => void>('notify')!;

interface DashboardData {
  stats: {
    subscriptions: number;
    enabledSubscriptions: number;
    subNodes: number;
    customNodes: number;
    chains: number;
    rulesets: number;
    unsyncedRulesets: number;
    cachedRules: number;
    customRules: number;
    groups: number;
    profiles: number;
  };
  runtime?: {
    rssMB: number;
    heapUsedMB: number;
    uptimeSec: number;
    dbSizeKB: number;
    cacheEntries: number;
    cacheBytesKB: number;
    lastComposeMs: number;
    eventLoopLagP95Ms: number;
  };
  alerts?: {
    id: number;
    level: 'info' | 'warning' | 'error';
    title: string;
    message: string;
    created_at: number;
  }[];
  subscriptions: {
    id: string;
    name: string;
    enabled: boolean;
    raw_node_count: number;
    filtered_node_count: number;
    auto_exclude_expired?: boolean;
    unavailable_reason?: string | null;
    userinfo: SubscriptionUserinfo;
    last_sync_at: number | null;
    last_status: 'never' | 'ok' | 'error';
    last_error: string;
  }[];
  recentLogs: AuditLogItem[];
}

const data = ref<DashboardData | null>(null);
const syncingSubs = ref(false);
const syncingRules = ref(false);

async function load() {
  try {
    data.value = await api<DashboardData>('/api/system/dashboard');
  } catch (err) {
    notify(err instanceof Error ? err.message : '加载概览失败', 'error');
  }
}

async function syncAllSubs() {
  syncingSubs.value = true;
  try {
    const res = await api<{ results: { name: string; ok: boolean; nodeCount: number; error?: string }[] }>(
      '/api/subscriptions/sync-all',
      { method: 'POST' },
    );
    const okCount = res.results.filter((r) => r.ok).length;
    notify(`机场同步完成：${okCount}/${res.results.length} 成功`);
    await load();
  } catch (err) {
    notify(err instanceof Error ? err.message : '同步失败', 'error');
  } finally {
    syncingSubs.value = false;
  }
}

async function syncAllRules() {
  syncingRules.value = true;
  try {
    const res = await api<{ results: { name: string; ok: boolean; ruleCount: number }[] }>(
      '/api/rulesets/sync-all',
      { method: 'POST' },
    );
    const okCount = res.results.filter((r) => r.ok).length;
    notify(`规则集同步完成：${okCount}/${res.results.length} 成功`);
    await load();
  } catch (err) {
    notify(err instanceof Error ? err.message : '规则同步失败', 'error');
  } finally {
    syncingRules.value = false;
  }
}

function usedPercent(ui: SubscriptionUserinfo): number {
  if (!ui.total || ui.total <= 0) return 0;
  const used = (ui.upload || 0) + (ui.download || 0);
  return Math.min(100, Math.round((used / ui.total) * 100));
}

function statusTone(status: number): 'green' | 'blue' | 'red' {
  if (status === 200) return 'green';
  if (status === 304) return 'blue';
  return 'red';
}

function formatUptime(sec: number): string {
  if (sec < 60) return `${sec} 秒`;
  const mins = Math.floor(sec / 60);
  if (mins < 60) return `${mins} 分钟`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs} 小时 ${mins % 60} 分`;
  const days = Math.floor(hrs / 24);
  return `${days} 天 ${hrs % 24} 小时`;
}

async function clearAlerts() {
  if (!confirm('确定清空全部运维告警记录？')) return;
  try {
    await api('/api/system/alerts', { method: 'DELETE' });
    notify('已清空告警记录');
    await load();
  } catch (err) {
    notify(err instanceof Error ? err.message : '清空告警失败', 'error');
  }
}

onMounted(load);
</script>

<template>
  <div class="space-y-6">
    <div class="flex flex-wrap items-center justify-between gap-3">
      <div>
        <h2 class="text-lg font-semibold text-slate-900">概览</h2>
        <p class="text-xs text-slate-500">所有节点与规则均在服务端全量缓存，客户端拉取秒开离线可用。</p>
      </div>
      <div class="flex flex-wrap gap-2">
        <button type="button" class="btn btn-secondary btn-sm" :disabled="syncingSubs" @click="syncAllSubs">
          <RefreshCw class="h-3.5 w-3.5" :class="{ 'animate-spin': syncingSubs }" />
          {{ syncingSubs ? '同步机场中...' : '刷新全部机场' }}
        </button>
        <button type="button" class="btn btn-primary btn-sm" :disabled="syncingRules" @click="syncAllRules">
          <RefreshCw class="h-3.5 w-3.5" :class="{ 'animate-spin': syncingRules }" />
          {{ syncingRules ? '拉取规则中...' : '拉取全部规则集' }}
        </button>
      </div>
    </div>

    <div
      v-if="data && data.stats.unsyncedRulesets > 0"
      class="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-xs text-amber-800"
    >
      <div class="flex items-start sm:items-center gap-2">
        <AlertTriangle class="h-4 w-4 shrink-0 mt-0.5 sm:mt-0" />
        <span>
          当前有 <strong>{{ data.stats.unsyncedRulesets }}</strong> 个已启用的规则集尚未拉取缓存。首次使用建议先在「系统设置」配好 GitHub 镜像/代理，再点击右上角「拉取全部规则集」。
        </span>
      </div>
      <button type="button" class="btn btn-secondary btn-sm shrink-0 self-start sm:self-auto" @click="emit('navigate', 'rules')">
        查看规则集
      </button>
    </div>

    <!-- Runtime Health & Alerts -->
    <div
      v-if="data && data.alerts && data.alerts.length > 0"
      class="card border-rose-200 bg-rose-50/40 overflow-hidden"
    >
      <div class="flex items-center justify-between border-b border-rose-200/70 px-4 sm:px-5 py-2.5">
        <div class="flex items-center gap-2 text-xs font-semibold text-rose-800">
          <BellRing class="h-3.5 w-3.5" />
          运维告警记录（最近 {{ data.alerts.length }} 条）
        </div>
        <button type="button" class="inline-flex items-center gap-1 text-xs text-rose-600 hover:underline cursor-pointer" @click="clearAlerts">
          <Trash2 class="h-3 w-3" />
          清空
        </button>
      </div>
      <div class="divide-y divide-rose-100 max-h-56 overflow-y-auto">
        <div v-for="al in data.alerts" :key="al.id" class="px-4 sm:px-5 py-2.5 text-xs space-y-0.5">
          <div class="flex flex-wrap items-center justify-between gap-2">
            <div class="flex items-center gap-2">
              <Badge :tone="al.level === 'error' ? 'red' : al.level === 'warning' ? 'amber' : 'blue'">
                {{ al.level === 'error' ? '严重' : al.level === 'warning' ? '告警' : '提示' }}
              </Badge>
              <span class="font-medium text-slate-800">{{ al.title }}</span>
            </div>
            <span class="text-[11px] text-slate-400">{{ formatTime(al.created_at) }}</span>
          </div>
          <div class="text-slate-600 break-words">{{ al.message }}</div>
        </div>
      </div>
    </div>

    <div
      v-if="data?.runtime"
      class="flex flex-wrap items-center gap-x-4 gap-y-1.5 rounded-xl border border-slate-200 bg-white px-4 py-2.5 text-xs text-slate-600"
    >
      <span class="inline-flex items-center gap-1.5 font-medium text-slate-800">
        <Activity class="h-3.5 w-3.5 text-emerald-600" />
        运行状态
      </span>
      <span>常驻内存 <strong>{{ data.runtime.rssMB }} MB</strong>（Heap {{ data.runtime.heapUsedMB }} MB）</span>
      <span>订阅缓存 <strong>{{ data.runtime.cacheEntries }} 项 / {{ data.runtime.cacheBytesKB }} KB</strong></span>
      <span>SQLite <strong>{{ (data.runtime.dbSizeKB / 1024).toFixed(2) }} MB</strong></span>
      <span v-if="data.runtime.lastComposeMs > 0">上次合成 <strong>{{ data.runtime.lastComposeMs }} ms</strong></span>
      <span>事件循环 P95 <strong>{{ data.runtime.eventLoopLagP95Ms }} ms</strong></span>
      <span>已运行 <strong>{{ formatUptime(data.runtime.uptimeSec) }}</strong></span>
    </div>

    <!-- Stat cards -->
    <div v-if="data" class="grid grid-cols-2 gap-3 sm:grid-cols-4">
      <div class="card p-4 cursor-pointer hover:border-slate-300 transition" @click="emit('navigate', 'subscriptions')">
        <div class="text-xs text-slate-500">有效节点</div>
        <div class="mt-1 text-2xl font-semibold text-slate-900">
          {{ data.stats.subNodes + data.stats.customNodes + data.stats.chains }}
        </div>
        <div class="mt-1 text-[11px] text-slate-400">
          机场 {{ data.stats.subNodes }} · 自建 {{ data.stats.customNodes }} · 链式 {{ data.stats.chains }}
        </div>
      </div>

      <div class="card p-4 cursor-pointer hover:border-slate-300 transition" @click="emit('navigate', 'rules')">
        <div class="text-xs text-slate-500">已缓存内联规则</div>
        <div class="mt-1 text-2xl font-semibold text-slate-900">
          {{ data.stats.cachedRules.toLocaleString() }}
        </div>
        <div class="mt-1 text-[11px] text-slate-400">
          {{ data.stats.rulesets }} 个规则集 · {{ data.stats.customRules }} 条自定义规则
        </div>
      </div>

      <div class="card p-4 cursor-pointer hover:border-slate-300 transition" @click="emit('navigate', 'groups')">
        <div class="text-xs text-slate-500">策略组</div>
        <div class="mt-1 text-2xl font-semibold text-slate-900">{{ data.stats.groups }}</div>
        <div class="mt-1 text-[11px] text-slate-400">自动剔除无节点的空地区组</div>
      </div>

      <div class="card p-4 cursor-pointer hover:border-slate-300 transition" @click="emit('navigate', 'profiles')">
        <div class="text-xs text-slate-500">输出方案</div>
        <div class="mt-1 text-2xl font-semibold text-slate-900">{{ data.stats.profiles }}</div>
        <div class="mt-1 text-[11px] text-slate-400">独立 Token · 支持 Mihomo/Base64</div>
      </div>
    </div>

    <!-- Airport Traffic & Status -->
    <div v-if="data" class="card">
      <div class="flex items-center justify-between border-b border-slate-200 px-4 sm:px-5 py-3.5">
        <h3 class="text-sm font-semibold text-slate-800">机场状态与流量</h3>
        <button type="button" class="text-xs text-blue-600 hover:underline cursor-pointer" @click="emit('navigate', 'subscriptions')">
          管理机场
        </button>
      </div>
      <div v-if="data.subscriptions.length === 0" class="px-5 py-8 text-center text-sm text-slate-400">
        尚未添加机场订阅，前往「机场订阅」添加你的第一个上游订阅链接。
      </div>
      <div v-else class="divide-y divide-slate-100">
        <div v-for="sub in data.subscriptions" :key="sub.id" class="px-4 sm:px-5 py-3.5">
          <div class="flex flex-wrap items-center justify-between gap-2">
            <div class="flex flex-wrap items-center gap-2 min-w-0">
              <span class="font-medium text-sm text-slate-800 break-words">{{ sub.name }}</span>
              <Badge v-if="!sub.enabled" tone="neutral">已停用</Badge>
              <Badge v-else-if="sub.last_status === 'ok'" tone="green">正常</Badge>
              <Badge v-else-if="sub.last_status === 'error'" tone="red">拉取异常（使用缓存）</Badge>
              <Badge v-else tone="amber">未同步</Badge>
              <Badge
                v-if="sub.enabled && sub.unavailable_reason"
                tone="red"
              >
                {{ sub.unavailable_reason }} · 已自动剔除
              </Badge>
              <Badge
                v-else-if="sub.enabled && getSubExpiryBadge(sub.userinfo, sub.auto_exclude_expired)"
                :tone="getSubExpiryBadge(sub.userinfo, sub.auto_exclude_expired)!.tone"
              >
                {{ getSubExpiryBadge(sub.userinfo, sub.auto_exclude_expired)!.label }}
              </Badge>
            </div>
            <div class="text-xs text-slate-500">
              节点 {{ sub.filtered_node_count }} / {{ sub.raw_node_count }} · 更新于 {{ formatTime(sub.last_sync_at) }}
            </div>
          </div>

          <div v-if="sub.last_error" class="mt-1.5 text-xs text-rose-600 break-all">
            错误详情：{{ sub.last_error }}
          </div>

          <div v-if="sub.userinfo.total" class="mt-2.5 space-y-1">
            <div class="flex flex-wrap justify-between gap-x-3 gap-y-0.5 text-xs text-slate-500">
              <span>
                已用 {{ formatBytes((sub.userinfo.upload || 0) + (sub.userinfo.download || 0)) }} /
                {{ formatBytes(sub.userinfo.total) }}
              </span>
              <span>到期：{{ formatExpire(sub.userinfo.expire) }}</span>
            </div>
            <div class="h-1.5 w-full overflow-hidden rounded-full bg-slate-100">
              <div
                class="h-full rounded-full transition-all"
                :class="usedPercent(sub.userinfo) > 85 ? 'bg-rose-500' : 'bg-blue-500'"
                :style="{ width: usedPercent(sub.userinfo) + '%' }"
              />
            </div>
          </div>
        </div>
      </div>
    </div>

    <!-- Recent Pull Audit Logs -->
    <div v-if="data" class="card overflow-hidden">
      <div class="border-b border-slate-200 px-4 sm:px-5 py-3.5">
        <h3 class="text-sm font-semibold text-slate-800">最近订阅拉取记录</h3>
      </div>
      <div v-if="data.recentLogs.length === 0" class="px-5 py-8 text-center text-sm text-slate-400">
        暂无拉取记录
      </div>
      <template v-else>
        <!-- Mobile card list -->
        <div class="divide-y divide-slate-100 md:hidden">
          <div v-for="log in data.recentLogs" :key="log.id" class="px-4 py-3 space-y-1.5 text-xs">
            <div class="flex items-center justify-between gap-2">
              <div class="flex items-center gap-1.5 min-w-0">
                <Badge :tone="statusTone(log.status)">{{ log.status }}</Badge>
                <span class="font-medium text-slate-800 truncate">{{ log.profile_name }}</span>
                <span class="text-[10px] text-slate-400 uppercase shrink-0">{{ log.format }}</span>
              </div>
              <span class="text-[11px] text-slate-400 shrink-0">{{ formatTime(log.created_at) }}</span>
            </div>
            <div class="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[11px] text-slate-500">
              <span class="font-mono">{{ log.ip }}</span>
              <span>{{ log.node_count }} 节点 / {{ log.rule_count }} 规则</span>
              <span>{{ log.duration_ms }}ms</span>
            </div>
            <div v-if="log.message && log.message !== 'OK'" class="text-[11px] text-slate-600 break-all">
              {{ log.message }}
            </div>
            <div v-if="log.ua" class="truncate text-[11px] text-slate-400">{{ log.ua }}</div>
          </div>
        </div>

        <!-- Desktop table -->
        <div class="hidden md:block overflow-x-auto">
          <table class="w-full text-left text-xs">
            <thead class="bg-slate-50 text-slate-500 border-b border-slate-200">
              <tr>
                <th class="px-4 py-2.5 font-medium">时间</th>
                <th class="px-4 py-2.5 font-medium">方案 / 备注</th>
                <th class="px-4 py-2.5 font-medium">状态</th>
                <th class="px-4 py-2.5 font-medium">来源 IP</th>
                <th class="px-4 py-2.5 font-medium">客户端 UA</th>
                <th class="px-4 py-2.5 font-medium">节点 / 规则</th>
                <th class="px-4 py-2.5 font-medium">耗时</th>
              </tr>
            </thead>
            <tbody class="divide-y divide-slate-100 text-slate-700">
              <tr v-for="log in data.recentLogs" :key="log.id" class="hover:bg-slate-50/70">
                <td class="px-4 py-2.5 whitespace-nowrap text-slate-500">{{ formatTime(log.created_at) }}</td>
                <td class="px-4 py-2.5">
                  <div class="whitespace-nowrap font-medium">
                    {{ log.profile_name }}
                    <span class="ml-1 text-[10px] text-slate-400 uppercase">{{ log.format }}</span>
                  </div>
                  <div v-if="log.message && log.message !== 'OK'" class="text-[11px] text-slate-400 max-w-[220px] truncate" :title="log.message">
                    {{ log.message }}
                  </div>
                </td>
                <td class="px-4 py-2.5">
                  <Badge :tone="statusTone(log.status)">{{ log.status }}</Badge>
                </td>
                <td class="px-4 py-2.5 font-mono text-slate-600">{{ log.ip }}</td>
                <td class="px-4 py-2.5 max-w-[200px] truncate text-slate-500" :title="log.ua">{{ log.ua || '-' }}</td>
                <td class="px-4 py-2.5 whitespace-nowrap">{{ log.node_count }} / {{ log.rule_count }}</td>
                <td class="px-4 py-2.5 whitespace-nowrap text-slate-500">{{ log.duration_ms }}ms</td>
              </tr>
            </tbody>
          </table>
        </div>
      </template>
    </div>
  </div>
</template>
