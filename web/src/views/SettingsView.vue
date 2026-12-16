<script setup lang="ts">
import { inject, onMounted, ref } from 'vue';
import { BellRing, Download, Save, Trash2, Upload } from 'lucide-vue-next';
import { api } from '../api';

defineProps<{
  disableAuth: boolean;
}>();

const notify = inject<(text: string, type?: 'success' | 'error' | 'info') => void>('notify')!;

const settings = ref({
  global_proxy: '',
  github_mirror: '',
  alert_webhook_url: '',
  auto_sync_interval_min: 360,
  ruleset_sync_interval_min: 1440,
});
const saving = ref(false);
const testingAlert = ref(false);

const pwdForm = ref({
  currentPassword: '',
  newPassword: '',
  confirmPassword: '',
});
const changingPwd = ref(false);
const fileInput = ref<HTMLInputElement | null>(null);

async function load() {
  try {
    settings.value = await api('/api/system/settings');
  } catch (err) {
    notify(err instanceof Error ? err.message : '加载设置失败', 'error');
  }
}

async function saveSettings() {
  saving.value = true;
  try {
    await api('/api/system/settings', { method: 'PUT', body: settings.value });
    notify('系统设置已保存');
  } catch (err) {
    notify(err instanceof Error ? err.message : '保存失败', 'error');
  } finally {
    saving.value = false;
  }
}

async function testAlertWebhook() {
  if (!settings.value.alert_webhook_url.trim()) {
    notify('请先填写告警 Webhook / Bark 地址', 'error');
    return;
  }
  testingAlert.value = true;
  try {
    await api('/api/system/alerts/test', {
      method: 'POST',
      body: { webhookUrl: settings.value.alert_webhook_url.trim() },
    });
    notify('测试通知已发送，请检查接收端');
  } catch (err) {
    notify(err instanceof Error ? err.message : '发送测试通知失败', 'error');
  } finally {
    testingAlert.value = false;
  }
}

async function changePassword() {
  if (changingPwd.value) return;
  if (pwdForm.value.newPassword.length < 6) {
    notify('新密码至少 6 位', 'error');
    return;
  }
  if (pwdForm.value.newPassword !== pwdForm.value.confirmPassword) {
    notify('两次输入的新密码不一致', 'error');
    return;
  }
  changingPwd.value = true;
  try {
    await api('/api/auth/change-password', {
      method: 'POST',
      body: {
        currentPassword: pwdForm.value.currentPassword,
        newPassword: pwdForm.value.newPassword,
      },
    });
    pwdForm.value = { currentPassword: '', newPassword: '', confirmPassword: '' };
    notify('管理员密码已更新，其他设备会话已自动失效');
  } catch (err) {
    notify(err instanceof Error ? err.message : '修改密码失败', 'error');
  } finally {
    changingPwd.value = false;
  }
}

function downloadBackup(includeCache = false) {
  const a = document.createElement('a');
  a.href = includeCache ? '/api/system/backup?includeCache=1' : '/api/system/backup';
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
}

function triggerRestore() {
  fileInput.value?.click();
}

async function handleRestoreFile(e: Event) {
  const input = e.target as HTMLInputElement;
  const file = input.files?.[0];
  if (!file) return;
  try {
    if (file.size > 20 * 1024 * 1024) {
      throw new Error('备份文件过大（上限 20MB），请使用不含缓存的配置备份');
    }
    const text = await file.text();
    const json = JSON.parse(text) as Record<string, unknown>;
    if (!json || typeof json !== 'object' || json.version !== 1) {
      throw new Error('无效的 SubForge 备份文件（缺少 version: 1）');
    }
    if (!confirm('导入备份将覆盖当前所有订阅、节点、规则、策略组、方案和 Token，确定继续？')) {
      return;
    }
    await api('/api/system/restore', { method: 'POST', body: json });
    notify(
      json.includeCache === false
        ? '配置已恢复，正在刷新（请在概览/规则集页点击同步以重新拉取缓存）'
        : '备份已恢复，正在刷新页面',
    );
    setTimeout(() => window.location.reload(), 900);
  } catch (err) {
    notify(err instanceof Error ? err.message : '备份恢复失败', 'error');
  } finally {
    input.value = '';
  }
}

async function clearLogs() {
  if (!confirm('确定清空所有订阅拉取审计日志？')) return;
  try {
    await api('/api/system/logs', { method: 'DELETE' });
    notify('审计日志已清空');
  } catch (err) {
    notify(err instanceof Error ? err.message : '清空失败', 'error');
  }
}

onMounted(load);
</script>

<template>
  <div class="space-y-5">
    <div>
      <h2 class="text-lg font-semibold text-slate-900">系统设置</h2>
      <p class="text-xs text-slate-500">配置网络加速、定时刷新周期、管理员密码和数据备份迁移。</p>
    </div>

    <!-- Fetch & Sync Settings -->
    <div class="card p-4 sm:p-5 space-y-4">
      <h3 class="text-sm font-semibold text-slate-800">网络与定时同步</h3>
      <div class="space-y-3">
        <div>
          <label class="mb-1 block text-xs font-medium text-slate-700">全局 GitHub 镜像加速前缀</label>
          <input
            v-model="settings.github_mirror"
            type="text"
            class="input font-mono text-xs"
            placeholder="例如：https://ghfast.top/ 或 https://your-mirror/gh/"
          />
          <p class="mt-1 text-[11px] text-slate-400">
            拉取远程规则集时自动将 GitHub / raw.githubusercontent.com 地址改写走镜像（支持 ghproxy 前缀式和 /gh/ 网关式）。
          </p>
        </div>

        <div>
          <label class="mb-1 block text-xs font-medium text-slate-700">全局默认抓取代理（可选）</label>
          <input
            v-model="settings.global_proxy"
            type="text"
            class="input font-mono text-xs"
            placeholder="支持 http://host:port 或 socks5://host:port"
          />
        </div>

        <div>
          <label class="mb-1 block text-xs font-medium text-slate-700">运维告警推送 Webhook / Bark（可选）</label>
          <div class="flex flex-col sm:flex-row gap-2">
            <input
              v-model="settings.alert_webhook_url"
              type="text"
              class="input font-mono text-xs flex-1"
              placeholder="例如：https://api.day.app/<你的BarkKey> 或通用 JSON Webhook URL"
            />
            <button
              type="button"
              class="btn btn-secondary btn-sm shrink-0"
              :disabled="testingAlert || !settings.alert_webhook_url.trim()"
              @click="testAlertWebhook"
            >
              <BellRing class="h-3.5 w-3.5" />
              {{ testingAlert ? '发送中...' : '测试推送' }}
            </button>
          </div>
          <p class="mt-1 text-[11px] text-slate-400">
            在机场连续同步失败、即将/已到期、流量耗尽、规则集异常骤降或配置出错自动回退时触发通知（同类事件 6 小时去重）。
          </p>
        </div>

        <div class="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div>
            <label class="mb-1 block text-xs font-medium text-slate-700">机场自动刷新间隔（分钟，0 为关闭）</label>
            <input v-model.number="settings.auto_sync_interval_min" type="number" min="0" class="input" />
          </div>
          <div>
            <label class="mb-1 block text-xs font-medium text-slate-700">规则集自动刷新间隔（分钟，0 为关闭）</label>
            <input v-model.number="settings.ruleset_sync_interval_min" type="number" min="0" class="input" />
          </div>
        </div>
      </div>

      <div class="pt-1">
        <button type="button" class="btn btn-primary btn-sm" :disabled="saving" @click="saveSettings">
          <Save class="h-3.5 w-3.5" />
          {{ saving ? '保存中...' : '保存网络设置' }}
        </button>
      </div>
    </div>

    <!-- Change Password -->
    <div v-if="!disableAuth" class="card p-4 sm:p-5 space-y-4">
      <h3 class="text-sm font-semibold text-slate-800">修改管理员密码</h3>
      <form class="space-y-3" @submit.prevent="changePassword">
        <div class="grid grid-cols-1 gap-3 sm:grid-cols-3">
          <div>
            <label class="mb-1 block text-xs font-medium text-slate-700">当前密码</label>
            <input v-model="pwdForm.currentPassword" type="password" autocomplete="current-password" class="input" required />
          </div>
          <div>
            <label class="mb-1 block text-xs font-medium text-slate-700">新密码（至少 6 位）</label>
            <input v-model="pwdForm.newPassword" type="password" autocomplete="new-password" class="input" required />
          </div>
          <div>
            <label class="mb-1 block text-xs font-medium text-slate-700">确认新密码</label>
            <input v-model="pwdForm.confirmPassword" type="password" autocomplete="new-password" class="input" required />
          </div>
        </div>
        <button type="submit" class="btn btn-secondary btn-sm" :disabled="changingPwd">
          {{ changingPwd ? '更新中...' : '更新密码' }}
        </button>
      </form>
    </div>

    <!-- Backup & Restore -->
    <div class="card p-4 sm:p-5 space-y-4">
      <h3 class="text-sm font-semibold text-slate-800">数据备份与维护</h3>
      <p class="text-xs text-slate-500">
        默认「配置备份」仅导出全部结构配置与凭据（几十 KB，不含可重新拉取的十万级规则缓存），迁移最稳；也支持导出含缓存的完整备份。
      </p>
      <div class="flex flex-wrap gap-2">
        <button type="button" class="btn btn-primary btn-sm" @click="downloadBackup(false)">
          <Download class="h-3.5 w-3.5" />
          导出配置备份（推荐）
        </button>
        <button type="button" class="btn btn-secondary btn-sm" @click="downloadBackup(true)">
          <Download class="h-3.5 w-3.5" />
          导出完整备份（含缓存）
        </button>
        <button type="button" class="btn btn-secondary btn-sm" @click="triggerRestore">
          <Upload class="h-3.5 w-3.5" />
          从备份恢复
        </button>
        <button type="button" class="btn btn-danger btn-sm" @click="clearLogs">
          <Trash2 class="h-3.5 w-3.5" />
          清空拉取审计日志
        </button>
        <input ref="fileInput" type="file" accept="application/json" class="hidden" @change="handleRestoreFile" />
      </div>
    </div>
  </div>
</template>
