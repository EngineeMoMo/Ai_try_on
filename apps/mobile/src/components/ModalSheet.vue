<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from 'vue'
import AppIcon from './AppIcon.vue'
import { handled, openConfirmation } from '../platform/a11y'
import { holdBack } from '../platform/back'
import { openSheet, type OpenSheet } from '../platform/sheets'
import type { TouchLike } from '../platform/touch'
/**
 * `bare`: the content brings its own top, for example a photo; the button to close then lies on it. `full`: covers the whole screen of a phone.
 * `locked`: only the buttons inside lead on. `ask`: asked before closing, for example because something was typed; false keeps the sheet open.
 */
const props = withDefaults(defineProps<{ title: string, wide?: boolean, bare?: boolean, full?: boolean, locked?: boolean, ask?: () => boolean | Promise<boolean> }>(), { wide: false, bare: false, full: false, locked: false })
const emit = defineEmits<{ close: [] }>()
const dialog = ref<{ $el?: HTMLElement } | HTMLElement | null>(null)
const leaving = ref(false), drag = ref(0)
/** Its place among the open sheets: keys go to the one on top only. */
let place: OpenSheet | null = null
/** Slides away first; whoever opened the sheet takes it down after that. */
let asking = false
async function close(byBack = false) {
  if (leaving.value || asking) return
  asking = true
  const stay = props.locked || (props.ask ? !(await props.ask()) : false)
  asking = false
  if (stay) { drag.value = 0; if (byBack) release = holdBack(back); return }
  leaving.value = true; place?.leave(); setTimeout(() => emit('close'), 180)
}
const back = () => { void close(true) }
/** The question that `ask` may put would take the release of the same key for its own answer. */
const closeOnEscape = (event: KeyboardEvent) => { if (event.key === 'Escape' && place?.mine(event)) { handled(event); void close() } }
let opener: HTMLElement | null = null, release = () => {}
const root = (): HTMLElement | null => { const d = dialog.value as { $el?: HTMLElement } | HTMLElement | null; return d && '$el' in d ? d.$el ?? null : (d as HTMLElement | null) }
const focusable = (): HTMLElement[] => Array.from(root()?.querySelectorAll<HTMLElement>('uni-button[tabindex="0"], input:not([disabled]), textarea:not([disabled]), uni-checkbox[tabindex="0"], [tabindex="0"]') ?? []).filter((el) => el.offsetParent !== null)
// Keep Tab inside the dialog while it is open, and give the focus back to what opened it afterwards.
const trapTab = (event: KeyboardEvent) => {
  if (event.key !== 'Tab' || openConfirmation() || !place?.mine(event)) return
  const items = focusable()
  if (!items.length) { event.preventDefault(); return }
  const at = items.indexOf(document.activeElement as HTMLElement), last = items.length - 1
  if (at === -1 || (event.shiftKey && at === 0) || (!event.shiftKey && at === last)) { event.preventDefault(); items[event.shiftKey ? last : 0]!.focus() }
}
/** On a phone the top of the sheet can be pulled down to close it. */
let from = 0, since = 0
// Not called `wide`: that is a prop here, and a second thing of that name took its place in the template (every sheet came out wide).
const onDesk = () => typeof window !== 'undefined' && window.innerWidth > 760
function dragStart(event: TouchLike) { from = onDesk() ? 0 : event.touches[0]?.clientY ?? 0; since = Date.now() }
function dragMove(event: TouchLike) { if (from) { event.preventDefault?.(); drag.value = Math.max(0, (event.touches[0]?.clientY ?? from) - from) } }
function dragEnd() { if (drag.value > 110 || (drag.value > 30 && Date.now() - since < 250)) void close(); else drag.value = 0; from = 0 }
onMounted(() => {
  release = holdBack(back)
  if (typeof document === 'undefined') return
  opener = document.activeElement as HTMLElement | null
  place = openSheet()
  document.addEventListener('keydown', closeOnEscape)
  document.addEventListener('keydown', trapTab)
  setTimeout(() => { const first = focusable().find((el) => !el.matches('[aria-label="关闭"]')) ?? focusable()[0]; first?.focus({ preventScroll: true }) }, 80)
})
onBeforeUnmount(() => {
  release()
  if (typeof document === 'undefined') return
  place?.leave()
  document.removeEventListener('keydown', closeOnEscape)
  document.removeEventListener('keydown', trapTab)
  if (opener && document.contains(opener)) opener.focus({ preventScroll: true })
})
defineExpose({ close: () => close() })
</script>
<template>
  <view class="modal-backdrop" :class="{ leaving }" @click.self="close()">
    <view ref="dialog" class="modal" :class="{ wide, bare, full }" role="dialog" aria-modal="true" :aria-label="title" :style="drag && !leaving ? { transform: `translateY(${drag}px)`, transition: 'none' } : undefined">
      <view v-if="!bare" class="modal-heading" @touchstart="dragStart" @touchmove="dragMove" @touchend="dragEnd" @touchcancel="dragEnd"><text class="modal-title">{{ title }}</text><slot name="heading" /><button v-if="!locked" class="icon-button" aria-label="关闭" @click="close()"><AppIcon name="close" /></button></view>
      <view class="modal-content"><slot /></view>
      <view v-if="$slots.footer" class="modal-footer"><slot name="footer" /></view>
      <button v-if="bare" class="icon-button modal-close" aria-label="关闭" @click="close()"><view class="close-wide"><AppIcon name="close" /></view><view class="close-phone daylight"><AppIcon name="back" /></view></button>
    </view>
  </view>
</template>
<style scoped>
.modal-close { position: absolute; right: 8px; top: 8px; z-index: 3; }
.modal-close:hover { background: var(--press); }
.close-wide { display: flex; } .close-phone { display: none; }
@media (max-width: 760px) {
  .modal.full { height: 100%; max-height: none; border-radius: 0; animation-name: page-in; }
  /* A page of its own: its buttons stand at the bottom of the screen, also where there is little to read above them. */
  .full .modal-content { flex: 1; }
  .modal-backdrop.leaving .modal.full { transform: translateX(100%); }
  .full .modal-close { right: auto; left: 4px; top: calc(4px + env(safe-area-inset-top)); }
  /* What is read below the photo is pushed through under the arrow: it stands on a ground of its own. */
  .full .close-wide { display: none; } .full .close-phone { display: flex; padding: 6px; border-radius: 50%; background: #ffffffe6; }
}
@keyframes page-in { from { transform: translateX(100%); } }
</style>
