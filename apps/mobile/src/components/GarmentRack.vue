<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue'
import type { Garment } from '../domain/schema'
import { isCatalogId } from '../domain/catalog'
import { SLOT_LABELS, slotOf, type Slot } from '../domain/studio'
import { ride } from '../platform/motion'
import GarmentImage from './GarmentImage.vue'
import AppIcon from './AppIcon.vue'

/** The clothes to choose from, one kind after the other. A tap puts a piece on, a second tap takes it off. The slot holds what narrows or widens the choice. */
const props = defineProps<{ garments: Garment[], worn: string[], kind: Slot | 'all' }>()
const emit = defineEmits<{ pick: [garment: Garment], 'update:kind': [kind: Slot | 'all'] }>()

const KINDS: Slot[] = ['top', 'bottom', 'dress', 'outer', 'shoes', 'bag', 'neck', 'head', 'waist', 'extra']
const query = ref(''), searching = ref(false)
const kinds = computed(() => KINDS.filter((slot) => props.garments.some((g) => slotOf(g) === slot)))
watch(kinds, (list) => { if (props.kind !== 'all' && !list.includes(props.kind)) emit('update:kind', 'all') })
const visible = computed(() => {
  const q = query.value.trim().toLowerCase()
  return props.garments.filter((g) => (q ? [g.name, g.color, g.brand, ...g.tags].join(' ').toLowerCase().includes(q) : props.kind === 'all' || slotOf(g) === props.kind))
})
/** A few hundred pictures at once would keep a phone busy, so the list is filled in parts. */
const PART = 40
const limit = ref(PART)
const root = ref<{ $el?: HTMLElement } | null>(null)
const find = (selector: string) => root.value?.$el?.querySelector?.<HTMLElement>(selector)
watch([() => props.kind, query], async () => {
  limit.value = PART
  await nextTick()
  find('.rack-list')?.scrollTo?.({ top: 0 })
  const strip = find('.kinds'), word = find('.kinds .selected') // Only the strip moves, never the page.
  if (strip && word) strip.scrollTo({ left: word.offsetLeft - (strip.clientWidth - word.offsetWidth) / 2, behavior: ride() })
})
const shown = computed(() => visible.value.filter((g, i) => i < limit.value || props.worn.includes(g.id)))
const tag = (g: Garment) => isCatalogId(g.id) ? '' : g.collection === 'wishlist' ? '想买' : g.availability === 'laundry' ? '洗护中' : g.availability === 'stored' ? '已收起' : ''
function search() { searching.value = true; void nextTick(() => setTimeout(() => find('.rack-search input')?.focus(), 30)) }
function endSearch() { searching.value = false; query.value = '' }
</script>
<template>
  <view ref="root" class="rack">
    <view v-if="searching" class="rack-tools"><view class="search-field rack-search"><AppIcon name="search" :size="20" tone="faint" /><input v-model="query" placeholder="名称、颜色、品牌" aria-label="找衣服" /></view><button class="text-button" @click="endSearch">取消</button></view>
    <view v-else class="rack-tools">
      <view class="chips plain kinds" role="group" aria-label="类别"><button class="chip" :class="{ selected: kind === 'all' }" :aria-pressed="kind === 'all'" @click="emit('update:kind', 'all')">全部</button><button v-for="slot in kinds" :key="slot" class="chip" :class="{ selected: kind === slot }" :aria-pressed="kind === slot" @click="emit('update:kind', slot)">{{ SLOT_LABELS[slot] }}</button></view>
      <button v-if="garments.length > 12" class="icon-button" aria-label="找衣服" @click="search"><AppIcon name="search" :size="20" /></button>
      <slot />
    </view>
    <view v-if="visible.length" class="rack-list" role="list" aria-label="可选的衣服">
      <view v-for="g in shown" :key="g.id" role="listitem"><button class="rack-item" :class="{ on: worn.includes(g.id) }" :aria-pressed="worn.includes(g.id)" @click="emit('pick', g)">
        <view class="rack-photo daylight"><GarmentImage :garment="g" small /><text v-if="tag(g)" class="availability-tag">{{ tag(g) }}</text><view v-if="worn.includes(g.id)" class="worn-mark"><AppIcon name="check" :size="14" tone="white" /></view></view>
        <text class="rack-name">{{ g.name }}</text>
      </button></view>
      <view v-if="visible.length > shown.length" class="rack-more" role="listitem"><button class="text-button" @click="limit += PART">再显示 {{ visible.length - shown.length }} 件</button></view>
    </view>
    <view v-else class="rack-empty"><text>{{ garments.length ? '没有找到' : '还没有衣服，先用内置款式，或者去衣橱添加' }}</text></view>
  </view>
</template>
<style scoped>
.rack-tools { position: sticky; top: calc(var(--bar) + var(--pinned)); z-index: 10; display: flex; align-items: center; min-height: 48px; margin-bottom: 8px; background: var(--white); }
.kinds { position: relative; flex: 1; min-width: 0; flex-wrap: nowrap; overflow-x: auto; scrollbar-width: none; padding-right: 24px; mask-image: linear-gradient(90deg, #000 calc(100% - 28px), transparent); } .kinds::-webkit-scrollbar { display: none; } .kinds .chip:first-child { margin-left: 0; padding-left: 0; } .kinds .chip { flex-shrink: 0; }
.rack-list { display: grid; grid-template-columns: repeat(auto-fill, minmax(124px, 1fr)); gap: 16px 12px; padding-bottom: 24px; }
.rack-item { display: block; width: 100%; text-align: left; }
.rack-photo { position: relative; aspect-ratio: 3 / 4; background: var(--tile); border-radius: 8px; overflow: hidden; transition: transform .15s; }
.rack-item:active .rack-photo { transform: scale(.96); }
.on .rack-photo::after { content: ''; position: absolute; inset: 0; border: 2px solid var(--ink); border-radius: 8px; }
.worn-mark { position: absolute; right: 6px; top: 6px; width: 20px; height: 20px; display: flex; align-items: center; justify-content: center; border-radius: 50%; background: var(--ink); }
.rack-name { display: block; margin-top: 6px; font-size: 13px; line-height: 1.4; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.rack-more { grid-column: 1 / -1; text-align: center; } .rack-more .text-button { color: var(--muted); font-size: 14px; }
.rack-empty { padding: 48px 16px; text-align: center; color: var(--muted); }
@media (max-width: 760px) {
  .rack { display: flex; flex-direction: column; height: 100%; }
  .rack-tools { position: static; min-height: 44px; margin: 0; padding: 0 4px 0 16px; flex-shrink: 0; }
  .kinds { margin-left: -9px; padding-left: 9px; } .kinds .chip:first-child { margin-left: -9px; padding-left: 9px; }
  .rack-list { flex: 1; min-height: 0; overflow-y: auto; align-content: start; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 10px 8px; padding: 2px 16px 12px; overscroll-behavior: contain; }
  .rack-photo, .on .rack-photo::after { border-radius: 6px; } .rack-name { margin-top: 3px; font-size: calc(11px * var(--bar-text)); } .rack-photo .availability-tag { font-size: calc(10px * var(--bar-text)); padding: 0 5px; } .worn-mark { right: 4px; top: 4px; width: 18px; height: 18px; }
}
</style>
