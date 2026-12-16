<script setup lang="ts">
import { computed, inject, onMounted, ref } from 'vue';
import { Eye, Pencil, Plus, RefreshCw, Trash2 } from 'lucide-vue-next';
import { api, formatBytes, formatExpire, formatTime, getSubExpiryBadge } from '../api';
import Badge from '../components/Badge.vue';
import Modal from '../components/Modal.vue';
import type { SubscriptionItem } from '../types';

const notify = inject<(text: string, type?: 'success' | 'error' | 'info') => void>('notify')!;

const items = ref<SubscriptionItem[]>([]);
const defaultExcludeRegex = ref('');
const loading = ref(false);
const syncingIds = ref<Set<string>>(new Set());
const syncingAll = ref(false);

const editModalOpen = ref(false);
const editingId = ref<string | null>(null);
const saving = ref(false);

const form = ref({
  name: '',
  url: '',
  enabled: true,
  user_agent: 'clash-verge/v2.2.3',
  fetch_proxy: '',
  prefix: '',
  include_regex: '',
  exclude_regex: '',
  rename_rules: [] as { pattern: string; replacement: string }[],
  udp_override: 'inherit' as 'inherit' | 'true' | 'false',
  skip_cert_override: 'inherit' as 'inherit' | 'true' | 'false',
  auto_group: true,
  auto_group_type: 'select' as 'select' | 'url-test' | 'fallback' | 'load-balance',
  auto_group_name: '',
  auto_exclude_expired: true,
  syncNow: true,
});

const previewOpen = ref(false);
const previewTitle = ref('');
const previewSearch = ref('');
const previewData = ref<{
  rawCount: number;
  filteredCount: number;
  protocolCounts: Record<string, number>;
  nodes: { originalName: string; name: string; type: string; server: string; port: number }[];
} | null>(null);

const filteredPreviewNodes = computed(() => {
  if (!previewData.value) return [];
  const q = previewSearch.value.trim().toLowerCase();
  if (!q) return previewData.value.nodes;
  return previewData.value.nodes.filter(
    (n) =>
      n.name.toLowerCase().includes(q) ||
      n.type.toLowerCase().includes(q) ||
      n.server.toLowerCase().includes(q),
  );
});

async function load() {
  loading.value = true;
  try {
    const res = await api<{ items: SubscriptionItem[]; defaultExcludeRegex: string }>(
      '/api/subscriptions',
    );
    items.value = res.items;
    defaultExcludeRegex.value = res.defaultExcludeRegex;
  } catch (err) {
    notify(err instanceof Error ? err.message : '加载失败', 'error');
  } finally {
    loading.value = false;
  }
}

function onNameBlur() {
  if (!editingId.value && !form.value.prefix && form.value.name.trim()) {
    form.value.prefix = `[${form.value.name.trim()}] `;
  }
}

function openCreate() {
  editingId.value = null;
  form.value = {
    name: '',
    url: '',
    enabled: true,
    user_agent: 'clash-verge/v2.2.3',
    fetch_proxy: '',
    prefix: '',
    include_regex: '',
    exclude_regex: defaultExcludeRegex.value,
    rename_rules: [],
    udp_override: 'inherit',
    skip_cert_override: 'inherit',
    auto_group: true,
    auto_group_type: 'select',
    auto_group_name: '',
    auto_exclude_expired: true,
    syncNow: true,
  };
  editModalOpen.value = true;
}

function openEdit(item: SubscriptionItem) {
  editingId.value = item.id;
  form.value = {
    name: item.name,
    url: item.url,
    enabled: item.enabled,
    user_agent: item.user_agent,
    fetch_proxy: item.fetch_proxy,
    prefix: item.prefix,
    include_regex: item.include_regex,
    exclude_regex: item.exclude_regex,
    rename_rules: item.rename_rules.map((r) => ({ pattern: r.pattern, replacement: r.replacement })),
    udp_override: item.udp_override,
    skip_cert_override: item.skip_cert_override,
    auto_group: item.auto_group ?? true,
    auto_group_type: item.auto_group_type || 'select',
    auto_group_name: item.auto_group_name || '',
    auto_exclude_expired: item.auto_exclude_expired !== false,
    syncNow: false,
  };
  editModalOpen.value = true;
}

function addRenameRule() {
  form.value.rename_rules.push({ pattern: '', replacement: '' });
}

function removeRenameRule(idx: number) {
  form.value.rename_rules.splice(idx, 1);
}

async function save() {
  if (!form.value.name.trim() || !form.value.url.trim()) {
    notify('请填写机场名称和订阅链接', 'error');
    return;
  }
  saving.value = true;
  try {
    const payload = {
      name: form.value.name,
      url: form.value.url,
      enabled: form.value.enabled,
      user_agent: form.value.user_agent,
      fetch_proxy: form.value.fetch_proxy,
      prefix: form.value.prefix,
      include_regex: form.value.include_regex,
      exclude_regex: form.value.exclude_regex,
      rename_rules: form.value.rename_rules.filter((r) => r.pattern.trim().length > 0),
      udp_override: form.value.udp_override,
      skip_cert_override: form.value.skip_cert_override,
      auto_group: form.value.auto_group,
      auto_group_type: form.value.auto_group_type,
      auto_group_name: form.value.auto_group_name,
      auto_exclude_expired: form.value.auto_exclude_expired,
      syncNow: form.value.syncNow,
    };

    if (editingId.value) {
      await api(`/api/subscriptions/${editingId.value}`, { method: 'PUT', body: payload });
      notify('机场配置已更新');
    } else {
      const res = await api<{ sync?: { ok: boolean; nodeCount: number; error?: string } }>(
        '/api/subscriptions',
        { method: 'POST', body: payload },
      );
      if (res.sync) {
        if (res.sync.ok) notify(`已添加并抓取到 ${res.sync.nodeCount} 个节点`);
        else notify(`已添加，但首次抓取失败：${res.sync.error}`, 'error');
      } else {
        notify('已添加机场订阅');
      }
    }
    editModalOpen.value = false;
    await load();
  } catch (err) {
    notify(err instanceof Error ? err.message : '保存失败', 'error');
  } finally {
    saving.value = false;
  }
}

async function syncOne(item: SubscriptionItem) {
  if (syncingIds.value.has(item.id)) return;
  const next = new Set(syncingIds.value);
  next.add(item.id);
  syncingIds.value = next;
  try {
    const res = await api<{
      ok: boolean;
      nodeCount: number;
      addedCount?: number;
      removedCount?: number;
      detectedFormat?: string;
      error?: string;
    }>(`/api/subscriptions/${item.id}/sync`, { method: 'POST' });
    if (res.ok) {
      const diffParts: string[] = [];
      if (res.addedCount) diffParts.push(`+${res.addedCount} 新增`);
      if (res.removedCount) diffParts.push(`-${res.removedCount} 下线`);
      const diffText = diffParts.length > 0 ? `（${diffParts.join('，')}）` : '';
      notify(`${item.name} 同步成功：${res.nodeCount} 个节点${diffText}`);
    } else {
      notify(`${item.name} 同步失败（已保留缓存）：${res.error}`, 'error');
    }
    await load();
  } catch (err) {
    notify(err instanceof Error ? err.message : '同步失败', 'error');
  } finally {
    const done = new Set(syncingIds.value);
    done.delete(item.id);
    syncingIds.value = done;
  }
}

async function syncAll() {
  syncingAll.value = true;
  try {
    const res = await api<{ results: { ok: boolean }[] }>('/api/subscriptions/sync-all', {
      method: 'POST',
    });
    const ok = res.results.filter((r) => r.ok).length;
    notify(`批量同步完成：${ok}/${res.results.length} 成功`);
    await load();
  } catch (err) {
    notify(err instanceof Error ? err.message : '批量同步失败', 'error');
  } finally {
    syncingAll.value = false;
  }
}

async function remove(item: SubscriptionItem) {
  if (!confirm(`确定删除机场订阅「${item.name}」？`)) return;
  try {
    await api(`/api/subscriptions/${item.id}`, { method: 'DELETE' });
    notify('已删除');
    await load();
  } catch (err) {
    notify(err instanceof Error ? err.message : '删除失败', 'error');
  }
}

async function toggleEnabled(item: SubscriptionItem) {
  try {
    await api(`/api/subscriptions/${item.id}`, {
      method: 'PUT',
      body: { enabled: !item.enabled },
    });
    notify(item.enabled ? `已停用「${item.name}」` : `已启用「${item.name}」`);
    await load();
  } catch (err) {
    notify(err instanceof Error ? err.message : '操作失败', 'error');
  }
}

let previewSubSeq = 0;

async function openPreview(item: SubscriptionItem) {
  const seq = ++previewSubSeq;
  previewTitle.value = `${item.name} · 清洗后节点预览`;
  previewSearch.value = '';
  previewOpen.value = true;
  previewData.value = null;
  try {
    const res = await api<typeof previewData.value>(`/api/subscriptions/${item.id}/nodes`);
    if (seq !== previewSubSeq) return;
    previewData.value = res;
  } catch (err) {
    if (seq !== previewSubSeq) return;
    previewOpen.value = false;
    notify(err instanceof Error ? err.message : '预览失败', 'error');
  }
}

onMounted(load);
</script>

<template>
  <div class="space-y-5">
    <div class="flex flex-wrap items-center justify-between gap-3">
      <div>
        <h2 class="text-lg font-semibold text-slate-900">机场订阅</h2>
        <p class="text-xs text-slate-500">支持自动识别 Clash YAML / Base64 / 明文节点链接，自动剔除原规则并做缓存兜底。</p>
      </div>
      <div class="flex gap-2">
        <button type="button" class="btn btn-secondary btn-sm" :disabled="syncingAll" @click="syncAll">
          <RefreshCw class="h-3.5 w-3.5" :class="{ 'animate-spin': syncingAll }" />
          全部同步
        </button>
        <button type="button" class="btn btn-primary btn-sm" @click="openCreate">
          <Plus class="h-4 w-4" />
          添加机场
        </button>
      </div>
    </div>

    <div v-if="loading && items.length === 0" class="card p-8 text-center text-sm text-slate-400">
      加载中...
    </div>

    <div v-else-if="items.length === 0" class="card p-10 text-center">
      <p class="text-sm text-slate-500">还没有添加任何机场订阅</p>
      <button type="button" class="btn btn-primary btn-sm mt-3" @click="openCreate">
        <Plus class="h-4 w-4" />
        添加第一个机场
      </button>
    </div>

    <div v-else class="space-y-3">
      <div v-for="item in items" :key="item.id" class="card p-4 overflow-hidden">
        <div class="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-3">
          <div class="min-w-0 w-full sm:flex-1 space-y-1.5">
            <div class="flex flex-wrap items-center gap-1.5 sm:gap-2">
              <span class="font-semibold text-sm text-slate-900 break-words">{{ item.name }}</span>
              <button
                type="button"
                class="cursor-pointer"
                :title="item.enabled ? '点击停用此机场' : '点击启用此机场'"
                @click="toggleEnabled(item)"
              >
                <Badge v-if="!item.enabled" tone="neutral">已停用</Badge>
                <Badge v-else-if="item.last_status === 'ok'" tone="green">同步正常</Badge>
                <Badge v-else-if="item.last_status === 'error'" tone="red">拉取失败</Badge>
                <Badge v-else tone="amber">待同步</Badge>
              </button>
              <Badge v-if="getSubExpiryBadge(item.userinfo, item.auto_exclude_expired)" :tone="getSubExpiryBadge(item.userinfo, item.auto_exclude_expired)!.tone">
                {{ getSubExpiryBadge(item.userinfo, item.auto_exclude_expired)!.label }}
              </Badge>
              <Badge v-if="item.prefix" tone="blue">前缀: {{ item.prefix }}</Badge>
              <Badge v-if="item.auto_group" tone="neutral">
                独立选项卡: {{ item.auto_group_name || `✈️ ${item.name}` }} ({{ item.auto_group_type }})
              </Badge>
            </div>
            <div class="w-full truncate font-mono text-xs text-slate-400" :title="item.url">{{ item.url }}</div>
            <div class="flex flex-wrap gap-x-3 gap-y-1 text-xs text-slate-500 pt-0.5">
              <span>节点：<strong>{{ item.filtered_node_count ?? item.raw_node_count }}</strong> / 原始 {{ item.raw_node_count }}</span>
              <span v-if="item.userinfo.total">
                流量：{{ formatBytes((item.userinfo.upload || 0) + (item.userinfo.download || 0)) }} / {{ formatBytes(item.userinfo.total) }}
              </span>
              <span v-if="item.userinfo.expire">到期：{{ formatExpire(item.userinfo.expire) }}</span>
              <span>上次同步：{{ formatTime(item.last_sync_at) }}</span>
            </div>
            <div v-if="item.last_error" class="text-xs text-rose-600 pt-0.5 break-all">
              错误：{{ item.last_error }}
            </div>
          </div>

          <div class="flex items-center gap-1.5 w-full sm:w-auto sm:shrink-0 pt-2.5 sm:pt-0 border-t sm:border-t-0 border-slate-100">
            <button
              type="button"
              class="btn btn-secondary btn-sm flex-1 sm:flex-none"
              :disabled="syncingIds.has(item.id)"
              @click="syncOne(item)"
            >
              <RefreshCw class="h-3.5 w-3.5" :class="{ 'animate-spin': syncingIds.has(item.id) }" />
              同步
            </button>
            <button type="button" class="btn btn-secondary btn-sm flex-1 sm:flex-none" @click="openPreview(item)">
              <Eye class="h-3.5 w-3.5" />
              节点
            </button>
            <button type="button" class="btn btn-secondary btn-sm shrink-0" title="编辑机场" @click="openEdit(item)">
              <Pencil class="h-3.5 w-3.5" />
            </button>
            <button type="button" class="btn btn-danger btn-sm shrink-0" title="删除机场" @click="remove(item)">
              <Trash2 class="h-3.5 w-3.5" />
            </button>
          </div>
        </div>
      </div>
    </div>

    <!-- Edit Modal -->
    <Modal
      :open="editModalOpen"
      :title="editingId ? '编辑机场订阅' : '添加机场订阅'"
      max-width="max-w-2xl"
      @close="editModalOpen = false"
    >
      <div class="space-y-4">
        <div class="grid gap-3 sm:grid-cols-2">
          <div>
            <label class="mb-1 block text-xs font-medium text-slate-700">机场名称 *</label>
            <input
              v-model="form.name"
              type="text"
              class="input"
              placeholder="例如：机场A"
              @blur="onNameBlur"
            />
          </div>
          <div>
            <label class="mb-1 block text-xs font-medium text-slate-700">节点名称前缀</label>
            <input v-model="form.prefix" type="text" class="input" placeholder="例如：[机场A] （留空不加前缀）" />
          </div>
        </div>

        <div>
          <label class="mb-1 block text-xs font-medium text-slate-700">订阅链接 (URL) *</label>
          <input v-model="form.url" type="url" class="input font-mono text-xs" placeholder="https://..." />
        </div>

        <div class="grid gap-3 sm:grid-cols-2">
          <div>
            <label class="mb-1 block text-xs font-medium text-slate-700">抓取 User-Agent</label>
            <input v-model="form.user_agent" type="text" class="input font-mono text-xs" />
            <p class="mt-1 text-[11px] text-slate-400">建议 clash-verge/v2.2.3 或 clash.meta，确保下发 VLESS/Hy2</p>
          </div>
          <div>
            <label class="mb-1 block text-xs font-medium text-slate-700">独立抓取代理（可选）</label>
            <input
              v-model="form.fetch_proxy"
              type="text"
              class="input font-mono text-xs"
              placeholder="留空则使用全局代理，如 http://127.0.0.1:7890"
            />
          </div>
        </div>

        <div class="grid gap-3 sm:grid-cols-2">
          <div>
            <label class="mb-1 block text-xs font-medium text-slate-700">包含节点正则（留空不限）</label>
            <input v-model="form.include_regex" type="text" class="input font-mono text-xs" placeholder="例如：港|日|新|美" />
          </div>
          <div>
            <label class="mb-1 block text-xs font-medium text-slate-700">排除垃圾节点正则</label>
            <input v-model="form.exclude_regex" type="text" class="input font-mono text-xs" />
          </div>
        </div>

        <div class="space-y-2">
          <div class="flex items-center justify-between">
            <label class="text-xs font-medium text-slate-700">批量正则重命名规则</label>
            <button type="button" class="btn btn-secondary btn-sm" @click="addRenameRule">
              <Plus class="h-3 w-3" />
              添加规则
            </button>
          </div>
          <div v-if="form.rename_rules.length === 0" class="text-[11px] text-slate-400">
            未配置重命名规则（可选，如去除倍率/地区英文转中文）
          </div>
          <div
            v-for="(rule, idx) in form.rename_rules"
            :key="idx"
            class="flex flex-col sm:flex-row sm:items-center gap-2 rounded-lg sm:rounded-none border sm:border-0 border-slate-200 p-2 sm:p-0 bg-slate-50/50 sm:bg-transparent"
          >
            <input
              v-model="rule.pattern"
              type="text"
              class="input font-mono text-xs"
              placeholder="匹配正则，如 Hong Kong"
            />
            <span class="hidden sm:inline text-xs text-slate-400 shrink-0">→</span>
            <div class="flex items-center gap-2 flex-1">
              <input
                v-model="rule.replacement"
                type="text"
                class="input text-xs flex-1"
                placeholder="替换为（留空表示删除）"
              />
              <button type="button" class="btn btn-danger btn-sm shrink-0" @click="removeRenameRule(idx)">
                <Trash2 class="h-3.5 w-3.5" />
              </button>
            </div>
          </div>
        </div>

        <div class="grid gap-3 sm:grid-cols-2">
          <div>
            <label class="mb-1 block text-xs font-medium text-slate-700">UDP 覆写</label>
            <select v-model="form.udp_override" class="select w-full">
              <option value="inherit">保持原样</option>
              <option value="true">强制开启 (udp: true)</option>
              <option value="false">强制关闭 (udp: false)</option>
            </select>
          </div>
          <div>
            <label class="mb-1 block text-xs font-medium text-slate-700">跳过证书校验 (skip-cert-verify)</label>
            <select v-model="form.skip_cert_override" class="select w-full">
              <option value="inherit">保持原样</option>
              <option value="true">强制开启</option>
              <option value="false">强制关闭</option>
            </select>
          </div>
        </div>

        <div class="rounded-lg border border-slate-200 bg-slate-50/70 p-3.5 space-y-3">
          <label class="flex items-center gap-2 text-xs font-medium text-slate-800 cursor-pointer">
            <input v-model="form.auto_group" type="checkbox" class="rounded border-slate-300" />
            在客户端中为该机场自动生成独立选项卡（策略组）
          </label>
          <div v-if="form.auto_group" class="grid gap-3 sm:grid-cols-2">
            <div>
              <label class="mb-1 block text-xs text-slate-600">选项卡名称（留空默认「✈️ 机场名」）</label>
              <input v-model="form.auto_group_name" type="text" class="input text-xs" :placeholder="`✈️ ${form.name || '机场名'}`" />
            </div>
            <div>
              <label class="mb-1 block text-xs text-slate-600">选项卡模式</label>
              <select v-model="form.auto_group_type" class="select w-full">
                <option value="select">手动选择 (select)</option>
                <option value="url-test">自动测速 (url-test)</option>
                <option value="fallback">故障转移 (fallback)</option>
                <option value="load-balance">负载均衡 (load-balance)</option>
              </select>
            </div>
          </div>
        </div>

        <div class="flex flex-wrap gap-5 pt-1">
          <label class="flex items-center gap-2 text-xs text-slate-700 cursor-pointer">
            <input v-model="form.enabled" type="checkbox" class="rounded border-slate-300" />
            启用此订阅
          </label>
          <label class="flex items-center gap-2 text-xs text-slate-700 cursor-pointer">
            <input v-model="form.auto_exclude_expired" type="checkbox" class="rounded border-slate-300" />
            到期或流量耗尽时自动剔除节点（续费同步后自动恢复）
          </label>
          <label v-if="!editingId" class="flex items-center gap-2 text-xs text-slate-700 cursor-pointer">
            <input v-model="form.syncNow" type="checkbox" class="rounded border-slate-300" />
            保存后立即拉取节点
          </label>
        </div>
      </div>

      <template #footer>
        <button type="button" class="btn btn-secondary" @click="editModalOpen = false">取消</button>
        <button type="button" class="btn btn-primary" :disabled="saving" @click="save">
          {{ saving ? '保存中...' : '保存' }}
        </button>
      </template>
    </Modal>

    <!-- Node Preview Modal -->
    <Modal :open="previewOpen" :title="previewTitle" max-width="max-w-3xl" @close="previewOpen = false">
      <div v-if="!previewData" class="py-8 text-center text-sm text-slate-400">加载中...</div>
      <div v-else class="space-y-3">
        <div class="flex flex-wrap items-center justify-between gap-2">
          <div class="flex flex-wrap items-center gap-1.5 text-xs">
            <Badge tone="blue">保留 {{ previewData.filteredCount }} / 原始 {{ previewData.rawCount }}</Badge>
            <Badge v-for="(cnt, proto) in previewData.protocolCounts" :key="proto" tone="neutral">
              {{ proto }}: {{ cnt }}
            </Badge>
          </div>
          <input
            v-model="previewSearch"
            type="text"
            class="input w-full sm:w-52 py-1.5 text-xs"
            placeholder="搜索节点名 / 协议 / 地址..."
          />
        </div>

        <div class="max-h-[55vh] overflow-auto rounded-lg border border-slate-200">
          <!-- Mobile list -->
          <div class="divide-y divide-slate-100 sm:hidden">
            <div v-for="(n, idx) in filteredPreviewNodes" :key="idx" class="px-3 py-2.5 space-y-1 text-xs">
              <div class="flex items-center justify-between gap-2">
                <span class="font-medium text-slate-800 break-words">{{ idx + 1 }}. {{ n.name }}</span>
                <Badge tone="neutral" class="shrink-0">{{ n.type }}</Badge>
              </div>
              <div class="font-mono text-[11px] text-slate-400 break-all">{{ n.server }}:{{ n.port }}</div>
            </div>
          </div>

          <!-- Desktop table -->
          <table class="hidden sm:table w-full text-left text-xs">
            <thead class="sticky top-0 bg-slate-50 border-b border-slate-200 text-slate-500">
              <tr>
                <th class="px-3 py-2 font-medium">#</th>
                <th class="px-3 py-2 font-medium">清洗后名称</th>
                <th class="px-3 py-2 font-medium">协议</th>
                <th class="px-3 py-2 font-medium">服务器</th>
              </tr>
            </thead>
            <tbody class="divide-y divide-slate-100">
              <tr v-for="(n, idx) in filteredPreviewNodes" :key="idx">
                <td class="px-3 py-2 text-slate-400">{{ idx + 1 }}</td>
                <td class="px-3 py-2 font-medium text-slate-800">{{ n.name }}</td>
                <td class="px-3 py-2"><Badge tone="neutral">{{ n.type }}</Badge></td>
                <td class="px-3 py-2 font-mono text-slate-500">{{ n.server }}:{{ n.port }}</td>
              </tr>
            </tbody>
          </table>
        </div>
      </div>
    </Modal>
  </div>
</template>
