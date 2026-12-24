<script setup lang="ts">
import { computed } from 'vue'
import type { Garment } from '../domain/schema'
import { CATEGORIES } from '../domain/schema'
import { linkName } from '../domain/shops'
import GarmentImage from './GarmentImage.vue'
import AppIcon from './AppIcon.vue'
const props = withDefaults(defineProps<{ garment: Garment, selected?: boolean, selectable?: boolean }>(), { selected: false, selectable: false })
const kind = computed(() => CATEGORIES.find((c) => c.id === props.garment.category)?.label ?? '')
const wished = computed(() => props.garment.collection === 'wishlist')
/** What decides about buying: the price, and where the piece is sold. */
const offer = computed(() => wished.value ? [props.garment.price === null ? '' : `¥${props.garment.price}`, props.garment.productUrl ? linkName(props.garment.productUrl) : ''].filter(Boolean).join('，') : '')
// Two tags are enough to recognise a card; the rest are one tap away in the editor.
const shownTags = computed(() => props.garment.tags.slice(0, 2))
const moreTags = computed(() => Math.max(0, props.garment.tags.length - 2))
defineEmits<{ open: [], favorite: [] }>()
</script>
<template>
  <view class="garment-card" :class="{ picked: selected, selectable }">
    <button class="card-open" :aria-pressed="selectable ? selected : undefined" @click="$emit('open')">
      <view class="garment-picture">
        <GarmentImage :garment="garment" fill />
        <text v-if="selected" class="availability-tag on">已选</text>
        <text v-else-if="garment.availability !== 'ready'" class="availability-tag">{{ garment.availability === 'laundry' ? '洗护中' : '已收起' }}</text>
      </view>
      <text class="garment-name">{{ garment.name }}</text>
      <view class="garment-meta"><text class="color-dot" :style="{ background: garment.colorHex }" /><text>{{ garment.color }}{{ kind }}</text><text v-if="offer" class="card-offer">{{ offer }}</text></view>
      <view v-if="shownTags.length" class="card-tags"><text v-for="t in shownTags" :key="t" class="card-tag">#{{ t }}</text><text v-if="moreTags" class="card-tag">+{{ moreTags }}</text></view>
    </button>
    <button v-if="!selectable" class="icon-button card-heart" :aria-label="garment.favorite ? '取消喜欢' : '喜欢这件'" :aria-pressed="garment.favorite" @click.stop="$emit('favorite')"><AppIcon :name="garment.favorite ? 'heartFull' : 'heart'" :size="19" :tone="garment.favorite ? 'danger' : 'muted'" /></button>
  </view>
</template>
<style scoped>
.card-open { width: 100%; text-align: left; display: block; }
.picked .garment-picture::after { content: ''; position: absolute; inset: 0; border: 3px solid var(--tape); border-radius: 6px; }
.card-offer { margin-left: auto; color: var(--ink); }
.card-tags { display: flex; flex-wrap: wrap; gap: 0 9px; margin-top: 2px; }
.card-tag { font-size: 13px; line-height: 1.6; color: var(--muted); max-width: 100%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
</style>
