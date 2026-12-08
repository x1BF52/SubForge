<script setup lang="ts">
import { inject, ref } from 'vue';
import { Upload } from 'lucide-vue-next';
import { api } from '../api';
import Modal from './Modal.vue';

defineProps<{ open: boolean }>();

const emit = defineEmits<{
  close: [];
  imported: [];
}>();

const notify = inject<(text: string, type?: 'success' | 'error' | 'info') => void>('notify')!;

const iniText = ref('');
const iniReplaceGroups = ref(true);
const iniReplaceRules = ref(true);
const iniSyncNow = ref(true);
const iniImporting = ref(false);
const iniFileInput = ref<HTMLInputElement | null>(null);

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
    iniText.value = '';
    emit('imported');
    emit('close');
  } catch (err) {
    notify(err instanceof Error ? err.message : '导入 .ini 失败', 'error');
  } finally {
    iniImporting.value = false;
  }
}
</script>

<template>
  <Modal :open="open" title="一键导入 subconverter .ini 模板" max-width="max-w-2xl" @close="emit('close')">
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
      <button type="button" class="btn btn-secondary" @click="emit('close')">取消</button>
      <button type="button" class="btn btn-primary" :disabled="iniImporting" @click="submitIniImport">
        {{ iniImporting ? '正在导入并同步...' : '一键导入模板' }}
      </button>
    </template>
  </Modal>
</template>
