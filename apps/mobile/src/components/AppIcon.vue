<script setup lang="ts">
import { computed } from 'vue'
import type { Tone } from '../styles/palette'
import { ICONS, type IconName } from './icons'
/** A stencil the colour of its place shows through (`.app-icon` in app.css): the same icon is dark on a light page and light on a dark one. */
const props = withDefaults(defineProps<{ name: IconName, size?: number, tone?: Tone }>(), { size: 24, tone: 'ink' })
const stencil = computed(() => `url("data:image/svg+xml;charset=utf-8,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="#000" stroke-width="2" stroke-linecap="square">${ICONS[props.name].replaceAll('"C"', '"#000"')}</svg>`)}")`)
</script>
<template><view class="app-icon" :style="{ width: `${size}px`, height: `${size}px`, backgroundColor: `var(--${tone})`, '--icon': stencil }" aria-hidden="true" /></template>
