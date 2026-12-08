<script setup lang="ts">
import { computed, inject, onMounted, ref, watch } from 'vue';
import {
  AlertTriangle,
  ArrowDown,
  ArrowRight,
  ArrowUp,
  CheckCircle2,
  ChevronDown,
  Download,
  Eye,
  Pencil,
  Play,
  Plus,
  RefreshCw,
  Search,
  Sparkles,
  Trash2,
  Upload,
} from 'lucide-vue-next';
import { api, formatTime } from '../api';
import Badge from '../components/Badge.vue';
import Modal from '../components/Modal.vue';
import type {
  CustomRuleItem,
  ProfileItem,
  ProxyGroupItem,
  RulePipelineStage,
  RulesetCatalogItem,
  RulesetItem,
  RuleSimulationResult,
} from '../types';

const notify = inject<(text: string, type?: 'success' | 'error' | 'info') => void>('notify')!;

const activeTab = ref<'visual' | 'rulesets' | 'custom'>('visual');
const rulesets = ref<RulesetItem[]>([]);
const customRules = ref<CustomRuleItem[]>([]);
const groups = ref<ProxyGroupItem[]>([]);
const profiles = ref<ProfileItem[]>([]);
const syncingId = ref<string | null>(null);
const syncingAll = ref(false);

// Visual Pipeline & Simulator state
const selectedProfileId = ref('');
const pipelineStages = ref<RulePipelineStage[]>([]);
const pipelineStats = ref({ totalEffectiveRules: 0, totalShadowedRules: 0 });
const pipelineLoading = ref(false);
const expandedShadowStage = ref<string | null>(null);
const simQuery = ref('');
const simLoading = ref(false);
const simResult = ref<RuleSimulationResult | null>(null);

const quickTestSamples = [
  'api.openai.com',
  'claude.ai',
  'github.com',
  'youtube.com',
  '192.168.1.1',
  '114.114.114.114',
];

// Preset Catalog Modal
const catalogOpen = ref(false);
const catalogItems = ref<RulesetCatalogItem[]>([]);
const catalogCategory = ref('全部');
const catalogAddingKey = ref<string | null>(null);
const catalogTargets = ref<Record<string, string>>({});

const catalogCategories = computed(() => {
  const cats = new Set<string>(['全部']);
  for (const item of catalogItems.value) cats.add(item.category);
  return Array.from(cats);
});

const filteredCatalog = computed(() => {
  if (catalogCategory.value === '全部') return catalogItems.value;
  return catalogItems.value.filter((i) => i.category === catalogCategory.value);
});

const targetOptions = computed(() => [
  'DIRECT',
  'REJECT',
  ...groups.value.filter((g) => g.enabled).map((g) => g.name),
]);

// Ruleset modal
const rsModalOpen = ref(false);
const editingRsId = ref<string | null>(null);
const savingRs = ref(false);
const rsSearch = ref('');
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
const addingRule = ref(false);
const crSearch = ref('');
const quickRule = ref({
  rule_type: 'DOMAIN-SUFFIX',
  payload: '',
  target: 'DIRECT',
  no_resolve: false,
  position: 'top' as 'top' | 'bottom',
  comment: '',
});

// Edit custom rule modal
const editCrOpen = ref(false);
const editingCrId = ref<string | null>(null);
const savingCr = ref(false);
const editCrForm = ref({
  rule_type: 'DOMAIN-SUFFIX',
  payload: '',
  target: 'DIRECT',
  no_resolve: false,
  position: 'top' as 'top' | 'bottom',
  comment: '',
  enabled: true,
});

const filteredRulesets = computed(() => {
  const q = rsSearch.value.trim().toLowerCase();
  if (!q) return rulesets.value;
  return rulesets.value.filter(
    (rs) =>
      rs.name.toLowerCase().includes(q) ||
      rs.target.toLowerCase().includes(q) ||
      rs.url.toLowerCase().includes(q),
  );
});

const filteredCustomRules = computed(() => {
  const q = crSearch.value.trim().toLowerCase();
  if (!q) return customRules.value;
  return customRules.value.filter(
    (cr) =>
      cr.rule_type.toLowerCase().includes(q) ||
      cr.payload.toLowerCase().includes(q) ||
      cr.target.toLowerCase().includes(q) ||
      cr.comment.toLowerCase().includes(q),
  );
});

// Import custom rules modal (paste or file upload, append or replace)
const bulkOpen = ref(false);
const bulkText = ref('');
const bulkMode = ref<'append' | 'replace'>('append');
const bulkPosition = ref<'top' | 'bottom'>('top');
const bulkImporting = ref(false);
const ruleFileInput = ref<HTMLInputElement | null>(null);

// Subconverter .ini import modal
const iniOpen = ref(false);
const iniText = ref('');
const iniReplaceGroups = ref(true);
const iniReplaceRules = ref(true);
const iniSyncNow = ref(true);
const iniImporting = ref(false);
const iniFileInput = ref<HTMLInputElement | null>(null);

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
  'AND',
  'OR',
  'NOT',
];

async function load() {
  try {
    const [rsRes, crRes, gRes, pRes] = await Promise.all([
      api<{ items: RulesetItem[] }>('/api/rulesets'),
      api<{ items: CustomRuleItem[] }>('/api/custom-rules'),
      api<{ items: ProxyGroupItem[] }>('/api/groups'),
      api<{ items: ProfileItem[] }>('/api/profiles'),
    ]);
    rulesets.value = rsRes.items;
    customRules.value = crRes.items;
    groups.value = gRes.items;
    profiles.value = pRes.items;
    if (
      pRes.items.length > 0 &&
      (!selectedProfileId.value || !pRes.items.some((p) => p.id === selectedProfileId.value))
    ) {
      selectedProfileId.value = pRes.items[0].id;
    } else if (pRes.items.length === 0) {
      selectedProfileId.value = '';
    }
    if (selectedProfileId.value) {
      await loadPipeline();
    }
  } catch (err) {
    notify(err instanceof Error ? err.message : '加载失败', 'error');
  }
}

async function loadPipeline() {
  if (!selectedProfileId.value) return;
  pipelineLoading.value = true;
  try {
    const res = await api<{
      stages: RulePipelineStage[];
      totalEffectiveRules: number;
      totalShadowedRules: number;
    }>(`/api/profiles/${selectedProfileId.value}/rule-pipeline`);
    pipelineStages.value = res.stages;
    pipelineStats.value = {
      totalEffectiveRules: res.totalEffectiveRules,
      totalShadowedRules: res.totalShadowedRules,
    };
  } catch (err) {
    notify(err instanceof Error ? err.message : '加载规则流水线失败', 'error');
  } finally {
    pipelineLoading.value = false;
  }
}

watch(selectedProfileId, () => {
  simResult.value = null;
  loadPipeline();
});

async function runSimulation(sample?: string) {
  if (sample) simQuery.value = sample;
  const q = simQuery.value.trim();
  if (!q || !selectedProfileId.value) return;
  simLoading.value = true;
  try {
    simResult.value = await api<RuleSimulationResult>(
      `/api/profiles/${selectedProfileId.value}/simulate-rule`,
      { method: 'POST', body: { query: q } },
    );
  } catch (err) {
    notify(err instanceof Error ? err.message : '模拟匹配失败', 'error');
  } finally {
    simLoading.value = false;
  }
}

function getSimStepForStage(stageId: string) {
  return simResult.value?.steps.find((s) => s.stageId === stageId) || null;
}

async function movePipelineStage(idx: number, delta: number) {
  const nonMatchCount = pipelineStages.value.filter((s) => s.kind !== 'match').length;
  const targetIdx = idx + delta;
  if (idx < 0 || idx >= nonMatchCount || targetIdx < 0 || targetIdx >= nonMatchCount) return;

  const prev = [...pipelineStages.value];
  const movable = pipelineStages.value.slice(0, nonMatchCount);
  const rest = pipelineStages.value.slice(nonMatchCount);
  const [moved] = movable.splice(idx, 1);
  movable.splice(targetIdx, 0, moved);
  pipelineStages.value = [...movable, ...rest];

  const flattenedKeys = movable.flatMap((s) => s.itemKeys);
  try {
    await api('/api/rule-pipeline/reorder', {
      method: 'PUT',
      body: { itemKeys: flattenedKeys },
    });
    simResult.value = null;
    await load();
  } catch (err) {
    pipelineStages.value = prev;
    notify(err instanceof Error ? err.message : '流水线重排失败', 'error');
  }
}

function handleIniFileUpload(e: Event) {
  const input = e.target as HTMLInputElement;
  const file = input.files?.[0];
  if (!file) return;
  file.text().then((txt) => {
    iniText.value = txt;
    notify(`已读取模板文件「${file.name}」`);
  });
  input.value = '';
}

async function submitIniImport() {
  if (!iniText.value.trim()) {
    notify('请粘贴或选择 .ini 文件', 'error');
    return;
  }
  if (
    (iniReplaceGroups.value || iniReplaceRules.value) &&
    !confirm('导入将覆盖已勾选替换的策略组/规则集与自定义规则，确定继续？')
  ) {
    return;
  }
  iniImporting.value = true;
  try {
    const res = await api<{
      importedGroups: number;
      importedCustomRules: number;
      importedRulesets: number;
      finalTarget: string | null;
      warnings: string[];
      sync: { ok: number; total: number; failed: string[] } | null;
    }>('/api/rulesets/import-ini', {
      method: 'POST',
      body: {
        content: iniText.value,
        replaceGroups: iniReplaceGroups.value,
        replaceRules: iniReplaceRules.value,
        syncNow: iniSyncNow.value,
      },
    });
    const syncMsg = res.sync ? `，远程规则集同步 ${res.sync.ok}/${res.sync.total} 成功` : '';
    notify(
      `导入完成：${res.importedGroups} 个策略组、${res.importedCustomRules} 条内联规则、${res.importedRulesets} 个远程规则集${syncMsg}`,
    );
    iniOpen.value = false;
    iniText.value = '';
    simResult.value = null;
    await load();
  } catch (err) {
    notify(err instanceof Error ? err.message : '导入 .ini 失败', 'error');
  } finally {
    iniImporting.value = false;
  }
}

// --- Preset Catalog ---

async function openCatalog() {
  catalogOpen.value = true;
  try {
    const res = await api<{ items: RulesetCatalogItem[] }>('/api/rulesets/catalog');
    catalogItems.value = res.items;
    const targets: Record<string, string> = {};
    for (const item of res.items) {
      targets[item.key] = item.defaultTarget;
    }
    catalogTargets.value = targets;
  } catch (err) {
    notify(err instanceof Error ? err.message : '加载精选目录失败', 'error');
  }
}

async function addFromCatalog(item: RulesetCatalogItem) {
  catalogAddingKey.value = item.key;
  try {
    const target = catalogTargets.value[item.key] || item.defaultTarget;
    const res = await api<{ sync?: { ok: boolean; ruleCount: number; error?: string } }>(
      '/api/rulesets',
      {
        method: 'POST',
        body: {
          name: item.name,
          url: item.url,
          target,
          format: item.format,
          enabled: true,
          use_mirror: true,
          no_resolve: item.noResolve,
          syncNow: true,
        },
      },
    );
    item.alreadyAdded = true;
    if (res.sync?.ok) {
      notify(`已添加「${item.name}」并同步 ${res.sync.ruleCount} 条规则`);
    } else {
      notify(`已添加「${item.name}」（同步提示：${res.sync?.error || '请稍后重试'}）`, 'info');
    }
    await load();
  } catch (err) {
    notify(err instanceof Error ? err.message : '添加失败', 'error');
  } finally {
    catalogAddingKey.value = null;
  }
}

// --- Remote Rulesets CRUD ---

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
  if (!rsForm.value.name.trim() || !rsForm.value.url.trim() || !rsForm.value.target.trim()) {
    notify('请填写名称、规则集 URL 和策略目标', 'error');
    return;
  }
  savingRs.value = true;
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
  } finally {
    savingRs.value = false;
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
    await loadPipeline();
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

// --- Custom Rules CRUD + Import/Export ---

async function addCustomRule() {
  if (!quickRule.value.payload.trim()) return;
  addingRule.value = true;
  try {
    await api('/api/custom-rules', { method: 'POST', body: quickRule.value });
    const posLabel = quickRule.value.position === 'bottom' ? '兜底前' : '置顶';
    quickRule.value.payload = '';
    quickRule.value.comment = '';
    notify(`已添加${posLabel}自定义规则`);
    await load();
  } catch (err) {
    notify(err instanceof Error ? err.message : '添加失败', 'error');
  } finally {
    addingRule.value = false;
  }
}

function openEditCustomRule(item: CustomRuleItem) {
  editingCrId.value = item.id;
  editCrForm.value = {
    rule_type: item.rule_type,
    payload: item.payload,
    target: item.target,
    no_resolve: item.no_resolve,
    position: item.position,
    comment: item.comment,
    enabled: item.enabled,
  };
  editCrOpen.value = true;
}

async function saveEditCustomRule() {
  if (!editingCrId.value) return;
  if (!editCrForm.value.payload.trim() || !editCrForm.value.target.trim()) {
    notify('请填写匹配内容和策略目标', 'error');
    return;
  }
  savingCr.value = true;
  try {
    await api(`/api/custom-rules/${editingCrId.value}`, {
      method: 'PUT',
      body: editCrForm.value,
    });
    notify('自定义规则已更新');
    editCrOpen.value = false;
    await load();
  } catch (err) {
    notify(err instanceof Error ? err.message : '更新失败', 'error');
  } finally {
    savingCr.value = false;
  }
}

function handleRuleFileUpload(e: Event) {
  const input = e.target as HTMLInputElement;
  const file = input.files?.[0];
  if (!file) return;
  file.text().then((txt) => {
    bulkText.value = txt;
    notify(`已读取文件「${file.name}」，请确认模式后点击导入`);
  });
  input.value = '';
}

async function submitBulkRules() {
  if (!bulkText.value.trim()) {
    notify('请粘贴规则内容或选择本地文件', 'error');
    return;
  }
  if (
    bulkMode.value === 'replace' &&
    !confirm(`替换模式会清空现有「${bulkPosition.value === 'bottom' ? '兜底前' : '置顶'}」位置的自定义规则，确定继续？`)
  ) {
    return;
  }
  bulkImporting.value = true;
  try {
    const res = await api<{ added: number; skipped: number }>('/api/custom-rules/bulk', {
      method: 'POST',
      body: { text: bulkText.value, mode: bulkMode.value, position: bulkPosition.value },
    });
    notify(
      `成功导入 ${res.added} 条规则${res.skipped > 0 ? `（跳过 ${res.skipped} 条无效/注释行）` : ''}`,
    );
    bulkText.value = '';
    bulkOpen.value = false;
    await load();
  } catch (err) {
    notify(err instanceof Error ? err.message : '导入失败', 'error');
  } finally {
    bulkImporting.value = false;
  }
}

function exportCustomRules(format: 'yaml' | 'txt') {
  window.location.href = `/api/custom-rules/export?format=${format}`;
}

function exportComposedRules(format: 'yaml' | 'txt') {
  if (!selectedProfileId.value) return;
  window.location.href = `/api/profiles/${selectedProfileId.value}/export-rules?format=${format}`;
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
    await loadPipeline();
  } catch (err) {
    customRules.value = prev;
    notify(err instanceof Error ? err.message : '排序保存失败', 'error');
  }
}

async function toggleCustomRulePosition(item: CustomRuleItem) {
  try {
    const nextPos = item.position === 'bottom' ? 'top' : 'bottom';
    await api(`/api/custom-rules/${item.id}`, { method: 'PUT', body: { position: nextPos } });
    await load();
  } catch (err) {
    notify(err instanceof Error ? err.message : '切换位置失败', 'error');
  }
}

async function deleteCustomRule(item: CustomRuleItem) {
  if (!confirm(`确定删除规则「${item.rule_type},${item.payload} → ${item.target}」？`)) return;
  try {
    await api(`/api/custom-rules/${item.id}`, { method: 'DELETE' });
    notify('规则已删除');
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
        <h2 class="text-lg font-semibold text-slate-900">规则集与自定义规则</h2>
        <p class="text-xs text-slate-500">支持图形化规则匹配测试、一键添加精选规则集（含去广告）及 YAML/TXT 规则导入导出。</p>
      </div>
      <div class="flex flex-wrap gap-2">
        <button type="button" class="btn btn-secondary btn-sm" @click="iniOpen = true">
          <Upload class="h-3.5 w-3.5" />
          导入 .ini 模板
        </button>
        <template v-if="activeTab === 'visual'">
          <button type="button" class="btn btn-secondary btn-sm" @click="exportComposedRules('yaml')">
            <Download class="h-3.5 w-3.5" />
            导出完整规则 YAML
          </button>
          <button type="button" class="btn btn-secondary btn-sm" @click="loadPipeline">
            <RefreshCw class="h-3.5 w-3.5" :class="{ 'animate-spin': pipelineLoading }" />
            刷新流水线
          </button>
        </template>
        <template v-else-if="activeTab === 'rulesets'">
          <button type="button" class="btn btn-secondary btn-sm" @click="openCatalog">
            <Sparkles class="h-3.5 w-3.5" />
            精选规则集库（去广告/AI/流媒体）
          </button>
          <button type="button" class="btn btn-secondary btn-sm" :disabled="syncingAll" @click="syncAllRs">
            <RefreshCw class="h-3.5 w-3.5" :class="{ 'animate-spin': syncingAll }" />
            全部拉取
          </button>
          <button type="button" class="btn btn-primary btn-sm" @click="openCreateRs">
            <Plus class="h-4 w-4" />
            自定义 URL
          </button>
        </template>
        <template v-else>
          <button type="button" class="btn btn-secondary btn-sm" @click="exportCustomRules('yaml')">
            <Download class="h-3.5 w-3.5" />
            导出 YAML
          </button>
          <button type="button" class="btn btn-secondary btn-sm" @click="exportCustomRules('txt')">
            <Download class="h-3.5 w-3.5" />
            导出 TXT
          </button>
          <button type="button" class="btn btn-primary btn-sm" @click="bulkOpen = true">
            <Upload class="h-3.5 w-3.5" />
            导入已有规则
          </button>
        </template>
      </div>
    </div>

    <!-- Tabs -->
    <div class="flex gap-1 border-b border-slate-200 overflow-x-auto no-scrollbar">
      <button
        type="button"
        class="border-b-2 px-3.5 py-2 text-sm font-medium whitespace-nowrap transition cursor-pointer"
        :class="
          activeTab === 'visual'
            ? 'border-blue-600 text-blue-700'
            : 'border-transparent text-slate-500 hover:text-slate-800'
        "
        @click="activeTab = 'visual'; loadPipeline()"
      >
        图形化匹配与测试
      </button>
      <button
        type="button"
        class="border-b-2 px-3.5 py-2 text-sm font-medium whitespace-nowrap transition cursor-pointer"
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
        class="border-b-2 px-3.5 py-2 text-sm font-medium whitespace-nowrap transition cursor-pointer"
        :class="
          activeTab === 'custom'
            ? 'border-blue-600 text-blue-700'
            : 'border-transparent text-slate-500 hover:text-slate-800'
        "
        @click="activeTab = 'custom'"
      >
        自定义规则 ({{ customRules.length }})
      </button>
    </div>

    <!-- Tab 1: Visual Pipeline & Live Hit Simulator -->
    <div v-if="activeTab === 'visual'" class="space-y-5">
      <!-- Simulator Input Bar -->
      <div class="card p-4 space-y-3">
        <div class="flex flex-wrap items-center justify-between gap-2">
          <div class="flex items-center gap-2 text-sm font-semibold text-slate-800">
            <Search class="h-4 w-4 text-blue-600" />
            规则命中模拟器（测一下域名/IP 会先命中哪一层）
          </div>
          <div class="flex items-center gap-2 text-xs min-w-0 max-w-full">
            <span class="text-slate-500 shrink-0">测试方案：</span>
            <select v-model="selectedProfileId" class="select py-1 text-xs max-w-full">
              <option v-for="p in profiles" :key="p.id" :value="p.id">{{ p.name }} ({{ p.slug }})</option>
            </select>
          </div>
        </div>

        <form class="flex flex-col sm:flex-row gap-2" @submit.prevent="runSimulation()">
          <input
            v-model="simQuery"
            type="text"
            class="input flex-1 font-mono text-xs"
            placeholder="输入域名、网址、IP 或进程名，例如 api.openai.com"
          />
          <button type="submit" class="btn btn-primary btn-sm shrink-0 w-full sm:w-auto" :disabled="simLoading">
            <Play class="h-3.5 w-3.5" />
            {{ simLoading ? '匹配中...' : '模拟匹配' }}
          </button>
        </form>

        <div class="flex flex-wrap items-center gap-1.5 text-[11px]">
          <span class="text-slate-400">快捷测试：</span>
          <button
            v-for="s in quickTestSamples"
            :key="s"
            type="button"
            class="rounded border border-slate-200 bg-slate-50 px-2 py-0.5 font-mono text-slate-600 hover:border-blue-300 hover:bg-blue-50 hover:text-blue-700 cursor-pointer transition"
            @click="runSimulation(s)"
          >
            {{ s }}
          </button>
        </div>

        <!-- Simulation Result Banner -->
        <div
          v-if="simResult"
          class="rounded-xl border border-emerald-200 bg-emerald-50/70 p-3.5 space-y-2"
        >
          <div class="flex flex-wrap items-center gap-2 text-xs">
            <CheckCircle2 class="h-4 w-4 text-emerald-600 shrink-0" />
            <span class="font-mono font-semibold text-slate-900">{{ simResult.query }}</span>
            <Badge tone="neutral">{{ simResult.queryType }}</Badge>
            <span class="text-slate-600">命中</span>
            <Badge tone="green">{{ simResult.matchedStageName }}</Badge>
            <code class="rounded bg-white px-2 py-0.5 font-mono text-[11px] text-slate-700 border border-emerald-200 break-all">
              {{ simResult.matchedRule }}
            </code>
          </div>
          <div v-if="simResult.routeChain.length > 0" class="flex flex-wrap items-center gap-1.5 text-xs pt-0.5">
            <span class="text-slate-500">路由路径：</span>
            <template v-for="(hop, i) in simResult.routeChain" :key="i">
              <span
                class="rounded-md px-2 py-0.5 font-medium"
                :class="i === 0 ? 'bg-blue-600 text-white' : 'bg-white border border-slate-200 text-slate-700'"
              >
                {{ hop }}
              </span>
              <ArrowRight v-if="i < simResult.routeChain.length - 1" class="h-3.5 w-3.5 text-slate-400" />
            </template>
          </div>
          <div v-if="simResult.skippedDynamicCount > 0" class="text-[11px] text-amber-700 pt-0.5">
            注：扫描过程中跳过了 {{ simResult.skippedDynamicCount }} 条需客户端本地上下文判定的规则（如 GEOIP / GEOSITE / 端口类规则）。
          </div>
        </div>
      </div>

      <!-- Visual Priority Pipeline Flow -->
      <div class="space-y-2">
        <div class="flex flex-wrap items-center justify-between gap-2 px-1">
          <div class="text-xs font-semibold text-slate-700">
            规则自上而下执行流水线（按先后顺序短路匹配，上面命中则不再看下面）
          </div>
          <div class="flex items-center gap-2 text-xs">
            <Badge tone="blue">生效 {{ pipelineStats.totalEffectiveRules.toLocaleString() }} 条</Badge>
            <Badge v-if="pipelineStats.totalShadowedRules > 0" tone="amber">
              去重/被上层覆盖 {{ pipelineStats.totalShadowedRules.toLocaleString() }} 条
            </Badge>
          </div>
        </div>

        <div class="space-y-0">
          <template v-for="(stage, idx) in pipelineStages" :key="stage.id">
            <div
              class="card p-3.5 transition"
              :class="{
                'border-emerald-400 ring-2 ring-emerald-500/20 bg-emerald-50/30':
                  getSimStepForStage(stage.id)?.status === 'matched',
                'opacity-45': getSimStepForStage(stage.id)?.status === 'not_reached',
              }"
            >
              <div class="flex flex-wrap items-center justify-between gap-2">
                <div class="flex flex-wrap items-center gap-2">
                  <span
                    class="flex h-6 w-6 items-center justify-center rounded-full text-xs font-semibold"
                    :class="
                      getSimStepForStage(stage.id)?.status === 'matched'
                        ? 'bg-emerald-600 text-white'
                        : stage.kind === 'custom_rules'
                          ? 'bg-blue-600 text-white'
                          : stage.kind === 'match'
                            ? 'bg-slate-700 text-white'
                            : 'bg-slate-100 text-slate-700'
                    "
                  >
                    {{ idx + 1 }}
                  </span>
                  <span class="text-sm font-semibold text-slate-900 break-words">{{ stage.name }}</span>
                  <Badge :tone="stage.kind === 'custom_rules' ? 'blue' : stage.kind === 'match' ? 'neutral' : 'blue'">
                    → {{ stage.target }}
                  </Badge>
                  <Badge tone="neutral">生效 {{ stage.effectiveRules.toLocaleString() }} 条</Badge>

                  <!-- Sim status pill -->
                  <Badge v-if="getSimStepForStage(stage.id)?.status === 'matched'" tone="green">
                    ✓ 在此层命中（检索第 {{ getSimStepForStage(stage.id)?.checkedCount }} 条）
                  </Badge>
                  <Badge v-else-if="getSimStepForStage(stage.id)?.status === 'skipped'" tone="neutral">
                    已扫描 {{ getSimStepForStage(stage.id)?.checkedCount }} 条 · 未命中
                  </Badge>
                  <Badge v-else-if="getSimStepForStage(stage.id)?.status === 'not_reached'" tone="neutral">
                    已短路跳过
                  </Badge>
                </div>

                <div class="flex items-center gap-1.5">
                  <button
                    v-if="stage.shadowedCount > 0"
                    type="button"
                    class="inline-flex items-center gap-1 rounded-md border border-amber-200 bg-amber-50 px-2 py-0.5 text-xs text-amber-800 hover:bg-amber-100 cursor-pointer"
                    @click="expandedShadowStage = expandedShadowStage === stage.id ? null : stage.id"
                  >
                    <AlertTriangle class="h-3 w-3" />
                    {{ stage.shadowedCount }} 条被上层覆盖
                    <ChevronDown class="h-3 w-3" />
                  </button>
                  <template v-if="stage.kind !== 'match'">
                    <button
                      type="button"
                      class="rounded border border-slate-200 bg-white p-1 text-slate-500 hover:bg-slate-100 hover:text-slate-800 disabled:opacity-35 cursor-pointer"
                      title="提高此规则层优先级（上移）"
                      :disabled="idx === 0"
                      @click="movePipelineStage(idx, -1)"
                    >
                      <ArrowUp class="h-3.5 w-3.5" />
                    </button>
                    <button
                      type="button"
                      class="rounded border border-slate-200 bg-white p-1 text-slate-500 hover:bg-slate-100 hover:text-slate-800 disabled:opacity-35 cursor-pointer"
                      title="降低此规则层优先级（下移）"
                      :disabled="idx >= pipelineStages.filter((s) => s.kind !== 'match').length - 1"
                      @click="movePipelineStage(idx, 1)"
                    >
                      <ArrowDown class="h-3.5 w-3.5" />
                    </button>
                  </template>
                </div>
              </div>

              <!-- Shadowed rules detail -->
              <div
                v-if="expandedShadowStage === stage.id && stage.shadowedSamples.length > 0"
                class="mt-2.5 rounded-lg border border-amber-200 bg-amber-50/50 p-2.5 text-xs space-y-1"
              >
                <div class="font-medium text-amber-900">以下规则因与更靠前的规则重复，已被自动去重（以上层为准）：</div>
                <div
                  v-for="(sh, sIdx) in stage.shadowedSamples"
                  :key="sIdx"
                  class="flex flex-wrap items-center justify-between gap-2 font-mono text-[11px] text-slate-700"
                >
                  <span class="truncate">{{ sh.rule }}</span>
                  <span class="text-amber-700 shrink-0">已被「{{ sh.overriddenBy }}」优先命中</span>
                </div>
              </div>

              <!-- Matched rule highlight or sample preview -->
              <div
                v-if="getSimStepForStage(stage.id)?.matchedRule"
                class="mt-2 rounded-md border border-emerald-200 bg-white px-2.5 py-1.5 font-mono text-xs text-emerald-800"
              >
                命中规则：{{ getSimStepForStage(stage.id)?.matchedRule }}
              </div>
              <div
                v-else-if="stage.sampleRules.length > 0 && stage.kind !== 'match'"
                class="mt-2 flex flex-wrap gap-1.5"
              >
                <code
                  v-for="(r, rIdx) in stage.sampleRules.slice(0, 3)"
                  :key="rIdx"
                  class="rounded bg-slate-50 border border-slate-200 px-1.5 py-0.5 font-mono text-[11px] text-slate-500 max-w-full truncate"
                >
                  {{ r }}
                </code>
                <span v-if="stage.effectiveRules > 3" class="text-[11px] text-slate-400 self-center">
                  ...共 {{ stage.effectiveRules.toLocaleString() }} 条
                </span>
              </div>
            </div>

            <!-- Connector arrow between stages -->
            <div v-if="idx < pipelineStages.length - 1" class="flex justify-center py-1">
              <div class="h-4 w-0.5 bg-slate-200" />
            </div>
          </template>
        </div>
      </div>
    </div>

    <!-- Tab 2: Remote Rulesets -->
    <div v-else-if="activeTab === 'rulesets'" class="space-y-3">
      <div v-if="rulesets.length > 0" class="flex items-center justify-between gap-2">
        <input
          v-model="rsSearch"
          type="text"
          class="input max-w-xs py-1.5 text-xs"
          placeholder="搜索规则集名称 / 目标 / URL..."
        />
        <span class="text-xs text-slate-400 shrink-0">{{ filteredRulesets.length }} / {{ rulesets.length }}</span>
      </div>

      <div class="card overflow-hidden">
        <!-- Mobile card list -->
        <div class="divide-y divide-slate-100 md:hidden">
          <div v-for="(rs, idx) in filteredRulesets" :key="rs.id" class="p-3.5 space-y-2 text-xs" :class="{ 'opacity-60': !rs.enabled }">
            <div class="flex items-start justify-between gap-2">
              <div class="min-w-0 space-y-1">
                <div class="flex flex-wrap items-center gap-1.5">
                  <span class="font-semibold text-sm text-slate-900 break-words">{{ rs.name }}</span>
                  <Badge tone="blue">{{ rs.target }}</Badge>
                </div>
                <div class="font-mono text-[11px] text-slate-400 break-all line-clamp-2">{{ rs.url }}</div>
              </div>
              <button type="button" class="cursor-pointer shrink-0" @click="toggleRs(rs)">
                <Badge :tone="!rs.enabled ? 'neutral' : rs.last_status === 'ok' ? 'green' : rs.last_status === 'error' ? 'red' : 'amber'">
                  {{ !rs.enabled ? '停用' : rs.last_status === 'ok' ? '已缓存' : rs.last_status === 'error' ? '失败' : '未拉取' }}
                </Badge>
              </button>
            </div>
            <div class="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[11px] text-slate-500">
              <span>{{ rs.rule_count.toLocaleString() }} 条规则</span>
              <span>更新：{{ formatTime(rs.last_sync_at) }}</span>
            </div>
            <div v-if="rs.last_error" class="text-[11px] text-rose-600 break-words">{{ rs.last_error }}</div>
            <div class="flex items-center justify-between pt-1.5 border-t border-slate-100">
              <div v-if="!rsSearch.trim()" class="flex items-center gap-1">
                <button type="button" class="rounded border border-slate-200 p-1.5 text-slate-500 disabled:opacity-35 cursor-pointer" :disabled="idx === 0" @click="moveRs(idx, -1)">
                  <ArrowUp class="h-3.5 w-3.5" />
                </button>
                <button type="button" class="rounded border border-slate-200 p-1.5 text-slate-500 disabled:opacity-35 cursor-pointer" :disabled="idx === rulesets.length - 1" @click="moveRs(idx, 1)">
                  <ArrowDown class="h-3.5 w-3.5" />
                </button>
              </div>
              <span v-else class="text-[11px] text-slate-400">搜索中暂停排序</span>
              <div class="flex items-center gap-1.5">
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
              </div>
            </div>
          </div>
        </div>

        <!-- Desktop table -->
        <div class="hidden md:block overflow-x-auto">
          <table class="w-full text-left text-xs">
            <thead class="bg-slate-50 border-b border-slate-200 text-slate-500">
              <tr>
                <th class="px-3 py-2.5 font-medium">优先级顺序</th>
                <th class="px-3 py-2.5 font-medium">名称</th>
                <th class="px-3 py-2.5 font-medium">命中策略</th>
                <th class="px-3 py-2.5 font-medium">缓存条数</th>
                <th class="px-3 py-2.5 font-medium">状态 / 更新</th>
                <th class="px-3 py-2.5 text-right font-medium">操作</th>
              </tr>
            </thead>
            <tbody class="divide-y divide-slate-100">
              <tr v-for="(rs, idx) in filteredRulesets" :key="rs.id" class="hover:bg-slate-50/70" :class="{ 'opacity-55': !rs.enabled }">
                <td class="px-3 py-2.5 whitespace-nowrap">
                  <div v-if="!rsSearch.trim()" class="inline-flex items-center gap-0.5">
                    <button type="button" class="p-1 text-slate-400 hover:text-slate-700 disabled:opacity-35 cursor-pointer" :disabled="idx === 0" @click="moveRs(idx, -1)">
                      <ArrowUp class="h-3.5 w-3.5" />
                    </button>
                    <button type="button" class="p-1 text-slate-400 hover:text-slate-700 disabled:opacity-35 cursor-pointer" :disabled="idx === rulesets.length - 1" @click="moveRs(idx, 1)">
                      <ArrowDown class="h-3.5 w-3.5" />
                    </button>
                  </div>
                  <span v-else class="text-[11px] text-slate-400">-</span>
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
                  <button type="button" class="btn btn-secondary btn-sm" title="立即同步" :disabled="syncingId === rs.id" @click="syncOneRs(rs)">
                    <RefreshCw class="h-3.5 w-3.5" :class="{ 'animate-spin': syncingId === rs.id }" />
                  </button>
                  <button type="button" class="btn btn-secondary btn-sm" title="预览规则" @click="openPreviewRs(rs)">
                    <Eye class="h-3.5 w-3.5" />
                  </button>
                  <button type="button" class="btn btn-secondary btn-sm" title="编辑" @click="openEditRs(rs)">
                    <Pencil class="h-3.5 w-3.5" />
                  </button>
                  <button type="button" class="btn btn-danger btn-sm" title="删除" @click="deleteRs(rs)">
                    <Trash2 class="h-3.5 w-3.5" />
                  </button>
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      </div>
    </div>

    <!-- Tab 3: Custom Rules -->
    <div v-else class="space-y-4">
      <form class="card p-4 grid grid-cols-1 gap-2.5 sm:grid-cols-12 items-end" @submit.prevent="addCustomRule">
        <div class="sm:col-span-3">
          <label class="mb-1 block text-xs font-medium text-slate-700">规则类型</label>
          <select v-model="quickRule.rule_type" class="select w-full">
            <option v-for="t in ruleTypes" :key="t" :value="t">{{ t }}</option>
          </select>
        </div>
        <div class="sm:col-span-4">
          <label class="mb-1 block text-xs font-medium text-slate-700">匹配内容</label>
          <input v-model="quickRule.payload" type="text" class="input font-mono text-xs" placeholder="例如：example.com 或 ((NETWORK,UDP),(DST-PORT,443))" required />
        </div>
        <div class="sm:col-span-3">
          <label class="mb-1 block text-xs font-medium text-slate-700">策略目标</label>
          <input v-model="quickRule.target" list="rule-target-options" type="text" class="input text-xs" required />
        </div>
        <div class="sm:col-span-2">
          <button type="submit" class="btn btn-primary w-full" :disabled="addingRule">
            {{ addingRule ? '添加中...' : '添加规则' }}
          </button>
        </div>
        <div class="sm:col-span-6">
          <input v-model="quickRule.comment" type="text" class="input text-xs" placeholder="备注（可选，例如：公司内网直连）" />
        </div>
        <div class="sm:col-span-3">
          <select v-model="quickRule.position" class="select w-full text-xs">
            <option value="top">位置：置顶（规则集之前）</option>
            <option value="bottom">位置：兜底前（规则集之后）</option>
          </select>
        </div>
        <div class="sm:col-span-3 flex items-center">
          <label class="flex items-center gap-2 text-xs text-slate-600 cursor-pointer">
            <input v-model="quickRule.no_resolve" type="checkbox" class="rounded border-slate-300" />
            IP 附加 no-resolve
          </label>
        </div>
      </form>

      <div v-if="customRules.length > 0" class="flex items-center justify-between gap-2">
        <input
          v-model="crSearch"
          type="text"
          class="input max-w-xs py-1.5 text-xs"
          placeholder="搜索规则内容 / 目标 / 备注..."
        />
        <span class="text-xs text-slate-400 shrink-0">{{ filteredCustomRules.length }} / {{ customRules.length }}</span>
      </div>

      <div class="card overflow-hidden">
        <div v-if="customRules.length === 0" class="p-8 text-center text-sm text-slate-400">
          暂无自定义规则。你可以逐条添加，或点右上角「导入已有规则」直接上传/粘贴你写好的 Clash rules。
        </div>
        <template v-else>
          <!-- Mobile card list -->
          <div class="divide-y divide-slate-100 md:hidden">
            <div v-for="(cr, idx) in filteredCustomRules" :key="cr.id" class="p-3.5 space-y-2 text-xs" :class="{ 'opacity-55': !cr.enabled }">
              <div class="font-mono text-slate-800 break-all">
                {{ cr.rule_type }},{{ cr.payload }}<span v-if="cr.no_resolve" class="text-slate-400">,no-resolve</span>
              </div>
              <div class="flex flex-wrap items-center gap-1.5">
                <Badge tone="blue">→ {{ cr.target }}</Badge>
                <button type="button" class="cursor-pointer" @click="toggleCustomRulePosition(cr)">
                  <Badge :tone="cr.position === 'bottom' ? 'amber' : 'neutral'">
                    {{ cr.position === 'bottom' ? '兜底前' : '置顶' }}
                  </Badge>
                </button>
                <button type="button" class="cursor-pointer" @click="toggleCustomRule(cr)">
                  <Badge :tone="cr.enabled ? 'green' : 'neutral'">{{ cr.enabled ? '启用' : '停用' }}</Badge>
                </button>
              </div>
              <div v-if="cr.comment" class="text-[11px] text-slate-500">{{ cr.comment }}</div>
              <div class="flex items-center justify-between pt-1.5 border-t border-slate-100">
                <div v-if="!crSearch.trim()" class="flex items-center gap-1">
                  <button type="button" class="rounded border border-slate-200 p-1.5 text-slate-500 disabled:opacity-35 cursor-pointer" :disabled="idx === 0" @click="moveCustomRule(idx, -1)">
                    <ArrowUp class="h-3.5 w-3.5" />
                  </button>
                  <button type="button" class="rounded border border-slate-200 p-1.5 text-slate-500 disabled:opacity-35 cursor-pointer" :disabled="idx === customRules.length - 1" @click="moveCustomRule(idx, 1)">
                    <ArrowDown class="h-3.5 w-3.5" />
                  </button>
                </div>
                <span v-else class="text-[11px] text-slate-400">搜索中暂停排序</span>
                <div class="flex items-center gap-1.5">
                  <button type="button" class="btn btn-secondary btn-sm" @click="openEditCustomRule(cr)">
                    <Pencil class="h-3.5 w-3.5" />
                    编辑
                  </button>
                  <button type="button" class="btn btn-danger btn-sm" @click="deleteCustomRule(cr)">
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
                  <th class="px-3 py-2.5 font-medium">位置</th>
                  <th class="px-3 py-2.5 font-medium">规则</th>
                  <th class="px-3 py-2.5 font-medium">策略目标</th>
                  <th class="px-3 py-2.5 font-medium">备注</th>
                  <th class="px-3 py-2.5 font-medium">状态</th>
                  <th class="px-3 py-2.5 text-right font-medium">操作</th>
                </tr>
              </thead>
              <tbody class="divide-y divide-slate-100">
                <tr v-for="(cr, idx) in filteredCustomRules" :key="cr.id" :class="{ 'opacity-50': !cr.enabled }">
                  <td class="px-3 py-2.5 whitespace-nowrap">
                    <template v-if="!crSearch.trim()">
                      <button type="button" class="p-1 text-slate-400 hover:text-slate-700 disabled:opacity-35 cursor-pointer" :disabled="idx === 0" @click="moveCustomRule(idx, -1)">
                        <ArrowUp class="h-3.5 w-3.5" />
                      </button>
                      <button type="button" class="p-1 text-slate-400 hover:text-slate-700 disabled:opacity-35 cursor-pointer" :disabled="idx === customRules.length - 1" @click="moveCustomRule(idx, 1)">
                        <ArrowDown class="h-3.5 w-3.5" />
                      </button>
                    </template>
                    <span v-else class="text-[11px] text-slate-400">-</span>
                  </td>
                  <td class="px-3 py-2.5 whitespace-nowrap">
                    <button type="button" class="cursor-pointer" title="点击切换置顶/兜底前" @click="toggleCustomRulePosition(cr)">
                      <Badge :tone="cr.position === 'bottom' ? 'amber' : 'blue'">
                        {{ cr.position === 'bottom' ? '兜底前' : '置顶' }}
                      </Badge>
                    </button>
                  </td>
                  <td class="px-3 py-2.5 font-mono text-slate-800 break-all max-w-md">
                    {{ cr.rule_type }},{{ cr.payload }}<span v-if="cr.no_resolve" class="text-slate-400">,no-resolve</span>
                  </td>
                  <td class="px-3 py-2.5 whitespace-nowrap"><Badge tone="blue">{{ cr.target }}</Badge></td>
                  <td class="px-3 py-2.5 text-slate-500 max-w-[180px] truncate" :title="cr.comment">{{ cr.comment || '-' }}</td>
                  <td class="px-3 py-2.5 whitespace-nowrap">
                    <button type="button" class="cursor-pointer" @click="toggleCustomRule(cr)">
                      <Badge :tone="cr.enabled ? 'green' : 'neutral'">{{ cr.enabled ? '启用' : '停用' }}</Badge>
                    </button>
                  </td>
                  <td class="px-3 py-2.5 text-right whitespace-nowrap space-x-1">
                    <button type="button" class="btn btn-secondary btn-sm" title="编辑规则" @click="openEditCustomRule(cr)">
                      <Pencil class="h-3.5 w-3.5" />
                    </button>
                    <button type="button" class="btn btn-danger btn-sm" title="删除规则" @click="deleteCustomRule(cr)">
                      <Trash2 class="h-3.5 w-3.5" />
                    </button>
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
        </template>
      </div>
    </div>

    <!-- Preset Ruleset Catalog Modal -->
    <Modal :open="catalogOpen" title="精选规则集库（一键添加）" max-width="max-w-3xl" @close="catalogOpen = false">
      <div class="space-y-4">
        <div class="flex flex-wrap gap-1.5">
          <button
            v-for="cat in catalogCategories"
            :key="cat"
            type="button"
            class="rounded-md border px-2.5 py-1 text-xs cursor-pointer transition"
            :class="
              catalogCategory === cat
                ? 'border-blue-500 bg-blue-50 text-blue-700 font-medium'
                : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-50'
            "
            @click="catalogCategory = cat"
          >
            {{ cat }}
          </button>
        </div>

        <div class="max-h-[55vh] overflow-y-auto divide-y divide-slate-100 rounded-lg border border-slate-200">
          <div
            v-for="item in filteredCatalog"
            :key="item.key"
            class="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 px-3.5 py-3 hover:bg-slate-50/70"
          >
            <div class="min-w-0 flex-1 space-y-0.5">
              <div class="flex flex-wrap items-center gap-1.5">
                <span class="text-xs font-semibold text-slate-800">{{ item.name }}</span>
                <Badge tone="neutral">{{ item.category }}</Badge>
              </div>
              <div class="text-[11px] text-slate-500">{{ item.description }}</div>
            </div>
            <div class="flex items-center gap-2 w-full sm:w-auto sm:shrink-0">
              <input
                v-model="catalogTargets[item.key]"
                list="rule-target-options"
                type="text"
                class="input flex-1 sm:w-32 sm:flex-none py-1 text-xs"
                :disabled="item.alreadyAdded"
              />
              <button
                type="button"
                class="btn btn-sm shrink-0"
                :class="item.alreadyAdded ? 'btn-secondary' : 'btn-primary'"
                :disabled="item.alreadyAdded || catalogAddingKey === item.key"
                @click="addFromCatalog(item)"
              >
                {{ item.alreadyAdded ? '已添加' : catalogAddingKey === item.key ? '同步中...' : '一键添加' }}
              </button>
            </div>
          </div>
        </div>
      </div>
    </Modal>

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
        <button type="button" class="btn btn-primary" :disabled="savingRs" @click="saveRs">
          {{ savingRs ? '保存中...' : '保存' }}
        </button>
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

    <!-- Import Custom Rules Modal -->
    <Modal :open="bulkOpen" title="导入自定义规则（支持 Clash YAML / 纯文本）" max-width="max-w-2xl" @close="bulkOpen = false">
      <div class="space-y-3">
        <div class="flex flex-wrap items-center justify-between gap-2">
          <div class="flex flex-wrap items-center gap-3 text-xs">
            <label class="flex items-center gap-1.5 cursor-pointer">
              <input v-model="bulkMode" type="radio" value="append" />
              追加
            </label>
            <label class="flex items-center gap-1.5 cursor-pointer text-rose-700">
              <input v-model="bulkMode" type="radio" value="replace" />
              覆盖同位置规则
            </label>
            <select v-model="bulkPosition" class="select py-1 text-xs">
              <option value="top">导入到：置顶（规则集前）</option>
              <option value="bottom">导入到：兜底前（规则集后）</option>
            </select>
          </div>
          <button type="button" class="btn btn-secondary btn-sm" @click="ruleFileInput?.click()">
            <Upload class="h-3.5 w-3.5" />
            选择 .yaml / .txt 文件
          </button>
          <input
            ref="ruleFileInput"
            type="file"
            accept=".yaml,.yml,.txt,.list,text/plain"
            class="hidden"
            @change="handleRuleFileUpload"
          />
        </div>
        <textarea
          v-model="bulkText"
          rows="10"
          class="input font-mono text-xs"
          placeholder="支持直接粘贴 Clash 配置文件里的 rules: 块，或逐行粘贴：&#10;rules:&#10;  - DOMAIN-SUFFIX,internal.corp,DIRECT&#10;  - DOMAIN-KEYWORD,claude,🤖 AI 服务&#10;  - IP-CIDR,192.168.100.0/24,DIRECT,no-resolve"
        />
      </div>
      <template #footer>
        <button type="button" class="btn btn-secondary" @click="bulkOpen = false">取消</button>
        <button type="button" class="btn btn-primary" :disabled="bulkImporting" @click="submitBulkRules">
          {{ bulkImporting ? '导入中...' : '开始导入' }}
        </button>
      </template>
    </Modal>

    <!-- Edit Custom Rule Modal -->
    <Modal :open="editCrOpen" title="编辑自定义规则" max-width="max-w-lg" @close="editCrOpen = false">
      <div class="space-y-3.5">
        <div class="grid gap-3 sm:grid-cols-2">
          <div>
            <label class="mb-1 block text-xs font-medium text-slate-700">规则类型 *</label>
            <select v-model="editCrForm.rule_type" class="select w-full">
              <option v-for="t in ruleTypes" :key="t" :value="t">{{ t }}</option>
            </select>
          </div>
          <div>
            <label class="mb-1 block text-xs font-medium text-slate-700">策略目标 *</label>
            <input v-model="editCrForm.target" list="rule-target-options" type="text" class="input text-xs" />
          </div>
        </div>
        <div>
          <label class="mb-1 block text-xs font-medium text-slate-700">匹配内容 *</label>
          <input v-model="editCrForm.payload" type="text" class="input font-mono text-xs" />
        </div>
        <div class="grid gap-3 sm:grid-cols-2">
          <div>
            <label class="mb-1 block text-xs font-medium text-slate-700">位置</label>
            <select v-model="editCrForm.position" class="select w-full text-xs">
              <option value="top">置顶（规则集之前）</option>
              <option value="bottom">兜底前（规则集之后）</option>
            </select>
          </div>
          <div>
            <label class="mb-1 block text-xs font-medium text-slate-700">备注</label>
            <input v-model="editCrForm.comment" type="text" class="input text-xs" placeholder="可选" />
          </div>
        </div>
        <div class="flex flex-wrap gap-5">
          <label class="flex items-center gap-2 text-xs text-slate-700 cursor-pointer">
            <input v-model="editCrForm.no_resolve" type="checkbox" class="rounded border-slate-300" />
            IP 附加 no-resolve
          </label>
          <label class="flex items-center gap-2 text-xs text-slate-700 cursor-pointer">
            <input v-model="editCrForm.enabled" type="checkbox" class="rounded border-slate-300" />
            启用此规则
          </label>
        </div>
      </div>
      <template #footer>
        <button type="button" class="btn btn-secondary" @click="editCrOpen = false">取消</button>
        <button type="button" class="btn btn-primary" :disabled="savingCr" @click="saveEditCustomRule">
          {{ savingCr ? '保存中...' : '保存修改' }}
        </button>
      </template>
    </Modal>

    <!-- Subconverter .ini Template Import Modal -->
    <Modal :open="iniOpen" title="一键导入 subconverter .ini 模板" max-width="max-w-2xl" @close="iniOpen = false">
      <div class="space-y-3.5">
        <p class="text-xs text-slate-500">
          自动解析 <code class="bg-slate-100 px-1 rounded">custom_proxy_group=</code> 与 <code class="bg-slate-100 px-1 rounded">ruleset=</code>，严格保留单条规则与远程规则集的交错顺序，自动将 jsDelivr 与 <code class="bg-slate-100 px-1 rounded">.mrs</code> 转为同目录 <code class="bg-slate-100 px-1 rounded">.yaml</code> 文本源以便全量内联。
        </p>

        <div class="flex flex-wrap items-center justify-between gap-2">
          <div class="flex flex-wrap items-center gap-4 text-xs text-slate-700">
            <label class="flex items-center gap-1.5 cursor-pointer">
              <input v-model="iniReplaceGroups" type="checkbox" class="rounded border-slate-300" />
              替换现有策略组
            </label>
            <label class="flex items-center gap-1.5 cursor-pointer">
              <input v-model="iniReplaceRules" type="checkbox" class="rounded border-slate-300" />
              替换现有规则与规则集
            </label>
            <label class="flex items-center gap-1.5 cursor-pointer">
              <input v-model="iniSyncNow" type="checkbox" class="rounded border-slate-300" />
              导入后立即拉取全部远程规则集
            </label>
          </div>
          <button type="button" class="btn btn-secondary btn-sm" @click="iniFileInput?.click()">
            <Upload class="h-3.5 w-3.5" />
            选择 .ini 文件
          </button>
          <input
            ref="iniFileInput"
            type="file"
            accept=".ini,.txt,text/plain"
            class="hidden"
            @change="handleIniFileUpload"
          />
        </div>

        <textarea
          v-model="iniText"
          rows="11"
          class="input font-mono text-xs"
          placeholder="[custom]&#10;ruleset=全球直连,[]GEOSITE,private&#10;ruleset=全球直连,clash-domain:https://...&#10;...&#10;custom_proxy_group=手动选择`select`[]自动选择`.*"
        />
      </div>
      <template #footer>
        <button type="button" class="btn btn-secondary" @click="iniOpen = false">取消</button>
        <button type="button" class="btn btn-primary" :disabled="iniImporting" @click="submitIniImport">
          {{ iniImporting ? '正在导入并同步...' : '一键导入模板' }}
        </button>
      </template>
    </Modal>

    <datalist id="rule-target-options">
      <option v-for="t in targetOptions" :key="t" :value="t" />
    </datalist>
  </div>
</template>
