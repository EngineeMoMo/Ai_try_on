<script setup lang="ts">
import { computed } from 'vue'
import { catalogGarment, keptPiece, type CatalogItem } from '../domain/catalog'
import { CATEGORIES } from '../domain/schema'
import { wardrobe } from '../stores/wardrobe'
import GarmentImage from './GarmentImage.vue'

/** A built-in piece to choose. It says so when it is already kept. */
const props = defineProps<{ item: CatalogItem }>()
defineEmits<{ open: [] }>()
const garment = computed(() => catalogGarment(props.item))
const kind = computed(() => CATEGORIES.find((c) => c.id === props.item.category)?.label ?? '')
const kept = computed(() => keptPiece(wardrobe.ui.data.garments, props.item.id))
</script>
<template>
  <button class="piece-card" @click="$emit('open')">
    <view class="garment-picture daylight"><GarmentImage :garment="garment" /><text v-if="kept" class="availability-tag">{{ kept.collection === 'owned' ? '已在衣橱' : '想买' }}</text></view>
    <text class="garment-name">{{ item.name }}</text>
    <view class="garment-meta"><text>{{ item.color }}{{ kind }}</text></view>
  </button>
</template>
<style scoped>
.piece-card { display: block; width: 100%; min-width: 0; text-align: left; } .garment-picture { transition: transform .15s; } .piece-card:active .garment-picture { transform: scale(.97); }
</style>
