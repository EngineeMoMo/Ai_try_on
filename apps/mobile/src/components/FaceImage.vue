<script setup lang="ts">
import { useAssetUrl } from './assetUrl'

/**
 * The upper part of a full-length photo on a small tile, so that one sees who it is. `close` comes in on head and shoulders; that is for
 * the sample models, whose pictures are known to show a whole person standing in the middle.
 */
const props = withDefaults(defineProps<{ mediaId?: string | null, label?: string, close?: boolean }>(), { label: '', close: false })
const { src } = useAssetUrl(() => props.mediaId, true)
</script>
<template>
  <view class="face" :class="{ close }" role="img" :aria-label="label" :style="{ backgroundImage: src ? `url(${src})` : 'none' }" />
</template>
<style scoped>
.face { width: 100%; height: 100%; background-repeat: no-repeat; background-size: cover; background-position: center top; }
.face.close { background-size: 230%; background-position: 50% 5%; }
</style>
