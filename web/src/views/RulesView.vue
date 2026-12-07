<script setup lang="ts">
import { computed, inject, onMounted, ref } from 'vue';
import { ArrowDown, ArrowUp, Eye, Pencil, Plus, RefreshCw, Trash2 } from 'lucide-vue-next';
import { api, formatTime } from '../api';
import Badge from '../components/Badge.vue';
import Modal from '../components/Modal.vue';
import type { CustomRuleItem, ProxyGroupItem, RulesetItem } from '../types';

const notify = inject<(text: string, type?: 'success' | 'error' | 'info') => void>('notify')!;

const activeTab = ref<'rulesets' | 'custom'>('rulesets');
const rulesets = ref<RulesetItem[]>([]);
const customRules = ref<CustomRuleItem[]>([]);
const groups = ref<ProxyGroupItem[]>([]);
const syncingId = ref<string | null>(null);
const syncingAll = ref(false);

const targetOptions = computed(() => [
  'DIRECT',
  'REJECT',
  ...groups.value.filter((g) => g.enabled).map((g) => g.name),
]);

// Ruleset modal
const rsModalOpen = ref(false);
const editingRsId = ref<string | null>(null);
const rsForm = ref({
  name: '',
  url: '',
  target: '🚀 节点选择',
  format: 'auto' as RulesetItem['format'],
  enabled: true,
  use_mirror: true,
  fetch_proxy: '',
  no_resolve: true,
  syncNow: true,
});

// Ruleset preview modal
const previewOpen = ref(false);
const previewTitle = ref('');
const previewRules = ref<{ total: number; sample: string[] } | null>(null);

// Quick custom rule form
const quickRule = ref({
  rule_type: 'DOMAIN-SUFFIX',
  payload: '',
  target: 'DIRECT',
  no_resolve: false,
  comment: '',
});

// Bulk custom rules modal
const bulkOpen = ref(false);
const bulkText = ref('');

const ruleTypes = [
  'DOMAIN-SUFFIX',
  'DOMAIN',
  'DOMAIN-KEYWORD',
  'DOMAIN-REGEX',
  'IP-CIDR',
  'IP-CIDR6',
  'IP-ASN',
  'PROCESS-NAME',
  'DST-PORT',
  'GEOIP',
  'GEOSITE',
];

async function load() {
  try {
    const [rsRes, crRes, gRes] = await Promise.all([
      api<{ items: RulesetItem[] }>('/api/rulesets'),
      api<{ items: CustomRuleItem[] }>('/api/custom-rules'),
      api<{ items: ProxyGroupItem[] }>('/api/groups'),
    ]);
    rulesets.value = rsRes.items;
    customRules.value = crRes.items;
    groups.value = gRes.items;
  } catch (err) {
    notify(err instanceof Error ? err.message : '加载失败', 'error');
  }
}

function openCreateRs() {
  editingRsId.value = null;
  rsForm.value = {
    name: '',
    url: '',
    target: groups.value[0]?.name || 'DIRECT',
    format: 'auto',
    enabled: true,
    use_mirror: true,
    fetch_proxy: '',
    no_resolve: true,
    syncNow: true,
  };
  rsModalOpen.value = true;
}

function openEditRs(item: RulesetItem) {
  editingRsId.value = item.id;
  rsForm.value = {
    name: item.name,
    url: item.url,
    target: item.target,
    format: item.format,
    enabled: item.enabled,
    use_mirror: item.use_mirror,
    fetch_proxy: item.fetch_proxy,
    no_resolve: item.no_resolve,
    syncNow: false,
  };
  rsModalOpen.value = true;
}

async function saveRs() {
  try {
    if (editingRsId.value) {
      await api(`/api/rulesets/${editingRsId.value}`, { method: 'PUT', body: rsForm.value });
      notify('规则集已更新');
    } else {
      const res = await api<{ sync?: { ok: boolean; ruleCount: number; error?: string } }>(
        '/api/rulesets',
        { method: 'POST', body: rsForm.value },
      );
      if (res.sync?.ok) notify(`已添加并拉取 ${res.sync.ruleCount} 条规则`);
      else if (res.sync) notify(`已添加，但拉取失败：${res.sync.error}`, 'error');
      else notify('已添加规则集');
    }
    rsModalOpen.value = false;
    await load();
  } catch (err) {
    notify(err instanceof Error ? err.message : '保存失败', 'error');
  }
}

async function syncOneRs(item: RulesetItem) {
  syncingId.value = item.id;
  try {
    const res = await api<{ ok: boolean; ruleCount: number; error?: string }>(
      `/api/rulesets/${item.id}/sync`,
      { method: 'POST' },
    );
    if (res.ok) notify(`${item.name} 同步成功：${res.ruleCount} 条规则`);
    else notify(`${item.name} 同步失败：${res.error}`, 'error');
    await load();
  } catch (err) {
    notify(err instanceof Error ? err.message : '同步失败', 'error');
  } finally {
    syncingId.value = null;
  }
}

async function syncAllRs() {
  syncingAll.value = true;
  try {
    const res = await api<{ results: { ok: boolean }[] }>('/api/rulesets/sync-all', {
      method: 'POST',
    });
    const ok = res.results.filter((r) => r.ok).length;
    notify(`全部规则集同步完成：${ok}/${res.results.length} 成功`);
    await load();
  } catch (err) {
    notify(err instanceof Error ? err.message : '同步失败', 'error');
  } finally {
    syncingAll.value = false;
  }
}

async function toggleRs(item: RulesetItem) {
  try {
    await api(`/api/rulesets/${item.id}`, { method: 'PUT', body: { enabled: !item.enabled } });
    await load();
  } catch (err) {
    notify(err instanceof Error ? err.message : '切换失败', 'error');
  }
}

async function moveRs(idx: number, delta: number) {
  const targetIdx = idx + delta;
  if (targetIdx < 0 || targetIdx >= rulesets.value.length) return;
  const prev = [...rulesets.value];
  const list = [...rulesets.value];
  const [moved] = list.splice(idx, 1);
  list.splice(targetIdx, 0, moved);
  rulesets.value = list;
  try {
    await api('/api/rulesets/reorder', { method: 'PUT', body: { ids: list.map((x) => x.id) } });
  } catch (err) {
    rulesets.value = prev;
    notify(err instanceof Error ? err.message : '排序保存失败', 'error');
  }
}

async function deleteRs(item: RulesetItem) {
  if (!confirm(`确定删除规则集「${item.name}」？`)) return;
  try {
    await api(`/api/rulesets/${item.id}`, { method: 'DELETE' });
    notify('已删除');
    await load();
  } catch (err) {
    notify(err instanceof Error ? err.message : '删除失败', 'error');
  }
}

async function openPreviewRs(item: RulesetItem) {
  previewTitle.value = `${item.name} · 缓存规则预览`;
  previewOpen.value = true;
  previewRules.value = null;
  try {
    previewRules.value = await api(`/api/rulesets/${item.id}/preview?limit=300`);
  } catch (err) {
    notify(err instanceof Error ? err.message : '预览失败', 'error');
  }
}

// Custom top rules actions
async function addCustomRule() {
  if (!quickRule.value.payload.trim()) return;
  try {
    await api('/api/custom-rules', { method: 'POST', body: quickRule.value });
    quickRule.value.payload = '';
    quickRule.value.comment = '';
    notify('已添加置顶规则');
    await load();
  } catch (err) {
    notify(err instanceof Error ? err.message : '添加失败', 'error');
  }
}

async function submitBulkRules() {
  try {
    const res = await api<{ added: number }>('/api/custom-rules/bulk', {
      method: 'POST',
      body: { text: bulkText.value },
    });
    notify(`成功导入 ${res.added} 条置顶规则`);
    bulkText.value = '';
    bulkOpen.value = false;
    await load();
  } catch (err) {
    notify(err instanceof Error ? err.message : '导入失败', 'error');
  }
}

async function toggleCustomRule(item: CustomRuleItem) {
  try {
    await api(`/api/custom-rules/${item.id}`, { method: 'PUT', body: { enabled: !item.enabled } });
    await load();
  } catch (err) {
    notify(err instanceof Error ? err.message : '切换失败', 'error');
  }
}

async function moveCustomRule(idx: number, delta: number) {
  const targetIdx = idx + delta;
  if (targetIdx < 0 || targetIdx >= customRules.value.length) return;
  const prev = [...customRules.value];
  const list = [...customRules.value];
  const [moved] = list.splice(idx, 1);
  list.splice(targetIdx, 0, moved);
  customRules.value = list;
  try {
    await api('/api/custom-rules/reorder', { method: 'PUT', body: { ids: list.map((x) => x.id) } });
  } catch (err) {
    customRules.value = prev;
    notify(err instanceof Error ? err.message : '排序保存失败', 'error');
  }
}

async function deleteCustomRule(item: CustomRuleItem) {
  try {
    await api(`/api/custom-rules/${item.id}`, { method: 'DELETE' });
    await load();
  } catch (err) {
    notify(err instanceof Error ? err.message : '删除失败', 'error');
  }
}

onMounted(load);
</script>

<template>
  <div class="space-y-5">
    <div class="flex flex-wrap items-center justify-between gap-3">
      <div>
        <h2 class="text-lg font-semibold text-slate-900">规则集与置顶规则</h2>
        <p class="text-xs text-slate-500">所有规则由服务端拉取并全量内联到 YAML（置顶规则优先，自动去重与补齐 no-resolve）。</p>
      </div>
      <div class="flex gap-2">
        <template v-if="activeTab === 'rulesets'">
          <button type="button" class="btn btn-secondary btn-sm" :disabled="syncingAll" @click="syncAllRs">
            <RefreshCw class="h-3.5 w-3.5" :class="{ 'animate-spin': syncingAll }" />
            全部拉取
          </button>
          <button type="button" class="btn btn-primary btn-sm" @click="openCreateRs">
            <Plus class="h-4 w-4" />
            添加规则集
          </button>
        </template>
        <template v-else>
          <button type="button" class="btn btn-secondary btn-sm" @click="bulkOpen = true">
            批量粘贴导入
          </button>
        </template>
      </div>
    </div>

    <div class="flex gap-1 border-b border-slate-200">
      <button
        type="button"
        class="border-b-2 px-4 py-2 text-sm font-medium transition cursor-pointer"
        :class="
          activeTab === 'rulesets'
            ? 'border-blue-600 text-blue-700'
            : 'border-transparent text-slate-500 hover:text-slate-800'
        "
        @click="activeTab = 'rulesets'"
      >
        远程规则集 ({{ rulesets.length }})
      </button>
      <button
        type="button"
        class="border-b-2 px-4 py-2 text-sm font-medium transition cursor-pointer"
        :class="
          activeTab === 'custom'
            ? 'border-blue-600 text-blue-700'
            : 'border-transparent text-slate-500 hover:text-slate-800'
        "
        @click="activeTab = 'custom'"
      >
        置顶自定义规则 ({{ customRules.length }})
      </button>
    </div>

    <!-- Remote Rulesets Tab -->
    <div v-if="activeTab === 'rulesets'" class="card overflow-hidden">
      <div class="overflow-x-auto">
        <table class="w-full text-left text-xs">
          <thead class="bg-slate-50 border-b border-slate-200 text-slate-500">
            <tr>
              <th class="px-3 py-2.5 font-medium">顺序</th>
              <th class="px-3 py-2.5 font-medium">名称</th>
              <th class="px-3 py-2.5 font-medium">命中策略</th>
              <th class="px-3 py-2.5 font-medium">缓存条数</th>
              <th class="px-3 py-2.5 font-medium">状态 / 更新</th>
              <th class="px-3 py-2.5 text-right font-medium">操作</th>
            </tr>
          </thead>
          <tbody class="divide-y divide-slate-100">
            <tr v-for="(rs, idx) in rulesets" :key="rs.id" class="hover:bg-slate-50/70" :class="{ 'opacity-55': !rs.enabled }">
              <td class="px-3 py-2.5 whitespace-nowrap">
                <div class="inline-flex items-center gap-0.5">
                  <button type="button" class="p-1 text-slate-400 hover:text-slate-700 cursor-pointer" :disabled="idx === 0" @click="moveRs(idx, -1)">
                    <ArrowUp class="h-3.5 w-3.5" />
                  </button>
                  <button type="button" class="p-1 text-slate-400 hover:text-slate-700 cursor-pointer" :disabled="idx === rulesets.length - 1" @click="moveRs(idx, 1)">
                    <ArrowDown class="h-3.5 w-3.5" />
                  </button>
                </div>
              </td>
              <td class="px-3 py-2.5">
                <div class="font-medium text-slate-800">{{ rs.name }}</div>
                <div class="max-w-[260px] truncate font-mono text-[11px] text-slate-400" :title="rs.url">{{ rs.url }}</div>
              </td>
              <td class="px-3 py-2.5"><Badge tone="blue">{{ rs.target }}</Badge></td>
              <td class="px-3 py-2.5 font-mono text-slate-700">{{ rs.rule_count.toLocaleString() }}</td>
              <td class="px-3 py-2.5">
                <div class="flex items-center gap-1.5">
                  <button type="button" class="cursor-pointer" @click="toggleRs(rs)">
                    <Badge :tone="!rs.enabled ? 'neutral' : rs.last_status === 'ok' ? 'green' : rs.last_status === 'error' ? 'red' : 'amber'">
                      {{ !rs.enabled ? '停用' : rs.last_status === 'ok' ? '已缓存' : rs.last_status === 'error' ? '失败' : '未拉取' }}
                    </Badge>
                  </button>
                  <span class="text-[11px] text-slate-400">{{ formatTime(rs.last_sync_at) }}</span>
                </div>
                <div v-if="rs.last_error" class="mt-0.5 max-w-[220px] truncate text-[11px] text-rose-600" :title="rs.last_error">
                  {{ rs.last_error }}
                </div>
              </td>
              <td class="px-3 py-2.5 text-right whitespace-nowrap space-x-1">
                <button type="button" class="btn btn-secondary btn-sm" :disabled="syncingId === rs.id" @click="syncOneRs(rs)">
                  <RefreshCw class="h-3.5 w-3.5" :class="{ 'animate-spin': syncingId === rs.id }" />
                </button>
                <button type="button" class="btn btn-secondary btn-sm" @click="openPreviewRs(rs)">
                  <Eye class="h-3.5 w-3.5" />
                </button>
                <button type="button" class="btn btn-secondary btn-sm" @click="openEditRs(rs)">
                  <Pencil class="h-3.5 w-3.5" />
                </button>
                <button type="button" class="btn btn-danger btn-sm" @click="deleteRs(rs)">
                  <Trash2 class="h-3.5 w-3.5" />
                </button>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
    </div>

    <!-- Custom Top Rules Tab -->
    <div v-else class="space-y-4">
      <form class="card p-4 grid gap-2.5 sm:grid-cols-12 items-end" @submit.prevent="addCustomRule">
        <div class="sm:col-span-3">
          <label class="mb-1 block text-xs font-medium text-slate-700">规则类型</label>
          <select v-model="quickRule.rule_type" class="select w-full">
            <option v-for="t in ruleTypes" :key="t" :value="t">{{ t }}</option>
          </select>
        </div>
        <div class="sm:col-span-4">
          <label class="mb-1 block text-xs font-medium text-slate-700">匹配内容</label>
          <input v-model="quickRule.payload" type="text" class="input font-mono text-xs" placeholder="例如：example.com 或 10.0.0.0/8" required />
        </div>
        <div class="sm:col-span-3">
          <label class="mb-1 block text-xs font-medium text-slate-700">策略目标</label>
          <input v-model="quickRule.target" list="rule-target-options" type="text" class="input text-xs" required />
        </div>
        <div class="sm:col-span-2">
          <button type="submit" class="btn btn-primary w-full">添加规则</button>
        </div>
        <div class="sm:col-span-9">
          <input v-model="quickRule.comment" type="text" class="input text-xs" placeholder="备注（可选，例如：公司内网直连）" />
        </div>
        <div class="sm:col-span-3 flex items-center">
          <label class="flex items-center gap-2 text-xs text-slate-600 cursor-pointer">
            <input v-model="quickRule.no_resolve" type="checkbox" class="rounded border-slate-300" />
            IP 规则附加 no-resolve
          </label>
        </div>
      </form>

      <div class="card overflow-hidden">
        <div v-if="customRules.length === 0" class="p-8 text-center text-sm text-slate-400">
          暂无置顶自定义规则。置顶规则会插入到所有规则集最前面，优先级最高。
        </div>
        <div v-else class="overflow-x-auto">
          <table class="w-full text-left text-xs">
            <thead class="bg-slate-50 border-b border-slate-200 text-slate-500">
              <tr>
                <th class="px-3 py-2.5 font-medium">顺序</th>
                <th class="px-3 py-2.5 font-medium">规则</th>
                <th class="px-3 py-2.5 font-medium">策略目标</th>
                <th class="px-3 py-2.5 font-medium">备注</th>
                <th class="px-3 py-2.5 font-medium">状态</th>
                <th class="px-3 py-2.5 text-right font-medium">操作</th>
              </tr>
            </thead>
            <tbody class="divide-y divide-slate-100">
              <tr v-for="(cr, idx) in customRules" :key="cr.id" :class="{ 'opacity-50': !cr.enabled }">
                <td class="px-3 py-2.5 whitespace-nowrap">
                  <button type="button" class="p-1 text-slate-400 hover:text-slate-700 cursor-pointer" :disabled="idx === 0" @click="moveCustomRule(idx, -1)">
                    <ArrowUp class="h-3.5 w-3.5" />
                  </button>
                  <button type="button" class="p-1 text-slate-400 hover:text-slate-700 cursor-pointer" :disabled="idx === customRules.length - 1" @click="moveCustomRule(idx, 1)">
                    <ArrowDown class="h-3.5 w-3.5" />
                  </button>
                </td>
                <td class="px-3 py-2.5 font-mono text-slate-800">
                  {{ cr.rule_type }},{{ cr.payload }}<span v-if="cr.no_resolve" class="text-slate-400">,no-resolve</span>
                </td>
                <td class="px-3 py-2.5"><Badge tone="blue">{{ cr.target }}</Badge></td>
                <td class="px-3 py-2.5 text-slate-500">{{ cr.comment || '-' }}</td>
                <td class="px-3 py-2.5">
                  <button type="button" class="cursor-pointer" @click="toggleCustomRule(cr)">
                    <Badge :tone="cr.enabled ? 'green' : 'neutral'">{{ cr.enabled ? '启用' : '停用' }}</Badge>
                  </button>
                </td>
                <td class="px-3 py-2.5 text-right">
                  <button type="button" class="btn btn-danger btn-sm" @click="deleteCustomRule(cr)">
                    <Trash2 class="h-3.5 w-3.5" />
                  </button>
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      </div>
    </div>

    <!-- Ruleset Modal -->
    <Modal :open="rsModalOpen" :title="editingRsId ? '编辑规则集' : '添加远程规则集'" @close="rsModalOpen = false">
      <div class="space-y-4">
        <div class="grid gap-3 sm:grid-cols-2">
          <div>
            <label class="mb-1 block text-xs font-medium text-slate-700">名称 *</label>
            <input v-model="rsForm.name" type="text" class="input" placeholder="例如：Netflix" />
          </div>
          <div>
            <label class="mb-1 block text-xs font-medium text-slate-700">命中策略目标 *</label>
            <input v-model="rsForm.target" list="rule-target-options" type="text" class="input" />
          </div>
        </div>
        <div>
          <label class="mb-1 block text-xs font-medium text-slate-700">规则集 URL *</label>
          <input v-model="rsForm.url" type="url" class="input font-mono text-xs" placeholder="https://raw.githubusercontent.com/..." />
        </div>
        <div class="grid gap-3 sm:grid-cols-2">
          <div>
            <label class="mb-1 block text-xs font-medium text-slate-700">上游格式</label>
            <select v-model="rsForm.format" class="select w-full">
              <option value="auto">自动识别 (auto)</option>
              <option value="classical">Classical (YAML/list)</option>
              <option value="domain">Domain 列表 (+.example.com)</option>
              <option value="ipcidr">IP-CIDR 列表</option>
              <option value="list">纯文本规则 (.list)</option>
            </select>
          </div>
          <div>
            <label class="mb-1 block text-xs font-medium text-slate-700">独立拉取代理（可选）</label>
            <input v-model="rsForm.fetch_proxy" type="text" class="input font-mono text-xs" placeholder="留空使用全局代理" />
          </div>
        </div>
        <div class="flex flex-wrap gap-5">
          <label class="flex items-center gap-2 text-xs text-slate-700 cursor-pointer">
            <input v-model="rsForm.enabled" type="checkbox" class="rounded border-slate-300" />
            启用
          </label>
          <label class="flex items-center gap-2 text-xs text-slate-700 cursor-pointer">
            <input v-model="rsForm.use_mirror" type="checkbox" class="rounded border-slate-300" />
            使用 GitHub 镜像加速
          </label>
          <label class="flex items-center gap-2 text-xs text-slate-700 cursor-pointer">
            <input v-model="rsForm.no_resolve" type="checkbox" class="rounded border-slate-300" />
            IP 规则自动附加 no-resolve
          </label>
          <label v-if="!editingRsId" class="flex items-center gap-2 text-xs text-slate-700 cursor-pointer">
            <input v-model="rsForm.syncNow" type="checkbox" class="rounded border-slate-300" />
            保存后立即拉取
          </label>
        </div>
      </div>
      <template #footer>
        <button type="button" class="btn btn-secondary" @click="rsModalOpen = false">取消</button>
        <button type="button" class="btn btn-primary" @click="saveRs">保存</button>
      </template>
    </Modal>

    <!-- Preview Rules Modal -->
    <Modal :open="previewOpen" :title="previewTitle" max-width="max-w-2xl" @close="previewOpen = false">
      <div v-if="!previewRules" class="py-8 text-center text-sm text-slate-400">加载中...</div>
      <div v-else class="space-y-3">
        <div class="text-xs text-slate-500">
          共缓存 {{ previewRules.total.toLocaleString() }} 条规则（以下展示前 {{ previewRules.sample.length }} 条）
        </div>
        <pre class="max-h-[55vh] overflow-auto rounded-lg border border-slate-200 bg-slate-50 p-3 font-mono text-xs text-slate-700">{{ previewRules.sample.join('\n') || '暂无缓存内容，请先点击同步' }}</pre>
      </div>
    </Modal>

    <!-- Bulk Custom Rules Modal -->
    <Modal :open="bulkOpen" title="批量导入置顶规则" max-width="max-w-xl" @close="bulkOpen = false">
      <div class="space-y-3">
        <p class="text-xs text-slate-500">每行一条标准 Clash 规则，支持 # 注释：</p>
        <textarea
          v-model="bulkText"
          rows="8"
          class="input font-mono text-xs"
          placeholder="DOMAIN-SUFFIX,internal.corp,DIRECT # 内网&#10;DOMAIN-KEYWORD,claude,🤖 AI 服务&#10;IP-CIDR,192.168.100.0/24,DIRECT,no-resolve"
        />
      </div>
      <template #footer>
        <button type="button" class="btn btn-secondary" @click="bulkOpen = false">取消</button>
        <button type="button" class="btn btn-primary" @click="submitBulkRules">导入</button>
      </template>
    </Modal>

    <datalist id="rule-target-options">
      <option v-for="t in targetOptions" :key="t" :value="t" />
    </datalist>
  </div>
</template>
