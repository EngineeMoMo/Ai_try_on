<script setup lang="ts">
import { getCurrentInstance, onBeforeUnmount, onMounted } from 'vue'

/** The end of a long list that is shown in parts: asks for the next part shortly before it scrolls into view, and works as a plain button too. */
defineProps<{ rest: number }>()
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
  <view class="show-more"><button class="secondary" @click="emit('more')">继续显示（还有 {{ rest }} 件）</button></view>
</template>
<style scoped>
.show-more { display: flex; justify-content: center; padding: 26px 0 6px; }
</style>
