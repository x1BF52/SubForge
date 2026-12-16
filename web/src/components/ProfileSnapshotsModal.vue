<script setup lang="ts">
import { inject, ref, watch } from 'vue';
import { Download, Lock, Unlock } from 'lucide-vue-next';
import { api, formatBytes, formatTime } from '../api';
import Badge from './Badge.vue';
import Modal from './Modal.vue';

interface SnapshotDiff {
  addedNodes: string[];
  removedNodes: string[];
  addedGroups: string[];
  removedGroups: string[];
  ruleDelta: number;
  templateChanges: string[];
}

interface ProfileSnapshotItem {
  id: number;
  content_hash: string;
  node_count: number;
  group_count: number;
  rule_count: number;
  byte_length: number;
  created_at: number;
  diff: SnapshotDiff | null;
}

const props = defineProps<{
  open: boolean;
  profileId: string;
  profileName: string;
}>();

const emit = defineEmits<{
  close: [];
  changed: [];
}>();

const notify = inject<(text: string, type?: 'success' | 'error' | 'info') => void>('notify')!;

const loading = ref(false);
const acting = ref(false);
const items = ref<ProfileSnapshotItem[]>([]);
const pinnedSnapshotId = ref<number | null>(null);

async function loadSnapshots() {
  if (!props.profileId) return;
  loading.value = true;
  try {
    const res = await api<{
      items: ProfileSnapshotItem[];
      pinned_snapshot_id: number | null;
    }>(`/api/profiles/${props.profileId}/snapshots`);
    items.value = res.items;
    pinnedSnapshotId.value = res.pinned_snapshot_id ?? null;
  } catch (err) {
    notify(err instanceof Error ? err.message : '加载历史快照失败', 'error');
    emit('close');
  } finally {
    loading.value = false;
  }
}

watch(
  () => [props.open, props.profileId] as const,
  ([isOpen, id]) => {
    if (isOpen && id) {
      loadSnapshots();
    }
  },
  { immediate: true },
);

async function pinSnapshot(snapId: number) {
  acting.value = true;
  try {
    await api(`/api/profiles/${props.profileId}/snapshots/${snapId}/pin`, { method: 'POST' });
    pinnedSnapshotId.value = snapId;
    notify(`已锁定下发历史快照 #${snapId}（客户端将立即回滚到此版本）`);
    emit('changed');
  } catch (err) {
    notify(err instanceof Error ? err.message : '锁定快照失败', 'error');
  } finally {
    acting.value = false;
  }
}

async function unpinSnapshot() {
  acting.value = true;
  try {
    await api(`/api/profiles/${props.profileId}/snapshots/pin`, { method: 'DELETE' });
    pinnedSnapshotId.value = null;
    notify('已解除回滚锁定，恢复实时动态合成');
    emit('changed');
  } catch (err) {
    notify(err instanceof Error ? err.message : '解除锁定失败', 'error');
  } finally {
    acting.value = false;
  }
}

function downloadSnapshot(snapId: number) {
  window.location.href = `/api/profiles/${props.profileId}/snapshots/${snapId}/yaml?download=1`;
}
</script>

<template>
  <Modal
    :open="open"
    :title="`${profileName} · 历史有效快照与回滚`"
    max-width="max-w-2xl"
    @close="emit('close')"
  >
    <div v-if="loading" class="py-10 text-center text-sm text-slate-400">加载历史快照中...</div>
    <div v-else-if="items.length === 0" class="py-10 text-center text-sm text-slate-400">
      暂无历史有效快照（客户端拉取一次 Mihomo 订阅并校验通过后会自动归档，最多保留最近 3 份，用于异常兜底、变更 Diff 与紧急回滚）。
    </div>
    <div v-else class="space-y-3">
      <div
        v-if="pinnedSnapshotId"
        class="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-300 bg-amber-50 px-3.5 py-2.5 text-xs text-amber-900"
      >
        <span>
          当前已<strong>锁定下发快照 #{{ pinnedSnapshotId }}</strong>，订阅接口将直接返回此历史版本（暂不实时合成新改动）。
        </span>
        <button
          type="button"
          class="btn btn-secondary btn-sm shrink-0"
          :disabled="acting"
          @click="unpinSnapshot"
        >
          <Unlock class="h-3.5 w-3.5" />
          解除锁定
        </button>
      </div>
      <p v-else class="text-xs text-slate-500">
        快照三大用途：① 配置模板出错时自动兜底防断网；② 对比每版节点/策略组/规则变更 Diff；③ 改乱规则后一键「锁定下发」紧急回滚，修好后再解除。
      </p>

      <div
        v-for="(snap, idx) in items"
        :key="snap.id"
        class="rounded-xl border p-3.5 space-y-2 transition"
        :class="
          pinnedSnapshotId === snap.id
            ? 'border-amber-400 bg-amber-50/40'
            : 'border-slate-200 bg-white'
        "
      >
        <div class="flex flex-wrap items-center justify-between gap-2">
          <div class="flex flex-wrap items-center gap-2">
            <Badge v-if="pinnedSnapshotId === snap.id" tone="amber">已锁定下发 #{{ snap.id }}</Badge>
            <Badge v-else :tone="idx === 0 ? 'green' : 'neutral'">
              {{ idx === 0 ? '最新有效版 (LKG)' : `历史 #${snap.id}` }}
            </Badge>
            <span class="font-mono text-xs text-slate-500">{{ snap.content_hash.slice(0, 10) }}</span>
            <span class="text-xs text-slate-400">{{ formatTime(snap.created_at) }}</span>
          </div>
          <div class="flex flex-wrap items-center gap-1.5">
            <button
              v-if="pinnedSnapshotId === snap.id"
              type="button"
              class="btn btn-secondary btn-sm"
              :disabled="acting"
              @click="unpinSnapshot"
            >
              <Unlock class="h-3.5 w-3.5" />
              解除锁定
            </button>
            <button
              v-else
              type="button"
              class="btn btn-secondary btn-sm"
              :disabled="acting"
              @click="pinSnapshot(snap.id)"
            >
              <Lock class="h-3.5 w-3.5" />
              锁定回滚
            </button>
            <button type="button" class="btn btn-secondary btn-sm" @click="downloadSnapshot(snap.id)">
              <Download class="h-3.5 w-3.5" />
              下载 YAML
            </button>
          </div>
        </div>

        <div class="flex flex-wrap gap-x-4 gap-y-1 text-xs text-slate-600">
          <span>节点 <strong>{{ snap.node_count }}</strong></span>
          <span>策略组 <strong>{{ snap.group_count }}</strong></span>
          <span>规则 <strong>{{ snap.rule_count.toLocaleString() }}</strong></span>
          <span>体积 <strong>{{ formatBytes(snap.byte_length) }}</strong></span>
        </div>

        <div v-if="snap.diff" class="rounded-lg border border-slate-100 bg-slate-50 p-2.5 text-xs space-y-1">
          <div class="font-medium text-slate-700">相对上一版变更摘要：</div>
          <div v-if="snap.diff.addedNodes.length > 0" class="text-emerald-700">
            + 新增 {{ snap.diff.addedNodes.length }} 个节点：{{ snap.diff.addedNodes.slice(0, 6).join('、') }}<span v-if="snap.diff.addedNodes.length > 6"> 等</span>
          </div>
          <div v-if="snap.diff.removedNodes.length > 0" class="text-rose-700">
            - 移除 {{ snap.diff.removedNodes.length }} 个节点：{{ snap.diff.removedNodes.slice(0, 6).join('、') }}<span v-if="snap.diff.removedNodes.length > 6"> 等</span>
          </div>
          <div v-if="snap.diff.addedGroups.length > 0" class="text-emerald-700">
            + 新增策略组：{{ snap.diff.addedGroups.join('、') }}
          </div>
          <div v-if="snap.diff.removedGroups.length > 0" class="text-rose-700">
            - 移除策略组：{{ snap.diff.removedGroups.join('、') }}
          </div>
          <div v-if="snap.diff.ruleDelta !== 0" class="text-blue-700">
            规则数变化：{{ snap.diff.ruleDelta > 0 ? `+${snap.diff.ruleDelta}` : snap.diff.ruleDelta }} 条
          </div>
          <div v-for="tc in snap.diff.templateChanges" :key="tc" class="text-amber-700 font-mono text-[11px]">
            ~ {{ tc }}
          </div>
          <div
            v-if="
              snap.diff.addedNodes.length === 0 &&
              snap.diff.removedNodes.length === 0 &&
              snap.diff.addedGroups.length === 0 &&
              snap.diff.removedGroups.length === 0 &&
              snap.diff.ruleDelta === 0 &&
              snap.diff.templateChanges.length === 0
            "
            class="text-slate-400"
          >
            仅节点参数或规则细节微调，节点/组列表与总数无变化。
          </div>
        </div>
      </div>
    </div>
    <template #footer>
      <button type="button" class="btn btn-secondary" @click="emit('close')">关闭</button>
    </template>
  </Modal>
</template>
