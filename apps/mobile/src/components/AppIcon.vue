<script setup lang="ts">
import { computed } from 'vue'
import { PALETTE, type Tone } from '../styles/palette'
import { ICONS, type IconName } from './icons'
const props = withDefaults(defineProps<{ name: IconName, size?: number, tone?: Tone }>(), { size: 24, tone: 'ink' })
const src = computed(() => `data:image/svg+xml;charset=utf-8,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="${PALETTE[props.tone]}" stroke-width="2" stroke-linecap="square">${ICONS[props.name].replaceAll('"C"', `"${PALETTE[props.tone]}"`)}</svg>`)}`)
</script>
<template><image :src="src" :style="{ width: `${size}px`, height: `${size}px`, flexShrink: 0 }" aria-hidden="true" /></template>
