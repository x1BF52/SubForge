<script setup lang="ts">
import { onMounted, onUnmounted, watch } from 'vue';
import { X } from 'lucide-vue-next';

const props = defineProps<{
  open: boolean;
  title: string;
  maxWidth?: string;
}>();

const emit = defineEmits<{
  close: [];
}>();

let lockedBySelf = false;

function updateBodyLock(shouldLock: boolean) {
  const count = Number(document.body.dataset.modalLockCount || '0');
  if (shouldLock && !lockedBySelf) {
    lockedBySelf = true;
    const next = count + 1;
    document.body.dataset.modalLockCount = String(next);
    document.body.style.overflow = 'hidden';
  } else if (!shouldLock && lockedBySelf) {
    lockedBySelf = false;
    const next = Math.max(0, count - 1);
    document.body.dataset.modalLockCount = String(next);
    if (next === 0) {
      document.body.style.overflow = '';
    }
  }
}

function onKeydown(e: KeyboardEvent) {
  if (props.open && e.key === 'Escape') {
    emit('close');
  }
}

watch(
  () => props.open,
  (val) => updateBodyLock(val),
  { immediate: true },
);

onMounted(() => window.addEventListener('keydown', onKeydown));
onUnmounted(() => {
  window.removeEventListener('keydown', onKeydown);
  updateBodyLock(false);
});
</script>

<template>
  <Teleport to="body">
    <div
      v-if="open"
      class="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-slate-900/40 p-0 sm:p-4 backdrop-blur-[1px]"
      @click.self="emit('close')"
    >
      <div
        class="flex max-h-[92dvh] sm:max-h-[90vh] w-full flex-col rounded-t-2xl sm:rounded-xl border border-slate-200 bg-white shadow-xl"
        :class="maxWidth || 'max-w-xl'"
      >
        <div class="flex items-center justify-between gap-3 border-b border-slate-200 px-4 py-3 sm:px-5 sm:py-3.5 shrink-0">
          <h3 class="text-sm sm:text-base font-semibold text-slate-800 truncate">{{ title }}</h3>
          <button
            type="button"
            aria-label="关闭弹窗"
            class="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700 cursor-pointer shrink-0"
            @click="emit('close')"
          >
            <X class="h-4 w-4" />
          </button>
        </div>
        <div class="overflow-y-auto overscroll-contain px-4 py-4 sm:px-5 flex-1">
          <slot />
        </div>
        <div
          v-if="$slots.footer"
          class="flex flex-wrap items-center justify-end gap-2 border-t border-slate-200 bg-slate-50/80 px-4 py-3 sm:px-5 sm:rounded-b-xl shrink-0 pb-[calc(0.75rem+env(safe-area-inset-bottom))]"
        >
          <slot name="footer" />
        </div>
      </div>
    </div>
  </Teleport>
</template>
