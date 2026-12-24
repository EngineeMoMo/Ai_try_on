<script setup lang="ts">
import { computed } from 'vue'
import { PALETTE, type Tone } from '../styles/palette'
const props = withDefaults(defineProps<{ name: string, size?: number, tone?: Tone }>(), { size: 22, tone: 'ink' })
const paths: Record<string, string> = {
  sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2m0 16v2M2 12h2m16 0h2M4.9 4.9l1.4 1.4m11.4 11.4 1.4 1.4M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/>',
  wardrobe: '<path d="M2 4h20"/><path d="M4.5 4v11h3V4M7.5 4v15h4V4M11.5 4v9h3V4M14.5 4v13h4.5V4"/>',
  hanger: '<path d="M9.8 5.6a2.3 2.3 0 1 1 3.5 2c-.8.5-1.3.9-1.3 1.8v.6l8.8 5.8a1.5 1.5 0 0 1-.8 2.7H4a1.5 1.5 0 0 1-.8-2.7L12 10"/>',
  tag: '<path d="M3.5 11.3V4.5a1 1 0 0 1 1-1h6.8a2 2 0 0 1 1.4.6l7.5 7.5a1.5 1.5 0 0 1 0 2.1l-6.5 6.5a1.5 1.5 0 0 1-2.1 0l-7.5-7.5a2 2 0 0 1-.6-1.4Z"/><circle cx="8" cy="8" r="1.4"/>',
  outside: '<path d="M10 5H5.5A1.5 1.5 0 0 0 4 6.5v12A1.5 1.5 0 0 0 5.5 20h12a1.5 1.5 0 0 0 1.5-1.5V14M14 4h6v6M20 4l-9.5 9.5"/>',
  mirror: '<path d="M6 20h12M9 17v3m6-3v3"/><rect x="5" y="2" width="14" height="15" rx="7"/><path d="m9 8 3-3m0 6 3-3"/>',
  calendar: '<rect x="3" y="5" width="18" height="16" rx="2"/><path d="M7 3v4m10-4v4M3 10h18m-14 4h2m3 0h2m3 0h1m-11 4h2m3 0h2"/>',
  user: '<circle cx="12" cy="8" r="4"/><path d="M4 21v-2a8 8 0 0 1 16 0v2"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  close: '<path d="m6 6 12 12M6 18 18 6"/>',
  check: '<path d="m5 12 4 4L19 6"/>',
  search: '<circle cx="10.5" cy="10.5" r="6.5"/><path d="m16 16 5 5"/>',
  heart: '<path d="M20.5 4.6a5.5 5.5 0 0 0-7.8 0l-.7.7-.7-.7a5.5 5.5 0 0 0-7.8 7.8L12 21l8.5-8.6a5.5 5.5 0 0 0 0-7.8Z"/>',
  heartFull: '<path fill="FILL" d="M20.5 4.6a5.5 5.5 0 0 0-7.8 0l-.7.7-.7-.7a5.5 5.5 0 0 0-7.8 7.8L12 21l8.5-8.6a5.5 5.5 0 0 0 0-7.8Z"/>',
  camera: '<path d="M4 7h3l2-3h6l2 3h3a1 1 0 0 1 1 1v11a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V8a1 1 0 0 1 1-1Z"/><circle cx="12" cy="13" r="4"/>',
  photo: '<rect x="3" y="3" width="18" height="18" rx="3"/><circle cx="8" cy="8" r="1.5"/><path d="m3 17 5-5 4 4 4-6 5 7"/>',
  video: '<rect x="3" y="5" width="13" height="14" rx="2"/><path d="m16 10 5-3v10l-5-3"/>',
  shuffle: '<path d="M3 5h3c4 0 8 14 12 14h3m-3-3 3 3-3 3M3 19h3c4 0 8-14 12-14h3m-3-3 3 3-3 3"/>',
  arrow: '<path d="m9 5 7 7-7 7"/>',
  down: '<path d="m6 9 6 6 6-6"/>',
  back: '<path d="m15 5-7 7 7 7"/>',
  cloud: '<path d="M6 18a5 5 0 0 1-1-10 7 7 0 0 1 13-2 6 6 0 0 1 0 12H6Z"/>',
  lock: '<rect x="5" y="10" width="14" height="11" rx="2"/><path d="M8 10V7a4 4 0 0 1 8 0v3m-4 5v2"/>',
  download: '<path d="M12 3v12m-5-5 5 5 5-5M4 16v4h16v-4"/>',
  settings: '<path d="M4 6h16M4 12h16M4 18h16"/><circle cx="8" cy="6" r="2" fill="white"/><circle cx="16" cy="12" r="2" fill="white"/><circle cx="10" cy="18" r="2" fill="white"/>',
  shirt: '<path d="m8 3-6 4 3 5 3-2v11h8V10l3 2 3-5-6-4a4 4 0 0 1-8 0Z"/>',
  bag: '<path d="M5 8h14l2 13H3L5 8Z"/><path d="M8 9V6a4 4 0 0 1 8 0v3"/>',
  sparkle: '<path d="m12 3 2.6 6.4L21 12l-6.4 2.6L12 21l-2.6-6.4L3 12l6.4-2.6L12 3Z"/>',
  info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v6m0-10v1"/>',
  delete: '<path d="M3 6h18M9 6V3h6v3M5 6l1 15h12l1-15M10 10v7m4-7v7"/>',
}
const src = computed(() => `data:image/svg+xml;charset=utf-8,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="${PALETTE[props.tone]}" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">${(paths[props.name] ?? paths.hanger!).replace('FILL', PALETTE[props.tone])}</svg>`)}`)
</script>
<template><image :src="src" :style="{ width: `${size}px`, height: `${size}px`, flexShrink: 0 }" aria-hidden="true" /></template>
