<script setup lang="ts">
/** The two halves of the fitting room: combining on the dress form, and the picture of oneself wearing something. */
export type FittingMode = 'studio' | 'ai'
defineProps<{ mode: FittingMode }>()
defineEmits<{ mode: [value: FittingMode] }>()
const MODES: Array<{ id: FittingMode, label: string }> = [{ id: 'studio', label: '搭配' }, { id: 'ai', label: 'AI 试穿' }]
</script>
<template>
  <view class="tabs mode-tabs" role="group" aria-label="试衣间"><button v-for="m in MODES" :key="m.id" class="tab" :class="{ active: mode === m.id }" :aria-pressed="mode === m.id" @click="mode !== m.id && $emit('mode', m.id)">{{ m.label }}</button></view>
</template>
