<script setup lang="ts">
defineProps<{
  tone?: 'neutral' | 'green' | 'amber' | 'red' | 'blue';
}>();

const toneClasses: Record<string, string> = {
  neutral: 'bg-slate-100 text-slate-700 border-slate-200',
  green: 'bg-emerald-50 text-emerald-700 border-emerald-200',
  amber: 'bg-amber-50 text-amber-700 border-amber-200',
  red: 'bg-rose-50 text-rose-700 border-rose-200',
  blue: 'bg-blue-50 text-blue-700 border-blue-200',
};
</script>

<template>
  <span
    class="inline-flex max-w-full items-center rounded-md border px-2 py-0.5 text-xs font-medium break-words"
    :class="toneClasses[tone || 'neutral']"
  >
    <slot />
  </span>
</template>
