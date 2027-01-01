<script setup lang="ts">
import { nextTick, onBeforeUnmount, ref } from 'vue'
import { holdBack } from '../platform/back'
import AppIcon from './AppIcon.vue'
import type { IconName } from './icons'

/**
 * A button with a short list behind it: actions, things to switch on and off (`checked`), or one of several (`one`). The arrow keys go through
 * the list, Escape and a tap elsewhere close it. It hangs from the right end of the button, with `start` from the left end.
 */
export interface MenuItem { id: string, label: string, icon?: IconName, danger?: boolean, disabled?: boolean, /** For something that is on or off. */ checked?: boolean }
withDefaults(defineProps<{ label: string, items: MenuItem[], icon?: IconName, up?: boolean, start?: boolean, one?: boolean }>(), { icon: 'more', up: false, start: false, one: false })
const emit = defineEmits<{ pick: [id: string] }>()
const open = ref(false), root = ref<{ $el?: HTMLElement } | null>(null)
const buttons = () => Array.from(root.value?.$el?.querySelectorAll<HTMLElement>('.pop-item:not([aria-disabled="true"])') ?? [])
let release = () => {}
function toggle() {
  open.value = !open.value
  release(); release = open.value ? holdBack(toggle) : () => {}
  if (typeof document === 'undefined') return
  if (open.value) { document.addEventListener('keydown', onKey, true); void nextTick(() => setTimeout(() => buttons()[0]?.focus(), 30)) } else document.removeEventListener('keydown', onKey, true)
}
const focusButton = () => root.value?.$el?.querySelector<HTMLElement>('.pop-button uni-button')?.focus({ preventScroll: true })
function onKey(event: KeyboardEvent) {
  if (event.key === 'Escape' || event.key === 'Tab') { event.stopPropagation(); if (event.key === 'Escape') event.preventDefault(); toggle(); focusButton(); return }
  if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return
  event.preventDefault()
  const list = buttons(), at = list.indexOf(document.activeElement as HTMLElement)
  list[(at + (event.key === 'ArrowDown' ? 1 : -1) + list.length) % list.length]?.focus()
}
function pick(id: string) { focusButton(); toggle(); emit('pick', id) }
onBeforeUnmount(() => { release(); if (typeof document !== 'undefined') document.removeEventListener('keydown', onKey, true) })
</script>
<template>
  <view ref="root" class="pop">
    <view class="pop-button" @click="toggle"><slot :open="open"><button class="icon-button reach" :aria-label="label" aria-haspopup="menu" :aria-expanded="open"><AppIcon :name="icon" /></button></slot></view>
    <template v-if="open">
      <view class="pop-cover" @click="toggle" />
      <view class="pop-menu raised" :class="{ up, start }" role="menu" :aria-label="label"><button v-for="item in items" :key="item.id" class="pop-item" :class="{ 'danger-text': item.danger }" :role="item.checked === undefined ? 'menuitem' : one ? 'menuitemradio' : 'menuitemcheckbox'" :aria-checked="item.checked" :disabled="item.disabled" @click="pick(item.id)"><AppIcon v-if="item.icon" :name="item.icon" :size="20" :tone="item.danger ? 'brand' : 'ink'" /><text class="pop-label">{{ item.label }}</text><view v-if="item.checked !== undefined" class="pop-check"><AppIcon v-if="item.checked" name="check" :size="20" /></view></button></view>
    </template>
  </view>
</template>
<style scoped>
.pop { position: relative; flex-shrink: 0; }
.pop-cover { position: fixed; inset: 0; z-index: 40; }
.pop-menu { position: absolute; right: 0; top: calc(100% + 4px); z-index: 41; min-width: 152px; padding: 6px; background: var(--white); border-radius: 12px; box-shadow: var(--shadow); animation: pop-in .14s cubic-bezier(.2, 0, 0, 1); transform-origin: 100% 0; }
.pop-menu.start { right: auto; left: 0; transform-origin: 0 0; }
.pop-menu.up { top: auto; bottom: calc(100% + 4px); transform-origin: 100% 100%; } .pop-menu.up.start { transform-origin: 0 100%; }
.pop-item { display: flex; align-items: center; gap: 12px; width: 100%; min-height: 46px; padding: 0 12px; border-radius: 8px; text-align: left; white-space: nowrap; }
.pop-label { flex: 1; white-space: nowrap; } .pop-check { width: 20px; height: 20px; }
.pop-item:hover { background: var(--tile); } .pop-item:active { background: var(--fill); }
@keyframes pop-in { from { transform: scale(.9); opacity: 0; } }
</style>
