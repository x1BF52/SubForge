<script setup lang="ts">
import { inject, ref, watch } from 'vue';
import { AlertTriangle, Eye, Upload } from 'lucide-vue-next';
import { api } from '../api';
import Modal from './Modal.vue';

const props = defineProps<{ open: boolean }>();

const emit = defineEmits<{
  close: [];
  imported: [];
}>();

const notify = inject<(text: string, type?: 'success' | 'error' | 'info') => void>('notify')!;

interface IniPreviewResult {
  importedGroups: number;
  importedCustomRules: number;
  importedRulesets: number;
  finalTarget: string | null;
  warnings: string[];
  groupNames: string[];
  rulesetNames: string[];
  affectedProfiles: {
    id: string;
    name: string;
    slug: string;
    currentFinalTarget: string;
    hasCustomGroupFilter: boolean;
    hasCustomRulesetFilter: boolean;
    hasExcludedCustomRules: boolean;
  }[];
}

const iniText = ref('');
const iniReplaceGroups = ref(true);
const iniReplaceRules = ref(true);
const iniSyncNow = ref(true);
const iniResetProfileFilters = ref(false);
const iniUpdateFinalTarget = ref(false);
const iniPreviewing = ref(false);
const iniPreview = ref<IniPreviewResult | null>(null);
const iniImporting = ref(false);
const iniFileInput = ref<HTMLInputElement | null>(null);

watch(iniText, () => {
  iniPreview.value = null;
});

watch(
  () => props.open,
  (isOpen) => {
    if (isOpen) {
      iniPreview.value = null;
      iniResetProfileFilters.value = false;
      iniUpdateFinalTarget.value = false;
    }
  },
);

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

async function previewIniImport() {
  if (!iniText.value.trim()) {
    notify('请先粘贴或选择 .ini 文件', 'error');
    return;
  }
  iniPreviewing.value = true;
  try {
    const res = await api<IniPreviewResult>('/api/rulesets/import-ini', {
      method: 'POST',
      body: {
        content: iniText.value,
        replaceGroups: iniReplaceGroups.value,
        replaceRules: iniReplaceRules.value,
        resetProfileFilters: iniResetProfileFilters.value,
        updateFinalTarget: iniUpdateFinalTarget.value,
        dryRun: true,
      },
    });
    iniPreview.value = res;
    iniUpdateFinalTarget.value = Boolean(res.affectedProfiles.length <= 1 && res.finalTarget);
  } catch (err) {
    notify(err instanceof Error ? err.message : '解析预览失败', 'error');
  } finally {
    iniPreviewing.value = false;
  }
}

async function submitIniImport() {
  if (!iniText.value.trim()) {
    notify('请粘贴或选择 .ini 文件', 'error');
    return;
  }
  const filterNote = iniResetProfileFilters.value
    ? '（注意：将清空各方案原有策略组/规则集筛选）'
    : '（已有方案筛选将按名称/URL 自动映射保留）';
  if (
    (iniReplaceGroups.value || iniReplaceRules.value) &&
    !confirm(`导入将覆盖已勾选替换的策略组/规则集与自定义规则${filterNote}，确定继续？`)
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
        resetProfileFilters: iniResetProfileFilters.value,
        updateFinalTarget: iniUpdateFinalTarget.value,
      },
    });
    const syncMsg = res.sync ? `，远程规则集同步 ${res.sync.ok}/${res.sync.total} 成功` : '';
    const warnMsg = res.warnings.length > 0 ? `（含 ${res.warnings.length} 条提示）` : '';
    notify(
      `导入完成：${res.importedGroups} 个策略组、${res.importedCustomRules} 条内联规则、${res.importedRulesets} 个远程规则集${syncMsg}${warnMsg}`,
    );
    iniText.value = '';
    iniPreview.value = null;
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
        <div class="flex flex-wrap items-center gap-x-4 gap-y-1.5 text-xs text-slate-700">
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
            导入后立即拉取远程规则集
          </label>
          <label class="flex items-center gap-1.5 cursor-pointer">
            <input v-model="iniUpdateFinalTarget" type="checkbox" class="rounded border-slate-300" />
            同步覆盖各方案兜底策略 (MATCH)
          </label>
          <label class="flex items-center gap-1.5 cursor-pointer">
            <input v-model="iniResetProfileFilters" type="checkbox" class="rounded border-slate-300" />
            清空各方案原有筛选（不勾则按名称/URL 自动保留）
          </label>
        </div>
        <button type="button" class="btn btn-secondary btn-sm shrink-0" @click="iniFileInput?.click()">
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
        rows="10"
        class="input font-mono text-xs"
        placeholder="[custom]&#10;ruleset=全球直连,[]GEOSITE,private&#10;ruleset=全球直连,clash-domain:https://...&#10;...&#10;custom_proxy_group=手动选择`select`[]自动选择`.*"
      />

      <!-- Dry-run preview panel -->
      <div v-if="iniPreview" class="rounded-xl border border-blue-200 bg-blue-50/50 p-3 text-xs space-y-2">
        <div class="flex flex-wrap items-center gap-x-4 gap-y-1 font-medium text-blue-900">
          <span>解析预览：</span>
          <span>策略组 <strong>{{ iniPreview.importedGroups }}</strong></span>
          <span>内联单条规则 <strong>{{ iniPreview.importedCustomRules }}</strong></span>
          <span>远程规则集 <strong>{{ iniPreview.importedRulesets }}</strong></span>
          <span v-if="iniPreview.finalTarget">MATCH 兜底：<strong>{{ iniPreview.finalTarget }}</strong></span>
        </div>
        <div v-if="iniPreview.affectedProfiles.length > 0" class="text-[11px] text-slate-600">
          当前共有 {{ iniPreview.affectedProfiles.length }} 个订阅方案（{{ iniPreview.affectedProfiles.map((p) => p.name).join('、') }}）。
          <span v-if="!iniResetProfileFilters" class="text-emerald-700">
            多方案保护已生效：各方案自定义的策略组/规则集筛选和排除规则将按名称/URL 自动重新映射保留。
          </span>
          <span v-else class="text-amber-700">
            注意：已勾选清空筛选，所有方案的策略组与规则集筛选将重置为全部启用。
          </span>
        </div>
        <div v-if="iniPreview.warnings.length > 0" class="rounded-lg border border-amber-200 bg-amber-50 p-2 text-[11px] text-amber-800 space-y-0.5 max-h-24 overflow-y-auto">
          <div class="flex items-center gap-1 font-medium">
            <AlertTriangle class="h-3.5 w-3.5 shrink-0" />
            解析提示 ({{ iniPreview.warnings.length }})
          </div>
          <div v-for="(w, i) in iniPreview.warnings.slice(0, 8)" :key="i">• {{ w }}</div>
          <div v-if="iniPreview.warnings.length > 8" class="text-amber-600/90">
            … 其余 {{ iniPreview.warnings.length - 8 }} 条提示已省略
          </div>
        </div>
      </div>
    </div>
    <template #footer>
      <button type="button" class="btn btn-secondary" @click="emit('close')">取消</button>
      <button type="button" class="btn btn-secondary" :disabled="iniPreviewing || !iniText.trim()" @click="previewIniImport">
        <Eye class="h-3.5 w-3.5" />
        {{ iniPreviewing ? '解析中...' : '预览影响' }}
      </button>
      <button type="button" class="btn btn-primary" :disabled="iniImporting" @click="submitIniImport">
        {{ iniImporting ? '正在导入并同步...' : '确认导入模板' }}
      </button>
    </template>
  </Modal>
</template>
