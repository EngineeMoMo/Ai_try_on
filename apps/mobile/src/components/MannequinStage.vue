<script setup lang="ts">
import { computed, ref } from 'vue'
import { BOX, high, showsUnder, tall } from '../domain/placing'
import type { Garment } from '../domain/schema'
import { SLOTS, SLOT_LABELS, type Look, type Slot } from '../domain/studio'
import { useSwipe, type TouchLike } from '../platform/touch'
import PieceImage from './PieceImage.vue'
import { dressForm } from './figure'

/** `active`: the piece that is being changed. A tap chooses it, pulling it sideways puts the next one of its kind there. */
const props = withDefaults(defineProps<{ look: Look, garments: Garment[], active?: Slot | '' }>(), { active: '' })
const emit = defineEmits<{ pick: [slot: Slot | ''], swap: [slot: Slot, step: number] }>()

/** Where inside its box each kind of piece is pinned. */
const ANCHOR: Record<Slot, 'top' | 'center' | 'bottom'> = { head: 'bottom', neck: 'top', outer: 'top', top: 'top', dress: 'top', waist: 'center', bottom: 'top', shoes: 'bottom', bag: 'top', extra: 'center' }
const cut = (garment: Garment) => !!garment.cutout?.enabled
const worn = computed(() => SLOTS.map((slot) => ({ slot, garment: props.garments.find((g) => g.id === props.look[slot]) })).filter((entry): entry is { slot: Slot, garment: Garment } => !!entry.garment))

/** Photos usually lie on a white or light backdrop; multiplying lets the figure show through it. */
const isPhoto = (garment: Garment) => !cut(garment)
const held = ref<Slot | ''>('')
const { pull, pulling, on } = useSwipe((step) => { if (held.value) emit('swap', held.value, step) }, { far: 44 })
function hold(slot: Slot, event: TouchLike) { held.value = slot; on.touchstart(event) }
const style = (slot: Slot, garment: Garment) => { const b = BOX[slot], x = held.value === slot ? pull.value : 0; return { left: `${b.left}%`, top: `${high(slot, garment)}%`, width: `${b.width}%`, height: `${tall(slot, garment)}%`, zIndex: b.z, ...(x ? { transform: `translateX(${x}px)`, opacity: String(1 - Math.min(0.6, Math.abs(x) / 260)), transition: pulling.value ? 'none' : undefined } : {}) } }
/** The same places, counted from the piece's own box as a clip path wants them. */
function shown(slot: Slot, garment: Garment): string | undefined {
  const coat = worn.value.find((entry) => entry.slot === 'outer')?.garment, places = coat && showsUnder(slot, coat)
  if (!places) return undefined
  const b = BOX[slot], top = high(slot, garment), height = tall(slot, garment)
  return `polygon(${places.map(([x, y]) => `${((x - b.left) / b.width * 100).toFixed(1)}% ${((y - top) / height * 100).toFixed(1)}%`).join(', ')})`
}
const label = computed(() => worn.value.length ? `人台上穿着：${worn.value.map(({ slot, garment }) => `${SLOT_LABELS[slot]}${garment.name}`).join('、')}` : '空的人台')
</script>
<template>
  <view class="stage daylight" @click.self="emit('pick', '')">
    <view class="figure-box" role="group" :aria-label="label" @click.self="emit('pick', '')">
      <image class="figure" :src="dressForm" mode="aspectFit" aria-hidden="true" />
      <button v-for="{ slot, garment } in worn" :key="slot" class="piece" :class="{ [`slot-${slot}`]: true, active: active === slot, photo: isPhoto(garment), cut: !isPhoto(garment) }" :style="style(slot, garment)" :aria-label="`${SLOT_LABELS[slot]}：${garment.name}`" :aria-pressed="active === slot" @click.stop="emit('pick', active === slot ? '' : slot)" @touchstart="hold(slot, $event as unknown as TouchLike)" @touchmove="on.touchmove($event as unknown as TouchLike)" @touchend="on.touchend()" @touchcancel="on.touchcancel()">
        <view :key="garment.id" class="piece-in" :style="{ clipPath: shown(slot, garment) }"><PieceImage :media-id="cut(garment) ? garment.cutout!.mediaId : garment.mediaId" :label="garment.name" :anchor="ANCHOR[slot]" /></view>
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
</style>
