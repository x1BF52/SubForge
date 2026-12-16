<script setup lang="ts">
import { ref } from 'vue';
import { Eye, EyeOff, Lock, ShieldCheck } from 'lucide-vue-next';
import { api } from '../api';

const props = defineProps<{
  configured: boolean;
}>();

const emit = defineEmits<{
  authenticated: [];
}>();

const setupToken = ref('');
const password = ref('');
const confirmPassword = ref('');
const showPassword = ref(false);
const remember = ref(true);
const loading = ref(false);
const errorMsg = ref('');

async function submit() {
  if (loading.value) return;
  errorMsg.value = '';
  if (!props.configured) {
    if (!setupToken.value.trim()) {
      errorMsg.value = '请输入启动日志中打印的初始化口令 (Setup Token)';
      return;
    }
    if (password.value.length < 6) {
      errorMsg.value = '管理员密码至少需要 6 位字符';
      return;
    }
    if (password.value !== confirmPassword.value) {
      errorMsg.value = '两次输入的密码不一致';
      return;
    }
  }

  loading.value = true;
  try {
    if (props.configured) {
      await api('/api/auth/login', {
        method: 'POST',
        body: { password: password.value, remember: remember.value },
      });
    } else {
      await api('/api/auth/setup', {
        method: 'POST',
        body: { setupToken: setupToken.value.trim(), password: password.value },
      });
    }
    emit('authenticated');
  } catch (err) {
    errorMsg.value = err instanceof Error ? err.message : '操作失败';
  } finally {
    loading.value = false;
  }
}
</script>

<template>
  <div class="flex min-h-dvh items-center justify-center bg-slate-50 px-4 py-8">
    <div class="card w-full max-w-sm p-6 sm:p-7">
      <div class="mb-6 flex items-center gap-3">
        <div class="flex h-10 w-10 items-center justify-center rounded-lg bg-blue-50 text-blue-600 border border-blue-100 shrink-0">
          <ShieldCheck v-if="!configured" class="h-5 w-5" />
          <Lock v-else class="h-5 w-5" />
        </div>
        <div>
          <h1 class="text-lg font-semibold text-slate-900">SubForge</h1>
          <p class="text-xs text-slate-500">
            {{ configured ? '登录管理后台' : '首次启动 · 设置管理员密码' }}
          </p>
        </div>
      </div>

      <form class="space-y-4" @submit.prevent="submit">
        <div v-if="!configured">
          <label class="mb-1.5 block text-xs font-medium text-slate-700">
            初始化口令 (Setup Token)
          </label>
          <input
            v-model="setupToken"
            type="text"
            class="input font-mono text-xs"
            autocomplete="one-time-code"
            required
            autofocus
            placeholder="查看服务启动日志获取"
          />
          <p class="mt-1 text-[11px] text-slate-400">
            防止未初始化期间被公网抢先接管；也可在 .env 直接设置 ADMIN_PASSWORD。
          </p>
        </div>

        <div>
          <label class="mb-1.5 block text-xs font-medium text-slate-700">
            {{ configured ? '管理员密码' : '设置管理员密码（至少 6 位）' }}
          </label>
          <div class="relative">
            <input
              v-model="password"
              :type="showPassword ? 'text' : 'password'"
              class="input pr-10"
              :autocomplete="configured ? 'current-password' : 'new-password'"
              :autofocus="configured"
              required
              placeholder="请输入密码"
            />
            <button
              type="button"
              class="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 text-slate-400 hover:text-slate-700 cursor-pointer"
              :aria-label="showPassword ? '隐藏密码' : '显示密码'"
              @click="showPassword = !showPassword"
            >
              <EyeOff v-if="showPassword" class="h-4 w-4" />
              <Eye v-else class="h-4 w-4" />
            </button>
          </div>
        </div>

        <div v-if="!configured">
          <label class="mb-1.5 block text-xs font-medium text-slate-700">确认密码</label>
          <input
            v-model="confirmPassword"
            :type="showPassword ? 'text' : 'password'"
            class="input"
            autocomplete="new-password"
            required
            placeholder="再次输入密码"
          />
        </div>

        <label v-if="configured" class="flex items-center gap-2 text-xs text-slate-600 cursor-pointer">
          <input v-model="remember" type="checkbox" class="rounded border-slate-300 text-blue-600" />
          保持登录 30 天
        </label>

        <div
          v-if="errorMsg"
          class="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700"
        >
          {{ errorMsg }}
        </div>

        <button type="submit" class="btn btn-primary w-full" :disabled="loading">
          {{ loading ? '提交中...' : configured ? '登录' : '完成初始化' }}
        </button>
      </form>
    </div>
  </div>
</template>
