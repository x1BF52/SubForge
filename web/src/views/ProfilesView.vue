<script setup lang="ts">
import { computed, inject, onMounted, ref } from 'vue';
import {
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  ArrowUpDown,
  ChevronsDown,
  ChevronsUp,
  Clock,
  Copy,
  Download,
  ExternalLink,
  Eye,
  EyeOff,
  FileCode2,
  GripVertical,
  KeyRound,
  Pencil,
  Pin,
  Plus,
  Power,
  QrCode,
  RefreshCw,
  RotateCcw,
  Save,
  Trash2,
} from 'lucide-vue-next';
import { api, copyToClipboard, formatBytes, formatTime } from '../api';
import Badge from '../components/Badge.vue';
import Modal from '../components/Modal.vue';
import QrModal from '../components/QrModal.vue';
import type {
  ProfileItem,
  ProfileNodeItem,
  ProfileTokenItem,
  ProxyGroupItem,
  RulesetItem,
  SubscriptionItem,
  ValidationIssue,
} from '../types';

const notify = inject<(text: string, type?: 'success' | 'error' | 'info') => void>('notify')!;

const activeTab = ref<'profiles' | 'tokens'>('profiles');
const profiles = ref<ProfileItem[]>([]);
const tokens = ref<ProfileTokenItem[]>([]);
const subscriptions = ref<SubscriptionItem[]>([]);
const groups = ref<ProxyGroupItem[]>([]);
const rulesets = ref<RulesetItem[]>([]);

// Edit Profile modal
const editOpen = ref(false);
const editingId = ref<string | null>(null);
const savingProfile = ref(false);
const form = ref({
  name: '',
  slug: '',
  enabled: true,
  source_ids: [] as string[],
  include_custom_nodes: true,
  include_chains: true,
  include_custom_rules: true,
  node_include_regex: '',
  node_exclude_regex: '',
  auto_sort_mode: 'region_natural' as ProfileItem['auto_sort_mode'],
  ruleset_ids: [] as string[],
  group_ids: [] as string[],
  aggregate_userinfo: true,
  update_interval: 24,
  final_target: '🚀 节点选择',
  custom_base_yaml: '',
  strip_group_emoji: false,
  strip_node_emoji: false,
  force_no_resolve: false,
  force_udp: 'inherit' as 'inherit' | 'true' | 'false',
  dedupe_nodes: false,
});

// Managed Tokens state
const tokenFilterProfileId = ref('all');
const tokenSearch = ref('');
const revealedTokenIds = ref<Record<string, boolean>>({});
const tokenModalOpen = ref(false);
const editingTokenId = ref<string | null>(null);
const savingToken = ref(false);
const tokenForm = ref({
  name: '',
  profile_id: '',
  custom_token: '',
  enabled: true,
  expires_local: '', // yyyy-MM-ddTHH:mm or empty for never
  note: '',
});

// QR Modal
const qrOpen = ref(false);
const qrTitle = ref('');
const qrProfileName = ref('');
const qrMihomoUrl = ref('');
const qrBase64Url = ref('');

// YAML Preview Modal
const previewOpen = ref(false);
const previewTitle = ref('');
const previewData = ref<{
  nodeCount: number;
  groupCount: number;
  ruleCount: number;
  byteLength: number;
  truncated: boolean;
  issues: ValidationIssue[];
  yaml: string;
} | null>(null);

// Node Ordering Modal
const orderOpen = ref(false);
const orderProfile = ref<ProfileItem | null>(null);
const orderNodes = ref<ProfileNodeItem[]>([]);
const orderSourceOrder = ref<string[]>([]);
const orderAutoSort = ref<ProfileItem['auto_sort_mode']>('region_natural');
const orderSearch = ref('');
const orderSourceFilter = ref('all');
const orderDirty = ref(false);
const orderSaving = ref(false);
const dragIndex = ref<number | null>(null);
const dragOverIndex = ref<number | null>(null);

const sourceLabelMap = computed(() => {
  const m = new Map<string, string>();
  m.set('chains', '链式代理');
  m.set('custom', '自建节点');
  for (const s of subscriptions.value) m.set(s.id, s.name);
  return m;
});

const filteredOrderNodes = computed(() => {
  const q = orderSearch.value.trim().toLowerCase();
  const src = orderSourceFilter.value;
  const indexed = orderNodes.value.map((node, fullIdx) => ({ node, fullIdx }));
  return indexed.filter(({ node }) => {
    if (src !== 'all' && node.sourceId !== src) return false;
    if (!q) return true;
    return (
      node.name.toLowerCase().includes(q) ||
      node.sourceName.toLowerCase().includes(q) ||
      node.type.toLowerCase().includes(q)
    );
  });
});

const isOrderFiltered = computed(() => Boolean(orderSearch.value.trim()) || orderSourceFilter.value !== 'all');

function buildSubUrl(p: ProfileItem, format: 'mihomo' | 'base64') {
  const origin = window.location.origin;
  const ext = format === 'base64' ? 'txt' : 'yaml';
  return `${origin}/sub/${p.token}/${p.slug}.${ext}`;
}

function buildClashDeepLink(p: ProfileItem) {
  return `clash://install-config?url=${encodeURIComponent(buildSubUrl(p, 'mihomo'))}&name=${encodeURIComponent(p.name)}`;
}

function buildManagedTokenUrl(
  t: ProfileTokenItem,
  mode: 'path' | 'query',
  format: 'mihomo' | 'base64' = 'mihomo',
) {
  const origin = window.location.origin;
  if (mode === 'query') {
    return format === 'base64'
      ? `${origin}/sub?token=${encodeURIComponent(t.token)}&format=base64`
      : `${origin}/sub?token=${encodeURIComponent(t.token)}`;
  }
  const ext = format === 'base64' ? 'txt' : 'yaml';
  return `${origin}/sub/${t.token}/${t.profile_slug}.${ext}`;
}

function buildManagedClashDeepLink(t: ProfileTokenItem) {
  const url = buildManagedTokenUrl(t, 'path', 'mihomo');
  return `clash://install-config?url=${encodeURIComponent(url)}&name=${encodeURIComponent(`${t.profile_name} (${t.name})`)}`;
}

const tokenCountByProfile = computed(() => {
  const map = new Map<string, number>();
  for (const t of tokens.value) {
    map.set(t.profile_id, (map.get(t.profile_id) || 0) + 1);
  }
  return map;
});

const filteredTokens = computed(() => {
  const q = tokenSearch.value.trim().toLowerCase();
  return tokens.value.filter((t) => {
    if (tokenFilterProfileId.value !== 'all' && t.profile_id !== tokenFilterProfileId.value) {
      return false;
    }
    if (!q) return true;
    return (
      t.name.toLowerCase().includes(q) ||
      t.note.toLowerCase().includes(q) ||
      t.profile_name.toLowerCase().includes(q) ||
      t.token.toLowerCase().includes(q)
    );
  });
});

const finalTargetOptions = computed(() => {
  const names = groups.value.map((g) => g.name);
  const set = new Set<string>([...names, 'DIRECT', 'REJECT']);
  if (form.value.final_target && !set.has(form.value.final_target)) {
    return [form.value.final_target, ...names, 'DIRECT', 'REJECT'];
  }
  return [...names, 'DIRECT', 'REJECT'];
});

function onProfileNameBlur() {
  if (!editingId.value && !form.value.slug.trim() && form.value.name.trim()) {
    const ascii = form.value.name
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9_-]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 32);
    if (ascii) form.value.slug = ascii;
  }
}

function tokenStatus(t: ProfileTokenItem): { label: string; tone: 'green' | 'red' | 'amber' | 'neutral' } {
  if (!t.enabled) return { label: '已停用', tone: 'neutral' };
  if (!t.profile_enabled) return { label: '方案已停用', tone: 'amber' };
  if (t.expires_at && Date.now() >= t.expires_at) return { label: '已过期', tone: 'red' };
  return { label: '生效中', tone: 'green' };
}

function maskToken(token: string): string {
  if (token.length <= 8) return token;
  return `${token.slice(0, 4)}••••${token.slice(-4)}`;
}

function toDatetimeLocalValue(ts: number | null): string {
  if (!ts) return '';
  const d = new Date(ts);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function formatExpiry(ts: number | null): string {
  if (!ts) return '永久有效';
  const d = new Date(ts);
  const pad = (n: number) => String(n).padStart(2, '0');
  const label = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
  return Date.now() >= ts ? `${label} (已过期)` : label;
}

function setTokenExpiryDays(days: number | null) {
  if (days === null) {
    tokenForm.value.expires_local = '';
    return;
  }
  tokenForm.value.expires_local = toDatetimeLocalValue(Date.now() + days * 24 * 3600 * 1000);
}

async function load() {
  try {
    const [pRes, tRes, sRes, gRes, rRes] = await Promise.all([
      api<{ items: ProfileItem[] }>('/api/profiles'),
      api<{ items: ProfileTokenItem[] }>('/api/tokens'),
      api<{ items: SubscriptionItem[] }>('/api/subscriptions'),
      api<{ items: ProxyGroupItem[] }>('/api/groups'),
      api<{ items: RulesetItem[] }>('/api/rulesets'),
    ]);
    profiles.value = pRes.items;
    tokens.value = tRes.items;
    subscriptions.value = sRes.items;
    groups.value = gRes.items;
    rulesets.value = rRes.items;
    if (
      tokenFilterProfileId.value !== 'all' &&
      !pRes.items.some((p) => p.id === tokenFilterProfileId.value)
    ) {
      tokenFilterProfileId.value = 'all';
    }
  } catch (err) {
    notify(err instanceof Error ? err.message : '加载失败', 'error');
  }
}

function openCreate() {
  editingId.value = null;
  form.value = {
    name: '',
    slug: '',
    enabled: true,
    source_ids: [],
    include_custom_nodes: true,
    include_chains: true,
    include_custom_rules: true,
    node_include_regex: '',
    node_exclude_regex: '',
    auto_sort_mode: 'region_natural',
    ruleset_ids: [],
    group_ids: [],
    aggregate_userinfo: true,
    update_interval: 24,
    final_target: groups.value[0]?.name || 'DIRECT',
    custom_base_yaml: '',
    strip_group_emoji: false,
    strip_node_emoji: false,
    force_no_resolve: false,
    force_udp: 'inherit',
    dedupe_nodes: false,
  };
  editOpen.value = true;
}

function openEdit(p: ProfileItem) {
  editingId.value = p.id;
  form.value = {
    name: p.name,
    slug: p.slug,
    enabled: p.enabled,
    source_ids: [...p.source_ids],
    include_custom_nodes: p.include_custom_nodes,
    include_chains: p.include_chains,
    include_custom_rules: p.include_custom_rules !== false,
    node_include_regex: p.node_include_regex || '',
    node_exclude_regex: p.node_exclude_regex || '',
    auto_sort_mode: p.auto_sort_mode,
    ruleset_ids: [...p.ruleset_ids],
    group_ids: [...p.group_ids],
    aggregate_userinfo: p.aggregate_userinfo,
    update_interval: p.update_interval,
    final_target: p.final_target,
    custom_base_yaml: p.custom_base_yaml,
    strip_group_emoji: p.strip_group_emoji,
    strip_node_emoji: p.strip_node_emoji,
    force_no_resolve: p.force_no_resolve,
    force_udp: p.force_udp || 'inherit',
    dedupe_nodes: p.dedupe_nodes,
  };
  editOpen.value = true;
}

function openCreateToken(presetProfileId?: string) {
  editingTokenId.value = null;
  tokenForm.value = {
    name: '',
    profile_id: presetProfileId || profiles.value[0]?.id || '',
    custom_token: '',
    enabled: true,
    expires_local: '',
    note: '',
  };
  tokenModalOpen.value = true;
}

function openEditToken(t: ProfileTokenItem) {
  editingTokenId.value = t.id;
  tokenForm.value = {
    name: t.name,
    profile_id: t.profile_id,
    custom_token: t.token,
    enabled: t.enabled,
    expires_local: toDatetimeLocalValue(t.expires_at),
    note: t.note,
  };
  tokenModalOpen.value = true;
}

async function saveToken() {
  if (!tokenForm.value.name.trim() || !tokenForm.value.profile_id) {
    notify('请填写备注名称并选择绑定方案', 'error');
    return;
  }
  const expiresAt = tokenForm.value.expires_local
    ? new Date(tokenForm.value.expires_local).getTime()
    : null;
  if (expiresAt !== null && Number.isNaN(expiresAt)) {
    notify('过期时间格式无效', 'error');
    return;
  }
  const payload: Record<string, unknown> = {
    name: tokenForm.value.name,
    profile_id: tokenForm.value.profile_id,
    enabled: tokenForm.value.enabled,
    expires_at: expiresAt,
    note: tokenForm.value.note,
  };
  if (tokenForm.value.custom_token.trim()) {
    payload.token = tokenForm.value.custom_token.trim();
  }
  savingToken.value = true;
  try {
    if (editingTokenId.value) {
      await api(`/api/tokens/${editingTokenId.value}`, { method: 'PUT', body: payload });
      notify('Token 配置已更新');
    } else {
      await api('/api/tokens', { method: 'POST', body: payload });
      notify('独立 Token 已签发');
    }
    tokenModalOpen.value = false;
    activeTab.value = 'tokens';
    await load();
  } catch (err) {
    notify(err instanceof Error ? err.message : '保存失败', 'error');
  } finally {
    savingToken.value = false;
  }
}

async function hotSwapTokenProfile(t: ProfileTokenItem, nextProfileId: string) {
  if (!nextProfileId || nextProfileId === t.profile_id) return;
  try {
    await api(`/api/tokens/${t.id}`, { method: 'PUT', body: { profile_id: nextProfileId } });
    const targetName = profiles.value.find((p) => p.id === nextProfileId)?.name || '';
    notify(`Token「${t.name}」已热切换至方案「${targetName}」（客户端无需更换链接）`);
    await load();
  } catch (err) {
    notify(err instanceof Error ? err.message : '切换失败', 'error');
    await load();
  }
}

async function toggleTokenEnabled(t: ProfileTokenItem) {
  try {
    await api(`/api/tokens/${t.id}`, { method: 'PUT', body: { enabled: !t.enabled } });
    notify(t.enabled ? `已停用 Token「${t.name}」` : `已启用 Token「${t.name}」`);
    await load();
  } catch (err) {
    notify(err instanceof Error ? err.message : '操作失败', 'error');
  }
}

async function rotateManagedToken(t: ProfileTokenItem) {
  if (!confirm(`确定重置 Token「${t.name}」？旧链接会立即失效！`)) return;
  try {
    await api(`/api/tokens/${t.id}/rotate`, { method: 'POST' });
    notify('已重新生成高熵随机 Token');
    await load();
  } catch (err) {
    notify(err instanceof Error ? err.message : '重置失败', 'error');
  }
}

async function deleteManagedToken(t: ProfileTokenItem) {
  if (!confirm(`确定撤销并删除 Token「${t.name}」？使用该链接的设备将立即无法拉取订阅。`)) return;
  try {
    await api(`/api/tokens/${t.id}`, { method: 'DELETE' });
    notify('Token 已撤销');
    await load();
  } catch (err) {
    notify(err instanceof Error ? err.message : '删除失败', 'error');
  }
}

async function copyManagedTokenUrl(t: ProfileTokenItem, mode: 'path' | 'query') {
  const ok = await copyToClipboard(buildManagedTokenUrl(t, mode, 'mihomo'));
  if (ok) notify(mode === 'query' ? '已复制短链接 (/sub?token=...)' : '已复制 Mihomo 订阅链接');
}

function openManagedTokenQr(t: ProfileTokenItem) {
  qrTitle.value = `${t.name} (${t.profile_name}) · 独立订阅链接与二维码`;
  qrProfileName.value = `${t.profile_name} - ${t.name}`;
  qrMihomoUrl.value = buildManagedTokenUrl(t, 'path', 'mihomo');
  qrBase64Url.value = buildManagedTokenUrl(t, 'path', 'base64');
  qrOpen.value = true;
}

function jumpToProfileTokens(profileId: string) {
  tokenFilterProfileId.value = profileId;
  activeTab.value = 'tokens';
}

function toggleArrayItem(arr: string[], id: string) {
  const idx = arr.indexOf(id);
  if (idx >= 0) arr.splice(idx, 1);
  else arr.push(id);
}

async function saveProfile() {
  if (!form.value.name.trim() || !form.value.slug.trim()) {
    notify('请填写方案名称和英文标识 (slug)', 'error');
    return;
  }
  savingProfile.value = true;
  try {
    if (editingId.value) {
      await api(`/api/profiles/${editingId.value}`, { method: 'PUT', body: form.value });
      notify('订阅方案已更新');
    } else {
      await api('/api/profiles', { method: 'POST', body: form.value });
      notify('订阅方案已创建');
    }
    editOpen.value = false;
    await load();
  } catch (err) {
    notify(err instanceof Error ? err.message : '保存失败', 'error');
  } finally {
    savingProfile.value = false;
  }
}

async function deleteProfile(p: ProfileItem) {
  if (!confirm(`确定删除订阅方案「${p.name}」？`)) return;
  try {
    await api(`/api/profiles/${p.id}`, { method: 'DELETE' });
    notify('已删除');
    await load();
  } catch (err) {
    notify(err instanceof Error ? err.message : '删除失败', 'error');
  }
}

async function resetToken(p: ProfileItem) {
  if (!confirm(`确定重置「${p.name}」的订阅 Token？重置后旧链接会立即失效！`)) return;
  try {
    await api(`/api/profiles/${p.id}/reset-token`, { method: 'POST' });
    notify('Token 已重置，请更新客户端订阅链接');
    await load();
  } catch (err) {
    notify(err instanceof Error ? err.message : '重置失败', 'error');
  }
}

async function copyLink(p: ProfileItem, format: 'mihomo' | 'base64') {
  const ok = await copyToClipboard(buildSubUrl(p, format));
  if (ok) notify(format === 'mihomo' ? '已复制 Mihomo 订阅链接' : '已复制 Base64 订阅链接');
}

function openQr(p: ProfileItem) {
  qrTitle.value = `${p.name} · 订阅链接与二维码`;
  qrProfileName.value = p.name;
  qrMihomoUrl.value = buildSubUrl(p, 'mihomo');
  qrBase64Url.value = buildSubUrl(p, 'base64');
  qrOpen.value = true;
}

async function openPreview(p: ProfileItem) {
  previewTitle.value = `${p.name} · 合成配置预览与校验`;
  previewOpen.value = true;
  previewData.value = null;
  try {
    previewData.value = await api(`/api/profiles/${p.id}/preview`);
  } catch (err) {
    notify(err instanceof Error ? err.message : '预览失败', 'error');
  }
}

function exportProfileRules(p: ProfileItem) {
  window.location.href = `/api/profiles/${p.id}/export-rules?format=yaml`;
}

// --- Node Ordering Modal Logic ---

async function openOrderModal(p: ProfileItem) {
  orderProfile.value = p;
  orderSearch.value = '';
  orderSourceFilter.value = 'all';
  orderDirty.value = false;
  orderAutoSort.value = p.auto_sort_mode;

  // Build complete source priority list
  const allSources = ['chains', 'custom', ...subscriptions.value.map((s) => s.id)];
  const merged = [...p.source_order.filter((id) => allSources.includes(id))];
  for (const id of allSources) {
    if (!merged.includes(id)) merged.push(id);
  }
  orderSourceOrder.value = merged;

  orderOpen.value = true;
  await reloadOrderNodes(p.id);
}

async function reloadOrderNodes(profileId: string) {
  try {
    const res = await api<{ nodes: ProfileNodeItem[] }>(`/api/profiles/${profileId}/nodes`);
    orderNodes.value = res.nodes;
  } catch (err) {
    notify(err instanceof Error ? err.message : '加载节点列表失败', 'error');
  }
}

function moveSourcePriority(idx: number, delta: number) {
  const target = idx + delta;
  if (target < 0 || target >= orderSourceOrder.value.length) return;
  const list = [...orderSourceOrder.value];
  const [item] = list.splice(idx, 1);
  list.splice(target, 0, item);
  orderSourceOrder.value = list;
  orderDirty.value = true;
}

function moveNodeByKey(stableKey: string, delta: number) {
  const idx = orderNodes.value.findIndex((n) => n.stableKey === stableKey);
  const target = idx + delta;
  if (idx < 0 || target < 0 || target >= orderNodes.value.length) return;
  const list = [...orderNodes.value];
  const [item] = list.splice(idx, 1);
  list.splice(target, 0, item);
  orderNodes.value = list;
  orderDirty.value = true;
}

function moveNodeToEdge(stableKey: string, edge: 'top' | 'bottom') {
  const idx = orderNodes.value.findIndex((n) => n.stableKey === stableKey);
  if (idx < 0) return;
  const list = [...orderNodes.value];
  const [item] = list.splice(idx, 1);
  if (edge === 'top') list.unshift(item);
  else list.push(item);
  orderNodes.value = list;
  orderDirty.value = true;
}

function onDragStart(idx: number) {
  dragIndex.value = idx;
}

function onDragOver(idx: number) {
  dragOverIndex.value = idx;
}

function onDragEnd() {
  dragIndex.value = null;
  dragOverIndex.value = null;
}

function onDrop(targetIdx: number) {
  if (dragIndex.value === null || dragIndex.value === targetIdx) {
    dragIndex.value = null;
    dragOverIndex.value = null;
    return;
  }
  const list = [...orderNodes.value];
  const [moved] = list.splice(dragIndex.value, 1);
  list.splice(targetIdx, 0, moved);
  orderNodes.value = list;
  orderDirty.value = true;
  dragIndex.value = null;
  dragOverIndex.value = null;
}

function togglePin(node: ProfileNodeItem) {
  node.pinned = !node.pinned;
  const pinned = orderNodes.value.filter((n) => n.pinned);
  const rest = orderNodes.value.filter((n) => !n.pinned);
  orderNodes.value = [...pinned, ...rest];
  orderDirty.value = true;
}

function toggleExclude(node: ProfileNodeItem) {
  node.excluded = !node.excluded;
  orderDirty.value = true;
}

async function applyAutoSortReset() {
  if (!orderProfile.value) return;
  orderSaving.value = true;
  try {
    // Save source_order + auto_sort_mode with empty manual node_order to recalculate cleanly
    await api(`/api/profiles/${orderProfile.value.id}/order`, {
      method: 'PUT',
      body: {
        source_order: orderSourceOrder.value,
        auto_sort_mode: orderAutoSort.value,
        node_order: [],
        pinned_keys: orderNodes.value.filter((n) => n.pinned).map((n) => n.stableKey),
        excluded_keys: orderNodes.value.filter((n) => n.excluded).map((n) => n.stableKey),
      },
    });
    await reloadOrderNodes(orderProfile.value.id);
    orderDirty.value = false;
    await load();
    notify('已按来源优先级与自动排序器重新排列');
  } catch (err) {
    notify(err instanceof Error ? err.message : '重排失败', 'error');
  } finally {
    orderSaving.value = false;
  }
}

async function saveNodeOrder() {
  if (!orderProfile.value) return;
  orderSaving.value = true;
  try {
    await api(`/api/profiles/${orderProfile.value.id}/order`, {
      method: 'PUT',
      body: {
        source_order: orderSourceOrder.value,
        auto_sort_mode: orderAutoSort.value,
        node_order: orderNodes.value.map((n) => n.stableKey),
        pinned_keys: orderNodes.value.filter((n) => n.pinned).map((n) => n.stableKey),
        excluded_keys: orderNodes.value.filter((n) => n.excluded).map((n) => n.stableKey),
      },
    });
    notify('节点顺序已保存（后续机场刷新将保持已有节点位置）');
    orderOpen.value = false;
    await load();
  } catch (err) {
    notify(err instanceof Error ? err.message : '保存失败', 'error');
  } finally {
    orderSaving.value = false;
  }
}

function closeOrderModal() {
  if (orderDirty.value && !confirm('节点排序修改尚未保存，确定放弃修改并关闭？')) {
    return;
  }
  orderOpen.value = false;
}

onMounted(load);
</script>

<template>
  <div class="space-y-5">
    <div class="flex flex-wrap items-center justify-between gap-3">
      <div>
        <h2 class="text-lg font-semibold text-slate-900">订阅方案与 Token 分发</h2>
        <p class="text-xs text-slate-500">
          支持多方案差异化输出（完整版/阉割版）、拖拽排序，以及一方案签发多个独立 Token（可随时热切方案、设过期或单独吊销）。
        </p>
      </div>
      <div class="flex flex-wrap items-center gap-2">
        <button
          v-if="activeTab === 'profiles'"
          type="button"
          class="btn btn-primary btn-sm"
          @click="openCreate"
        >
          <Plus class="h-4 w-4" />
          新建方案
        </button>
        <button
          v-else
          type="button"
          class="btn btn-primary btn-sm"
          :disabled="profiles.length === 0"
          @click="openCreateToken(tokenFilterProfileId !== 'all' ? tokenFilterProfileId : undefined)"
        >
          <Plus class="h-4 w-4" />
          签发独立 Token
        </button>
      </div>
    </div>

    <!-- Top Tab Bar -->
    <div class="flex items-center gap-1 border-b border-slate-200 overflow-x-auto no-scrollbar">
      <button
        type="button"
        class="px-3.5 py-2 text-sm font-medium border-b-2 whitespace-nowrap shrink-0 transition cursor-pointer"
        :class="
          activeTab === 'profiles'
            ? 'border-blue-600 text-blue-700'
            : 'border-transparent text-slate-500 hover:text-slate-800'
        "
        @click="activeTab = 'profiles'"
      >
        输出方案与排序 ({{ profiles.length }})
      </button>
      <button
        type="button"
        class="inline-flex items-center gap-1.5 px-3.5 py-2 text-sm font-medium border-b-2 whitespace-nowrap shrink-0 transition cursor-pointer"
        :class="
          activeTab === 'tokens'
            ? 'border-blue-600 text-blue-700'
            : 'border-transparent text-slate-500 hover:text-slate-800'
        "
        @click="activeTab = 'tokens'"
      >
        <KeyRound class="h-3.5 w-3.5" />
        独立 Token 分发 ({{ tokens.length }})
      </button>
    </div>

    <!-- Tab 1: Profiles -->
    <div v-if="activeTab === 'profiles'" class="space-y-4">
      <div v-for="p in profiles" :key="p.id" class="card p-4 sm:p-5 space-y-3 overflow-hidden">
        <div class="flex flex-col lg:flex-row lg:items-start lg:justify-between gap-3">
          <div class="min-w-0 w-full lg:flex-1 space-y-1">
            <div class="flex flex-wrap items-center gap-2">
              <span class="text-base font-semibold text-slate-900">{{ p.name }}</span>
              <Badge tone="neutral">{{ p.slug }}.yaml</Badge>
              <Badge :tone="p.enabled ? 'green' : 'red'">{{ p.enabled ? '已启用' : '已停用' }}</Badge>
              <Badge v-if="p.node_order.length > 0" tone="blue">已自定义节点序</Badge>
              <Badge v-if="p.excluded_keys.length > 0" tone="amber">排除 {{ p.excluded_keys.length }} 节点</Badge>
              <Badge v-if="p.node_include_regex || p.node_exclude_regex" tone="amber">正则过滤节点</Badge>
              <Badge v-if="p.include_custom_rules === false" tone="neutral">不含自定义规则</Badge>
              <Badge v-if="p.strip_group_emoji || p.strip_node_emoji" tone="neutral">去 Emoji</Badge>
              <button
                v-if="(tokenCountByProfile.get(p.id) || 0) > 0"
                type="button"
                class="inline-flex items-center gap-1 rounded-full bg-blue-50 px-2 py-0.5 text-[11px] font-medium text-blue-700 hover:bg-blue-100 cursor-pointer"
                @click="jumpToProfileTokens(p.id)"
              >
                <KeyRound class="h-3 w-3" />
                已签发 {{ tokenCountByProfile.get(p.id) }} 个独立 Token
              </button>
            </div>
            <div class="font-mono text-xs text-slate-400 break-all">
              {{ buildSubUrl(p, 'mihomo') }}
            </div>
          </div>

          <div class="flex flex-wrap gap-1.5">
            <button type="button" class="btn btn-primary btn-sm" @click="copyLink(p, 'mihomo')">
              <Copy class="h-3.5 w-3.5" />
              复制 Mihomo 链接
            </button>
            <a :href="buildClashDeepLink(p)" class="btn btn-secondary btn-sm" title="一键拉起 Clash / Mihomo 客户端导入">
              <ExternalLink class="h-3.5 w-3.5" />
              一键导入
            </a>
            <button type="button" class="btn btn-secondary btn-sm" @click="openCreateToken(p.id)">
              <KeyRound class="h-3.5 w-3.5" />
              签发 Token
            </button>
            <button type="button" class="btn btn-secondary btn-sm" @click="openQr(p)">
              <QrCode class="h-3.5 w-3.5" />
              二维码 / Base64
            </button>
            <button type="button" class="btn btn-secondary btn-sm" @click="openOrderModal(p)">
              <ArrowUpDown class="h-3.5 w-3.5" />
              调整节点顺序
            </button>
            <button type="button" class="btn btn-secondary btn-sm" @click="openPreview(p)">
              <FileCode2 class="h-3.5 w-3.5" />
              预览校验
            </button>
            <button type="button" class="btn btn-secondary btn-sm" title="导出完整规则 YAML" @click="exportProfileRules(p)">
              <Download class="h-3.5 w-3.5" />
            </button>
            <button type="button" class="btn btn-secondary btn-sm" title="重置方案主 Token" @click="resetToken(p)">
              <RefreshCw class="h-3.5 w-3.5" />
            </button>
            <button type="button" class="btn btn-secondary btn-sm" @click="openEdit(p)">
              <Pencil class="h-3.5 w-3.5" />
            </button>
            <button type="button" class="btn btn-danger btn-sm" @click="deleteProfile(p)">
              <Trash2 class="h-3.5 w-3.5" />
            </button>
          </div>
        </div>

        <div class="flex flex-wrap gap-x-5 gap-y-1 border-t border-slate-100 pt-2.5 text-xs text-slate-500">
          <span>机场来源：{{ p.source_ids.length === 0 ? '全部已启用机场' : `已选 ${p.source_ids.length} 个` }}</span>
          <span>自建节点：{{ p.include_custom_nodes ? '包含' : '不含' }}</span>
          <span>链式代理：{{ p.include_chains ? '包含' : '不含' }}</span>
          <span>自定义规则：{{ p.include_custom_rules === false ? '隐藏' : '包含' }}</span>
          <span>兜底策略：{{ p.final_target }}</span>
          <span>汇总流量头：{{ p.aggregate_userinfo ? '开启' : '关闭' }}</span>
        </div>
      </div>
    </div>

    <!-- Tab 2: Independent Managed Tokens -->
    <div v-else class="space-y-4">
      <div class="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 rounded-lg border border-slate-200 bg-slate-50 px-3.5 py-3 text-xs">
        <div class="flex flex-col sm:flex-row sm:items-center gap-2 text-slate-600 w-full sm:w-auto">
          <select v-model="tokenFilterProfileId" class="select w-full sm:w-auto py-1 text-xs">
            <option value="all">全部方案 ({{ tokens.length }})</option>
            <option v-for="p in profiles" :key="p.id" :value="p.id">
              {{ p.name }} ({{ tokenCountByProfile.get(p.id) || 0 }})
            </option>
          </select>
          <input
            v-model="tokenSearch"
            type="text"
            class="input w-full sm:w-52 py-1 text-xs"
            placeholder="搜索备注 / 说明 / Token..."
          />
        </div>
        <div class="text-slate-500 text-[11px]">
          切换「绑定方案」即热生效，客户端无需更换订阅链接。
        </div>
      </div>

      <div v-if="filteredTokens.length === 0" class="card p-10 text-center space-y-2">
        <div class="text-sm font-medium text-slate-700">暂无独立签发的 Token</div>
        <p class="text-xs text-slate-500">
          可为「完整版」「阉割版」等方案分别签发多个带备注的独立 Token，支持单独停用、设过期时间、热切方案与独立拉取统计。
        </p>
        <div class="pt-2">
          <button type="button" class="btn btn-primary btn-sm" :disabled="profiles.length === 0" @click="openCreateToken()">
            <Plus class="h-4 w-4" />
            签发第一个独立 Token
          </button>
        </div>
      </div>

      <div v-else class="space-y-3">
        <div v-for="t in filteredTokens" :key="t.id" class="card p-4 space-y-3 overflow-hidden">
          <div class="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-3">
            <div class="space-y-1.5 min-w-0 w-full sm:flex-1">
              <div class="flex flex-wrap items-center gap-2">
                <span class="text-sm font-semibold text-slate-900 break-words">{{ t.name }}</span>
                <Badge :tone="tokenStatus(t).tone">{{ tokenStatus(t).label }}</Badge>
                <span v-if="t.note" class="text-xs text-slate-500 break-words">{{ t.note }}</span>
              </div>

              <div class="flex flex-wrap items-center gap-2 text-xs">
                <span class="text-slate-500">Token：</span>
                <code class="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[11px] text-slate-800 break-all">
                  {{ revealedTokenIds[t.id] ? t.token : maskToken(t.token) }}
                </code>
                <button
                  type="button"
                  class="text-slate-400 hover:text-slate-700 cursor-pointer"
                  :title="revealedTokenIds[t.id] ? '隐藏 Token' : '显示完整 Token'"
                  @click="revealedTokenIds[t.id] = !revealedTokenIds[t.id]"
                >
                  <EyeOff v-if="revealedTokenIds[t.id]" class="h-3.5 w-3.5" />
                  <Eye v-else class="h-3.5 w-3.5" />
                </button>
                <span class="text-slate-300">|</span>
                <span class="text-slate-500">绑定方案：</span>
                <select
                  :value="t.profile_id"
                  class="select py-0.5 text-xs"
                  title="切换该 Token 绑定的输出方案（热切换，链接不变）"
                  @change="hotSwapTokenProfile(t, ($event.target as HTMLSelectElement).value)"
                >
                  <option v-for="p in profiles" :key="p.id" :value="p.id">
                    {{ p.name }} ({{ p.slug }})
                  </option>
                </select>
              </div>
            </div>

            <div class="flex flex-wrap items-center gap-1.5 shrink-0">
              <button type="button" class="btn btn-primary btn-sm" @click="copyManagedTokenUrl(t, 'path')">
                <Copy class="h-3.5 w-3.5" />
                复制订阅链接
              </button>
              <button
                type="button"
                class="btn btn-secondary btn-sm"
                title="复制短参数格式 /sub?token=..."
                @click="copyManagedTokenUrl(t, 'query')"
              >
                短链接
              </button>
              <a :href="buildManagedClashDeepLink(t)" class="btn btn-secondary btn-sm" title="一键导入 Clash / Mihomo">
                <ExternalLink class="h-3.5 w-3.5" />
              </a>
              <button type="button" class="btn btn-secondary btn-sm" title="二维码 / Base64" @click="openManagedTokenQr(t)">
                <QrCode class="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                class="btn btn-secondary btn-sm"
                :title="t.enabled ? '停用此 Token' : '启用此 Token'"
                @click="toggleTokenEnabled(t)"
              >
                <Power class="h-3.5 w-3.5" :class="t.enabled ? 'text-emerald-600' : 'text-slate-400'" />
              </button>
              <button type="button" class="btn btn-secondary btn-sm" title="重置随机 Token" @click="rotateManagedToken(t)">
                <RefreshCw class="h-3.5 w-3.5" />
              </button>
              <button type="button" class="btn btn-secondary btn-sm" title="编辑" @click="openEditToken(t)">
                <Pencil class="h-3.5 w-3.5" />
              </button>
              <button type="button" class="btn btn-danger btn-sm" title="撤销删除" @click="deleteManagedToken(t)">
                <Trash2 class="h-3.5 w-3.5" />
              </button>
            </div>
          </div>

          <div class="flex flex-wrap items-center gap-x-5 gap-y-1 border-t border-slate-100 pt-2 text-[11px] text-slate-500">
            <span class="inline-flex items-center gap-1">
              <Clock class="h-3 w-3 text-slate-400" />
              有效期：{{ formatExpiry(t.expires_at) }}
            </span>
            <span>累计拉取：{{ t.hit_count }} 次</span>
            <span>最近拉取：{{ t.last_used_at ? formatTime(t.last_used_at) : '从未拉取' }}</span>
            <span v-if="t.last_ip" class="font-mono">最近 IP：{{ t.last_ip }}</span>
            <span v-if="t.last_ua" class="truncate max-w-full sm:max-w-xs" :title="t.last_ua">客户端：{{ t.last_ua }}</span>
          </div>
        </div>
      </div>
    </div>

    <!-- Node Ordering Modal -->
    <Modal
      :open="orderOpen"
      :title="orderProfile ? `${orderProfile.name} · 调整节点顺序` : '节点排序'"
      max-width="max-w-5xl"
      @close="closeOrderModal"
    >
      <div class="space-y-4">
        <!-- Tier 1 & Tier 2 controls -->
        <div class="grid grid-cols-1 gap-3 rounded-lg border border-slate-200 bg-slate-50 p-3.5 sm:grid-cols-2">
          <div>
            <div class="mb-1.5 text-xs font-semibold text-slate-700">第一层：来源大类优先级</div>
            <div class="space-y-1">
              <div
                v-for="(srcId, idx) in orderSourceOrder"
                :key="srcId"
                class="flex items-center justify-between rounded-md border border-slate-200 bg-white px-2.5 py-1.5 text-xs"
              >
                <span class="font-medium text-slate-700">{{ idx + 1 }}. {{ sourceLabelMap.get(srcId) || srcId }}</span>
                <div class="flex gap-0.5">
                  <button type="button" class="p-0.5 text-slate-400 hover:text-slate-800 cursor-pointer" :disabled="idx === 0" @click="moveSourcePriority(idx, -1)">
                    <ArrowUp class="h-3.5 w-3.5" />
                  </button>
                  <button type="button" class="p-0.5 text-slate-400 hover:text-slate-800 cursor-pointer" :disabled="idx === orderSourceOrder.length - 1" @click="moveSourcePriority(idx, 1)">
                    <ArrowDown class="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>
            </div>
          </div>

          <div class="flex flex-col justify-between space-y-3">
            <div>
              <div class="mb-1.5 text-xs font-semibold text-slate-700">第二层：自动排序器</div>
              <select v-model="orderAutoSort" class="select w-full">
                <option value="region_natural">按地区顺序（港→台→日→新→美→欧）+ 自然序</option>
                <option value="name_natural">按节点名称自然排序 (1, 2, ..., 10)</option>
                <option value="none">保持来源原始顺序</option>
              </select>
              <p class="mt-1.5 text-[11px] text-slate-500">
                点击下方「应用重排」会按第一/二层规则重置下方手动顺序；直接拖拽下方节点并点「保存顺序」会按稳定键记住每个节点位置。
              </p>
            </div>
            <div>
              <button
                type="button"
                class="btn btn-secondary btn-sm w-full"
                :disabled="orderSaving"
                @click="applyAutoSortReset"
              >
                <RotateCcw class="h-3.5 w-3.5" />
                按来源优先级 + 自动排序器重排
              </button>
            </div>
          </div>
        </div>

        <!-- Tier 3: Manual Drag & Drop list -->
        <div class="space-y-2.5">
          <div class="flex flex-wrap items-center justify-between gap-2">
            <div class="flex items-center gap-2 text-xs font-semibold text-slate-700">
              <span>第三层：直接拖拽调整节点位置（共 {{ orderNodes.length }} 个，有效 {{ orderNodes.filter((n) => !n.excluded).length }} 个）</span>
              <Badge v-if="orderDirty" tone="amber">顺序已修改 · 请保存</Badge>
            </div>
            <input
              v-model="orderSearch"
              type="text"
              class="input max-w-xs py-1.5 text-xs"
              placeholder="搜索节点名 / 来源 / 协议..."
            />
          </div>

          <!-- Source quick filter chips -->
          <div class="flex flex-wrap items-center gap-1.5 text-xs">
            <button
              type="button"
              class="rounded-md border px-2 py-0.5 cursor-pointer transition"
              :class="orderSourceFilter === 'all' ? 'border-blue-500 bg-blue-50 text-blue-700 font-medium' : 'border-slate-200 bg-white text-slate-600'"
              @click="orderSourceFilter = 'all'"
            >
              全部
            </button>
            <button
              v-for="srcId in orderSourceOrder"
              :key="srcId"
              type="button"
              class="rounded-md border px-2 py-0.5 cursor-pointer transition"
              :class="orderSourceFilter === srcId ? 'border-blue-500 bg-blue-50 text-blue-700 font-medium' : 'border-slate-200 bg-white text-slate-600'"
              @click="orderSourceFilter = srcId"
            >
              {{ sourceLabelMap.get(srcId) || srcId }}
            </button>
            <span v-if="isOrderFiltered" class="text-[11px] text-slate-400 ml-1">
              （筛选状态下已暂停拖拽，可使用右侧快捷按钮调整实际位置）
            </span>
          </div>

          <div v-if="orderNodes.length === 0" class="rounded-lg border border-slate-200 p-8 text-center text-xs text-slate-400">
            当前方案没有节点，请先同步机场订阅或添加自建节点。
          </div>

          <div v-else class="max-h-[56vh] overflow-y-auto rounded-lg border border-slate-200 divide-y divide-slate-100">
            <div
              v-for="{ node, fullIdx } in filteredOrderNodes"
              :key="node.stableKey"
              :draggable="!isOrderFiltered"
              class="flex flex-col sm:flex-row sm:items-center justify-between gap-1.5 sm:gap-2 px-3 py-2.5 sm:py-2 text-xs transition hover:bg-slate-50 select-none"
              :class="{
                'bg-blue-50/40': node.pinned,
                'opacity-45 bg-slate-50': node.excluded || dragIndex === fullIdx,
                'sm:cursor-grab sm:active:cursor-grabbing': !isOrderFiltered,
                'border-t-2 !border-t-blue-500 bg-blue-50/30': dragOverIndex === fullIdx && dragIndex !== fullIdx,
              }"
              @dragstart="onDragStart(fullIdx)"
              @dragover.prevent="onDragOver(fullIdx)"
              @dragend="onDragEnd"
              @drop="onDrop(fullIdx)"
            >
              <div class="flex items-center gap-1.5 sm:gap-2 min-w-0 flex-1">
                <GripVertical v-if="!isOrderFiltered" class="hidden sm:block h-4 w-4 shrink-0 text-slate-400" />
                <span class="w-6 sm:w-7 shrink-0 text-right font-mono text-[11px] text-slate-400">#{{ fullIdx + 1 }}</span>
                <span class="truncate font-medium text-slate-800 flex-1 min-w-0" :class="{ 'line-through': node.excluded }">
                  {{ node.name }}
                </span>
                <Badge tone="neutral" class="hidden sm:inline-flex">{{ node.type }}</Badge>
                <Badge :tone="node.isChain ? 'amber' : 'blue'" class="hidden sm:inline-flex">{{ node.sourceName }}</Badge>
                <span v-if="node.dialerProxy" class="hidden md:inline text-[11px] text-slate-400">
                  经由 {{ node.dialerProxy }}
                </span>
              </div>

              <div class="flex items-center justify-between sm:justify-end gap-2 pl-7 sm:pl-0 shrink-0">
                <div class="flex items-center gap-1 sm:hidden min-w-0">
                  <Badge tone="neutral">{{ node.type }}</Badge>
                  <Badge :tone="node.isChain ? 'amber' : 'blue'">{{ node.sourceName }}</Badge>
                </div>
                <div class="flex items-center gap-0.5 shrink-0">
                  <button
                    type="button"
                    class="rounded p-1.5 sm:p-1 hover:bg-slate-200/70 cursor-pointer"
                    :class="node.pinned ? 'text-blue-600' : 'text-slate-400'"
                    title="置顶锁定（刷新保持最前）"
                    @click="togglePin(node)"
                  >
                    <Pin class="h-3.5 w-3.5" />
                  </button>
                  <button
                    type="button"
                    class="rounded p-1.5 sm:p-1 hover:bg-slate-200/70 cursor-pointer"
                    :class="node.excluded ? 'text-rose-600' : 'text-slate-400'"
                    :title="node.excluded ? '恢复节点' : '在此方案中排除'"
                    @click="toggleExclude(node)"
                  >
                    <EyeOff v-if="node.excluded" class="h-3.5 w-3.5" />
                    <Eye v-else class="h-3.5 w-3.5" />
                  </button>
                  <button
                    type="button"
                    class="rounded p-1.5 sm:p-1 text-slate-400 hover:bg-slate-200/70 hover:text-slate-800 cursor-pointer"
                    title="移到最顶"
                    @click="moveNodeToEdge(node.stableKey, 'top')"
                  >
                    <ChevronsUp class="h-3.5 w-3.5" />
                  </button>
                  <button
                    type="button"
                    class="rounded p-1.5 sm:p-1 text-slate-400 hover:bg-slate-200/70 hover:text-slate-800 cursor-pointer"
                    title="上移一位"
                    @click="moveNodeByKey(node.stableKey, -1)"
                  >
                    <ArrowUp class="h-3.5 w-3.5" />
                  </button>
                  <button
                    type="button"
                    class="rounded p-1.5 sm:p-1 text-slate-400 hover:bg-slate-200/70 hover:text-slate-800 cursor-pointer"
                    title="下移一位"
                    @click="moveNodeByKey(node.stableKey, 1)"
                  >
                    <ArrowDown class="h-3.5 w-3.5" />
                  </button>
                  <button
                    type="button"
                    class="rounded p-1.5 sm:p-1 text-slate-400 hover:bg-slate-200/70 hover:text-slate-800 cursor-pointer"
                    title="移到最底"
                    @click="moveNodeToEdge(node.stableKey, 'bottom')"
                  >
                    <ChevronsDown class="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>

      <template #footer>
        <button type="button" class="btn btn-secondary" @click="closeOrderModal">取消</button>
        <button type="button" class="btn btn-primary" :disabled="orderSaving" @click="saveNodeOrder">
          <Save class="h-3.5 w-3.5" />
          {{ orderSaving ? '保存中...' : '保存节点顺序' }}
        </button>
      </template>
    </Modal>

    <!-- Edit Profile Modal -->
    <Modal :open="editOpen" :title="editingId ? '编辑订阅方案' : '新建订阅方案'" max-width="max-w-2xl" @close="editOpen = false">
      <div class="space-y-4">
        <div class="grid gap-3 sm:grid-cols-2">
          <div>
            <label class="mb-1 block text-xs font-medium text-slate-700">方案名称 *</label>
            <input v-model="form.name" type="text" class="input" placeholder="例如：主力全量 / 手机精简" @blur="onProfileNameBlur" />
          </div>
          <div>
            <label class="mb-1 block text-xs font-medium text-slate-700">英文文件名标识 (slug) *</label>
            <input v-model="form.slug" type="text" class="input font-mono text-xs" placeholder="例如：main / mobile" />
          </div>
        </div>

        <div>
          <label class="mb-1.5 block text-xs font-medium text-slate-700">选择机场来源（全不选 = 包含全部已启用机场）</label>
          <div class="flex flex-wrap gap-2">
            <button
              v-for="s in subscriptions"
              :key="s.id"
              type="button"
              class="rounded-md border px-2.5 py-1 text-xs cursor-pointer transition"
              :class="
                form.source_ids.includes(s.id)
                  ? 'border-blue-500 bg-blue-50 text-blue-700'
                  : 'border-slate-300 bg-white text-slate-600'
              "
              @click="toggleArrayItem(form.source_ids, s.id)"
            >
              {{ s.name }}
            </button>
            <span v-if="subscriptions.length === 0" class="text-xs text-slate-400">暂无机场订阅</span>
          </div>
        </div>

        <div>
          <label class="mb-1.5 block text-xs font-medium text-slate-700">选择策略组（全不选 = 包含全部已启用策略组）</label>
          <div class="flex flex-wrap gap-1.5">
            <button
              v-for="g in groups"
              :key="g.id"
              type="button"
              class="rounded-md border px-2 py-1 text-xs cursor-pointer transition"
              :class="
                form.group_ids.includes(g.id)
                  ? 'border-blue-500 bg-blue-50 text-blue-700'
                  : 'border-slate-300 bg-white text-slate-600'
              "
              @click="toggleArrayItem(form.group_ids, g.id)"
            >
              {{ g.name }}
            </button>
          </div>
        </div>

        <div>
          <label class="mb-1.5 block text-xs font-medium text-slate-700">选择规则集（全不选 = 包含全部已启用规则集）</label>
          <div class="flex flex-wrap gap-1.5">
            <button
              v-for="rs in rulesets"
              :key="rs.id"
              type="button"
              class="rounded-md border px-2 py-1 text-xs cursor-pointer transition"
              :class="
                form.ruleset_ids.includes(rs.id)
                  ? 'border-blue-500 bg-blue-50 text-blue-700'
                  : 'border-slate-300 bg-white text-slate-600'
              "
              @click="toggleArrayItem(form.ruleset_ids, rs.id)"
            >
              {{ rs.name }}
            </button>
          </div>
        </div>

        <div class="grid gap-3 sm:grid-cols-2">
          <div>
            <label class="mb-1 block text-xs font-medium text-slate-700">方案级节点包含正则（可选）</label>
            <input
              v-model="form.node_include_regex"
              type="text"
              class="input font-mono text-xs"
              placeholder="留空不限；如：香港|日本|新加坡"
            />
          </div>
          <div>
            <label class="mb-1 block text-xs font-medium text-slate-700">方案级节点排除正则（可选）</label>
            <input
              v-model="form.node_exclude_regex"
              type="text"
              class="input font-mono text-xs"
              placeholder="适合阉割版；如：IPLC|专线|家宽|x[2-9]"
            />
          </div>
        </div>

        <div class="grid gap-3 sm:grid-cols-2">
          <div>
            <label class="mb-1 block text-xs font-medium text-slate-700">兜底策略 (MATCH)</label>
            <select v-model="form.final_target" class="select w-full">
              <option v-for="opt in finalTargetOptions" :key="opt" :value="opt">{{ opt }}</option>
            </select>
          </div>
          <div>
            <label class="mb-1 block text-xs font-medium text-slate-700">客户端更新周期 (小时)</label>
            <input v-model.number="form.update_interval" type="number" min="1" class="input" />
          </div>
        </div>

        <div class="flex flex-wrap gap-5">
          <label class="flex items-center gap-2 text-xs text-slate-700 cursor-pointer">
            <input v-model="form.include_custom_nodes" type="checkbox" class="rounded border-slate-300" />
            包含自建节点
          </label>
          <label class="flex items-center gap-2 text-xs text-slate-700 cursor-pointer">
            <input v-model="form.include_chains" type="checkbox" class="rounded border-slate-300" />
            包含链式代理
          </label>
          <label class="flex items-center gap-2 text-xs text-slate-700 cursor-pointer">
            <input v-model="form.include_custom_rules" type="checkbox" class="rounded border-slate-300" />
            包含全局自定义规则
          </label>
          <label class="flex items-center gap-2 text-xs text-slate-700 cursor-pointer">
            <input v-model="form.aggregate_userinfo" type="checkbox" class="rounded border-slate-300" />
            汇总机场流量头
          </label>
          <label class="flex items-center gap-2 text-xs text-slate-700 cursor-pointer">
            <input v-model="form.enabled" type="checkbox" class="rounded border-slate-300" />
            允许客户端拉取
          </label>
        </div>

        <!-- Output Tweaks Panel -->
        <div class="rounded-lg border border-slate-200 bg-slate-50/70 p-3.5 space-y-3">
          <div class="text-xs font-semibold text-slate-700">输出微调开关（Emoji / 协议 / 规则行为）</div>
          <div class="grid gap-2.5 sm:grid-cols-2">
            <label class="flex items-center gap-2 text-xs text-slate-700 cursor-pointer">
              <input v-model="form.strip_group_emoji" type="checkbox" class="rounded border-slate-300" />
              去除策略组名称中的 Emoji（自动同步改写所有引用）
            </label>
            <label class="flex items-center gap-2 text-xs text-slate-700 cursor-pointer">
              <input v-model="form.strip_node_emoji" type="checkbox" class="rounded border-slate-300" />
              去除所有节点名称中的 Emoji / 国旗图标
            </label>
            <label class="flex items-center gap-2 text-xs text-slate-700 cursor-pointer">
              <input v-model="form.force_no_resolve" type="checkbox" class="rounded border-slate-300" />
              强制给全部 IP 规则附加 no-resolve
            </label>
            <label class="flex items-center gap-2 text-xs text-slate-700 cursor-pointer">
              <input v-model="form.dedupe_nodes" type="checkbox" class="rounded border-slate-300" />
              按协议+地址+端口自动去重重复节点
            </label>
            <div class="flex items-center gap-2 text-xs text-slate-700 sm:col-span-2">
              <span class="shrink-0">全局 UDP：</span>
              <select v-model="form.force_udp" class="select py-1 text-xs flex-1">
                <option value="inherit">按各节点/机场原样</option>
                <option value="true">全部强制开启 (udp: true)</option>
                <option value="false">全部强制关闭 (udp: false)</option>
              </select>
            </div>
          </div>
        </div>

        <div>
          <label class="mb-1 block text-xs font-medium text-slate-700">方案独立基础 YAML 覆写（可选，留空使用全局模板）</label>
          <textarea
            v-model="form.custom_base_yaml"
            rows="4"
            class="input font-mono text-xs"
            placeholder="留空则继承全局 Mihomo 基础模板"
          />
        </div>
      </div>
      <template #footer>
        <button type="button" class="btn btn-secondary" @click="editOpen = false">取消</button>
        <button type="button" class="btn btn-primary" :disabled="savingProfile" @click="saveProfile">
          {{ savingProfile ? '保存中...' : '保存' }}
        </button>
      </template>
    </Modal>

    <!-- YAML Preview Modal -->
    <Modal :open="previewOpen" :title="previewTitle" max-width="max-w-4xl" @close="previewOpen = false">
      <div v-if="!previewData" class="py-10 text-center text-sm text-slate-400">正在实时合成并校验...</div>
      <div v-else class="space-y-3">
        <div class="flex flex-wrap items-center gap-2 text-xs">
          <Badge tone="blue">节点 {{ previewData.nodeCount }}</Badge>
          <Badge tone="blue">策略组 {{ previewData.groupCount }}</Badge>
          <Badge tone="blue">内联规则 {{ previewData.ruleCount.toLocaleString() }}</Badge>
          <Badge tone="neutral">大小 {{ formatBytes(previewData.byteLength) }}</Badge>
          <Badge :tone="previewData.issues.some((i) => i.level === 'error') ? 'red' : previewData.issues.length > 0 ? 'amber' : 'green'">
            {{ previewData.issues.length === 0 ? '校验通过' : `${previewData.issues.length} 条提示` }}
          </Badge>
        </div>

        <div v-if="previewData.issues.length > 0" class="space-y-1.5">
          <div
            v-for="(issue, idx) in previewData.issues"
            :key="idx"
            class="flex items-start gap-2 rounded-lg border px-3 py-2 text-xs"
            :class="
              issue.level === 'error'
                ? 'border-rose-200 bg-rose-50 text-rose-700'
                : 'border-amber-200 bg-amber-50 text-amber-800'
            "
          >
            <AlertTriangle class="h-3.5 w-3.5 mt-0.5 shrink-0" />
            <span>{{ issue.message }}</span>
          </div>
        </div>

        <div v-if="previewData.truncated" class="text-xs text-slate-500">
          注：生成配置较大，预览已截断前 120KB；客户端拉取时会返回完整配置并自动 Gzip 压缩。
        </div>
        <pre class="max-h-[55vh] overflow-auto rounded-lg border border-slate-200 bg-slate-50 p-3.5 font-mono text-xs text-slate-700 leading-relaxed">{{ previewData.yaml }}</pre>
      </div>
    </Modal>

    <!-- Create / Edit Managed Token Modal -->
    <Modal
      :open="tokenModalOpen"
      :title="editingTokenId ? '编辑独立 Token' : '签发独立 Token'"
      max-width="max-w-lg"
      @close="tokenModalOpen = false"
    >
      <div class="space-y-3.5">
        <div>
          <label class="mb-1 block text-xs font-medium text-slate-700">备注名称 *</label>
          <input
            v-model="tokenForm.name"
            type="text"
            class="input"
            placeholder="例如：朋友小明 / 公司电脑 / iPad 备用"
          />
        </div>

        <div>
          <label class="mb-1 block text-xs font-medium text-slate-700">绑定输出方案 *</label>
          <select v-model="tokenForm.profile_id" class="select w-full">
            <option v-for="p in profiles" :key="p.id" :value="p.id">
              {{ p.name }} ({{ p.slug }}.yaml)
            </option>
          </select>
        </div>

        <div>
          <label class="mb-1 block text-xs font-medium text-slate-700">
            自定义 Token（留空则自动生成高熵随机串）
          </label>
          <input
            v-model="tokenForm.custom_token"
            type="text"
            class="input font-mono text-xs"
            placeholder="留空自动生成 32 位安全随机 Token；仅允许字母/数字/._-"
          />
          <p
            v-if="tokenForm.custom_token.trim().length > 0 && tokenForm.custom_token.trim().length < 12"
            class="mt-1 text-[11px] text-amber-700"
          >
            安全提示：短 Token 若暴露在公网可能被字典猜到，建议至少 12 位随机字符或留空自动生成。
          </p>
        </div>

        <div class="space-y-1.5">
          <div class="flex items-center justify-between">
            <label class="text-xs font-medium text-slate-700">过期时间（可选，留空永久有效）</label>
            <div class="flex gap-1">
              <button type="button" class="rounded border border-slate-200 px-1.5 py-0.5 text-[11px] text-slate-600 hover:bg-slate-100 cursor-pointer" @click="setTokenExpiryDays(null)">永久</button>
              <button type="button" class="rounded border border-slate-200 px-1.5 py-0.5 text-[11px] text-slate-600 hover:bg-slate-100 cursor-pointer" @click="setTokenExpiryDays(7)">7天</button>
              <button type="button" class="rounded border border-slate-200 px-1.5 py-0.5 text-[11px] text-slate-600 hover:bg-slate-100 cursor-pointer" @click="setTokenExpiryDays(30)">30天</button>
              <button type="button" class="rounded border border-slate-200 px-1.5 py-0.5 text-[11px] text-slate-600 hover:bg-slate-100 cursor-pointer" @click="setTokenExpiryDays(90)">90天</button>
            </div>
          </div>
          <input v-model="tokenForm.expires_local" type="datetime-local" class="input text-xs" />
        </div>

        <div>
          <label class="mb-1 block text-xs font-medium text-slate-700">补充说明（可选）</label>
          <input
            v-model="tokenForm.note"
            type="text"
            class="input text-xs"
            placeholder="例如：仅限手机使用，不带家宽落地"
          />
        </div>

        <label class="flex items-center gap-2 text-xs text-slate-700 cursor-pointer">
          <input v-model="tokenForm.enabled" type="checkbox" class="rounded border-slate-300" />
          立即启用此 Token
        </label>
      </div>
      <template #footer>
        <button type="button" class="btn btn-secondary" @click="tokenModalOpen = false">取消</button>
        <button type="button" class="btn btn-primary" :disabled="savingToken" @click="saveToken">
          {{ savingToken ? '提交中...' : editingTokenId ? '保存修改' : '签发 Token' }}
        </button>
      </template>
    </Modal>

    <QrModal
      :open="qrOpen"
      :title="qrTitle"
      :profile-name="qrProfileName"
      :mihomo-url="qrMihomoUrl"
      :base64-url="qrBase64Url"
      @close="qrOpen = false"
    />
  </div>
</template>
