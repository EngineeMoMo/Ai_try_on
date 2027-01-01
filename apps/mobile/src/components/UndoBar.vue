<script setup lang="ts">
import { watch } from 'vue'
import { holdUndo, takeOffer, undoOffer } from '../platform/undo'

/**
 * What the bar must not lie on, because it may be needed at once: `left`, the lower end of the left half of a wide screen (there is the bar of
 * the piece in hand), or `button`, the one that stays at the bottom of a phone.
 */
defineProps<{ free?: '' | 'left' | 'button' }>()
/** The bar stays while the mouse or the keyboard focus is on it; a new one starts with neither. */
let mouse = false, focus = false
watch(() => undoOffer.at, () => { mouse = focus = false }, { flush: 'sync' })
function point(on: boolean) { mouse = on; holdUndo(mouse || focus) }
function reach(on: boolean) { focus = on; holdUndo(mouse || focus) }
</script>
<template>
  <view class="undo-place" :class="free ? `free-${free}` : ''" role="status" aria-live="polite"><view v-if="undoOffer.text" :key="undoOffer.at" class="undo-bar" @mouseenter="point(true)" @mouseleave="point(false)" @focusin="reach(true)" @focusout="reach(false)"><text class="undo-text">{{ undoOffer.text }}</text><button class="undo-button reach" @click="takeOffer">{{ undoOffer.label }}</button></view></view>
</template>
<style scoped>
.undo-place { position: fixed; left: 0; right: 0; bottom: 28px; z-index: 70; display: flex; justify-content: center; pointer-events: none; }
.undo-bar { display: flex; align-items: center; gap: 20px; max-width: calc(100% - 24px); min-height: 46px; padding: 0 6px 0 16px; background: var(--toast); color: var(--toast-ink); border-radius: 8px; pointer-events: auto; animation: undo-in .2s cubic-bezier(.2, 0, 0, 1); }
.undo-text { min-width: 0; font-size: 14px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.undo-button { flex-shrink: 0; display: inline-flex; align-items: center; min-height: 34px; padding: 0 12px; border-radius: 6px; background: #ffffff24; font-size: 14px; font-weight: 600; }
.undo-button:active { opacity: .6; }
@media (min-width: 761px) { .undo-place.free-left { left: 50%; } }
@media (max-width: 760px) { .undo-place { bottom: calc(64px + env(safe-area-inset-bottom)); } .undo-place.free-button { bottom: calc(126px + env(safe-area-inset-bottom)); } .undo-bar { width: calc(100% - 24px); justify-content: space-between; } }
@keyframes undo-in { from { transform: translateY(16px); opacity: 0; } }
</style>
