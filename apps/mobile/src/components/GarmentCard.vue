<script setup lang="ts">
import { computed } from 'vue'
import type { Garment } from '../domain/schema'
import { CATEGORIES } from '../domain/schema'
import { linkName } from '../domain/shops'
import { tick } from '../platform/touch'
import GarmentImage from './GarmentImage.vue'
import AppIcon from './AppIcon.vue'
const props = withDefaults(defineProps<{ garment: Garment, selected?: boolean, selectable?: boolean }>(), { selected: false, selectable: false })
/** `hold`: a finger stayed on the card. */
const emit = defineEmits<{ open: [], favorite: [], hold: [] }>()
const wished = computed(() => props.garment.collection === 'wishlist')
/** What decides about buying: the price, and where the piece is sold. */
const about = computed(() => wished.value
  ? [props.garment.price === null ? '' : `¥${props.garment.price}`, props.garment.productUrl ? linkName(props.garment.productUrl) : ''].filter(Boolean).join('，')
  : `${props.garment.color}${CATEGORIES.find((c) => c.id === props.garment.category)?.label ?? ''}`)
let touching = false, held = false
function down() { touching = true; held = false }
function hold() { if (props.selectable || !touching) return; held = true; tick(); emit('hold') }
/** Lifting the finger after holding is not a tap. */
function open() { if (held) { held = false; return } emit('open') }
function menu(event: Event) { if (touching) event.preventDefault() }
</script>
<template>
  <view class="garment-card" :class="{ picked: selected, selectable }" @touchstart="down" @longpress="hold" @contextmenu="menu">
    <button class="card-open" :aria-pressed="selectable ? selected : undefined" @click="open">
      <view class="garment-picture daylight">
        <GarmentImage :garment="garment" fill small />
        <text v-if="garment.availability !== 'ready'" class="availability-tag">{{ garment.availability === 'laundry' ? '洗护中' : '已收起' }}</text>
        <view v-if="selectable" class="tick" :class="{ on: selected }"><AppIcon v-if="selected" name="check" :size="16" tone="white" /></view>
      </view>
      <text class="garment-name">{{ garment.name }}</text>
      <view class="garment-meta" :class="{ own: !wished }"><text>{{ about }}</text></view>
    </button>
    <button v-if="!selectable" class="card-heart daylight" :class="{ liked: garment.favorite }" :aria-label="garment.favorite ? '取消喜欢' : '喜欢'" :aria-pressed="garment.favorite" @click.stop="emit('favorite')"><AppIcon :name="garment.favorite ? 'heartFull' : 'heart'" :size="20" :tone="garment.favorite ? 'brand' : 'muted'" /></button>
  </view>
</template>
<style scoped>
.garment-card { -webkit-touch-callout: none; user-select: none; }
.card-open { width: 100%; text-align: left; display: block; }
.card-open .garment-picture { transition: transform .15s; }
.card-open:active .garment-picture { transform: scale(.97); }
.picked .garment-picture::after { content: ''; position: absolute; inset: 0; border: 2px solid var(--ink); border-radius: 8px; }
.tick { position: absolute; right: 6px; top: 6px; width: 22px; height: 22px; display: flex; align-items: center; justify-content: center; border-radius: 50%; background: #ffffffb3; box-shadow: inset 0 0 0 1.5px var(--ring); }
.tick.on { background: var(--ink); box-shadow: none; }
.card-heart { position: absolute; right: 0; top: 0; width: 40px; height: 40px; display: flex; align-items: center; justify-content: center; }
.card-heart:active { transform: scale(.85); }
@media (hover: hover) and (min-width: 761px) { .card-heart:not(.liked) { opacity: 0; } .garment-card:hover .card-heart, .card-heart:focus-visible { opacity: 1; } }
@media (max-width: 760px) { .own { display: none; } .card-heart { width: 44px; height: 44px; padding: 0 0 10px 10px; } .card-heart:not(.liked) { display: none; } .picked .garment-picture::after { border-radius: 6px; } }
</style>
