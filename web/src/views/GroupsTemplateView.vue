<script setup lang="ts">
import { inject, onMounted, ref } from 'vue';
import { ArrowDown, ArrowUp, Pencil, Plus, RotateCcw, Save, Trash2 } from 'lucide-vue-next';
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

async function saveGroup() {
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

  try {
    if (editingId.value) {
      await api(`/api/groups/${editingId.value}`, { method: 'PUT', body: payload });
      notify('策略组已更新');
    } else {
      await api('/api/groups', { method: 'POST', body: payload });
      notify('策略组已创建');
    }
    modalOpen.value = false;
    await load();
  } catch (err) {
    notify(err instanceof Error ? err.message : '保存失败', 'error');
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
      <div class="flex gap-2">
        <button v-if="activeTab === 'groups'" type="button" class="btn btn-primary btn-sm" @click="openCreate">
          <Plus class="h-4 w-4" />
          新建策略组
        </button>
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

    <div class="flex gap-1 border-b border-slate-200">
      <button
        type="button"
        class="border-b-2 px-4 py-2 text-sm font-medium transition cursor-pointer"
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
        class="border-b-2 px-4 py-2 text-sm font-medium transition cursor-pointer"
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
      <div class="overflow-x-auto">
        <table class="w-full text-left text-xs">
          <thead class="bg-slate-50 border-b border-slate-200 text-slate-500">
            <tr>
              <th class="px-3 py-2.5 font-medium">顺序</th>
              <th class="px-3 py-2.5 font-medium">名称</th>
              <th class="px-3 py-2.5 font-medium">类型</th>
              <th class="px-3 py-2.5 font-medium">包含规则</th>
              <th class="px-3 py-2.5 text-right font-medium">操作</th>
            </tr>
          </thead>
          <tbody class="divide-y divide-slate-100">
            <tr v-for="(g, idx) in groups" :key="g.id" :class="{ 'opacity-50': !g.enabled }">
              <td class="px-3 py-2.5 whitespace-nowrap">
                <button type="button" class="p-1 text-slate-400 hover:text-slate-700 cursor-pointer" :disabled="idx === 0" @click="moveGroup(idx, -1)">
                  <ArrowUp class="h-3.5 w-3.5" />
                </button>
                <button type="button" class="p-1 text-slate-400 hover:text-slate-700 cursor-pointer" :disabled="idx === groups.length - 1" @click="moveGroup(idx, 1)">
                  <ArrowDown class="h-3.5 w-3.5" />
                </button>
              </td>
              <td class="px-3 py-2.5 font-medium text-slate-800">{{ g.name }}</td>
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
        <button type="button" class="btn btn-primary" @click="saveGroup">保存</button>
      </template>
    </Modal>
  </div>
</template>
