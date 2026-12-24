<script setup lang="ts">
import { computed } from 'vue'
import { planned } from '../domain/outfits'
import { wardrobe } from '../stores/wardrobe'
import { today } from '../platform/today'

/** Days hanging from the rail, seven to a row. A planned day shows the colours of what will be worn, so a week can be read at a glance. */
const props = withDefaults(defineProps<{ days: Array<string | null>, selected?: string }>(), { selected: '' })
const emit = defineEmits<{ pick: [day: string] }>()
const WEEKDAYS = ['周一', '周二', '周三', '周四', '周五', '周六', '周日']
/**
 * A month ends in the middle of a week; the rail goes on to its end all the same. The spoken label keeps the order in which a day is seen
 * (weekday, then number), so that people who talk to their device can say what they see.
 */
const cells = computed(() => [...props.days, ...Array<null>((7 - props.days.length % 7) % 7).fill(null)].map((day, index) => {
  if (!day) return null
  const { names, colors } = planned(wardrobe.ui.data, day), weekday = WEEKDAYS[index % 7]!, number = Number(day.slice(-2))
  return { day, weekday, number, colors, label: `${Number(day.slice(5, 7))}月，${weekday}，${number}日${day === today.value ? '，今天' : ''}${names.length ? `，安排了${names.join('、')}` : ''}` }
}))
</script>
<template>
  <view class="day-rail" :class="{ month: days.length > 7 }">
    <view v-for="(cell, index) in cells" :key="cell ? cell.day : `blank-${index}`" class="day-slot"><button v-if="cell" class="day" :class="{ today: cell.day === today, selected: cell.day === selected }" :aria-label="cell.label" :aria-pressed="selected ? cell.day === selected : undefined" @click="emit('pick', cell.day)">
      <view class="day-head">
        <view class="day-strips"><view v-for="(color, at) in cell.colors" :key="at" class="day-strip" :style="{ background: color }" /></view>
        <text v-if="index < 7" class="day-name">{{ cell.weekday }}</text>
        <text class="day-number">{{ cell.number }}</text>
      </view>
      <slot :day="cell.day" />
    </button><view v-else-if="index < 7" class="day-head" aria-hidden="true"><view class="day-strips" /><text class="day-name">{{ WEEKDAYS[index] }}</text></view></view>
  </view>
</template>
<style scoped>
.day-rail { display: grid; grid-template-columns: repeat(7, minmax(0, 1fr)); }
.day-slot { border-top: 3px solid var(--rail); min-width: 0; }
.day { display: block; width: 100%; color: var(--muted); }
.day-head { display: flex; flex-direction: column; align-items: center; padding: 0 2px 11px; }
.day:hover .day-head { background: var(--tile); }
.day-strips { display: flex; justify-content: center; align-items: flex-start; gap: 2px; height: 30px; margin-bottom: 7px; }
.day-strip { width: 7px; height: 22px; border-radius: 0 0 2px 2px; box-shadow: 0 0 0 .5px #16243a38; }
.day-strip:nth-child(2) { height: 29px; } .day-strip:nth-child(n + 3) { height: 13px; }
.day-name { color: var(--muted); font-size: 13px; line-height: 1.5; }
.day-number { font: 600 22px/1.35 var(--serif); }
.day.selected .day-head { background: var(--tile); color: var(--ink); box-shadow: inset 0 -4px 0 var(--rail); }
.day.today .day-head { background: var(--tape); color: var(--ink); }
.day.today .day-name { color: inherit; }
@media (max-width: 760px) { .day-strip { width: 5px; } .day-strips { gap: 1.5px; } .day-number { font-size: 19px; } }
</style>
