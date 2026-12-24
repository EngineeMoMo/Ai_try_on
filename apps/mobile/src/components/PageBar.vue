<script setup lang="ts">
import AppIcon from './AppIcon.vue'
/** The top of a page: what it is on the left, what can be done here on the right. `back` names the page one step out, and brings an arrow to it. */
withDefaults(defineProps<{ title: string, back?: string, /** The title is only read out on phones, where something else takes its place. */ quiet?: boolean }>(), { back: '', quiet: false })
defineEmits<{ back: [] }>()
</script>
<template>
  <view class="page-bar">
    <button v-if="back" class="icon-button back" :aria-label="`返回${back}`" @click="$emit('back')"><AppIcon name="back" /></button>
    <view class="bar-main"><text class="title" :class="{ quiet }">{{ title }}</text><slot /></view>
    <slot name="actions" />
  </view>
</template>
<style scoped>
/* On a wide screen the way back is the list beside it. */
@media (min-width: 761px) { .back { display: none; } }
@media (max-width: 760px) { .quiet { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); } }
</style>
