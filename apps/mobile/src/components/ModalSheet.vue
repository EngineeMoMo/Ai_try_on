<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from 'vue'
import AppIcon from './AppIcon.vue'
import { openConfirmation } from '../platform/a11y'
withDefaults(defineProps<{ title: string, wide?: boolean }>(), { wide: false })
const emit = defineEmits<{ close: [] }>()
const dialog = ref<{ $el?: HTMLElement } | HTMLElement | null>(null)
const closeOnEscape = (event: KeyboardEvent) => { if (event.key === 'Escape') emit('close') }
let opener: HTMLElement | null = null
const root = (): HTMLElement | null => { const d = dialog.value as { $el?: HTMLElement } | HTMLElement | null; return d && '$el' in d ? d.$el ?? null : (d as HTMLElement | null) }
const focusable = (): HTMLElement[] => Array.from(root()?.querySelectorAll<HTMLElement>('uni-button[tabindex="0"], input:not([disabled]), textarea:not([disabled]), uni-checkbox[tabindex="0"], [tabindex="0"]') ?? []).filter((el) => el.offsetParent !== null)
// Keep Tab inside the dialog while it is open, and give the focus back to what opened it afterwards.
const trapTab = (event: KeyboardEvent) => {
  if (event.key !== 'Tab' || openConfirmation()) return
  const items = focusable()
  if (!items.length) { event.preventDefault(); return }
  const at = items.indexOf(document.activeElement as HTMLElement), last = items.length - 1
  if (at === -1 || (event.shiftKey && at === 0) || (!event.shiftKey && at === last)) { event.preventDefault(); items[event.shiftKey ? last : 0]!.focus() }
}
onMounted(() => {
  if (typeof document === 'undefined') return
  opener = document.activeElement as HTMLElement | null
  document.addEventListener('keydown', closeOnEscape)
  document.addEventListener('keydown', trapTab)
  setTimeout(() => { const first = focusable().find((el) => !el.matches('[aria-label="关闭"]')) ?? focusable()[0]; first?.focus() }, 80)
})
onBeforeUnmount(() => {
  if (typeof document === 'undefined') return
  document.removeEventListener('keydown', closeOnEscape)
  document.removeEventListener('keydown', trapTab)
  if (opener && document.contains(opener)) opener.focus()
})
</script>
<template>
  <view class="modal-backdrop" @click.self="$emit('close')">
    <view ref="dialog" class="modal" :class="{ wide }" role="dialog" aria-modal="true" :aria-label="title">
      <view class="modal-heading"><text class="modal-title">{{ title }}</text><button class="icon-button" aria-label="关闭" @click="$emit('close')"><AppIcon name="close" /></button></view>
      <view class="modal-content"><slot /></view>
      <view v-if="$slots.footer" class="modal-footer"><slot name="footer" /></view>
    </view>
  </view>
</template>
