<script setup lang="ts">
import { getCurrentInstance, onBeforeUnmount, onMounted } from 'vue'

/** The end of a long list that is shown in parts: asks for the next part shortly before it scrolls into view, and works as a plain button too. */
withDefaults(defineProps<{ rest: number, unit?: string }>(), { unit: '件' })
const emit = defineEmits<{ more: [] }>()
const page = getCurrentInstance()?.proxy
let observer: UniApp.IntersectionObserver | undefined
onMounted(() => {
  observer = uni.createIntersectionObserver(page, { thresholds: [0, 0.5, 1] })
  observer.relativeToViewport({ bottom: 900 }).observe('.show-more', (seen) => { if (seen.intersectionRatio > 0) emit('more') })
})
onBeforeUnmount(() => observer?.disconnect())
</script>
<template>
  <view class="show-more"><button class="text-button" @click="emit('more')">再显示 {{ rest }} {{ unit }}</button></view>
</template>
<style scoped>
.show-more { display: flex; justify-content: center; padding: 20px 0 0; } .show-more .text-button { color: var(--muted); font-size: 14px; }
</style>
