<script setup lang="ts">
import { computed, ref } from 'vue'
import { OCCASIONS, type Outfit } from '../domain/schema'
import { dateKey, shiftDay } from '../domain/outfits'
import { today } from '../platform/today'
import { messageOf, notify } from '../platform/utils'
import { wardrobe } from '../stores/wardrobe'
import ModalSheet from './ModalSheet.vue'
import OutfitBoard from './OutfitBoard.vue'

/** On which day a saved outfit is worn: the next two weeks to tap on, any other day from the calendar. */
const props = withDefaults(defineProps<{ outfitId: string, day?: string }>(), { day: '' })
const emit = defineEmits<{ close: [], done: [day: string] }>()
const outfit = computed(() => wardrobe.ui.data.outfits.find((o) => o.id === props.outfitId))
const day = ref(props.day || dateKey()), occasion = ref<Outfit['occasion']>(outfit.value?.occasion ?? '通勤')
const days = computed(() => {
  const next = Array.from({ length: 14 }, (_, at) => shiftDay(today.value, at))
  return (next.includes(day.value) ? next : [day.value, ...next]).map((date) => ({ date, name: date === today.value ? '今天' : date === shiftDay(today.value, 1) ? '明天' : `周${'日一二三四五六'[new Date(`${date}T12:00:00`).getDay()]}`, number: Number(date.slice(-2)), label: `${Number(date.slice(5, 7))}月${Number(date.slice(-2))}日`, busy: wardrobe.ui.data.plans.some((p) => p.date === date) }))
})
const chosen = computed(() => days.value.find((d) => d.date === day.value)!)
function save() { try { wardrobe.schedule(props.outfitId, day.value, occasion.value); notify(`已安排在${chosen.value.label}`); emit('done', day.value) } catch (e) { notify(messageOf(e)) } }
</script>
<template>
  <ModalSheet title="哪天穿" @close="emit('close')">
    <view class="which"><view class="which-look"><OutfitBoard :garment-ids="outfit?.garmentIds || []" compact /></view><view class="which-words"><text class="which-name">{{ outfit?.name }}</text><text class="muted small">{{ outfit?.garmentIds.length }} 件</text></view></view>
    <view class="days" role="group" aria-label="日期"><button v-for="d in days" :key="d.date" class="day-choice" :class="{ selected: d.date === day }" :aria-pressed="d.date === day" :aria-label="`${d.name} ${d.number}日${d.busy ? '，已有安排' : ''}`" @click="day = d.date"><text class="day-word">{{ d.name }}</text><text class="day-figure">{{ d.number }}</text><view class="day-dot" :class="{ busy: d.busy }" /></button></view>
    <picker mode="date" :value="day" @change="day = $event.detail.value"><button class="text-button small other-day">选其他日期</button></picker>
    <view class="field"><text class="field-label">场合</text><view class="chips"><button v-for="o in OCCASIONS" :key="o" class="chip" :class="{ selected: occasion === o }" :aria-pressed="occasion === o" @click="occasion = o">{{ o }}</button></view></view>
    <template #footer><button class="primary" @click="save">安排在{{ chosen.label }}</button></template>
  </ModalSheet>
</template>
<style scoped>
.which { display: flex; align-items: center; gap: 14px; margin-bottom: 16px; } .which-look { width: 112px; flex-shrink: 0; } .which-words { min-width: 0; } .which-name { display: block; font-weight: 600; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.days { display: flex; gap: 6px; overflow-x: auto; margin: 0 -24px; padding: 2px 24px; scrollbar-width: none; } .days::-webkit-scrollbar { display: none; }
.day-choice { flex-shrink: 0; min-width: 48px; min-height: 66px; padding: 6px 4px; display: flex; flex-direction: column; align-items: center; justify-content: center; border-radius: 8px; background: var(--tile); }
.day-word { font-size: 12px; line-height: 1.4; } .day-figure { font-size: 17px; font-weight: 600; line-height: 1.35; }
.day-dot { width: 4px; height: 4px; margin-top: 2px; border-radius: 50%; } .day-dot.busy { background: currentColor; }
.day-choice.selected { background: var(--ink); color: var(--white); }
.other-day { margin: 4px 0 12px -8px; color: var(--muted); }
@media (max-width: 760px) { .days { margin: 0 -16px; padding: 2px 16px; } }
</style>
