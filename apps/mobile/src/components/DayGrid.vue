<script setup lang="ts">
import { computed } from 'vue'
import { planned } from '../domain/outfits'
import { wardrobe } from '../stores/wardrobe'
import { today } from '../platform/today'

/** Days, seven to a row. Today is red, the chosen day black, and a dot says that something is planned. The slot can show the clothes of a day. */
const props = withDefaults(defineProps<{ days: Array<string | null>, selected?: string }>(), { selected: '' })
const emit = defineEmits<{ pick: [day: string] }>()
const NAMES = ['一', '二', '三', '四', '五', '六', '日']
/** The spoken label keeps the order in which a day is seen (weekday, then number), so that people who talk to their device can say what they see. */
const cells = computed(() => props.days.map((day, index) => {
  if (!day) return null
  const { names } = planned(wardrobe.ui.data, day), number = Number(day.slice(-2))
  return { day, number, busy: names.length > 0, label: `${Number(day.slice(5, 7))}月，周${NAMES[index % 7]}，${number}日${day === today.value ? '，今天' : ''}${names.length ? `，安排了${names.join('、')}` : ''}` }
}))
</script>
<template>
  <view class="day-grid">
    <view v-for="name in NAMES" :key="name" class="day-name" aria-hidden="true"><text>{{ name }}</text></view>
    <view v-for="(cell, index) in cells" :key="cell ? cell.day : `blank-${index}`" class="day-slot"><button v-if="cell" class="day" :class="{ today: cell.day === today, selected: cell.day === selected }" :aria-label="cell.label" :aria-pressed="selected ? cell.day === selected : undefined" @click="emit('pick', cell.day)">
      <text class="day-number">{{ cell.number }}</text>
      <slot :day="cell.day"><view class="day-dot" :class="{ busy: cell.busy }" /></slot>
    </button></view>
  </view>
</template>
<style scoped>
.day-grid { display: grid; grid-template-columns: repeat(7, minmax(0, 1fr)); }
.day-name { text-align: center; font-size: calc(12px * var(--bar-text)); color: var(--muted); line-height: 2; }
.day { display: flex; flex-direction: column; align-items: center; width: 100%; padding: 3px 0 4px; border-radius: 8px; }
.day-number { display: flex; align-items: center; justify-content: center; width: 34px; height: 34px; border-radius: 50%; font-size: calc(16px * var(--bar-text)); line-height: 1; transition: background .15s, color .15s; }
.day:hover .day-number { background: var(--fill); }
.day.today .day-number { color: var(--brand); font-weight: 600; }
.day.selected .day-number { background: var(--ink); color: var(--white); font-weight: 600; }
.day.today.selected .day-number { background: var(--brand); }
.day-dot { width: 4px; height: 4px; margin-top: 3px; border-radius: 50%; } .day-dot.busy { background: var(--muted); }
</style>
