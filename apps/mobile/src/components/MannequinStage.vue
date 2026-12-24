<script setup lang="ts">
import { computed } from 'vue'
import type { Garment } from '../domain/schema'
import { SLOTS, SLOT_LABELS, type Look, type Slot } from '../domain/studio'
import PieceImage from './PieceImage.vue'
import { findPicture } from './assetUrl'
import { dressForm } from './figure'

const props = defineProps<{ look: Look, garments: Garment[] }>()
const emit = defineEmits<{ takeoff: [slot: Slot] }>()

/**
 * Where each slot sits on the 300 x 640 figure, as percentages of the stage. Photos are fitted inside these boxes
 * ("aspectFit"), so a garment keeps its proportions; layering order is the z value (outerwear over top, scarf over all).
 */
const BOX: Record<Slot, { left: number, top: number, width: number, height: number, z: number }> = {
  head: { left: 29, top: 0, width: 42, height: 9.4, z: 9 },
  neck: { left: 32, top: 12, width: 36, height: 25, z: 8 },
  outer: { left: 6, top: 13, width: 88, height: 41, z: 6 },
  top: { left: 11, top: 14, width: 78, height: 32, z: 4 },
  dress: { left: 11, top: 14, width: 78, height: 66, z: 4 },
  waist: { left: 25, top: 43, width: 50, height: 6, z: 7 },
  bottom: { left: 17, top: 43, width: 66, height: 43, z: 3 },
  shoes: { left: 17, top: 86, width: 66, height: 13, z: 5 },
  bag: { left: 66, top: 42, width: 32, height: 24, z: 7 },
  extra: { left: 1, top: 22, width: 24, height: 14, z: 7 },
}
/** Where inside its box each kind of piece is pinned. */
const ANCHOR: Record<Slot, 'top' | 'center' | 'bottom'> = { head: 'bottom', neck: 'top', outer: 'top', top: 'top', dress: 'top', waist: 'center', bottom: 'top', shoes: 'bottom', bag: 'top', extra: 'center' }
const cut = (garment: Garment) => !!garment.cutout?.enabled
const worn = computed(() => SLOTS.map((slot) => ({ slot, garment: props.garments.find((g) => g.id === props.look[slot]) })).filter((entry): entry is { slot: Slot, garment: Garment } => !!entry.garment))

/** Photos usually lie on a white or light backdrop; multiplying lets the figure show through it. Built-in pieces are transparent already. */
const isPhoto = (garment: Garment) => !cut(garment) && findPicture(garment.mediaId)?.storage !== 'bundled'
const style = (slot: Slot) => { const b = BOX[slot]; return { left: `${b.left}%`, top: `${b.top}%`, width: `${b.width}%`, height: `${b.height}%`, zIndex: b.z } }
const label = computed(() => worn.value.length ? `人台上穿着：${worn.value.map(({ slot, garment }) => `${SLOT_LABELS[slot]}${garment.name}`).join('、')}` : '空的人台')
</script>
<template>
  <view class="stage" role="group" :aria-label="label">
    <image class="figure" :src="dressForm" mode="aspectFit" aria-hidden="true" />
    <button v-for="{ slot, garment } in worn" :key="slot" class="piece" :class="{ [`slot-${slot}`]: true, covered: !!look.outer, photo: isPhoto(garment), cut: !isPhoto(garment) }" :style="style(slot)" :aria-label="`取下${SLOT_LABELS[slot]}：${garment.name}`" @click="emit('takeoff', slot)">
      <PieceImage :media-id="cut(garment) ? garment.cutout!.mediaId : garment.mediaId" :label="garment.name" :anchor="ANCHOR[slot]" />
    </button>
    <view v-if="!worn.length" class="stage-empty"><text>点一件衣服<br />给人台穿上</text></view>
  </view>
</template>
<style scoped>
.stage { isolation: isolate; position: relative; width: 100%; aspect-ratio: 300 / 640; background: var(--tile); border-radius: 6px; overflow: hidden; }
.figure { position: absolute; inset: 0; width: 100%; height: 100%; }
.piece { position: absolute; padding: 0; margin: 0; background: transparent; border: 0; min-height: 0; cursor: pointer; transition: transform .15s ease; }
.piece.photo { mix-blend-mode: multiply; }
.piece:hover { transform: translateY(-2px); }
.piece.cut { filter: drop-shadow(0 3px 3px rgba(22, 36, 58, .26)); }
/* Sleeves belong inside those of the coat; the cut itself is hidden behind the coat. */
.piece.covered.slot-top { clip-path: polygon(34% 0, 66% 0, 75% 14%, 75% 100%, 25% 100%, 25% 14%); }
.piece.covered.slot-dress { clip-path: polygon(36% 0, 64% 0, 74% 9%, 74% 33%, 100% 46%, 100% 100%, 0 100%, 0 46%, 26% 33%, 26% 9%); }
.stage-empty { position: absolute; left: 0; right: 0; top: 34%; text-align: center; color: var(--muted); font-size: 14px; line-height: 1.9; z-index: 10; pointer-events: none; }
</style>
