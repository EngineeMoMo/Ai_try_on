<script setup lang="ts">
import { computed } from 'vue'
import AppIcon from './AppIcon.vue'
import OutfitBoard from './OutfitBoard.vue'
import { useSwipe } from '../platform/touch'

/** The suggested looks side by side: one is in the middle, the edge of the next one shows that there is more. Swipe, or use the arrows. */
const props = defineProps<{ at: number, looks: (index: number) => string[] }>()
const emit = defineEmits<{ go: [index: number] }>()
const cards = computed(() => [props.at - 1, props.at, props.at + 1].filter((index) => index >= 0).map((index) => ({ index, ids: props.looks(index) })))
const can = (step: number) => props.at + step >= 0
const { pull, pulling, on } = useSwipe((step) => emit('go', props.at + step), { can })
const place = (index: number) => ({ transform: `translateX(calc(${(index - props.at) * 100}% + ${(index - props.at) * 10 + pull.value}px))`, transition: pulling.value ? 'none' : undefined })
</script>
<template>
  <view class="deck" v-on="on">
    <view v-for="card in cards" :key="card.index" class="deck-card" :style="place(card.index)" :aria-hidden="card.index !== at"><OutfitBoard :garment-ids="card.ids"><slot name="empty" /></OutfitBoard></view>
    <button v-if="can(-1)" class="deck-step before daylight" aria-label="上一套" @click="emit('go', at - 1)"><AppIcon name="back" /></button>
    <button class="deck-step after daylight" aria-label="下一套" @click="emit('go', at + 1)"><AppIcon name="right" /></button>
  </view>
</template>
<style scoped>
.deck { position: relative; overflow: hidden; border-radius: 12px; touch-action: pan-y; }
.deck-card { width: 100%; transition: transform .28s cubic-bezier(.2, 0, 0, 1); }
.deck-card:not([aria-hidden="false"]) { position: absolute; left: 0; top: 0; }
.deck-step { position: absolute; top: 50%; width: 44px; height: 44px; margin-top: -22px; display: flex; align-items: center; justify-content: center; border-radius: 50%; background: #ffffffe6; }
.deck-step:hover { background: var(--white); } .deck-step:active { opacity: .6; }
.before { left: 12px; } .after { right: 12px; }
@media (max-width: 760px) {
  .deck { margin: 0 calc(-1 * var(--edge)); padding: 0 34px 0 var(--edge); border-radius: 0; }
  .deck-card:not([aria-hidden="false"]) { left: var(--edge); width: calc(100% - var(--edge) - 34px); }
  .deck-step { display: none; }
}
</style>
