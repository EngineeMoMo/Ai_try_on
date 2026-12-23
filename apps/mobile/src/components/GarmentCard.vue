<script setup lang="ts">
import { computed } from 'vue'
import type { Garment } from '../domain/schema'
import { CATEGORIES } from '../domain/schema'
import AssetImage from './AssetImage.vue'
import AppIcon from './AppIcon.vue'
const props = withDefaults(defineProps<{ garment: Garment, selected?: boolean, selectable?: boolean }>(), { selected: false, selectable: false })
// Two tags are enough to recognise a card; the rest are one tap away in the editor.
const shownTags = computed(() => props.garment.tags.slice(0, 2))
const moreTags = computed(() => Math.max(0, props.garment.tags.length - 2))
defineEmits<{ open: [], favorite: [] }>()
</script>
<template>
  <view class="garment-card" :class="{ picked: selected, selectable }">
    <button style="width:100%; text-align:left; display:block" :aria-pressed="selectable ? selected : undefined" @click="$emit('open')">
      <view class="garment-picture">
        <AssetImage :media-id="garment.mediaId" :label="garment.name" />
        <text v-if="garment.availability !== 'ready'" class="availability-tag">{{ garment.availability === 'laundry' ? '洗护中' : '已收起' }}</text>
        <text v-if="selected" class="availability-tag" style="color:#344B9B">已加入搭配</text>
      </view>
      <text class="garment-name">{{ garment.name }}</text>
      <view class="garment-meta"><text class="color-dot" :style="{ background: garment.colorHex }" /><text>{{ CATEGORIES.find((c) => c.id === garment.category)?.label }} / {{ garment.color }}</text></view>
      <view v-if="shownTags.length" class="card-tags"><text v-for="t in shownTags" :key="t" class="card-tag">#{{ t }}</text><text v-if="moreTags" class="card-tag">+{{ moreTags }}</text></view>
    </button>
    <button v-if="!selectable" class="icon-button card-heart" :aria-label="garment.favorite ? '取消喜欢' : '喜欢这件'" @click.stop="$emit('favorite')"><AppIcon name="heart" :size="17" :color="garment.favorite ? '#AE3F64' : '#768498'" /></button>
  </view>
</template>
<style scoped>
.card-tags { display: flex; flex-wrap: wrap; gap: 2px 8px; margin-top: 4px; }
.card-tag { font-size: 11px; color: #4F5D72; max-width: 100%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
</style>
