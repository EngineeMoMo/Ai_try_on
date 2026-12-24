<script setup lang="ts">
/** The logo: 衣 and 序 both start with a dot over a bar, drawn here as the hook and the shoulders of a hanger. */
withDefaults(defineProps<{ height?: number, mark?: boolean }>(), { height: 36, mark: false })
</script>
<template><image class="brand-mark" :src="mark ? '/static/brand/mark.svg' : '/static/brand/wordmark.svg'" :style="{ height: `${height}px`, width: `${mark ? height : height * 2.04}px` }" aria-label="衣序" /></template>
<style scoped>.brand-mark { display: block; flex-shrink: 0; }</style>
