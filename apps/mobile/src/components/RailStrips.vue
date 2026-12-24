<script setup lang="ts">
import { computed } from 'vue'
import type { Garment } from '../domain/schema'
import { stripsOf } from '../domain/strips'

/** The wardrobe on its rail: one strip of cloth per garment, in its own colour. What is picked is pulled out. */
const props = withDefaults(defineProps<{ garments: Garment[], picked?: string[], label: string }>(), { picked: () => [] })
const strips = computed(() => stripsOf(props.garments, props.picked))
</script>
<template>
  <view class="rail-strips" :class="{ dense: strips.length > 46 }" role="img" :aria-label="label">
    <view v-for="strip in strips" :key="strip.id" class="strip" :class="{ on: strip.on }" :style="{ height: `${strip.length}px`, background: strip.color }" />
  </view>
</template>
<style scoped>
.rail-strips { display: flex; align-items: flex-start; gap: 5px; height: 116px; padding-left: 14px; overflow: hidden; }
.strip { flex: 0 1 13px; min-width: 2px; border-radius: 0 0 3px 3px; box-shadow: inset -2px 0 0 #16243a1c, inset 1px 0 0 #ffffff45, 0 0 0 .5px #16243a24; transition: height .42s cubic-bezier(.3, 1.25, .5, 1), flex-basis .42s cubic-bezier(.3, 1.25, .5, 1), padding .42s cubic-bezier(.3, 1.25, .5, 1); }
.strip.on { flex: 0 0 22px; padding-bottom: 26px; box-sizing: content-box; }
.dense { gap: 2px; }
@media (max-width: 760px) {
  .rail-strips { height: 88px; gap: 3.5px; padding: 0 var(--edge); }
  .dense { gap: 1px; }
  .strip { flex-basis: 9px; min-width: 1.5px; }
  .strip.on { flex-basis: 16px; padding-bottom: 16px; }
}
</style>
