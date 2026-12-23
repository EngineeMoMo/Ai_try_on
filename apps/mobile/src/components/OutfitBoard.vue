<script setup lang="ts">
import { computed } from 'vue'
import { wardrobe } from '../stores/wardrobe'
import AssetImage from './AssetImage.vue'
const props = withDefaults(defineProps<{ garmentIds: string[], compact?: boolean }>(), { compact: false })
const all = computed(() => props.garmentIds.map((id) => wardrobe.ui.data.garments.find((g) => g.id === id)).filter((g) => !!g))
// Scarves, hats, belts and jewellery have no grid cell; they sit in a small strip so they are never lost.
const pieces = computed(() => all.value.filter((g) => g.category !== 'accessories'))
const accessories = computed(() => all.value.filter((g) => g.category === 'accessories'))
</script>
<template>
  <view class="outfit-board" :class="{ compact }">
    <view v-for="garment in pieces" :key="garment.id" class="outfit-piece" :class="`piece-${garment.category}`">
      <AssetImage :media-id="garment.mediaId" :label="garment.name" />
      <text v-if="!compact" class="piece-label">{{ garment.name }}</text>
    </view>
    <view v-if="accessories.length" class="board-accessories"><view v-for="garment in accessories" :key="garment.id" class="accessory-piece"><AssetImage :media-id="garment.mediaId" :label="garment.name" /></view></view>
    <view v-if="!all.length" class="board-empty"><text>把喜欢的衣服<br />穿在一起</text></view>
  </view>
</template>
<style scoped>
.outfit-board { display:grid; grid-template-columns: 1.2fr 1fr .85fr; grid-template-rows: 1fr 1fr; min-height:360px; padding:24px; gap:10px; background:#EDF1F5; border-radius:14px; position:relative; }
.outfit-piece { min-width:0; min-height:0; display:flex; flex-direction:column; align-items:center; justify-content:center; position:relative; padding:6px; }
.outfit-piece :deep(.asset-image) { width:100%; height:100%; min-height:100px; }
.piece-tops { grid-column:1; grid-row:1; } .piece-bottoms { grid-column:2; grid-row:1 / 3; } .piece-one-pieces { grid-column:1 / 3; grid-row:1 / 3; }
.piece-outerwear { grid-column:1; grid-row:2; } .piece-shoes { grid-column:3; grid-row:2; } .piece-bags { grid-column:3; grid-row:1; }
.piece-label { font-size:10px; color:#4F5D70; text-align:center; margin-top:7px; }
.board-accessories { position:absolute; left:14px; right:14px; bottom:10px; display:flex; justify-content:center; gap:10px; pointer-events:none; }
.accessory-piece { width:54px; height:54px; }
.accessory-piece :deep(.asset-image) { width:100%; height:100%; min-height:0; }
.compact .board-accessories { left:6px; right:6px; bottom:4px; gap:4px; }
.compact .accessory-piece { width:30px; height:30px; }
.board-empty { grid-column:1 / 4; grid-row:1 / 3; display:flex; justify-content:center; align-items:center; font-size:31px; font-weight:500; letter-spacing:3px; line-height:1.8; color:#7385A1; }
.compact { min-height:170px; height:170px; padding:12px; gap:2px; border-radius:9px; }
.compact .outfit-piece :deep(.asset-image) { min-height:0; }
@media(max-width:760px) { .piece-label { display:none; } .outfit-board { min-height:320px; padding:15px; } .compact { min-height:150px; height:150px; padding:8px; } }
</style>
