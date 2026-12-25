<script setup lang="ts">
import { computed } from 'vue'
import { wardrobe } from '../stores/wardrobe'
import { CATALOG_GARMENTS } from '../domain/catalog'
import { layFlat } from '../domain/flatlay'
import GarmentImage from './GarmentImage.vue'

/** An outfit laid out flat, the way you would put it on the bed the evening before. `compact`: one of several on a page, drawn from the small copies of the photos. */
const props = withDefaults(defineProps<{ garmentIds: string[], compact?: boolean }>(), { compact: false })
const pieces = computed(() => {
  const all = props.garmentIds.map((id) => (wardrobe.ui.data.garments.find((g) => g.id === id) ?? CATALOG_GARMENTS.find((g) => g.id === id))).filter((g) => !!g), boxes = layFlat(all.map((g) => g.category))
  return all.map((garment, index) => { const box = boxes[index]!; return { garment, style: { left: `${box.left}%`, top: `${box.top}%`, width: `${box.width}%`, height: `${box.height}%` } } })
})
</script>
<template>
  <view class="outfit-board daylight" :class="{ compact }">
    <view v-for="{ garment, style } in pieces" :key="garment.id" class="outfit-piece" :style="style"><GarmentImage :garment="garment" :small="compact" /></view>
    <view v-if="!pieces.length" class="board-empty"><slot><text>还没有衣服</text></slot></view>
  </view>
</template>
<style scoped>
.outfit-board { position: relative; width: 100%; aspect-ratio: 1.12; background: var(--tile); border-radius: 12px; overflow: hidden; }
.outfit-board.compact { aspect-ratio: 1.2; border-radius: 8px; }
.outfit-piece { position: absolute; }
.outfit-piece :deep(.cloth) { padding: 0; }
.board-empty { position: absolute; inset: 0; display: flex; align-items: center; justify-content: center; padding: 20px; text-align: center; font-size: 14px; color: var(--muted); }
</style>
