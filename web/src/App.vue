<script setup lang="ts">
import { onMounted, provide, ref } from 'vue';
import {
  FileCode2,
  GitFork,
  Layers,
  LayoutDashboard,
  Link2,
  LogOut,
  Menu,
  Rss,
  Settings,
  Shield,
  X,
} from 'lucide-vue-next';
import { api, setUnauthorizedHandler } from './api';
import LoginView from './components/LoginView.vue';
import DashboardView from './views/DashboardView.vue';
import SubscriptionsView from './views/SubscriptionsView.vue';
import NodesChainsView from './views/NodesChainsView.vue';
import RulesView from './views/RulesView.vue';
import GroupsTemplateView from './views/GroupsTemplateView.vue';
import ProfilesView from './views/ProfilesView.vue';
import SettingsView from './views/SettingsView.vue';

type NavKey = 'dashboard' | 'subscriptions' | 'nodes' | 'rules' | 'groups' | 'profiles' | 'settings';

const authChecked = ref(false);
const authError = ref('');
const disableAuth = ref(false);
const configured = ref(true);
const authenticated = ref(false);
const activeNav = ref<NavKey>('dashboard');
const mobileMenuOpen = ref(false);

interface ToastItem {
  id: number;
  type: 'success' | 'error' | 'info';
  text: string;
}
const toasts = ref<ToastItem[]>([]);
let toastSeq = 0;

function notify(text: string, type: 'success' | 'error' | 'info' = 'success') {
  const id = ++toastSeq;
  toasts.value.push({ id, type, text });
  setTimeout(() => {
    toasts.value = toasts.value.filter((t) => t.id !== id);
  }, 3400);
}
provide('notify', notify);

const navItems: { key: NavKey; label: string; icon: unknown }[] = [
  { key: 'dashboard', label: '概览', icon: LayoutDashboard },
  { key: 'subscriptions', label: '机场订阅', icon: Rss },
  { key: 'nodes', label: '自建与链式代理', icon: GitFork },
  { key: 'rules', label: '规则集与自定义规则', icon: Shield },
  { key: 'groups', label: '策略组与模板', icon: Layers },
  { key: 'profiles', label: '订阅方案与 Token', icon: Link2 },
  { key: 'settings', label: '系统设置', icon: Settings },
];

async function checkAuth() {
  authError.value = '';
  try {
    const status = await api<{
      disableAuth: boolean;
      configured: boolean;
      authenticated: boolean;
    }>('/api/auth/status');
    disableAuth.value = status.disableAuth;
    configured.value = status.configured;
    authenticated.value = status.authenticated;
  } catch (err) {
    authError.value = err instanceof Error ? err.message : '无法连接后端服务';
  } finally {
    authChecked.value = true;
  }
}

async function logout() {
  await api('/api/auth/logout', { method: 'POST' }).catch(() => {});
  authenticated.value = false;
  configured.value = true;
}

function selectNav(key: NavKey) {
  activeNav.value = key;
  mobileMenuOpen.value = false;
}

onMounted(() => {
  setUnauthorizedHandler(() => {
    authenticated.value = false;
  });
  checkAuth();
});
</script>

<template>
  <div v-if="!authChecked" class="flex min-h-screen items-center justify-center text-sm text-slate-500">
    加载中...
  </div>

  <div v-else-if="authError" class="flex min-h-screen items-center justify-center bg-slate-50 px-4">
    <div class="card w-full max-w-sm p-6 text-center space-y-3">
      <div class="text-sm font-semibold text-slate-800">无法连接后端服务</div>
      <div class="text-xs text-rose-600">{{ authError }}</div>
      <button type="button" class="btn btn-primary btn-sm" @click="checkAuth">重新连接</button>
    </div>
  </div>

  <LoginView
    v-else-if="!authenticated"
    :configured="configured"
    @authenticated="
      configured = true;
      authenticated = true;
    "
  />

  <div v-else class="flex min-h-screen bg-slate-50">
    <!-- Desktop Sidebar -->
    <aside class="hidden w-56 shrink-0 flex-col border-r border-slate-200 bg-white lg:flex">
      <div class="flex h-14 items-center gap-2.5 border-b border-slate-200 px-5">
        <div class="flex h-7 w-7 items-center justify-center rounded-md bg-blue-600 text-white">
          <FileCode2 class="h-4 w-4" />
        </div>
        <div>
          <div class="text-sm font-semibold text-slate-900 leading-tight">SubForge</div>
          <div class="text-[11px] text-slate-400">Mihomo 订阅管理</div>
        </div>
      </div>

      <nav class="flex-1 space-y-1 p-3">
        <button
          v-for="item in navItems"
          :key="item.key"
          type="button"
          class="flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-sm font-medium transition cursor-pointer"
          :class="
            activeNav === item.key
              ? 'bg-blue-50 text-blue-700'
              : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'
          "
          @click="selectNav(item.key)"
        >
          <component :is="item.icon" class="h-4 w-4 shrink-0" />
          <span class="truncate">{{ item.label }}</span>
        </button>
      </nav>

      <div v-if="!disableAuth" class="border-t border-slate-200 p-3">
        <button
          type="button"
          class="flex w-full items-center gap-2 rounded-lg px-3 py-2 text-sm text-slate-500 hover:bg-slate-100 hover:text-slate-800 cursor-pointer"
          @click="logout"
        >
          <LogOut class="h-4 w-4" />
          退出登录
        </button>
      </div>
    </aside>

    <!-- Mobile drawer -->
    <div
      v-if="mobileMenuOpen"
      class="fixed inset-0 z-40 bg-slate-900/35 lg:hidden"
      @click="mobileMenuOpen = false"
    >
      <aside class="flex h-full w-60 flex-col bg-white shadow-xl" @click.stop>
        <div class="flex h-14 items-center justify-between border-b border-slate-200 px-4">
          <span class="text-sm font-semibold text-slate-900">SubForge</span>
          <button type="button" class="p-1 text-slate-500" @click="mobileMenuOpen = false">
            <X class="h-5 w-5" />
          </button>
        </div>
        <nav class="flex-1 space-y-1 p-3">
          <button
            v-for="item in navItems"
            :key="item.key"
            type="button"
            class="flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-sm font-medium"
            :class="
              activeNav === item.key ? 'bg-blue-50 text-blue-700' : 'text-slate-600 hover:bg-slate-100'
            "
            @click="selectNav(item.key)"
          >
            <component :is="item.icon" class="h-4 w-4" />
            {{ item.label }}
          </button>
        </nav>
        <div v-if="!disableAuth" class="border-t border-slate-200 p-3">
          <button
            type="button"
            class="flex w-full items-center gap-2 rounded-lg px-3 py-2 text-sm text-slate-500"
            @click="logout"
          >
            <LogOut class="h-4 w-4" />
            退出登录
          </button>
        </div>
      </aside>
    </div>

    <!-- Main area -->
    <div class="flex min-w-0 flex-1 flex-col">
      <header class="flex h-14 items-center justify-between border-b border-slate-200 bg-white px-4 lg:hidden">
        <div class="flex items-center gap-2">
          <button type="button" class="rounded-md p-1.5 text-slate-600 hover:bg-slate-100" @click="mobileMenuOpen = true">
            <Menu class="h-5 w-5" />
          </button>
          <span class="text-sm font-semibold text-slate-900">
            {{ navItems.find((i) => i.key === activeNav)?.label }}
          </span>
        </div>
        <span class="text-xs text-slate-400">SubForge</span>
      </header>

      <main class="mx-auto w-full max-w-6xl flex-1 p-4 sm:p-6">
        <DashboardView v-if="activeNav === 'dashboard'" @navigate="selectNav" />
        <SubscriptionsView v-else-if="activeNav === 'subscriptions'" />
        <NodesChainsView v-else-if="activeNav === 'nodes'" />
        <RulesView v-else-if="activeNav === 'rules'" />
        <GroupsTemplateView v-else-if="activeNav === 'groups'" />
        <ProfilesView v-else-if="activeNav === 'profiles'" />
        <SettingsView v-else-if="activeNav === 'settings'" :disable-auth="disableAuth" />
      </main>
    </div>

    <!-- Toast Notifications -->
    <div class="fixed right-4 bottom-4 z-50 flex flex-col gap-2">
      <div
        v-for="t in toasts"
        :key="t.id"
        class="rounded-lg border px-4 py-2.5 text-sm shadow-md transition"
        :class="{
          'border-emerald-200 bg-emerald-50 text-emerald-800': t.type === 'success',
          'border-rose-200 bg-rose-50 text-rose-800': t.type === 'error',
          'border-slate-200 bg-white text-slate-800': t.type === 'info',
        }"
      >
        {{ t.text }}
      </div>
    </div>
  </div>
</template>
