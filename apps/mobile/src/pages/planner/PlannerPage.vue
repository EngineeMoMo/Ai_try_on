<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import type { Outfit, PlanEntry } from '../../domain/schema'
import { dateKey, monthDays, outfitWarnings, shiftDay, weekDays } from '../../domain/outfits'
import { today } from '../../platform/today'
import { holdBack } from '../../platform/back'
import { useSwipe } from '../../platform/touch'
import { offerUndo } from '../../platform/undo'
import { messageOf, notify } from '../../platform/utils'
import { wardrobe } from '../../stores/wardrobe'
import AppIcon from '../../components/AppIcon.vue'
import DayGrid from '../../components/DayGrid.vue'
import OutfitBoard from '../../components/OutfitBoard.vue'
import PageBar from '../../components/PageBar.vue'
import PopMenu, { type MenuItem } from '../../components/PopMenu.vue'
import ShareLookSheet from '../../components/ShareLookSheet.vue'
import ShowMore from '../../components/ShowMore.vue'

/** `initialDate`: opened from a day on the start page, or right after something was planned for it. */
const props = withDefaults(defineProps<{ initialDate?: string }>(), { initialDate: '' })
const emit = defineEmits<{ navigate: [tab: string], schedule: [outfitId: string, day: string], studio: [outfitId: string] }>()
const data = computed(() => wardrobe.ui.data)
const selected = ref(props.initialDate || dateKey()), view = ref<'week' | 'month'>('week')
// Every saved look is a board of several photos: a long list is shown in parts.
const PART = 12, limit = ref(PART)
const days = computed(() => view.value === 'week' ? weekDays(selected.value) : monthDays(selected.value))
const at = (day: string) => new Date(`${day}T12:00:00`)
const heading = computed(() => `${at(selected.value).getFullYear()}年${at(selected.value).getMonth() + 1}月`)
const dayName = computed(() => `${Number(selected.value.slice(5, 7))}月${Number(selected.value.slice(-2))}日 周${'日一二三四五六'[at(selected.value).getDay()]}`)
const find = (id: string) => data.value.outfits.find((o) => o.id === id)
const clothesOf = (day: string) => find(data.value.plans.find((p) => p.date === day)?.outfitId ?? '')?.garmentIds
const plans = computed(() => data.value.plans.filter((p) => p.date === selected.value).map((plan) => ({ plan, outfit: find(plan.outfitId), entry: data.value.wearLogs.find((w) => w.outfitId === plan.outfitId && w.date === plan.date) })).filter((row): row is typeof row & { outfit: Outfit } => !!row.outfit))

/** On a phone the calendar is one step into the start page, and the back button leads there again. */
let release = () => {}
onMounted(() => { if (typeof window !== 'undefined' && window.innerWidth <= 760) release = holdBack(() => emit('navigate', 'today')) })
onBeforeUnmount(() => release())

/* ---- another week or month: swipe the calendar, or use the arrows ---- */
const from = ref<'' | 'left' | 'right'>('')
function turn(step: number) {
  from.value = step > 0 ? 'right' : 'left'
  if (view.value === 'week') { selected.value = shiftDay(selected.value, step * 7); return }
  const date = at(selected.value); date.setDate(1); date.setMonth(date.getMonth() + step); selected.value = dateKey(date)
}
const { pull, pulling, on } = useSwipe(turn, { far: 50 })
function look(next: 'week' | 'month') { from.value = ''; view.value = next }
function toToday() { from.value = selected.value < today.value ? 'right' : 'left'; selected.value = today.value }

const run = (task: () => void) => { try { task() } catch (e) { notify(messageOf(e)) } }
const notWorn = (id: string) => run(() => { offerUndo('已撤销穿着记录', wardrobe.undoable(() => wardrobe.undoWear(id))) })
const worn = (plan: PlanEntry) => run(() => {
  wardrobe.wear(plan.outfitId, plan.date, plan.id)
  const entry = data.value.wearLogs.at(-1)!.id
  offerUndo('已记录穿着', () => wardrobe.undoWear(entry))
})
const removePlan = (id: string) => run(() => { offerUndo('已移除安排', wardrobe.undoable(() => wardrobe.removePlan(id))) })
const removeOutfit = (outfit: Outfit) => run(() => { offerUndo(`已删除「${outfit.name}」`, wardrobe.undoable(() => wardrobe.deleteOutfit(outfit.id))) })
/* ---- what else can be done with a saved look ---- */
const MORE: MenuItem[] = [{ id: 'open', label: '去搭配', icon: 'shirt' }, { id: 'share', label: '分享', icon: 'share' }, { id: 'delete', label: '删除', icon: 'delete', danger: true }]
const sharing = ref<Outfit | null>(null)
function more(outfit: Outfit, id: string) { if (id === 'open') emit('studio', outfit.id); else if (id === 'share') sharing.value = outfit; else if (id === 'delete') removeOutfit(outfit) }
</script>
<template>
  <PageBar title="计划" back="今天" @back="emit('navigate', 'today')">
    <template #actions><button v-if="selected !== today" class="text-button" @click="toToday">今天</button></template>
  </PageBar>
  <view class="calendar">
    <view class="calendar-bar">
      <text class="section-title">{{ heading }}</text>
      <view class="chips views" role="group" aria-label="看一周还是一个月"><button class="chip reach" :class="{ selected: view === 'week' }" :aria-pressed="view === 'week'" @click="look('week')">周</button><button class="chip reach" :class="{ selected: view === 'month' }" :aria-pressed="view === 'month'" @click="look('month')">月</button></view>
      <button class="icon-button" :aria-label="view === 'week' ? '上一周' : '上个月'" @click="turn(-1)"><AppIcon name="back" :size="20" /></button>
      <button class="icon-button" :aria-label="view === 'week' ? '下一周' : '下个月'" @click="turn(1)"><AppIcon name="right" :size="20" /></button>
    </view>
    <view class="calendar-window" v-on="on"><view :key="`${view}${days.find((d) => d)}`" class="calendar-days" :class="from && `from-${from}`" :style="pull ? { transform: `translateX(${pull}px)`, transition: pulling ? 'none' : undefined } : undefined">
      <DayGrid :days="days" :selected="selected" @pick="selected = $event"><template v-if="view === 'week'" #default="{ day }"><view class="day-look"><OutfitBoard v-if="clothesOf(day)" :garment-ids="clothesOf(day)!" compact /></view></template></DayGrid>
    </view></view>
  </view>

  <view class="section-heading"><text class="section-title">{{ dayName }}{{ selected === today ? '，今天' : '' }}</text></view>
  <view v-if="plans.length" class="plans">
    <view v-for="{ plan, outfit, entry } in plans" :key="plan.id" class="plan">
      <button class="plan-look" :aria-label="`打开${outfit.name}`" @click="emit('studio', outfit.id)"><OutfitBoard :garment-ids="outfit.garmentIds" compact /></button>
      <view class="plan-words">
        <text class="plan-name">{{ outfit.name }}</text><text class="muted">{{ plan.occasion }}</text>
        <text v-for="warning in outfitWarnings(data, outfit)" :key="warning" class="plan-warning">{{ warning }}</text>
        <view class="actions plan-actions">
          <template v-if="entry"><view class="worn"><AppIcon name="checkFull" tone="success" :size="20" /><text>已穿</text></view><button class="text-button small" @click="notWorn(entry.id)">撤销</button></template>
          <button v-else-if="plan.date <= today" class="primary small" @click="worn(plan)">{{ plan.date === today ? '今天穿了' : '这天穿了' }}</button>
          <button class="text-button small" @click="removePlan(plan.id)">移除</button>
        </view>
      </view>
    </view>
  </view>
  <view v-else class="no-plan"><text class="muted">{{ data.outfits.length ? '还没有安排，从下面选一套' : '还没有安排' }}</text><button class="secondary small" @click="emit('navigate', 'fitting')">去搭一套</button></view>

  <template v-if="data.outfits.length">
    <view class="section-heading"><text class="section-title">我的搭配</text></view>
    <view class="saved-grid"><view v-for="o in data.outfits.slice(0, limit)" :key="o.id" class="saved-look">
      <button class="saved-open" :aria-label="`打开${o.name}`" @click="emit('studio', o.id)"><OutfitBoard :garment-ids="o.garmentIds" compact /></button>
      <view class="saved-caption"><view class="saved-text"><text class="saved-name">{{ o.name }}</text><text class="small muted">{{ o.occasion }}</text></view><view class="saved-tools"><button class="secondary small reach" :aria-label="`安排${o.name}`" @click="emit('schedule', o.id, selected)">安排</button><PopMenu :label="`${o.name}，更多`" up :items="MORE" @pick="more(o, $event)" /></view></view>
    </view></view>
    <ShowMore v-if="data.outfits.length > limit" :key="limit" :rest="data.outfits.length - limit" unit="套" @more="limit += PART" />
  </template>
  <ShareLookSheet v-if="sharing" :garment-ids="sharing.garmentIds" :name="sharing.name" @close="sharing = null" />
</template>
<style scoped>
.calendar-bar { display: flex; align-items: center; min-height: 44px; margin-bottom: 4px; } .calendar-bar .section-title { font-size: calc(17px * var(--bar-text)); white-space: nowrap; }
.views { margin: 0 auto 0 14px; gap: 8px; } .views .chip { min-height: 30px; padding: 0 12px; font-size: calc(13px * var(--bar-text)); }
.calendar-window { overflow: hidden; touch-action: pan-y; }
.calendar-days { transition: transform .2s cubic-bezier(.2, 0, 0, 1); }
.from-right { animation: from-right .24s cubic-bezier(.2, 0, 0, 1); } .from-left { animation: from-left .24s cubic-bezier(.2, 0, 0, 1); }
@keyframes from-right { from { transform: translateX(40%); opacity: 0; } }
@keyframes from-left { from { transform: translateX(-40%); opacity: 0; } }
.day-look { width: 100%; min-height: 60px; padding: 4px 6px 0; } .day-look :deep(.outfit-board) { max-width: 132px; margin: 0 auto; border-radius: 6px; aspect-ratio: 1; }
.plans { display: grid; grid-template-columns: repeat(auto-fit, minmax(420px, 1fr)); gap: 20px 32px; }
.plan { display: flex; gap: 20px; align-items: center; max-width: 620px; }
.plan-look { width: 240px; max-width: 50%; flex-shrink: 0; } .plan-look:active, .saved-open:active { opacity: .7; }
.plan-words { min-width: 0; } .plan-name { display: block; font-size: 17px; font-weight: 600; } .plan-warning { display: block; font-size: 13px; color: var(--warn-ink); }
.plan-actions { gap: 4px; margin-top: 12px; }
.worn { display: flex; align-items: center; gap: 4px; min-height: 34px; margin-right: 4px; color: var(--success); font-weight: 600; }
.no-plan { display: flex; align-items: center; justify-content: space-between; gap: 12px; padding: 14px 16px; background: var(--tile); border-radius: 8px; } .no-plan .secondary { background: var(--white); }
.saved-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(220px, 1fr)); gap: 24px 16px; }
.saved-look { position: relative; min-width: 0; } .saved-open { display: block; width: 100%; }
.saved-caption { display: flex; flex-wrap: wrap; align-items: center; gap: 4px; margin-top: 8px; } .saved-caption :deep(.pop-button .icon-button) { width: 32px; height: 34px; }
/* There is room for a name of four letters next to the buttons, or they stand under it. */
.saved-text { flex: 1 1 calc(56px * var(--text)); min-width: 0; } .saved-tools { display: flex; align-items: center; gap: 4px; } .saved-text > * { display: block; } .saved-name { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
@media (max-width: 760px) {
  .calendar-bar .icon-button:last-child { margin-right: -12px; } .calendar-bar .section-title { font-size: calc(16px * var(--bar-text)); }
  .day-look { min-height: 44px; padding: 2px 2px 0; }
  .plans { display: block; } .plan { gap: 14px; } .plan + .plan { margin-top: 14px; } .plan-look { width: 148px; } .plan-name { font-size: 16px; }
  .saved-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 18px 10px; } .saved-caption .small.secondary { min-height: 30px; padding: 0 10px; }
}
</style>
