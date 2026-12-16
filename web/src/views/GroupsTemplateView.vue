<script setup lang="ts">
import { inject, onMounted, ref } from 'vue';
import { ArrowDown, ArrowUp, Pencil, Plus, RotateCcw, Save, Sparkles, Trash2 } from 'lucide-vue-next';
import { api } from '../api';
import Badge from '../components/Badge.vue';
import Modal from '../components/Modal.vue';
import type { ProxyGroupItem, SubscriptionItem } from '../types';

const notify = inject<(text: string, type?: 'success' | 'error' | 'info') => void>('notify')!;

const activeTab = ref<'groups' | 'template'>('groups');
const groups = ref<ProxyGroupItem[]>([]);
const subscriptions = ref<SubscriptionItem[]>([]);

const baseYaml = ref('');
const savingYaml = ref(false);

const modalOpen = ref(false);
const editingId = ref<string | null>(null);
const savingGroup = ref(false);
const savingKw = ref(false);

// Quick keyword tab modal (e.g. 家宽 / 专线 / 低倍率)
const kwModalOpen = ref(false);
const kwForm = ref({
  name: '🏠 家宽节点',
  keywords: '家宽, 住宅, ISP, 家用, Home, Residential',
  type: 'select' as 'select' | 'url-test' | 'fallback',
  attachToMain: true,
});

const kwPresets = [
  { label: '🏠 家宽', name: '🏠 家宽节点', keywords: '家宽, 住宅, ISP, 家用, Home, Residential' },
  { label: '⚡ 专线 / IEPL', name: '⚡ 专线节点', keywords: 'IEPL, IPLC, 专线, BGP, 精品' },
  { label: '📉 低倍率', name: '📉 低倍率节点', keywords: '0.1, 0.2, 0.5, 低倍, 免费, 公益' },
  { label: '🤖 AI 专用', name: '🤖 AI 专用', keywords: 'GPT, OpenAI, AI, 家宽, 住宅, 原生' },
  { label: '🎬 流媒体解锁', name: '🎬 流媒体解锁', keywords: 'NF, Netflix, 流媒体, 解锁, 原生' },
];

function escapeRegexLiteral(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function openKwModal() {
  kwForm.value = {
    name: '🏠 家宽节点',
    keywords: '家宽, 住宅, ISP, 家用, Home, Residential',
    type: 'select',
    attachToMain: true,
  };
  kwModalOpen.value = true;
}

function applyKwPreset(p: { name: string; keywords: string }) {
  kwForm.value.name = p.name;
  kwForm.value.keywords = p.keywords;
}

async function createKeywordTab() {
  const name = kwForm.value.name.trim();
  const tokens = kwForm.value.keywords
    .split(/[,，|\r\n]+/)
    .map((s) => s.trim())
    .filter(Boolean);
  if (!name || tokens.length === 0) {
    notify('请填写选项卡名称和至少一个匹配关键词', 'error');
    return;
  }
  const regex = tokens.map(escapeRegexLiteral).join('|');
  savingKw.value = true;
  try {
    await api('/api/groups', {
      method: 'POST',
      body: {
        name,
        type: kwForm.value.type,
        include_all_proxies: true,
        include_sources: [],
        filter_regex: regex,
        exclude_regex: '',
        static_proxies: [],
        enabled: true,
      },
    });
    // Optionally attach the new keyword tab into the first select group
    let attachWarning = '';
    if (kwForm.value.attachToMain) {
      const mainGroup = groups.value.find((g) => g.enabled && g.type === 'select');
      if (mainGroup && !mainGroup.static_proxies.includes(name)) {
        const nextStatic = [...mainGroup.static_proxies];
        nextStatic.splice(Math.min(2, nextStatic.length), 0, name);
        try {
          await api(`/api/groups/${mainGroup.id}`, {
            method: 'PUT',
            body: { static_proxies: nextStatic },
          });
        } catch (attachErr) {
          attachWarning = `（已创建，但挂载到「${mainGroup.name}」失败：${attachErr instanceof Error ? attachErr.message : '未知错误'}）`;
        }
      }
    }
    notify(
      attachWarning ? `已创建选项卡「${name}」${attachWarning}` : `已创建自定义关键词选项卡「${name}」`,
      attachWarning ? 'info' : 'success',
    );
    kwModalOpen.value = false;
    await load();
  } catch (err) {
    notify(err instanceof Error ? err.message : '创建失败', 'error');
  } finally {
    savingKw.value = false;
  }
}
const form = ref({
  name: '',
  type: 'select' as ProxyGroupItem['type'],
  include_sources: [] as string[],
  filter_regex: '',
  exclude_regex: '',
  static_proxies_text: '',
  include_all_proxies: true,
  url: 'https://www.gstatic.com/generate_204',
  interval: 300,
  tolerance: 50,
  lazy: true,
  strategy: 'consistent-hashing',
  enabled: true,
});

async function load() {
  try {
    const [gRes, sRes, tRes] = await Promise.all([
      api<{ items: ProxyGroupItem[] }>('/api/groups'),
      api<{ items: SubscriptionItem[] }>('/api/subscriptions'),
      api<{ yaml: string }>('/api/template'),
    ]);
    groups.value = gRes.items;
    subscriptions.value = sRes.items;
    baseYaml.value = tRes.yaml;
  } catch (err) {
    notify(err instanceof Error ? err.message : '加载失败', 'error');
  }
}

function openCreate() {
  editingId.value = null;
  form.value = {
    name: '',
    type: 'select',
    include_sources: [],
    filter_regex: '',
    exclude_regex: '',
    static_proxies_text: '',
    include_all_proxies: true,
    url: 'https://www.gstatic.com/generate_204',
    interval: 300,
    tolerance: 50,
    lazy: true,
    strategy: 'consistent-hashing',
    enabled: true,
  };
  modalOpen.value = true;
}

function openEdit(item: ProxyGroupItem) {
  editingId.value = item.id;
  form.value = {
    name: item.name,
    type: item.type,
    include_sources: [...item.include_sources],
    filter_regex: item.filter_regex,
    exclude_regex: item.exclude_regex,
    static_proxies_text: item.static_proxies.join('\n'),
    include_all_proxies: item.include_all_proxies,
    url: item.url,
    interval: item.interval,
    tolerance: item.tolerance,
    lazy: item.lazy,
    strategy: item.strategy,
    enabled: item.enabled,
  };
  modalOpen.value = true;
}

function toggleSource(id: string) {
  const idx = form.value.include_sources.indexOf(id);
  if (idx >= 0) form.value.include_sources.splice(idx, 1);
  else form.value.include_sources.push(id);
}

function appendStaticProxy(target: string) {
  const existing = form.value.static_proxies_text
    .split(/[\r\n,]+/)
    .map((s) => s.trim())
    .filter(Boolean);
  if (existing.includes(target)) return;
  existing.push(target);
  form.value.static_proxies_text = existing.join('\n');
}

async function toggleGroupEnabled(item: ProxyGroupItem) {
  try {
    await api(`/api/groups/${item.id}`, { method: 'PUT', body: { enabled: !item.enabled } });
    await load();
  } catch (err) {
    notify(err instanceof Error ? err.message : '切换失败', 'error');
  }
}

async function saveGroup() {
  if (!form.value.name.trim()) {
    notify('请填写策略组名称', 'error');
    return;
  }
  const staticProxies = form.value.static_proxies_text
    .split(/[\r\n,]+/)
    .map((s) => s.trim())
    .filter(Boolean);

  const payload = {
    name: form.value.name,
    type: form.value.type,
    include_sources: form.value.include_sources,
    filter_regex: form.value.filter_regex,
    exclude_regex: form.value.exclude_regex,
    static_proxies: staticProxies,
    include_all_proxies: form.value.include_all_proxies,
    url: form.value.url,
    interval: Number(form.value.interval) || 300,
    tolerance: Number(form.value.tolerance) || 50,
    lazy: form.value.lazy,
    strategy: form.value.strategy,
    enabled: form.value.enabled,
  };

  savingGroup.value = true;
  try {
    if (editingId.value) {
      const res = await api<{ cascadedReferences?: number }>(`/api/groups/${editingId.value}`, {
        method: 'PUT',
        body: payload,
      });
      const cascaded = res.cascadedReferences || 0;
      notify(
        cascaded > 0
          ? `策略组已更新，已自动级联更新 ${cascaded} 处关联引用`
          : '策略组已更新',
      );
    } else {
      await api('/api/groups', { method: 'POST', body: payload });
      notify('策略组已创建');
    }
    modalOpen.value = false;
    await load();
  } catch (err) {
    notify(err instanceof Error ? err.message : '保存失败', 'error');
  } finally {
    savingGroup.value = false;
  }
}

async function moveGroup(idx: number, delta: number) {
  const targetIdx = idx + delta;
  if (targetIdx < 0 || targetIdx >= groups.value.length) return;
  const prev = [...groups.value];
  const list = [...groups.value];
  const [moved] = list.splice(idx, 1);
  list.splice(targetIdx, 0, moved);
  groups.value = list;
  try {
    await api('/api/groups/reorder', { method: 'PUT', body: { ids: list.map((g) => g.id) } });
  } catch (err) {
    groups.value = prev;
    notify(err instanceof Error ? err.message : '排序保存失败', 'error');
  }
}

async function deleteGroup(item: ProxyGroupItem) {
  if (!confirm(`确定删除策略组「${item.name}」？`)) return;
  try {
    await api(`/api/groups/${item.id}`, { method: 'DELETE' });
    notify('已删除');
    await load();
  } catch (err) {
    notify(err instanceof Error ? err.message : '删除失败', 'error');
  }
}

async function saveTemplate() {
  savingYaml.value = true;
  try {
    await api('/api/template', { method: 'PUT', body: { yaml: baseYaml.value } });
    notify('Mihomo 基础模板已保存并通过语法校验');
  } catch (err) {
    notify(err instanceof Error ? err.message : '保存失败', 'error');
  } finally {
    savingYaml.value = false;
  }
}

async function resetTemplate() {
  if (!confirm('确定恢复为默认 Mihomo 基础模板？')) return;
  try {
    const res = await api<{ yaml: string }>('/api/template/reset', { method: 'POST' });
    baseYaml.value = res.yaml;
    notify('已恢复默认模板');
  } catch (err) {
    notify(err instanceof Error ? err.message : '重置失败', 'error');
  }
}

onMounted(load);
</script>

<template>
  <div class="space-y-5">
    <div class="flex flex-wrap items-center justify-between gap-3">
      <div>
        <h2 class="text-lg font-semibold text-slate-900">策略组与基础模板</h2>
        <p class="text-xs text-slate-500">可视化管理策略组筛选逻辑，并自定义 Mihomo 的 DNS / Sniffer / 全局基础配置。</p>
      </div>
      <div class="flex flex-wrap gap-2">
        <template v-if="activeTab === 'groups'">
          <button type="button" class="btn btn-secondary btn-sm" @click="openKwModal">
            <Sparkles class="h-3.5 w-3.5" />
            快捷关键词选项卡（如家宽）
          </button>
          <button type="button" class="btn btn-primary btn-sm" @click="openCreate">
            <Plus class="h-4 w-4" />
            新建策略组
          </button>
        </template>
        <template v-else>
          <button type="button" class="btn btn-secondary btn-sm" @click="resetTemplate">
            <RotateCcw class="h-3.5 w-3.5" />
            恢复默认
          </button>
          <button type="button" class="btn btn-primary btn-sm" :disabled="savingYaml" @click="saveTemplate">
            <Save class="h-3.5 w-3.5" />
            保存模板
          </button>
        </template>
      </div>
    </div>

    <div class="flex items-center gap-1 border-b border-slate-200 overflow-x-auto no-scrollbar">
      <button
        type="button"
        class="border-b-2 px-3.5 py-2 text-sm font-medium whitespace-nowrap shrink-0 transition cursor-pointer"
        :class="
          activeTab === 'groups'
            ? 'border-blue-600 text-blue-700'
            : 'border-transparent text-slate-500 hover:text-slate-800'
        "
        @click="activeTab = 'groups'"
      >
        策略组 ({{ groups.length }})
      </button>
      <button
        type="button"
        class="border-b-2 px-3.5 py-2 text-sm font-medium whitespace-nowrap shrink-0 transition cursor-pointer"
        :class="
          activeTab === 'template'
            ? 'border-blue-600 text-blue-700'
            : 'border-transparent text-slate-500 hover:text-slate-800'
        "
        @click="activeTab = 'template'"
      >
        Mihomo 基础模板 (YAML)
      </button>
    </div>

    <!-- Groups list -->
    <div v-if="activeTab === 'groups'" class="card overflow-hidden">
      <!-- Mobile card list -->
      <div class="divide-y divide-slate-100 md:hidden">
        <div v-for="(g, idx) in groups" :key="g.id" class="p-3.5 space-y-2 text-xs" :class="{ 'opacity-55': !g.enabled }">
          <div class="flex items-start justify-between gap-2">
            <div class="min-w-0 w-full space-y-1">
              <div class="flex flex-wrap items-center gap-1.5">
                <span class="font-semibold text-sm text-slate-900 break-words">{{ g.name }}</span>
                <Badge tone="blue">{{ g.type }}</Badge>
                <button type="button" class="cursor-pointer" @click="toggleGroupEnabled(g)">
                  <Badge :tone="g.enabled ? 'green' : 'neutral'">{{ g.enabled ? '启用' : '停用' }}</Badge>
                </button>
              </div>
              <div v-if="g.static_proxies.length > 0" class="text-[11px] text-slate-600 break-words">
                固定项：{{ g.static_proxies.join(' / ') }}
              </div>
              <div v-if="g.include_all_proxies" class="text-[11px] text-slate-500 break-all">
                纳入：{{ g.include_sources.length > 0 ? `限定来源 (${g.include_sources.length})` : '全部来源' }}
                <span v-if="g.filter_regex"> · 匹配 <code class="bg-slate-100 px-1 rounded">{{ g.filter_regex }}</code></span>
                <span v-if="g.exclude_regex"> · 排除 <code class="bg-slate-100 px-1 rounded">{{ g.exclude_regex }}</code></span>
              </div>
            </div>
          </div>
          <div class="flex items-center justify-between pt-1 border-t border-slate-100">
            <div class="flex items-center gap-1">
              <button
                type="button"
                class="rounded border border-slate-200 p-1.5 text-slate-500 disabled:opacity-35 cursor-pointer"
                :disabled="idx === 0"
                @click="moveGroup(idx, -1)"
              >
                <ArrowUp class="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                class="rounded border border-slate-200 p-1.5 text-slate-500 disabled:opacity-35 cursor-pointer"
                :disabled="idx === groups.length - 1"
                @click="moveGroup(idx, 1)"
              >
                <ArrowDown class="h-3.5 w-3.5" />
              </button>
            </div>
            <div class="flex items-center gap-1.5">
              <button type="button" class="btn btn-secondary btn-sm" @click="openEdit(g)">
                <Pencil class="h-3.5 w-3.5" />
                编辑
              </button>
              <button type="button" class="btn btn-danger btn-sm" @click="deleteGroup(g)">
                <Trash2 class="h-3.5 w-3.5" />
              </button>
            </div>
          </div>
        </div>
      </div>

      <!-- Desktop table -->
      <div class="hidden md:block overflow-x-auto">
        <table class="w-full text-left text-xs">
          <thead class="bg-slate-50 border-b border-slate-200 text-slate-500">
            <tr>
              <th class="px-3 py-2.5 font-medium">顺序</th>
              <th class="px-3 py-2.5 font-medium">名称</th>
              <th class="px-3 py-2.5 font-medium">类型</th>
              <th class="px-3 py-2.5 font-medium">包含规则</th>
              <th class="px-3 py-2.5 font-medium">状态</th>
              <th class="px-3 py-2.5 text-right font-medium">操作</th>
            </tr>
          </thead>
          <tbody class="divide-y divide-slate-100">
            <tr v-for="(g, idx) in groups" :key="g.id" :class="{ 'opacity-50': !g.enabled }">
              <td class="px-3 py-2.5 whitespace-nowrap">
                <button type="button" class="p-1 text-slate-400 hover:text-slate-700 disabled:opacity-35 cursor-pointer" :disabled="idx === 0" @click="moveGroup(idx, -1)">
                  <ArrowUp class="h-3.5 w-3.5" />
                </button>
                <button type="button" class="p-1 text-slate-400 hover:text-slate-700 disabled:opacity-35 cursor-pointer" :disabled="idx === groups.length - 1" @click="moveGroup(idx, 1)">
                  <ArrowDown class="h-3.5 w-3.5" />
                </button>
              </td>
              <td class="px-3 py-2.5 font-medium text-slate-800 whitespace-nowrap">{{ g.name }}</td>
              <td class="px-3 py-2.5"><Badge tone="blue">{{ g.type }}</Badge></td>
              <td class="px-3 py-2.5 text-slate-600 space-y-0.5">
                <div v-if="g.static_proxies.length > 0" class="truncate max-w-md">
                  固定项：{{ g.static_proxies.join(' / ') }}
                </div>
                <div v-if="g.include_all_proxies" class="text-[11px] text-slate-500">
                  纳入节点：
                  <span v-if="g.include_sources.length > 0">限定来源 ({{ g.include_sources.length }})</span>
                  <span v-else>全部来源</span>
                  <span v-if="g.filter_regex"> · 匹配 <code class="bg-slate-100 px-1 rounded">{{ g.filter_regex }}</code></span>
                  <span v-if="g.exclude_regex"> · 排除 <code class="bg-slate-100 px-1 rounded">{{ g.exclude_regex }}</code></span>
                </div>
              </td>
              <td class="px-3 py-2.5">
                <button type="button" class="cursor-pointer" @click="toggleGroupEnabled(g)">
                  <Badge :tone="g.enabled ? 'green' : 'neutral'">{{ g.enabled ? '启用' : '停用' }}</Badge>
                </button>
              </td>
              <td class="px-3 py-2.5 text-right whitespace-nowrap space-x-1">
                <button type="button" class="btn btn-secondary btn-sm" @click="openEdit(g)">
                  <Pencil class="h-3.5 w-3.5" />
                </button>
                <button type="button" class="btn btn-danger btn-sm" @click="deleteGroup(g)">
                  <Trash2 class="h-3.5 w-3.5" />
                </button>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
    </div>

    <!-- Base YAML template -->
    <div v-else class="card p-4 space-y-3">
      <p class="text-xs text-slate-500">
        此处定义 Mihomo 全局参数（端口、DNS、Sniffer、TUN 等）。最终输出时会自动覆盖写入 <code class="bg-slate-100 px-1 rounded">proxies</code>、<code class="bg-slate-100 px-1 rounded">proxy-groups</code> 和 <code class="bg-slate-100 px-1 rounded">rules</code>。
      </p>
      <textarea
        v-model="baseYaml"
        rows="24"
        class="input font-mono text-xs leading-relaxed"
        spellcheck="false"
      />
    </div>

    <!-- Edit Group Modal -->
    <Modal :open="modalOpen" :title="editingId ? '编辑策略组' : '新建策略组'" max-width="max-w-xl" @close="modalOpen = false">
      <div class="space-y-4">
        <div class="grid gap-3 sm:grid-cols-2">
          <div>
            <label class="mb-1 block text-xs font-medium text-slate-700">策略组名称 *</label>
            <input v-model="form.name" type="text" class="input" placeholder="例如：🇯🇵 日本节点" />
          </div>
          <div>
            <label class="mb-1 block text-xs font-medium text-slate-700">类型</label>
            <select v-model="form.type" class="select w-full">
              <option value="select">手动选择 (select)</option>
              <option value="url-test">自动测速 (url-test)</option>
              <option value="fallback">故障转移 (fallback)</option>
              <option value="load-balance">负载均衡 (load-balance)</option>
            </select>
          </div>
        </div>

        <div>
          <label class="mb-1 block text-xs font-medium text-slate-700">
            固定前置选项（每行一个，如子策略组名 / DIRECT / REJECT）
          </label>
          <textarea
            v-model="form.static_proxies_text"
            rows="3"
            class="input text-xs"
            placeholder="♻️ 自动选择&#10;🇭🇰 香港节点&#10;DIRECT"
          />
          <div class="mt-1.5 flex flex-wrap gap-1">
            <span class="text-[11px] text-slate-400 mr-0.5 self-center">点击快速追加：</span>
            <button
              v-for="opt in ['DIRECT', 'REJECT', ...groups.filter((g) => g.id !== editingId).map((g) => g.name)]"
              :key="opt"
              type="button"
              class="rounded border border-slate-200 bg-slate-50 px-1.5 py-0.5 text-[11px] text-slate-600 hover:border-blue-300 hover:bg-blue-50 hover:text-blue-700 cursor-pointer"
              @click="appendStaticProxy(opt)"
            >
              + {{ opt }}
            </button>
          </div>
        </div>

        <label class="flex items-center gap-2 text-xs font-medium text-slate-700 cursor-pointer">
          <input v-model="form.include_all_proxies" type="checkbox" class="rounded border-slate-300" />
          动态纳入代理节点（按方案排序顺序加入）
        </label>

        <div v-if="form.include_all_proxies" class="space-y-3 rounded-lg border border-slate-200 bg-slate-50/70 p-3">
          <div>
            <label class="mb-1.5 block text-xs font-medium text-slate-700">限定节点来源（全不选 = 全部来源）</label>
            <div class="flex flex-wrap gap-2">
              <button
                type="button"
                class="rounded-md border px-2.5 py-1 text-xs cursor-pointer transition"
                :class="
                  form.include_sources.includes('chains')
                    ? 'border-blue-500 bg-blue-50 text-blue-700'
                    : 'border-slate-300 bg-white text-slate-600'
                "
                @click="toggleSource('chains')"
              >
                链式代理
              </button>
              <button
                type="button"
                class="rounded-md border px-2.5 py-1 text-xs cursor-pointer transition"
                :class="
                  form.include_sources.includes('custom')
                    ? 'border-blue-500 bg-blue-50 text-blue-700'
                    : 'border-slate-300 bg-white text-slate-600'
                "
                @click="toggleSource('custom')"
              >
                自建节点
              </button>
              <button
                v-for="s in subscriptions"
                :key="s.id"
                type="button"
                class="rounded-md border px-2.5 py-1 text-xs cursor-pointer transition"
                :class="
                  form.include_sources.includes(s.id)
                    ? 'border-blue-500 bg-blue-50 text-blue-700'
                    : 'border-slate-300 bg-white text-slate-600'
                "
                @click="toggleSource(s.id)"
              >
                {{ s.name }}
              </button>
            </div>
          </div>

          <div class="grid gap-3 sm:grid-cols-2">
            <div>
              <label class="mb-1 block text-xs font-medium text-slate-700">包含节点正则</label>
              <input v-model="form.filter_regex" type="text" class="input font-mono text-xs" placeholder="港|HK|Hong Kong" />
            </div>
            <div>
              <label class="mb-1 block text-xs font-medium text-slate-700">排除节点正则</label>
              <input v-model="form.exclude_regex" type="text" class="input font-mono text-xs" placeholder="倍率|高倍" />
            </div>
          </div>
        </div>

        <div v-if="form.type !== 'select'" class="grid gap-3 sm:grid-cols-3">
          <div class="sm:col-span-2">
            <label class="mb-1 block text-xs font-medium text-slate-700">测速 URL</label>
            <input v-model="form.url" type="text" class="input font-mono text-xs" />
          </div>
          <div>
            <label class="mb-1 block text-xs font-medium text-slate-700">间隔 (秒)</label>
            <input v-model.number="form.interval" type="number" class="input" />
          </div>
          <div v-if="form.type === 'url-test'">
            <label class="mb-1 block text-xs font-medium text-slate-700">容差 (ms)</label>
            <input v-model.number="form.tolerance" type="number" class="input" />
          </div>
          <div v-if="form.type === 'load-balance'">
            <label class="mb-1 block text-xs font-medium text-slate-700">均衡策略</label>
            <select v-model="form.strategy" class="select w-full">
              <option value="consistent-hashing">consistent-hashing</option>
              <option value="round-robin">round-robin</option>
              <option value="sticky-sessions">sticky-sessions</option>
            </select>
          </div>
        </div>

        <label class="flex items-center gap-2 text-xs text-slate-700 cursor-pointer">
          <input v-model="form.enabled" type="checkbox" class="rounded border-slate-300" />
          启用此策略组
        </label>
      </div>
      <template #footer>
        <button type="button" class="btn btn-secondary" @click="modalOpen = false">取消</button>
        <button type="button" class="btn btn-primary" :disabled="savingGroup" @click="saveGroup">
          {{ savingGroup ? '保存中...' : '保存' }}
        </button>
      </template>
    </Modal>

    <!-- Quick Keyword Tab Modal (e.g. 家宽) -->
    <Modal :open="kwModalOpen" title="新建自定义匹配选项卡" max-width="max-w-lg" @close="kwModalOpen = false">
      <div class="space-y-4">
        <p class="text-xs text-slate-500">
          无需手写正则，直接填想要匹配的字符关键词，自动把所有机场和自建节点中命中的节点聚合成一个独立选项卡。
        </p>

        <div>
          <label class="mb-1.5 block text-xs font-medium text-slate-700">常用预设模板（点击填充）</label>
          <div class="flex flex-wrap gap-1.5">
            <button
              v-for="p in kwPresets"
              :key="p.label"
              type="button"
              class="rounded-md border border-slate-200 bg-slate-50 px-2.5 py-1 text-xs text-slate-700 hover:border-blue-400 hover:bg-blue-50 hover:text-blue-700 cursor-pointer transition"
              @click="applyKwPreset(p)"
            >
              {{ p.label }}
            </button>
          </div>
        </div>

        <div class="grid gap-3 sm:grid-cols-2">
          <div>
            <label class="mb-1 block text-xs font-medium text-slate-700">选项卡名称 *</label>
            <input v-model="kwForm.name" type="text" class="input" placeholder="例如：🏠 家宽节点" />
          </div>
          <div>
            <label class="mb-1 block text-xs font-medium text-slate-700">选项卡模式</label>
            <select v-model="kwForm.type" class="select w-full">
              <option value="select">手动选择 (select)</option>
              <option value="url-test">自动测速 (url-test)</option>
              <option value="fallback">故障转移 (fallback)</option>
            </select>
          </div>
        </div>

        <div>
          <label class="mb-1 block text-xs font-medium text-slate-700">匹配字符关键词（用逗号或 | 分隔） *</label>
          <textarea
            v-model="kwForm.keywords"
            rows="3"
            class="input text-xs"
            placeholder="家宽, 住宅, ISP, 家用"
          />
          <p class="mt-1 text-[11px] text-slate-400">
            只要节点名称包含其中任意一个词就会被纳入此选项卡；无命中节点时自动隐藏，不产生空组。
          </p>
        </div>

        <label class="flex items-center gap-2 text-xs text-slate-700 cursor-pointer">
          <input v-model="kwForm.attachToMain" type="checkbox" class="rounded border-slate-300" />
          自动挂载到主选择策略组（如「🚀 节点选择」）中
        </label>
      </div>
      <template #footer>
        <button type="button" class="btn btn-secondary" @click="kwModalOpen = false">取消</button>
        <button type="button" class="btn btn-primary" :disabled="savingKw" @click="createKeywordTab">
          {{ savingKw ? '创建中...' : '创建选项卡' }}
        </button>
      </template>
    </Modal>
  </div>
</template>
