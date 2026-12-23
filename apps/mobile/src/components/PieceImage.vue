<script setup lang="ts">
import { ref, watch } from 'vue'
import { wardrobe } from '../stores/wardrobe'
import { mediaUrl } from '../platform/media'

/** A photo fitted inside its box and pinned to one edge, so a top hangs from the shoulders and shoes sit on the floor. */
const props = withDefaults(defineProps<{ mediaId?: string | null, label?: string, anchor?: 'top' | 'center' | 'bottom' }>(), { anchor: 'center', label: '' })
const src = ref('')
let version = 0
watch(() => [props.mediaId, wardrobe.ui.data.media] as const, async () => {
  const current = ++version
  src.value = ''
  const asset = wardrobe.ui.data.media.find((m) => m.id === props.mediaId)
  if (!asset) return
  try { const url = await mediaUrl(asset); if (current === version) src.value = url } catch { /* The slot simply stays empty. */ }
}, { immediate: true })
</script>
<template>
  <view class="piece-img" role="img" :aria-label="label" :style="{ backgroundImage: src ? `url(${src})` : 'none', backgroundPosition: `center ${anchor}` }" />
</template>
<style scoped>
.piece-img { width: 100%; height: 100%; background-repeat: no-repeat; background-size: contain; }
</style>
