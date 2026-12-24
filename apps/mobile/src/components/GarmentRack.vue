<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import type { Garment } from '../domain/schema'
import { isCatalogId } from '../domain/catalog'
import { SLOT_LABELS, slotOf, type Slot } from '../domain/studio'
import GarmentImage from './GarmentImage.vue'
import AppIcon from './AppIcon.vue'

/** Clothes hanging on rails: rows of them on a wide screen, one long rail to swipe on a phone. */
const props = defineProps<{ garments: Garment[], worn: string[] }>()
const emit = defineEmits<{ pick: [garment: Garment] }>()

const FILTERS: Slot[] = ['top', 'bottom', 'dress', 'outer', 'shoes', 'neck', 'head', 'waist', 'extra', 'bag']
const filter = ref<Slot | 'all'>('all')
const query = ref('')
const counts = computed(() => FILTERS.map((slot) => ({ slot, count: props.garments.filter((g) => slotOf(g) === slot).length })).filter((x) => x.count > 0))
watch(counts, (list) => { if (filter.value !== 'all' && !list.some((c) => c.slot === filter.value)) filter.value = 'all' })
const visible = computed(() => {
  const q = query.value.trim().toLowerCase()
  return props.garments.filter((g) => (filter.value === 'all' || slotOf(g) === filter.value) && (!q || [g.name, g.color, g.brand].join(' ').toLowerCase().includes(q)))
})
/** A few hundred pictures at once would keep a phone busy, so the rail is filled in parts. */
const PART = 40
const limit = ref(PART)
watch([filter, query], () => { limit.value = PART })
const shown = computed(() => visible.value.filter((g, i) => i < limit.value || props.worn.includes(g.id)))
const tag = (g: Garment) => isCatalogId(g.id) ? '' : g.collection === 'wishlist' ? '想买' : g.availability === 'laundry' ? '洗护中' : g.availability === 'stored' ? '已收起' : ''
</script>
<template>
  <view class="rack">
    <view class="rack-tools">
      <view class="chips one-line"><button class="chip" :class="{ selected: filter === 'all' }" :aria-pressed="filter === 'all'" @click="filter = 'all'">全部 {{ garments.length }}</button><button v-for="c in counts" :key="c.slot" class="chip" :class="{ selected: filter === c.slot }" :aria-pressed="filter === c.slot" @click="filter = c.slot">{{ SLOT_LABELS[c.slot] }} {{ c.count }}</button></view>
      <view v-if="garments.length > 12" class="search-field rack-search"><AppIcon name="search" :size="18" tone="muted" /><input v-model="query" placeholder="按名称、颜色、品牌找" aria-label="在衣帽架里搜索" /></view>
    </view>
    <view v-if="visible.length" class="rail" role="list" tabindex="0" aria-label="衣物列表">
      <view v-for="g in shown" :key="g.id" class="slot-item" role="listitem"><button class="hanging" :class="{ on: worn.includes(g.id) }" :aria-pressed="worn.includes(g.id)" @click="emit('pick', g)">
        <view class="hook" />
        <view class="photo"><GarmentImage :garment="g" /><text v-if="worn.includes(g.id)" class="tag check">已穿上</text><text v-else-if="tag(g)" class="tag">{{ tag(g) }}</text></view>
        <text class="name">{{ g.name }}</text>
      </button></view>
      <view v-if="visible.length > shown.length" class="slot-item more" role="listitem"><button class="secondary" @click="limit += PART">再挂 {{ Math.min(PART, visible.length - shown.length) }} 件</button></view>
    </view>
    <view v-else class="rack-empty"><text>{{ garments.length ? '没有找到这样的衣服，换个分类或关键词试试。' : '衣帽架还是空的。打开“内置款式”就能开始搭，也可以先去衣橱添加自己的衣服。' }}</text></view>
  </view>
</template>
<style scoped>
.rack-tools { display: flex; flex-direction: column; gap: 12px; margin-bottom: 20px; }
.rail { display: grid; grid-template-columns: repeat(auto-fill, minmax(112px, 1fr)); gap: 26px 0; }
.slot-item { position: relative; padding: 0 7px; }
.slot-item::before { content: ""; position: absolute; left: 0; right: 0; top: 0; height: 4px; background: var(--rail); }
.hanging { display: block; width: 100%; text-align: center; }
.hook { height: 22px; margin: 0 auto -5px; width: 30px; background: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 40 30' fill='none' stroke='%231d2f57' stroke-width='2.6' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='M20 0v5M15.4 9.5a4.6 4.6 0 1 1 6.9 4c-1.5.9-2.3 1.7-2.3 3.2v1.3M5 28 20 18l15 10'/%3E%3C/svg%3E") center / contain no-repeat; position: relative; z-index: 1; }
.photo { position: relative; height: 138px; padding: 6px; background: var(--tile); border-radius: 6px; transition: transform .16s ease; }
.hanging:hover .photo { transform: translateY(3px); }
.hanging.on .photo::after { content: ''; position: absolute; inset: 0; border: 3px solid var(--tape); border-radius: 6px; }
.photo :deep(.cloth) { padding: 2px; }
.tag { position: absolute; left: 6px; bottom: 6px; font-size: 13px; line-height: 1.55; padding: 0 7px; border-radius: 4px; background: var(--white); color: var(--ink); }
.tag.check { background: var(--tape); }
.name { display: block; margin-top: 7px; font-size: 13px; line-height: 1.45; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.more { display: flex; align-items: center; justify-content: center; }
.rack-empty { padding: 30px 0; color: var(--muted); border-top: 4px solid var(--rail); }
@media (max-width: 760px) {
  .rack-tools { gap: 8px; margin-bottom: 10px; }
  .rail { display: flex; gap: 0; overflow-x: auto; margin: 0 calc(-1 * var(--edge)); padding: 0 calc(var(--edge) - 5px) 8px; scroll-snap-type: x proximity; -webkit-overflow-scrolling: touch; }
  .slot-item { flex: 0 0 98px; padding: 0 5px; scroll-snap-align: start; }
  .slot-item:first-child::before { left: -30px; } .slot-item:last-child::before { right: -30px; }
  .slot-item.more { flex-basis: 150px; }
  .photo { height: 116px; }
}
</style>
