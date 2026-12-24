<script setup lang="ts">
import { computed, ref } from 'vue'
import { wardrobe } from '../../stores/wardrobe'
import { dateKey, shiftDay, weekDays, monthDays, outfitWarnings } from '../../domain/outfits'
import { notify, messageOf, confirmAction } from '../../platform/utils'
import AppIcon from '../../components/AppIcon.vue'
import DayRail from '../../components/DayRail.vue'
import OutfitBoard from '../../components/OutfitBoard.vue'
const emit=defineEmits<{schedule:[id:string],navigate:[tab:string],studio:[id:string]}>()
/** `initialDate`: opened from a day on the start page. */
const props=withDefaults(defineProps<{initialDate?:string}>(),{initialDate:''})
const selected=ref(props.initialDate||dateKey()),view=ref<'week'|'month'>('week')
const days=computed(()=>view.value==='week'?weekDays(selected.value):monthDays(selected.value))
const plans=computed(()=>wardrobe.ui.data.plans.filter(p=>p.date===selected.value))
const heading=computed(()=>new Date(`${selected.value}T12:00:00`).toLocaleDateString('zh-CN',{year:'numeric',month:'long'}))
function shift(amount:number){if(view.value==='week')selected.value=shiftDay(selected.value,amount*7);else{const d=new Date(`${selected.value}T12:00:00`);d.setDate(1);d.setMonth(d.getMonth()+amount);selected.value=dateKey(d)}}
function record(outfitId:string,planId:string){try{wardrobe.wear(outfitId,selected.value,planId);notify('已记录今天穿过')}catch(e){notify(messageOf(e))}}
async function remove(id:string){if(await confirmAction('移除这次安排','只移除日历安排，不会删除搭配和实际穿着记录。','移除')){try{wardrobe.removePlan(id)}catch(e){notify(messageOf(e))}}}
function findOutfit(id:string){return wardrobe.ui.data.outfits.find(o=>o.id===id)}
const firstLook=(day:string)=>findOutfit(wardrobe.ui.data.plans.find(p=>p.date===day)?.outfitId??'')?.garmentIds
async function undo(outfitId:string,date:string){const entry=wardrobe.ui.data.wearLogs.find(w=>w.outfitId===outfitId&&w.date===date);if(!entry)return;if(await confirmAction('撤销穿着记录','只撤销这一次实际穿着记录，保留日历安排。','撤销')){try{wardrobe.undoWear(entry.id);notify('已撤销穿着记录')}catch(e){notify(messageOf(e))}}}
async function deleteSaved(outfitId:string){if(await confirmAction('删除收藏搭配','只删除搭配，不删除衣物；仍被计划或穿着历史引用的搭配不能删除。','删除')){try{wardrobe.deleteOutfit(outfitId);notify('搭配已删除')}catch(e){notify(messageOf(e))}}}
</script>
<template>
  <view class="page-heading"><view><text class="title">把每天，安排得好看。</text><text class="subtitle">提前想好穿什么，也给临时起意留一点空间。</text></view><button v-if="selected!==dateKey()" class="secondary" @click="selected=dateKey()">回到今天</button></view>
  <view class="calendar-heading"><view class="row month-row"><button class="icon-button" aria-label="上一周或月" @click="shift(-1)"><AppIcon name="back" :size="20" /></button><text class="section-title">{{heading}}</text><button class="icon-button" aria-label="下一周或月" @click="shift(1)"><AppIcon name="arrow" :size="20" /></button></view><view class="chips" role="group" aria-label="看一周还是一个月"><button class="chip" :class="{selected:view==='week'}" :aria-pressed="view==='week'" @click="view='week'">周</button><button class="chip" :class="{selected:view==='month'}" :aria-pressed="view==='month'" @click="view='month'">月</button></view></view>
  <DayRail :days="days" :selected="selected" @pick="selected=$event"><template #default="{day}"><view v-if="view==='week'" class="day-look"><OutfitBoard v-if="firstLook(day)" :garment-ids="firstLook(day)!" compact /></view></template></DayRail>
  <view class="section-heading"><text class="section-title">{{selected===dateKey()?'今天':`${Number(selected.slice(5,7))}月${Number(selected.slice(-2))}日`}}的穿搭</text><text class="small muted">计划穿，不等于实际穿过</text></view>
  <view v-if="plans.length" class="plan-list"><view v-for="p in plans" :key="p.id" class="plan-card"><view class="plan-image"><OutfitBoard :garment-ids="findOutfit(p.outfitId)?.garmentIds||[]" compact /></view><view class="plan-description"><text class="plan-name">{{findOutfit(p.outfitId)?.name}}</text><text class="muted">{{p.occasion}}</text><text v-if="findOutfit(p.outfitId) && outfitWarnings(wardrobe.ui.data,findOutfit(p.outfitId)!).length" class="notice warning plan-warning">{{outfitWarnings(wardrobe.ui.data,findOutfit(p.outfitId)!).join('；')}}</text><view class="actions plan-actions"><button v-if="!wardrobe.ui.data.wearLogs.some(w=>w.outfitId===p.outfitId&&w.date===p.date)" class="primary" :disabled="p.date>dateKey()" @click="record(p.outfitId,p.id)">今天穿过了</button><template v-else><view class="worn"><AppIcon name="check" tone="success" :size="19" /><text>已记录穿着</text></view><button class="text-button" @click="undo(p.outfitId,p.date)">撤销记录</button></template><button class="text-button" @click="remove(p.id)">移除安排</button></view></view></view></view>
  <view v-else class="empty"><text class="empty-title">这一天，还可以有新的搭配</text><text class="empty-copy">从下面收藏的搭配里选一套，或者去搭配台重新组合。</text><button class="primary" @click="emit('navigate','fitting')">去搭配台</button></view>
  <view class="section-heading"><text class="section-title">收藏的搭配</text><text class="small muted">{{wardrobe.ui.data.outfits.length}} 套</text></view>
  <view v-if="wardrobe.ui.data.outfits.length" class="saved-grid"><view v-for="o in wardrobe.ui.data.outfits" :key="o.id" class="saved-look"><OutfitBoard :garment-ids="o.garmentIds" compact /><view class="saved-caption"><view class="saved-text"><text class="saved-name">{{o.name}}</text><text class="small muted">{{o.occasion}}</text></view><button class="secondary plan-this" aria-label="安排这套搭配" @click="emit('schedule',o.id)">安排</button></view><view class="actions saved-actions"><button class="text-button small" @click="emit('studio',o.id)">在搭配台打开</button><button class="text-button small" @click="deleteSaved(o.id)">删除收藏搭配</button></view></view></view>
  <text v-else class="muted">还没有收藏的搭配。在搭配台挑好一套，保存以后就会出现在这里。</text>
</template>
<style scoped>
.calendar-heading { display: flex; align-items: center; justify-content: space-between; margin-bottom: 14px; }
.month-row { gap: 4px; margin-left: -12px; }
.day-look { min-height: 40px; padding: 10px 4px 0; }
.day-look :deep(.outfit-board) { background: transparent; aspect-ratio: 1.15; }
.plan-list { display: flex; flex-direction: column; gap: 28px; }
.plan-card { display: flex; gap: 36px; align-items: center; }
.plan-image { width: 380px; max-width: 44%; flex-shrink: 0; }
.plan-description { min-width: 0; }
.plan-name { display: block; font-size: 22px; font-weight: 600; line-height: 1.4; }
.plan-warning { display: block; margin: 12px 0 0; padding: 8px 14px; }
.plan-actions { margin-top: 18px; }
.worn { color: var(--success); display: flex; align-items: center; gap: 6px; min-height: 44px; font-weight: 600; }
.saved-grid { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 32px 20px; }
.saved-caption { display: flex; justify-content: space-between; align-items: center; gap: 12px; margin-top: 10px; }
.saved-text { min-width: 0; } .saved-name { display: block; font-weight: 600; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.plan-this { min-height: 38px; padding: 6px 16px; flex-shrink: 0; }
.saved-actions { gap: 0; margin-left: -10px; }
@media (max-width: 760px) {
  .day-look { display: none; }
  .plan-card { flex-direction: column; align-items: stretch; gap: 14px; } .plan-image { width: 100%; max-width: none; }
  .plan-name { font-size: 19px; }
  .saved-grid { grid-template-columns: minmax(0, 1fr); gap: 28px; }
}
</style>
