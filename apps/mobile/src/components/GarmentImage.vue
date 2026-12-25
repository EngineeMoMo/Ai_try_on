<script setup lang="ts">
import { computed } from 'vue'
import type { Garment } from '../domain/schema'
import AssetImage from './AssetImage.vue'
import { findPicture } from './assetUrl'

/**
 * A garment lying on its tile. The cut-out is used where there is one; otherwise the photo, multiplied with the tile so that a white
 * backdrop disappears. `fill` lets a photo cover the whole tile instead of standing in it. `small`: one of many in a list.
 */
const props = withDefaults(defineProps<{ garment: Garment, fill?: boolean, small?: boolean }>(), { fill: false, small: false })
const cut = computed(() => props.garment.cutout?.enabled ? props.garment.cutout.mediaId : null)
const loose = computed(() => !!cut.value || findPicture(props.garment.mediaId)?.storage === 'bundled')
</script>
<template>
  <view class="garment-image" :class="loose ? 'cloth' : 'snapshot'"><AssetImage :media-id="cut ?? garment.mediaId" :label="garment.name" :mode="fill && !loose ? 'aspectFill' : 'aspectFit'" :small="small" /></view>
</template>
<style scoped>
.garment-image { width: 100%; height: 100%; }
.snapshot { mix-blend-mode: multiply; }
.cloth { padding: 7%; }
</style>
