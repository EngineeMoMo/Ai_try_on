<script setup lang="ts">
import { useAssetUrl } from './assetUrl'

/** A photo fitted inside its box and pinned to one edge, so a top hangs from the shoulders and shoes sit on the floor. */
const props = withDefaults(defineProps<{ mediaId?: string | null, label?: string, anchor?: 'top' | 'center' | 'bottom' }>(), { anchor: 'center', label: '' })
const { src } = useAssetUrl(() => props.mediaId) // A photo that cannot be read simply leaves the slot empty.
</script>
<template>
  <view class="piece-img" role="img" :aria-label="label" :style="{ backgroundImage: src ? `url(${src})` : 'none', backgroundPosition: `center ${anchor}` }" />
</template>
<style scoped>
.piece-img { width: 100%; height: 100%; background-repeat: no-repeat; background-size: contain; }
</style>
