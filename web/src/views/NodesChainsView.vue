<script setup lang="ts">
import { computed, inject, onMounted, ref } from 'vue';
import { ArrowRight, Pencil, Plus, Trash2 } from 'lucide-vue-next';
import { api } from '../api';
import Badge from '../components/Badge.vue';
import Modal from '../components/Modal.vue';
import type { ChainProxyItem, CustomNodeItem, LandingOption } from '../types';

const notify = inject<(text: string, type?: 'success' | 'error' | 'info') => void>('notify')!;

const activeTab = ref<'nodes' | 'chains'>('nodes');
const nodes = ref<CustomNodeItem[]>([]);
const chains = ref<ChainProxyItem[]>([]);
const landingOptions = ref<LandingOption[]>([]);
const dialerGroupOptions = ref<string[]>([]);

// Import modal
const importOpen = ref(false);
const importForm = ref({ content: '', dialer_proxy: '' });
const importing = ref(false);

// Edit custom node modal
const editNodeOpen = ref(false);
const editingNodeId = ref<string | null>(null);
const savingNode = ref(false);
const nodeSearch = ref('');
const nodeForm = ref({
  name: '',
  enabled: true,
  dialer_proxy: '',
  proxy_yaml: '',
});

// Chain proxy modal
const chainOpen = ref(false);
const editingChainId = ref<string | null>(null);
const savingChain = ref(false);
const chainForm = ref({
  name: '',
  landing_key: '',
  dialer_proxy: '',
  enabled: true,
});

const filteredNodes = computed(() => {
  const q = nodeSearch.value.trim().toLowerCase();
  if (!q) return nodes.value;
  return nodes.value.filter(
    (n) =>
      n.name.toLowerCase().includes(q) ||
      String(n.proxy.type || '').toLowerCase().includes(q) ||
      String(n.proxy.server || '').toLowerCase().includes(q) ||
      n.dialer_proxy.toLowerCase().includes(q),
  );
});

const landingMap = computed(() => {
  const m = new Map<string, LandingOption>();
  for (const o of landingOptions.value) m.set(o.key, o);
  return m;
});

async function load() {
  try {
    const [nRes, cRes] = await Promise.all([
      api<{ items: CustomNodeItem[] }>('/api/nodes'),
      api<{
        items: ChainProxyItem[];
        landingOptions: LandingOption[];
        dialerGroupOptions: string[];
      }>('/api/chains'),
    ]);
    nodes.value = nRes.items;
    chains.value = cRes.items;
    landingOptions.value = cRes.landingOptions;
    dialerGroupOptions.value = cRes.dialerGroupOptions;
  } catch (err) {
    notify(err instanceof Error ? err.message : '加载失败', 'error');
  }
}

async function submitImport() {
  importing.value = true;
  try {
    const res = await api<{ imported: number; detectedFormat: string }>('/api/nodes/import', {
      method: 'POST',
      body: importForm.value,
    });
    notify(`成功导入 ${res.imported} 个节点 (${res.detectedFormat})`);
    importOpen.value = false;
    importForm.value = { content: '', dialer_proxy: '' };
    await load();
  } catch (err) {
    notify(err instanceof Error ? err.message : '导入失败', 'error');
  } finally {
    importing.value = false;
  }
}

function toSimpleYaml(obj: Record<string, unknown>, indent = 0): string {
  const pad = ' '.repeat(indent);
  return Object.entries(obj)
    .map(([k, v]) => {
      if (v === null || v === undefined) return `${pad}${k}: null`;
      if (typeof v === 'object' && !Array.isArray(v)) {
        const inner = Object.keys(v as Record<string, unknown>).length;
        return inner === 0 ? `${pad}${k}: {}` : `${pad}${k}:\n${toSimpleYaml(v as Record<string, unknown>, indent + 2)}`;
      }
      if (Array.isArray(v)) {
        return `${pad}${k}: ${JSON.stringify(v)}`;
      }
      if (typeof v === 'string') {
        const needsQuote =
          /[:#{}[\],&*?|\-><!%@`\r\n]|^\s|\s$/.test(v) ||
          v === '' ||
          /^(true|false|null|yes|no|on|off|~)$/i.test(v) ||
          /^-?\d+(\.\d+)?$/.test(v);
        return `${pad}${k}: ${needsQuote ? JSON.stringify(v) : v}`;
      }
      return `${pad}${k}: ${String(v)}`;
    })
    .join('\n');
}

function openEditNode(item: CustomNodeItem) {
  editingNodeId.value = item.id;
  nodeForm.value = {
    name: item.name,
    enabled: item.enabled,
    dialer_proxy: item.dialer_proxy,
    proxy_yaml: toSimpleYaml(item.proxy),
  };
  editNodeOpen.value = true;
}

async function saveNode() {
  if (!editingNodeId.value) return;
  savingNode.value = true;
  try {
    await api(`/api/nodes/${editingNodeId.value}`, {
      method: 'PUT',
      body: nodeForm.value,
    });
    notify('节点已更新');
    editNodeOpen.value = false;
    await load();
  } catch (err) {
    notify(err instanceof Error ? err.message : '更新失败', 'error');
  } finally {
    savingNode.value = false;
  }
}

async function toggleNode(item: CustomNodeItem) {
  try {
    await api(`/api/nodes/${item.id}`, {
      method: 'PUT',
      body: { enabled: !item.enabled },
    });
    await load();
  } catch (err) {
    notify(err instanceof Error ? err.message : '操作失败', 'error');
  }
}

async function deleteNode(item: CustomNodeItem) {
  if (!confirm(`确定删除节点「${item.name}」？`)) return;
  try {
    await api(`/api/nodes/${item.id}`, { method: 'DELETE' });
    notify('已删除');
    await load();
  } catch (err) {
    notify(err instanceof Error ? err.message : '删除失败', 'error');
  }
}

function openCreateChain() {
  editingChainId.value = null;
  const firstLanding = landingOptions.value[0];
  chainForm.value = {
    name: firstLanding ? `🔗 [链式] ${firstLanding.label}` : '',
    landing_key: firstLanding?.key || '',
    dialer_proxy: dialerGroupOptions.value[0] || '',
    enabled: true,
  };
  chainOpen.value = true;
}

function openEditChain(item: ChainProxyItem) {
  editingChainId.value = item.id;
  chainForm.value = {
    name: item.name,
    landing_key: item.landing_key,
    dialer_proxy: item.dialer_proxy,
    enabled: item.enabled,
  };
  chainOpen.value = true;
}

function autoFillChainName() {
  if (!editingChainId.value && !chainForm.value.name) {
    const landing = landingMap.value.get(chainForm.value.landing_key);
    if (landing) {
      chainForm.value.name = `🔗 [链式] ${landing.label}`;
    }
  }
}

async function saveChain() {
  if (!chainForm.value.landing_key || !chainForm.value.dialer_proxy.trim() || !chainForm.value.name.trim()) {
    notify('请完整填写落地节点、前置中转代理与链式节点名称', 'error');
    return;
  }
  savingChain.value = true;
  try {
    if (editingChainId.value) {
      await api(`/api/chains/${editingChainId.value}`, {
        method: 'PUT',
        body: chainForm.value,
      });
      notify('链式代理已更新');
    } else {
      await api('/api/chains', { method: 'POST', body: chainForm.value });
      notify('已创建链式代理');
    }
    chainOpen.value = false;
    await load();
  } catch (err) {
    notify(err instanceof Error ? err.message : '保存失败', 'error');
  } finally {
    savingChain.value = false;
  }
}

async function deleteChain(item: ChainProxyItem) {
  if (!confirm(`确定删除链式代理「${item.name}」？`)) return;
  try {
    await api(`/api/chains/${item.id}`, { method: 'DELETE' });
    notify('已删除');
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
        <h2 class="text-lg font-semibold text-slate-900">自建节点与链式代理</h2>
        <p class="text-xs text-slate-500">支持导入自建分享链接 / YAML，并通过 Mihomo dialer-proxy 轻松组合机场中转 + 纯净落地。</p>
      </div>
      <div class="flex gap-2">
        <button
          v-if="activeTab === 'nodes'"
          type="button"
          class="btn btn-primary btn-sm"
          @click="importOpen = true"
        >
          <Plus class="h-4 w-4" />
          导入自建节点
        </button>
        <button
          v-else
          type="button"
          class="btn btn-primary btn-sm"
          @click="openCreateChain"
        >
          <Plus class="h-4 w-4" />
          新建链式代理
        </button>
      </div>
    </div>

    <!-- Tabs -->
    <div class="flex gap-1 border-b border-slate-200 overflow-x-auto no-scrollbar">
      <button
        type="button"
        class="border-b-2 px-3.5 py-2 text-sm font-medium whitespace-nowrap transition cursor-pointer"
        :class="
          activeTab === 'nodes'
            ? 'border-blue-600 text-blue-700'
            : 'border-transparent text-slate-500 hover:text-slate-800'
        "
        @click="activeTab = 'nodes'"
      >
        自建 / 自定义节点 ({{ nodes.length }})
      </button>
      <button
        type="button"
        class="border-b-2 px-3.5 py-2 text-sm font-medium whitespace-nowrap transition cursor-pointer"
        :class="
          activeTab === 'chains'
            ? 'border-blue-600 text-blue-700'
            : 'border-transparent text-slate-500 hover:text-slate-800'
        "
        @click="activeTab = 'chains'"
      >
        链式代理 dialer-proxy ({{ chains.length }})
      </button>
    </div>

    <!-- Custom Nodes List -->
    <div v-if="activeTab === 'nodes'" class="space-y-3">
      <div v-if="nodes.length > 0" class="flex items-center justify-between gap-2">
        <input
          v-model="nodeSearch"
          type="text"
          class="input max-w-xs py-1.5 text-xs"
          placeholder="搜索节点名 / 协议 / 服务器..."
        />
        <span class="text-xs text-slate-400 shrink-0">{{ filteredNodes.length }} / {{ nodes.length }}</span>
      </div>

      <div v-if="nodes.length === 0" class="card p-10 text-center">
        <p class="text-sm text-slate-500">暂无自建节点，支持批量粘贴 vless / vmess / ss / trojan / hy2 / tuic / anytls / wg 链接或 Clash YAML。</p>
        <button type="button" class="btn btn-primary btn-sm mt-3" @click="importOpen = true">
          <Plus class="h-4 w-4" />
          导入节点
        </button>
      </div>
      <div v-else class="card overflow-hidden">
        <!-- Mobile card list -->
        <div class="divide-y divide-slate-100 md:hidden">
          <div v-for="n in filteredNodes" :key="n.id" class="p-3.5 space-y-2 text-xs" :class="{ 'opacity-60': !n.enabled }">
            <div class="flex items-start justify-between gap-2">
              <div class="min-w-0 space-y-1">
                <div class="font-semibold text-sm text-slate-800 break-words">{{ n.name }}</div>
                <div class="flex flex-wrap items-center gap-1.5">
                  <Badge tone="blue">{{ n.proxy.type }}</Badge>
                  <button type="button" class="cursor-pointer" @click="toggleNode(n)">
                    <Badge :tone="n.enabled ? 'green' : 'neutral'">{{ n.enabled ? '已启用' : '已停用' }}</Badge>
                  </button>
                  <Badge v-if="n.dialer_proxy" tone="amber">经由 {{ n.dialer_proxy }}</Badge>
                </div>
              </div>
              <div class="flex items-center gap-1.5 shrink-0">
                <button type="button" class="btn btn-secondary btn-sm" @click="openEditNode(n)">
                  <Pencil class="h-3.5 w-3.5" />
                </button>
                <button type="button" class="btn btn-danger btn-sm" @click="deleteNode(n)">
                  <Trash2 class="h-3.5 w-3.5" />
                </button>
              </div>
            </div>
            <div class="font-mono text-[11px] text-slate-400 break-all">{{ n.proxy.server }}:{{ n.proxy.port }}</div>
          </div>
        </div>

        <!-- Desktop table -->
        <div class="hidden md:block overflow-x-auto">
          <table class="w-full text-left text-xs">
            <thead class="bg-slate-50 border-b border-slate-200 text-slate-500">
              <tr>
                <th class="px-4 py-2.5 font-medium">节点名称</th>
                <th class="px-4 py-2.5 font-medium">协议</th>
                <th class="px-4 py-2.5 font-medium">服务器</th>
                <th class="px-4 py-2.5 font-medium">直接中转 (dialer-proxy)</th>
                <th class="px-4 py-2.5 font-medium">状态</th>
                <th class="px-4 py-2.5 text-right font-medium">操作</th>
              </tr>
            </thead>
            <tbody class="divide-y divide-slate-100">
              <tr v-for="n in filteredNodes" :key="n.id" class="hover:bg-slate-50/70">
                <td class="px-4 py-3 font-medium text-slate-800">{{ n.name }}</td>
                <td class="px-4 py-3"><Badge tone="blue">{{ n.proxy.type }}</Badge></td>
                <td class="px-4 py-3 font-mono text-slate-500">{{ n.proxy.server }}:{{ n.proxy.port }}</td>
                <td class="px-4 py-3 text-slate-600">
                  <Badge v-if="n.dialer_proxy" tone="amber">{{ n.dialer_proxy }}</Badge>
                  <span v-else class="text-slate-400">直连</span>
                </td>
                <td class="px-4 py-3">
                  <button type="button" class="cursor-pointer" @click="toggleNode(n)">
                    <Badge :tone="n.enabled ? 'green' : 'neutral'">
                      {{ n.enabled ? '已启用' : '已停用' }}
                    </Badge>
                  </button>
                </td>
                <td class="px-4 py-3 text-right space-x-1.5 whitespace-nowrap">
                  <button type="button" class="btn btn-secondary btn-sm" @click="openEditNode(n)">
                    <Pencil class="h-3.5 w-3.5" />
                  </button>
                  <button type="button" class="btn btn-danger btn-sm" @click="deleteNode(n)">
                    <Trash2 class="h-3.5 w-3.5" />
                  </button>
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      </div>
    </div>

    <!-- Chain Proxies List -->
    <div v-else class="space-y-3">
      <div class="rounded-xl border border-slate-200 bg-white px-4 py-3 text-xs text-slate-600">
        链式代理会基于所选<strong>落地节点</strong>克隆出一个新节点并注入 <code class="rounded bg-slate-100 px-1 py-0.5">dialer-proxy</code>，原落地节点保持直连不变。前置中转既可选某个<strong>策略组</strong>（如「🇭🇰 香港节点」，自动故障切换），也可选某个具体节点。
      </div>

      <div v-if="chains.length === 0" class="card p-10 text-center">
        <p class="text-sm text-slate-500">尚未创建链式代理</p>
        <button type="button" class="btn btn-primary btn-sm mt-3" @click="openCreateChain">
          <Plus class="h-4 w-4" />
          新建链式代理
        </button>
      </div>

      <div v-else class="space-y-3">
        <div v-for="ch in chains" :key="ch.id" class="card p-4 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 overflow-hidden">
          <div class="space-y-1 min-w-0 w-full sm:flex-1">
            <div class="flex items-center gap-2">
              <span class="font-semibold text-sm text-slate-900">{{ ch.name }}</span>
              <Badge :tone="ch.enabled ? 'green' : 'neutral'">{{ ch.enabled ? '已启用' : '已停用' }}</Badge>
            </div>
            <div class="flex flex-wrap items-center gap-2 text-xs text-slate-600">
              <span class="rounded bg-slate-100 px-2 py-0.5 font-medium">前置中转: {{ ch.dialer_proxy }}</span>
              <ArrowRight class="h-3.5 w-3.5 text-slate-400" />
              <span class="rounded bg-blue-50 px-2 py-0.5 text-blue-700 font-medium">
                落地: {{ landingMap.get(ch.landing_key)?.label || ch.landing_key }}
              </span>
            </div>
          </div>
          <div class="flex gap-1.5">
            <button type="button" class="btn btn-secondary btn-sm" @click="openEditChain(ch)">
              <Pencil class="h-3.5 w-3.5" />
            </button>
            <button type="button" class="btn btn-danger btn-sm" @click="deleteChain(ch)">
              <Trash2 class="h-3.5 w-3.5" />
            </button>
          </div>
        </div>
      </div>
    </div>

    <!-- Import Modal -->
    <Modal :open="importOpen" title="导入自建 / 自定义节点" max-width="max-w-2xl" @close="importOpen = false">
      <div class="space-y-4">
        <div>
          <label class="mb-1 block text-xs font-medium text-slate-700">
            粘贴节点分享链接（每行一条）或 Clash proxies YAML
          </label>
          <textarea
            v-model="importForm.content"
            rows="7"
            class="input font-mono text-xs"
            placeholder="vless://uuid@example.com:443?security=reality&sni=www.microsoft.com&fp=chrome&pbk=...#美国落地&#10;hysteria2://pass@example.com:443?sni=example.com#日本Hy2&#10;或者直接粘贴 Clash YAML 节点片段"
          />
        </div>
        <div>
          <label class="mb-1 block text-xs font-medium text-slate-700">可选：直接指定前置代理 (dialer-proxy)</label>
          <input
            v-model="importForm.dialer_proxy"
            list="dialer-suggestions"
            type="text"
            class="input text-xs"
            placeholder="留空则直连；如需保留直连并额外生成链式节点，请在「链式代理」标签页创建"
          />
        </div>
      </div>
      <template #footer>
        <button type="button" class="btn btn-secondary" @click="importOpen = false">取消</button>
        <button type="button" class="btn btn-primary" :disabled="importing" @click="submitImport">
          {{ importing ? '解析导入中...' : '解析并导入' }}
        </button>
      </template>
    </Modal>

    <!-- Edit Custom Node Modal -->
    <Modal :open="editNodeOpen" title="编辑自建节点" max-width="max-w-2xl" @close="editNodeOpen = false">
      <div class="space-y-4">
        <div class="grid gap-3 sm:grid-cols-2">
          <div>
            <label class="mb-1 block text-xs font-medium text-slate-700">节点名称</label>
            <input v-model="nodeForm.name" type="text" class="input" />
          </div>
          <div>
            <label class="mb-1 block text-xs font-medium text-slate-700">前置代理 dialer-proxy（可选）</label>
            <input v-model="nodeForm.dialer_proxy" list="dialer-suggestions" type="text" class="input" placeholder="留空表示直连" />
          </div>
        </div>
        <div>
          <label class="mb-1 block text-xs font-medium text-slate-700">节点完整 YAML 参数（支持任意 Mihomo 扩展字段）</label>
          <textarea v-model="nodeForm.proxy_yaml" rows="10" class="input font-mono text-xs" />
        </div>
        <label class="flex items-center gap-2 text-xs text-slate-700 cursor-pointer">
          <input v-model="nodeForm.enabled" type="checkbox" class="rounded border-slate-300" />
          启用此节点
        </label>
      </div>
      <template #footer>
        <button type="button" class="btn btn-secondary" @click="editNodeOpen = false">取消</button>
        <button type="button" class="btn btn-primary" :disabled="savingNode" @click="saveNode">
          {{ savingNode ? '保存中...' : '保存' }}
        </button>
      </template>
    </Modal>

    <!-- Chain Proxy Modal -->
    <Modal
      :open="chainOpen"
      :title="editingChainId ? '编辑链式代理' : '新建链式代理'"
      max-width="max-w-lg"
      @close="chainOpen = false"
    >
      <div class="space-y-4">
        <div v-if="landingOptions.length === 0" class="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-800">
          当前还没有可用的落地节点，请先在「自建节点」导入落地机，或在「机场订阅」同步机场节点。
        </div>
        <div>
          <label class="mb-1 block text-xs font-medium text-slate-700">落地节点 *</label>
          <select v-model="chainForm.landing_key" class="select w-full" @change="autoFillChainName">
            <option value="" disabled>请选择落地节点</option>
            <option v-for="opt in landingOptions" :key="opt.key" :value="opt.key">
              {{ opt.label.startsWith(`[${opt.group}]`) ? opt.label : `[${opt.group}] ${opt.label}` }} ({{ opt.type }})
            </option>
          </select>
        </div>

        <div>
          <label class="mb-1 block text-xs font-medium text-slate-700">前置中转代理 (dialer-proxy) *</label>
          <input
            v-model="chainForm.dialer_proxy"
            list="dialer-suggestions"
            type="text"
            class="input"
            placeholder="选择或输入策略组名/节点名，例如：🇭🇰 香港节点"
          />
          <p class="mt-1 text-[11px] text-slate-400">推荐填策略组名（如 🇭🇰 香港节点 / ♻️ 自动选择），中转异常时自动切换。</p>
        </div>

        <div>
          <label class="mb-1 block text-xs font-medium text-slate-700">生成的链式节点名称 *</label>
          <input v-model="chainForm.name" type="text" class="input" placeholder="例如：🔗 [链式] 美国住宅落地" />
        </div>

        <label class="flex items-center gap-2 text-xs text-slate-700 cursor-pointer">
          <input v-model="chainForm.enabled" type="checkbox" class="rounded border-slate-300" />
          启用此链式代理
        </label>
      </div>
      <template #footer>
        <button type="button" class="btn btn-secondary" @click="chainOpen = false">取消</button>
        <button type="button" class="btn btn-primary" :disabled="savingChain || landingOptions.length === 0" @click="saveChain">
          {{ savingChain ? '保存中...' : '保存' }}
        </button>
      </template>
    </Modal>

    <datalist id="dialer-suggestions">
      <option v-for="g in dialerGroupOptions" :key="g" :value="g" />
      <option v-for="opt in landingOptions" :key="opt.key" :value="opt.label" />
    </datalist>
  </div>
</template>
