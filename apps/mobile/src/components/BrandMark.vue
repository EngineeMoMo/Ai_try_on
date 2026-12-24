<script setup lang="ts">
/** The logo: 衣 with the hook of a hanger for its first stroke. `mark` is the icon alone. */
withDefaults(defineProps<{ height?: number, mark?: boolean }>(), { height: 34, mark: false })
</script>
<template><image class="brand-mark" :src="mark ? '/static/brand/icon.svg' : '/static/brand/wordmark.svg'" :style="{ height: `${height}px`, width: `${mark ? height : height * 1.915}px` }" aria-label="衣序" /></template>
<style scoped>.brand-mark { display: block; flex-shrink: 0; }</style>
