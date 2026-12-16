<script setup lang="ts">
import { defineAsyncComponent, onMounted, onUnmounted, provide, ref } from 'vue';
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

const DashboardView = defineAsyncComponent(() => import('./views/DashboardView.vue'));
const SubscriptionsView = defineAsyncComponent(() => import('./views/SubscriptionsView.vue'));
const NodesChainsView = defineAsyncComponent(() => import('./views/NodesChainsView.vue'));
const RulesView = defineAsyncComponent(() => import('./views/RulesView.vue'));
const GroupsTemplateView = defineAsyncComponent(() => import('./views/GroupsTemplateView.vue'));
const ProfilesView = defineAsyncComponent(() => import('./views/ProfilesView.vue'));
const SettingsView = defineAsyncComponent(() => import('./views/SettingsView.vue'));

type NavKey = 'dashboard' | 'subscriptions' | 'nodes' | 'rules' | 'groups' | 'profiles' | 'settings';

const VALID_NAV_KEYS = new Set<NavKey>([
  'dashboard',
  'subscriptions',
  'nodes',
  'rules',
  'groups',
  'profiles',
  'settings',
]);

function readNavFromHash(): NavKey {
  const raw = window.location.hash.replace(/^#\/?/, '').trim() as NavKey;
  return VALID_NAV_KEYS.has(raw) ? raw : 'dashboard';
}

const authChecked = ref(false);
const authError = ref('');
const disableAuth = ref(false);
const configured = ref(true);
const authenticated = ref(false);
const activeNav = ref<NavKey>(readNavFromHash());
const mobileMenuOpen = ref(false);

interface ToastItem {
  id: number;
  type: 'success' | 'error' | 'info';
  text: string;
}
const toasts = ref<ToastItem[]>([]);
let toastSeq = 0;

function dismissToast(id: number) {
  toasts.value = toasts.value.filter((t) => t.id !== id);
}

function notify(text: string, type: 'success' | 'error' | 'info' = 'success') {
  const id = ++toastSeq;
  toasts.value.push({ id, type, text });
  if (toasts.value.length > 4) {
    toasts.value.shift();
  }
  setTimeout(() => {
    dismissToast(id);
  }, type === 'error' ? 5000 : 3400);
}
provide('notify', notify);

const navItems: { key: NavKey; label: string; shortLabel: string; icon: unknown }[] = [
  { key: 'dashboard', label: '概览', shortLabel: '概览', icon: LayoutDashboard },
  { key: 'subscriptions', label: '机场订阅', shortLabel: '机场', icon: Rss },
  { key: 'nodes', label: '自建与链式代理', shortLabel: '自建/链式', icon: GitFork },
  { key: 'rules', label: '规则集与自定义规则', shortLabel: '规则', icon: Shield },
  { key: 'groups', label: '策略组与模板', shortLabel: '策略组', icon: Layers },
  { key: 'profiles', label: '订阅方案与 Token', shortLabel: '方案', icon: Link2 },
  { key: 'settings', label: '系统设置', shortLabel: '设置', icon: Settings },
];

const mobileQuickNavKeys: NavKey[] = ['dashboard', 'subscriptions', 'rules', 'profiles'];
const mobileQuickNavItems = navItems.filter((i) => mobileQuickNavKeys.includes(i.key));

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
  try {
    await api('/api/auth/logout', { method: 'POST' });
  } catch {
    notify('退出请求异常，已清理本地登录态', 'info');
  }
  authenticated.value = false;
  configured.value = true;
  mobileMenuOpen.value = false;
}

function selectNav(key: NavKey) {
  activeNav.value = key;
  mobileMenuOpen.value = false;
  const nextHash = `#${key}`;
  if (window.location.hash !== nextHash) {
    window.history.replaceState(null, '', nextHash);
  }
  window.scrollTo({ top: 0, behavior: 'instant' as ScrollBehavior });
}

function onHashChange() {
  activeNav.value = readNavFromHash();
}

onMounted(() => {
  setUnauthorizedHandler(() => {
    authenticated.value = false;
  });
  window.addEventListener('hashchange', onHashChange);
  checkAuth();
});

onUnmounted(() => {
  window.removeEventListener('hashchange', onHashChange);
});
</script>

<template>
  <div v-if="!authChecked" class="flex min-h-dvh items-center justify-center text-sm text-slate-500">
    加载中...
  </div>

  <div v-else-if="authError" class="flex min-h-dvh items-center justify-center bg-slate-50 px-4">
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

  <div v-else class="flex min-h-dvh bg-slate-50">
    <!-- Desktop Sidebar -->
    <aside class="hidden w-56 shrink-0 flex-col border-r border-slate-200 bg-white lg:flex sticky top-0 h-screen">
      <div class="flex h-14 items-center gap-2.5 border-b border-slate-200 px-5 shrink-0">
        <div class="flex h-7 w-7 items-center justify-center rounded-md bg-blue-600 text-white">
          <FileCode2 class="h-4 w-4" />
        </div>
        <div>
          <div class="text-sm font-semibold text-slate-900 leading-tight">SubForge</div>
          <div class="text-[11px] text-slate-400">Mihomo 订阅管理</div>
        </div>
      </div>

      <nav class="flex-1 space-y-1 overflow-y-auto p-3">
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

      <div v-if="!disableAuth" class="border-t border-slate-200 p-3 shrink-0">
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
      class="fixed inset-0 z-40 bg-slate-900/40 backdrop-blur-[1px] lg:hidden"
      @click="mobileMenuOpen = false"
    >
      <aside class="flex h-full w-64 max-w-[82vw] flex-col bg-white shadow-xl" @click.stop>
        <div class="flex h-14 items-center justify-between border-b border-slate-200 px-4 shrink-0">
          <div class="flex items-center gap-2">
            <div class="flex h-7 w-7 items-center justify-center rounded-md bg-blue-600 text-white">
              <FileCode2 class="h-4 w-4" />
            </div>
            <span class="text-sm font-semibold text-slate-900">SubForge</span>
          </div>
          <button
            type="button"
            aria-label="关闭菜单"
            class="rounded-lg p-1.5 text-slate-500 hover:bg-slate-100"
            @click="mobileMenuOpen = false"
          >
            <X class="h-5 w-5" />
          </button>
        </div>
        <nav class="flex-1 space-y-1 overflow-y-auto p-3">
          <button
            v-for="item in navItems"
            :key="item.key"
            type="button"
            class="flex w-full items-center gap-2.5 rounded-lg px-3 py-2.5 text-sm font-medium cursor-pointer"
            :class="
              activeNav === item.key ? 'bg-blue-50 text-blue-700' : 'text-slate-600 hover:bg-slate-100'
            "
            @click="selectNav(item.key)"
          >
            <component :is="item.icon" class="h-4 w-4 shrink-0" />
            <span class="truncate">{{ item.label }}</span>
          </button>
        </nav>
        <div v-if="!disableAuth" class="border-t border-slate-200 p-3 shrink-0 pb-[calc(0.75rem+env(safe-area-inset-bottom))]">
          <button
            type="button"
            class="flex w-full items-center gap-2 rounded-lg px-3 py-2.5 text-sm text-slate-500 hover:bg-slate-100 cursor-pointer"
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
      <header class="sticky top-0 z-30 flex h-12 items-center justify-between border-b border-slate-200 bg-white/95 backdrop-blur px-3.5 lg:hidden">
        <button
          type="button"
          class="flex items-center gap-2 min-w-0 cursor-pointer"
          @click="selectNav('dashboard')"
        >
          <div class="flex h-6 w-6 items-center justify-center rounded-md bg-blue-600 text-white shrink-0">
            <FileCode2 class="h-3.5 w-3.5" />
          </div>
          <span class="text-sm font-semibold text-slate-900">SubForge</span>
        </button>
        <span class="text-xs text-slate-400 truncate max-w-[55%]">
          {{ navItems.find((i) => i.key === activeNav)?.label }}
        </span>
      </header>

      <main class="mx-auto w-full min-w-0 max-w-6xl flex-1 px-3.5 py-4 sm:p-6 pb-24 lg:pb-8">
        <DashboardView v-if="activeNav === 'dashboard'" @navigate="selectNav" />
        <SubscriptionsView v-else-if="activeNav === 'subscriptions'" />
        <NodesChainsView v-else-if="activeNav === 'nodes'" />
        <RulesView v-else-if="activeNav === 'rules'" />
        <GroupsTemplateView v-else-if="activeNav === 'groups'" />
        <ProfilesView v-else-if="activeNav === 'profiles'" />
        <SettingsView v-else-if="activeNav === 'settings'" :disable-auth="disableAuth" />
      </main>

      <!-- Mobile Bottom Navigation Bar -->
      <nav
        class="fixed bottom-0 inset-x-0 z-30 flex items-center justify-around border-t border-slate-200 bg-white/95 backdrop-blur px-1 pt-1.5 pb-[calc(0.4rem+env(safe-area-inset-bottom))] lg:hidden"
      >
        <button
          v-for="item in mobileQuickNavItems"
          :key="item.key"
          type="button"
          class="flex flex-1 flex-col items-center justify-center gap-0.5 rounded-lg py-1 text-[11px] font-medium transition cursor-pointer"
          :class="activeNav === item.key ? 'text-blue-600' : 'text-slate-500'"
          @click="selectNav(item.key)"
        >
          <component :is="item.icon" class="h-4.5 w-4.5" />
          <span>{{ item.shortLabel }}</span>
        </button>
        <button
          type="button"
          class="flex flex-1 flex-col items-center justify-center gap-0.5 rounded-lg py-1 text-[11px] font-medium transition cursor-pointer"
          :class="['nodes', 'groups', 'settings'].includes(activeNav) ? 'text-blue-600' : 'text-slate-500'"
          @click="mobileMenuOpen = true"
        >
          <Menu class="h-4.5 w-4.5" />
          <span>更多</span>
        </button>
      </nav>
    </div>

    <!-- Toast Notifications -->
    <div class="fixed left-3.5 right-3.5 bottom-[calc(4.5rem+env(safe-area-inset-bottom))] sm:left-auto sm:right-4 sm:bottom-4 z-50 flex flex-col gap-2 sm:max-w-sm pointer-events-none">
      <div
        v-for="t in toasts"
        :key="t.id"
        class="pointer-events-auto flex items-start justify-between gap-2.5 rounded-lg border px-3.5 py-2.5 text-xs sm:text-sm shadow-md transition cursor-pointer"
        :class="{
          'border-emerald-200 bg-emerald-50 text-emerald-800': t.type === 'success',
          'border-rose-200 bg-rose-50 text-rose-800': t.type === 'error',
          'border-slate-200 bg-white text-slate-800': t.type === 'info',
        }"
        @click="dismissToast(t.id)"
      >
        <span class="break-words">{{ t.text }}</span>
        <X class="h-3.5 w-3.5 mt-0.5 shrink-0 opacity-60" />
      </div>
    </div>
  </div>
</template>
