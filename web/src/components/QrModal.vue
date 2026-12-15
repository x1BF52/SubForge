<script setup lang="ts">
import { computed, onUnmounted, ref, watch } from 'vue';
import QRCode from 'qrcode';
import { Check, Copy, ExternalLink } from 'lucide-vue-next';
import { copyToClipboard } from '../api';
import Modal from './Modal.vue';

const props = defineProps<{
  open: boolean;
  title: string;
  profileName?: string;
  mihomoUrl: string;
  base64Url: string;
}>();

const clashDeepLink = computed(
  () =>
    `clash://install-config?url=${encodeURIComponent(props.mihomoUrl)}&name=${encodeURIComponent(props.profileName || 'SubForge')}`,
);

const emit = defineEmits<{ close: [] }>();
const activeTab = ref<'mihomo' | 'base64'>('mihomo');
const qrDataUrl = ref('');
const copied = ref(false);
let qrReqSeq = 0;
let copiedTimer: ReturnType<typeof setTimeout> | null = null;

async function renderQr() {
  const reqId = ++qrReqSeq;
  const url = activeTab.value === 'mihomo' ? props.mihomoUrl : props.base64Url;
  if (!url) {
    qrDataUrl.value = '';
    return;
  }
  try {
    const dataUrl = await QRCode.toDataURL(url, { width: 220, margin: 2 });
    if (reqId === qrReqSeq) {
      qrDataUrl.value = dataUrl;
    }
  } catch {
    if (reqId === qrReqSeq) {
      qrDataUrl.value = '';
    }
  }
}

watch(
  [() => props.open, activeTab, () => props.mihomoUrl, () => props.base64Url],
  () => {
    if (props.open) renderQr();
  },
  { immediate: true },
);

async function handleCopy() {
  const url = activeTab.value === 'mihomo' ? props.mihomoUrl : props.base64Url;
  if (await copyToClipboard(url)) {
    copied.value = true;
    if (copiedTimer) clearTimeout(copiedTimer);
    copiedTimer = setTimeout(() => {
      copied.value = false;
      copiedTimer = null;
    }, 1500);
  }
}

onUnmounted(() => {
  if (copiedTimer) clearTimeout(copiedTimer);
});
</script>

<template>
  <Modal :open="open" :title="title" max-width="max-w-md" @close="emit('close')">
    <div class="space-y-4">
      <div class="flex rounded-lg border border-slate-200 bg-slate-100 p-1">
        <button
          type="button"
          class="flex-1 rounded-md py-1.5 text-xs font-medium cursor-pointer transition"
          :class="activeTab === 'mihomo' ? 'bg-white text-slate-900 shadow-2xs' : 'text-slate-600'"
          @click="activeTab = 'mihomo'"
        >
          Mihomo / Clash YAML
        </button>
        <button
          type="button"
          class="flex-1 rounded-md py-1.5 text-xs font-medium cursor-pointer transition"
          :class="activeTab === 'base64' ? 'bg-white text-slate-900 shadow-2xs' : 'text-slate-600'"
          @click="activeTab = 'base64'"
        >
          Base64 纯节点
        </button>
      </div>

      <div class="flex justify-center py-2">
        <img
          v-if="qrDataUrl"
          :src="qrDataUrl"
          alt="Subscription QR Code"
          class="h-52 w-52 rounded-lg border border-slate-200 bg-white p-1"
        />
      </div>

      <div class="space-y-1.5">
        <label class="text-xs font-medium text-slate-600">订阅链接</label>
        <div class="flex gap-2">
          <input
            type="text"
            readonly
            :value="activeTab === 'mihomo' ? mihomoUrl : base64Url"
            class="input min-w-0 flex-1 font-mono text-xs bg-slate-50"
            @focus="($event.target as HTMLInputElement).select()"
          />
          <button type="button" class="btn btn-primary shrink-0" @click="handleCopy">
            <Check v-if="copied" class="h-4 w-4" />
            <Copy v-else class="h-4 w-4" />
            {{ copied ? '已复制' : '复制' }}
          </button>
        </div>
      </div>

      <div v-if="activeTab === 'mihomo'" class="pt-1">
        <a :href="clashDeepLink" class="btn btn-secondary w-full text-xs">
          <ExternalLink class="h-3.5 w-3.5" />
          一键拉起 Clash / Mihomo 客户端导入
        </a>
      </div>

      <p class="text-xs text-slate-500">
        支持 Clash Verge Rev、FlClash、Mihomo Party、Clash Mi、Stash 等客户端直接导入。若链接泄露，可在方案列表中一键重置 Token。
      </p>
    </div>
  </Modal>
</template>
