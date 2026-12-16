<script setup lang="ts">
import { computed, inject, ref, watch } from 'vue';
import { api } from '../api';
import Badge from './Badge.vue';
import Modal from './Modal.vue';
import type { RulesetCatalogItem } from '../types';

const props = defineProps<{ open: boolean }>();

const emit = defineEmits<{
  close: [];
  added: [];
}>();

const notify = inject<(text: string, type?: 'success' | 'error' | 'info') => void>('notify')!;

const catalogItems = ref<RulesetCatalogItem[]>([]);
const catalogCategory = ref('全部');
const catalogAddingKeys = ref<Set<string>>(new Set());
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

watch(
  () => props.open,
  async (isOpen) => {
    if (!isOpen) return;
    try {
      const res = await api<{ items: RulesetCatalogItem[] }>('/api/rulesets/catalog');
      catalogItems.value = res.items;
      const targets: Record<string, string> = { ...catalogTargets.value };
      for (const item of res.items) {
        if (!targets[item.key]) {
          targets[item.key] = item.defaultTarget;
        }
      }
      catalogTargets.value = targets;
    } catch (err) {
      notify(err instanceof Error ? err.message : '加载精选目录失败', 'error');
    }
  },
  { immediate: true },
);

async function addFromCatalog(item: RulesetCatalogItem) {
  if (catalogAddingKeys.value.has(item.key) || item.alreadyAdded) return;
  const nextSet = new Set(catalogAddingKeys.value);
  nextSet.add(item.key);
  catalogAddingKeys.value = nextSet;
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
    emit('added');
  } catch (err) {
    notify(err instanceof Error ? err.message : '添加失败', 'error');
  } finally {
    const doneSet = new Set(catalogAddingKeys.value);
    doneSet.delete(item.key);
    catalogAddingKeys.value = doneSet;
  }
}
</script>

<template>
  <Modal :open="open" title="精选规则集库（一键添加）" max-width="max-w-3xl" @close="emit('close')">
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
              :disabled="item.alreadyAdded || catalogAddingKeys.has(item.key)"
              @click="addFromCatalog(item)"
            >
              {{ item.alreadyAdded ? '已添加' : catalogAddingKeys.has(item.key) ? '同步中...' : '一键添加' }}
            </button>
          </div>
        </div>
      </div>
    </div>
    <template #footer>
      <button type="button" class="btn btn-secondary" @click="emit('close')">关闭</button>
    </template>
  </Modal>
</template>
