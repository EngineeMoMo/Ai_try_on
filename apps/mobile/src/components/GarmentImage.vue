<script setup lang="ts">
import { computed } from 'vue'
import type { Garment } from '../domain/schema'
import AssetImage from './AssetImage.vue'

/**
 * A garment lying on its tile. The cut-out is used where there is one; otherwise the photo, multiplied with the tile so that a white
 * backdrop disappears. `fill` lets a photo cover the whole tile instead of standing in it. `small`: one of many in a list.
 * `original`: the photo as it was taken, backdrop and all, although there is a cut-out.
 */
const props = withDefaults(defineProps<{ garment: Garment, fill?: boolean, small?: boolean, original?: boolean }>(), { fill: false, small: false, original: false })
const cut = computed(() => !props.original && props.garment.cutout?.enabled ? props.garment.cutout.mediaId : null)
</script>
<template>
  <view class="garment-image" :class="cut ? 'cloth' : original ? 'as-taken' : 'snapshot'"><AssetImage :media-id="cut ?? garment.mediaId" :label="original ? `${garment.name}的原图` : garment.name" :mode="fill && !cut && !original ? 'aspectFill' : 'aspectFit'" :small="small" /></view>
</template>
<style scoped>
.garment-image { width: 100%; height: 100%; }
.snapshot { mix-blend-mode: multiply; }
.cloth { padding: 7%; }
</style>
