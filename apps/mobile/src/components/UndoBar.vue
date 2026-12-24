<script setup lang="ts">
import { watch } from 'vue'
import { holdUndo, undo, undoOffer } from '../platform/undo'

/** The bar stays while the mouse or the keyboard focus is on it; a new one starts with neither. */
let mouse = false, focus = false
watch(() => undoOffer.at, () => { mouse = focus = false }, { flush: 'sync' })
function point(on: boolean) { mouse = on; holdUndo(mouse || focus) }
function reach(on: boolean) { focus = on; holdUndo(mouse || focus) }
</script>
<template>
  <view class="undo-place" role="status" aria-live="polite"><view v-if="undoOffer.text" :key="undoOffer.at" class="undo-bar" @mouseenter="point(true)" @mouseleave="point(false)" @focusin="reach(true)" @focusout="reach(false)"><text class="undo-text">{{ undoOffer.text }}</text><button class="undo-button" @click="undo">撤销</button></view></view>
</template>
<style scoped>
.undo-place { position: fixed; left: 0; right: 0; bottom: 28px; z-index: 70; display: flex; justify-content: center; pointer-events: none; }
.undo-bar { display: flex; align-items: center; gap: 20px; max-width: calc(100% - 24px); min-height: 46px; padding: 0 6px 0 16px; background: #2b2b2b; color: var(--white); border-radius: 8px; pointer-events: auto; animation: undo-in .2s cubic-bezier(.2, 0, 0, 1); }
.undo-text { min-width: 0; font-size: 14px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.undo-button { flex-shrink: 0; display: inline-flex; align-items: center; min-height: 34px; padding: 0 12px; border-radius: 6px; background: #ffffff24; font-size: 14px; font-weight: 600; }
.undo-button:active { opacity: .6; }
@media (max-width: 760px) { .undo-place { bottom: calc(64px + env(safe-area-inset-bottom)); } .undo-bar { width: calc(100% - 24px); justify-content: space-between; } }
@keyframes undo-in { from { transform: translateY(16px); opacity: 0; } }
</style>
