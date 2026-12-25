<script setup lang="ts">
import drawing from '../static/brand/wordmark.svg?raw'
/**
 * The logo: 衣 with the hook of a hanger for its first stroke. `mark` is the icon alone, white on its red tile.
 * The words are written in the ink of the page, so they are seen on a dark page too; only the hook is red.
 */
withDefaults(defineProps<{ height?: number, mark?: boolean }>(), { height: 34, mark: false })
const stencil = (red: boolean) => `url("data:image/svg+xml;charset=utf-8,${encodeURIComponent(drawing.replace(/<path[^>]*\/>/g, (path) => /fill="#D9291C"/i.test(path) === red ? path : ''))}")`
const hook = stencil(true), words = stencil(false)
</script>
<template>
  <image v-if="mark" class="brand-mark" src="/static/brand/icon.svg" :style="{ height: `${height}px`, width: `${height}px` }" aria-label="衣序" />
  <view v-else class="brand-mark" role="img" aria-label="衣序" :style="{ height: `${height}px`, width: `${height * 1.915}px` }"><view class="brand-part hook" :style="{ '--icon': hook }" /><view class="brand-part" :style="{ '--icon': words }" /></view>
</template>
<style scoped>
.brand-mark { position: relative; display: block; flex-shrink: 0; }
.brand-part { position: absolute; inset: 0; background-color: var(--ink); -webkit-mask: var(--icon) center / contain no-repeat; mask: var(--icon) center / contain no-repeat; }
.brand-part.hook { background-color: var(--brand); }
@media (forced-colors: active) { .brand-part { forced-color-adjust: none; background-color: CanvasText; } }
</style>
