<script setup lang="ts">
import { ref, watch } from 'vue'
import { wardrobe } from '../stores/wardrobe'
import { mediaUrl } from '../platform/media'
import AppIcon from './AppIcon.vue'
const props = withDefaults(defineProps<{ mediaId?: string | null, label?: string, mode?: 'aspectFit' | 'aspectFill' }>(), { mode: 'aspectFit', label: '衣物照片' })
const src = ref(''), failed = ref(false)
let version = 0
watch(() => [props.mediaId, wardrobe.ui.data.media] as const, async () => {
  const current = ++version; src.value = ''; failed.value = false
  const asset = wardrobe.ui.data.media.find((m) => m.id === props.mediaId)
  if (!asset) return
  try { const url = await mediaUrl(asset); if (current === version) src.value = url } catch { if (current === version) failed.value = true }
}, { immediate: true })
</script>
<template>
  <image v-if="src && !failed" class="asset-image" :src="src" :mode="mode" :aria-label="label" @error="failed = true" />
  <view v-else class="asset-missing"><AppIcon name="hanger" :size="38" color="#91A0B5" /><text class="small">{{ failed ? '素材无法读取' : '等待添加照片' }}</text></view>
</template>
