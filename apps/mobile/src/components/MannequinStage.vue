<script setup lang="ts">
import { computed } from 'vue'
import type { Garment } from '../domain/schema'
import { SLOTS, SLOT_LABELS, type Look, type Slot } from '../domain/studio'
import { wardrobe } from '../stores/wardrobe'
import PieceImage from './PieceImage.vue'

const props = defineProps<{ look: Look, garments: Garment[] }>()
const emit = defineEmits<{ takeoff: [slot: Slot] }>()

/**
 * Where each slot sits on the 300 x 640 figure, as percentages of the stage. Photos are fitted inside these boxes
 * ("aspectFit"), so a garment keeps its proportions; layering order is the z value (outerwear over top, scarf over all).
 */
const BOX: Record<Slot, { left: number, top: number, width: number, height: number, z: number }> = {
  head: { left: 31, top: 0, width: 38, height: 11, z: 9 },
  neck: { left: 29, top: 10, width: 42, height: 10, z: 8 },
  outer: { left: 6, top: 13, width: 88, height: 41, z: 6 },
  top: { left: 15, top: 14, width: 70, height: 32, z: 4 },
  dress: { left: 11, top: 14, width: 78, height: 66, z: 4 },
  waist: { left: 25, top: 43, width: 50, height: 6, z: 7 },
  bottom: { left: 17, top: 43, width: 66, height: 43, z: 3 },
  shoes: { left: 17, top: 86, width: 66, height: 13, z: 5 },
  bag: { left: 66, top: 42, width: 32, height: 24, z: 7 },
  extra: { left: 1, top: 22, width: 24, height: 14, z: 7 },
}
/** Where inside its box each kind of piece is pinned. */
const ANCHOR: Record<Slot, 'top' | 'center' | 'bottom'> = { head: 'bottom', neck: 'center', outer: 'top', top: 'top', dress: 'top', waist: 'center', bottom: 'top', shoes: 'bottom', bag: 'top', extra: 'center' }
const cut = (garment: Garment) => !!garment.cutout?.enabled
const worn = computed(() => SLOTS.map((slot) => ({ slot, garment: props.garments.find((g) => g.id === props.look[slot]) })).filter((entry): entry is { slot: Slot, garment: Garment } => !!entry.garment))

/** Real photos (not the bundled sample art) usually sit on a white or light backdrop; multiplying lets the figure show through it. */
const isPhoto = (garment: Garment) => !cut(garment) && wardrobe.ui.data.media.find((m) => m.id === garment.mediaId)?.storage !== 'bundled'
const FIGURE = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 300 640"><defs><linearGradient id="b" x1="0" y1="0" x2="1" y2="0"><stop stop-color="#E9EDF4"/><stop offset=".5" stop-color="#DCE3EE"/><stop offset="1" stop-color="#CBD4E4"/></linearGradient></defs><ellipse cx="150" cy="626" rx="86" ry="9" fill="#34405A" opacity=".08"/><g fill="url(#b)" stroke="#B3BED3" stroke-width="2" stroke-linejoin="round"><ellipse cx="150" cy="50" rx="23" ry="29"/><path d="M139 76h22v28h-22z"/><path d="M96 118q54-22 108 0l11 34q6 88-18 150l-5 14q-42 14-84 0l-5-14q-24-62-18-150Z"/><path d="M98 122q-30 58-27 174 1 22 12 22 11 0 12-22 2-86 14-136Z"/><path d="M202 122q30 58 27 174-1 22-12 22-11 0-12-22-2-86-14-136Z"/><path d="M107 312q43 14 86 0l9 56-8 186q-1 22-19 22h-20l-5-210h-4l-5 210h-20q-18 0-19-22l-8-186Z"/></g><path d="M150 104v18" stroke="#B3BED3" stroke-width="2"/></svg>`
const figure = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(FIGURE)}`
const style = (slot: Slot) => { const b = BOX[slot]; return { left: `${b.left}%`, top: `${b.top}%`, width: `${b.width}%`, height: `${b.height}%`, zIndex: b.z } }
const label = computed(() => worn.value.length ? `人台上穿着：${worn.value.map(({ slot, garment }) => `${SLOT_LABELS[slot]}${garment.name}`).join('、')}` : '空的人台')
</script>
<template>
  <view class="stage" role="group" :aria-label="label">
    <image class="figure" :src="figure" mode="aspectFit" aria-hidden="true" />
    <button v-for="{ slot, garment } in worn" :key="slot" class="piece" :class="{ [`slot-${slot}`]: true, photo: isPhoto(garment), cut: cut(garment) }" :style="style(slot)" :aria-label="`取下${SLOT_LABELS[slot]}：${garment.name}`" @click="emit('takeoff', slot)">
      <PieceImage :media-id="cut(garment) ? garment.cutout!.mediaId : garment.mediaId" :label="garment.name" :anchor="ANCHOR[slot]" />
    </button>
    <view v-if="!worn.length" class="stage-empty"><text>从下面的衣帽架<br />挑几件挂上来</text></view>
  </view>
</template>
<style scoped>
.stage { isolation: isolate; position: relative; width: 100%; aspect-ratio: 300 / 640; background: linear-gradient(#f3f6fb, #e8edf5); border-radius: 16px; overflow: hidden; }
.figure { position: absolute; inset: 0; width: 100%; height: 100%; }
.piece { position: absolute; padding: 0; margin: 0; background: transparent; border: 0; min-height: 0; cursor: pointer; transition: transform .15s ease; }
.piece.photo { mix-blend-mode: multiply; }
.piece:hover { transform: translateY(-2px); }
.piece.cut { filter: drop-shadow(0 3px 4px rgba(20, 28, 51, .28)); }
.stage-empty { position: absolute; left: 0; right: 0; top: 34%; text-align: center; color: #6d7b92; font-size: 14px; line-height: 1.9; z-index: 10; pointer-events: none; }
</style>
