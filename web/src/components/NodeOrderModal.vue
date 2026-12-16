<script setup lang="ts">
import { computed, inject, ref, watch } from 'vue';
import {
  ArrowDown,
  ArrowUp,
  ChevronsDown,
  ChevronsUp,
  Eye,
  EyeOff,
  GripVertical,
  Pin,
  RotateCcw,
  Save,
} from 'lucide-vue-next';
import { api } from '../api';
import Badge from './Badge.vue';
import Modal from './Modal.vue';
import type { ProfileItem, ProfileNodeItem, SubscriptionItem } from '../types';

const props = defineProps<{
  open: boolean;
  profile: ProfileItem | null;
  subscriptions: SubscriptionItem[];
}>();

const emit = defineEmits<{
  close: [];
  saved: [];
}>();

const notify = inject<(text: string, type?: 'success' | 'error' | 'info') => void>('notify')!;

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
  for (const s of props.subscriptions) m.set(s.id, s.name);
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

const isOrderFiltered = computed(
  () => Boolean(orderSearch.value.trim()) || orderSourceFilter.value !== 'all',
);

let loadOrderSeq = 0;

async function reloadOrderNodes(profileId: string) {
  const seq = ++loadOrderSeq;
  try {
    const res = await api<{ nodes: ProfileNodeItem[] }>(`/api/profiles/${profileId}/nodes`);
    if (seq !== loadOrderSeq) return;
    orderNodes.value = res.nodes;
  } catch (err) {
    if (seq !== loadOrderSeq) return;
    notify(err instanceof Error ? err.message : '加载节点列表失败', 'error');
  }
}

watch(
  () => [props.open, props.profile?.id] as const,
  async ([isOpen, profileId]) => {
    const p = props.profile;
    if (!isOpen || !p || !profileId) return;
    orderSearch.value = '';
    orderSourceFilter.value = 'all';
    orderDirty.value = false;
    orderAutoSort.value = p.auto_sort_mode;

    const allSources = ['chains', 'custom', ...props.subscriptions.map((s) => s.id)];
    const merged = [...p.source_order.filter((id) => allSources.includes(id))];
    for (const id of allSources) {
      if (!merged.includes(id)) merged.push(id);
    }
    orderSourceOrder.value = merged;
    await reloadOrderNodes(p.id);
  },
  { immediate: true },
);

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

function onDragStart(idx: number, e: DragEvent) {
  dragIndex.value = idx;
  if (e.dataTransfer) {
    e.dataTransfer.effectAllowed = 'move';
    // Required by Firefox for HTML5 drag-and-drop to initiate
    e.dataTransfer.setData('text/plain', String(idx));
  }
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
  const fromIdx = dragIndex.value;
  // Highlight border is rendered on the top edge of targetIdx, so dragging downwards
  // should insert directly BEFORE targetIdx (accounting for the removed element).
  const insertIdx = fromIdx < targetIdx ? targetIdx - 1 : targetIdx;
  if (insertIdx === fromIdx) {
    dragIndex.value = null;
    dragOverIndex.value = null;
    return;
  }
  const list = [...orderNodes.value];
  const [moved] = list.splice(fromIdx, 1);
  list.splice(insertIdx, 0, moved);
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
  if (!props.profile) return;
  orderSaving.value = true;
  try {
    await api(`/api/profiles/${props.profile.id}/order`, {
      method: 'PUT',
      body: {
        source_order: orderSourceOrder.value,
        auto_sort_mode: orderAutoSort.value,
        node_order: [],
        pinned_keys: orderNodes.value.filter((n) => n.pinned).map((n) => n.stableKey),
        excluded_keys: orderNodes.value.filter((n) => n.excluded).map((n) => n.stableKey),
      },
    });
    await reloadOrderNodes(props.profile.id);
    orderDirty.value = false;
    emit('saved');
    notify('已按来源优先级与自动排序器重新排列');
  } catch (err) {
    notify(err instanceof Error ? err.message : '重排失败', 'error');
  } finally {
    orderSaving.value = false;
  }
}

async function saveNodeOrder() {
  if (!props.profile) return;
  orderSaving.value = true;
  try {
    await api(`/api/profiles/${props.profile.id}/order`, {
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
    orderDirty.value = false;
    emit('saved');
    emit('close');
  } catch (err) {
    notify(err instanceof Error ? err.message : '保存失败', 'error');
  } finally {
    orderSaving.value = false;
  }
}

function handleClose() {
  if (orderSaving.value) return;
  if (orderDirty.value && !confirm('节点排序修改尚未保存，确定放弃修改并关闭？')) {
    return;
  }
  emit('close');
}
</script>

<template>
  <Modal
    :open="open"
    :title="profile ? `${profile.name} · 调整节点顺序` : '节点排序'"
    max-width="max-w-5xl"
    @close="handleClose"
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
            <select v-model="orderAutoSort" class="select w-full" @change="orderDirty = true">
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
            @dragstart="onDragStart(fullIdx, $event)"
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
      <button type="button" class="btn btn-secondary" @click="handleClose">取消</button>
      <button type="button" class="btn btn-primary" :disabled="orderSaving" @click="saveNodeOrder">
        <Save class="h-3.5 w-3.5" />
        {{ orderSaving ? '保存中...' : '保存节点顺序' }}
      </button>
    </template>
  </Modal>
</template>
