<script setup lang="ts">
import { computed, ref } from 'vue'
import type { Garment } from '../domain/schema'
import { SLOT_LABELS, slotOf, type Slot } from '../domain/studio'
import AssetImage from './AssetImage.vue'
import AppIcon from './AppIcon.vue'

const props = defineProps<{ garments: Garment[], worn: string[] }>()
const emit = defineEmits<{ pick: [garment: Garment] }>()

const FILTERS: Slot[] = ['top', 'bottom', 'dress', 'outer', 'shoes', 'neck', 'head', 'waist', 'extra', 'bag']
const filter = ref<Slot | 'all'>('all')
const query = ref('')
const counts = computed(() => FILTERS.map((slot) => ({ slot, count: props.garments.filter((g) => slotOf(g) === slot).length })).filter((x) => x.count > 0))
const visible = computed(() => {
  const q = query.value.trim().toLowerCase()
  return props.garments.filter((g) => (filter.value === 'all' || slotOf(g) === filter.value) && (!q || [g.name, g.color, g.brand].join(' ').toLowerCase().includes(q)))
})
const tag = (g: Garment) => g.collection === 'wishlist' ? '想买' : g.availability === 'laundry' ? '洗护中' : g.availability === 'stored' ? '已收起' : ''
</script>
<template>
  <view class="rack">
    <view class="rack-tools">
      <view class="chips"><button class="chip" :class="{ selected: filter === 'all' }" @click="filter = 'all'">全部 {{ garments.length }}</button><button v-for="c in counts" :key="c.slot" class="chip" :class="{ selected: filter === c.slot }" @click="filter = c.slot">{{ SLOT_LABELS[c.slot] }} {{ c.count }}</button></view>
      <view class="search-field rack-search"><AppIcon name="search" :size="18" /><input v-model="query" placeholder="按名称、颜色、品牌找" aria-label="在衣帽架里搜索" /></view>
    </view>
    <view v-if="visible.length" class="rail" role="list" tabindex="0" aria-label="衣物列表，可左右滚动">
      <view v-for="g in visible" :key="g.id" class="slot-item" role="listitem"><button class="hanging" :class="{ on: worn.includes(g.id) }" :aria-pressed="worn.includes(g.id)" @click="emit('pick', g)">
        <view class="hook" />
        <view class="photo"><AssetImage :media-id="g.mediaId" :label="g.name" /><text v-if="tag(g)" class="tag">{{ tag(g) }}</text><text v-if="worn.includes(g.id)" class="check">已穿上</text></view>
        <text class="name">{{ g.name }}</text>
        <text class="kind">{{ SLOT_LABELS[slotOf(g)] }}</text>
      </button></view>
    </view>
    <view v-else class="rack-empty"><text>{{ garments.length ? '没有找到这样的衣服，换个分类或关键词试试。' : '衣橱里还没有衣物。先去“衣橱”添加几件，再回来搭配。' }}</text></view>
  </view>
</template>
<style scoped>
.rack-tools { display: flex; flex-direction: column; gap: 12px; margin-bottom: 18px; }
.rack-search { max-width: 360px; }
.rail { position: relative; display: flex; gap: 10px; overflow-x: auto; padding: 20px 6px 10px; scroll-snap-type: x proximity; -webkit-overflow-scrolling: touch; }
.slot-item { position: relative; flex: 0 0 104px; scroll-snap-align: start; }
.hanging { position: relative; display: block; width: 100%; text-align: center; padding: 0; background: transparent; border: 0; min-height: 0; }
.slot-item::before { content: ""; position: absolute; left: -5px; right: -5px; top: -8px; height: 7px; background: linear-gradient(#4f64aa, #2b3f86 55%, #1c2b60); }
.slot-item:first-child::before { left: -6px; border-radius: 4px 0 0 4px; }
.slot-item:last-child::before { right: -6px; border-radius: 0 4px 4px 0; }
.hook { height: 26px; margin: 0 auto -7px; width: 34px; background: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 40 32' fill='none' stroke='%232b3f86' stroke-width='2.2' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='M20 0v7M20 7a5 5 0 1 1 5 5c-3 0-5 2-5 5'/%3E%3Cpath d='M20 17 3 29h34Z'/%3E%3C/svg%3E") center / contain no-repeat; position: relative; z-index: 1; }
.photo { position: relative; height: 128px; padding: 8px; background: #edf1f6; border: 2px solid transparent; border-radius: 12px; transition: transform .15s ease, border-color .15s ease; }
.hanging:hover .photo { transform: translateY(2px); }
.hanging.on .photo { border-color: var(--accent); background: var(--accent-soft); }
.photo :deep(.asset-image) { width: 100%; height: 100%; }
.tag, .check { position: absolute; left: 6px; font-size: 10px; padding: 1px 7px; border-radius: 9px; }
.tag { top: 6px; background: #fff7e6; color: #80612e; border: 1px solid #eedbb9; }
.check { bottom: 6px; background: var(--accent); color: #fff; }
.name { display: block; margin-top: 7px; font-size: 12px; font-weight: 550; line-height: 1.4; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.kind { display: block; font-size: 11px; color: var(--muted); }
.rack-empty { padding: 30px 6px; font-size: 13px; color: var(--muted); }
@media (max-width: 760px) { .slot-item { flex-basis: 92px; } .photo { height: 112px; } }
</style>
