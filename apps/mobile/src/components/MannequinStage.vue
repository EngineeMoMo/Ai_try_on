<script setup lang="ts">
import { computed, ref } from 'vue'
import type { Garment } from '../domain/schema'
import { SLOTS, SLOT_LABELS, type Look, type Slot } from '../domain/studio'
import { useSwipe, type TouchLike } from '../platform/touch'
import PieceImage from './PieceImage.vue'
import { findPicture } from './assetUrl'
import { dressForm } from './figure'

/** `active`: the piece that is being changed. A tap chooses it, pulling it sideways puts the next one of its kind there. */
const props = withDefaults(defineProps<{ look: Look, garments: Garment[], active?: Slot | '' }>(), { active: '' })
const emit = defineEmits<{ pick: [slot: Slot | ''], swap: [slot: Slot, step: number] }>()

/**
 * Where each slot sits on the 300 x 640 figure, as percentages of its box. Photos are fitted inside these boxes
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
const held = ref<Slot | ''>('')
const { pull, pulling, on } = useSwipe((step) => { if (held.value) emit('swap', held.value, step) }, { far: 44 })
function hold(slot: Slot, event: TouchLike) { held.value = slot; on.touchstart(event) }
const style = (slot: Slot) => { const b = BOX[slot], x = held.value === slot ? pull.value : 0; return { left: `${b.left}%`, top: `${b.top}%`, width: `${b.width}%`, height: `${b.height}%`, zIndex: b.z, ...(x ? { transform: `translateX(${x}px)`, opacity: String(1 - Math.min(0.6, Math.abs(x) / 260)), transition: pulling.value ? 'none' : undefined } : {}) } }
const label = computed(() => worn.value.length ? `人台上穿着：${worn.value.map(({ slot, garment }) => `${SLOT_LABELS[slot]}${garment.name}`).join('、')}` : '空的人台')
</script>
<template>
  <view class="stage daylight" @click.self="emit('pick', '')">
    <view class="figure-box" role="group" :aria-label="label" @click.self="emit('pick', '')">
      <image class="figure" :src="dressForm" mode="aspectFit" aria-hidden="true" />
      <button v-for="{ slot, garment } in worn" :key="slot" class="piece" :class="{ [`slot-${slot}`]: true, active: active === slot, covered: !!look.outer, photo: isPhoto(garment), cut: !isPhoto(garment) }" :style="style(slot)" :aria-label="`${SLOT_LABELS[slot]}：${garment.name}`" :aria-pressed="active === slot" @click.stop="emit('pick', active === slot ? '' : slot)" @touchstart="hold(slot, $event as unknown as TouchLike)" @touchmove="on.touchmove($event as unknown as TouchLike)" @touchend="on.touchend()" @touchcancel="on.touchcancel()">
        <view :key="garment.id" class="piece-in"><PieceImage :media-id="cut(garment) ? garment.cutout!.mediaId : garment.mediaId" :label="garment.name" :anchor="ANCHOR[slot]" /></view>
      </button>
    </view>
    <slot />
  </view>
</template>
<style scoped>
.stage { position: relative; display: flex; justify-content: center; background: var(--tile); overflow: hidden; }
.figure-box { isolation: isolate; position: relative; height: 100%; max-width: 100%; aspect-ratio: 300 / 640; }
.figure { position: absolute; inset: 0; width: 100%; height: 100%; pointer-events: none; }
.piece { position: absolute; padding: 0; margin: 0; background: transparent; border: 0; min-height: 0; cursor: pointer; touch-action: pan-y; transition: transform .2s cubic-bezier(.2, 0, 0, 1), opacity .2s; }
.piece.photo { mix-blend-mode: multiply; }
.piece.cut { filter: drop-shadow(0 2px 3px #00000030); }
/* The chosen piece gets a line along its own edge; a photo with its backdrop only has a box to draw around. */
.piece.cut.active { filter: drop-shadow(0 0 1px var(--ink)) drop-shadow(0 0 1px var(--ink)); }
.piece.photo.active { outline: 1.5px solid var(--ink); outline-offset: 2px; border-radius: 3px; }
.piece-in { width: 100%; height: 100%; animation: put-on .18s cubic-bezier(.2, 0, 0, 1); }
@keyframes put-on { from { opacity: 0; transform: scale(.96); } }
/* Sleeves belong inside those of the coat; the cut itself is hidden behind the coat. */
.piece.covered.slot-top .piece-in { clip-path: polygon(34% 0, 66% 0, 75% 14%, 75% 100%, 25% 100%, 25% 14%); }
.piece.covered.slot-dress .piece-in { clip-path: polygon(36% 0, 64% 0, 74% 9%, 74% 33%, 100% 46%, 100% 100%, 0 100%, 0 46%, 26% 33%, 26% 9%); }
</style>
