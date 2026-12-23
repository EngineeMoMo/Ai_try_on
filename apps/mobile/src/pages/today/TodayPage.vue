<script setup lang="ts">
import { computed, ref } from 'vue'
import { wardrobe } from '../../stores/wardrobe'
import { conditions } from '../../domain/conditions'
import { dateKey, outfitWith, weekDays } from '../../domain/outfits'
import { suggestOutfit } from '../../domain/recommend'
import { SEASONS, OCCASIONS } from '../../domain/schema'
import { today } from '../../platform/today'
import { messageOf, notify } from '../../platform/utils'
import AppIcon from '../../components/AppIcon.vue'
import OutfitBoard from '../../components/OutfitBoard.vue'
import GarmentCard from '../../components/GarmentCard.vue'
const emit = defineEmits<{ navigate: [tab: string], edit: [id: string], fitting: [id: string], studio: [ids: string[]], schedule: [id: string], compose: [ids: string[]] }>()
const offset = ref(0)
const suggestion = computed(() => suggestOutfit(wardrobe.ui.data, offset.value, today.value))
const ids = computed(() => suggestion.value.garments.map((g) => g.id))
const days = computed(() => weekDays(today.value))
const favorites = computed(() => wardrobe.ui.data.garments.filter((g) => g.favorite && g.collection === 'owned').slice(0, 4))
const todayText = computed(() => new Date(`${today.value}T12:00:00`).toLocaleDateString('zh-CN', { month: 'long', day: 'numeric', weekday: 'long' }))
const now = computed(() => conditions(wardrobe.ui.data.settings, today.value))
const seasonChoices = computed(() => [`自动（${conditions({ ...wardrobe.ui.data.settings, seasonSetOn: null }, today.value).season}季）`, ...SEASONS.map((s) => `${s}季`)])
function selectSeason(event: any) { const season = SEASONS[Number(event.detail.value) - 1]; try { wardrobe.settings(season ? { season, seasonSetOn: dateKey() } : { seasonSetOn: null }) } catch (e) { notify(messageOf(e)) } }
function selectOccasion(event: any) { try { wardrobe.settings({ occasion: OCCASIONS[Number(event.detail.value)] ?? '日常' }) } catch (e) { notify(messageOf(e)) } }
/** The same look is saved once: planning it again uses the outfit that is already there. */
function saveAndPlan() { try { const outfit = outfitWith(wardrobe.ui.data, ids.value) ?? wardrobe.createOutfit(ids.value, `${wardrobe.ui.data.settings.occasion}的轻松搭配`); emit('schedule', outfit.id) } catch (e) { notify(messageOf(e)) } }
function tryOn() { if (ids.value.length) emit('studio', ids.value) }
</script>
<template>
  <view class="page-heading"><view><text class="title">今天，穿喜欢的。</text><text class="subtitle">{{ todayText }} · 从衣橱里，找到今天的答案</text></view><button class="secondary" @click="emit('navigate', 'wardrobe')"><AppIcon name="plus" :size="17" /> 添加衣物</button></view>
  <view class="today-layout">
    <view class="today-main">
      <view class="today-controls"><picker :range="seasonChoices" :value="now.picked ? SEASONS.indexOf(now.season) + 1 : 0" @change="selectSeason"><button class="context-chip"><AppIcon name="sun" :size="18" color="#344B9B" />{{ now.season }}季{{ now.picked ? ' · 手动' : '' }}</button></picker><picker :range="OCCASIONS" @change="selectOccasion"><button class="context-chip">{{ wardrobe.ui.data.settings.occasion }}<AppIcon name="arrow" :size="12" /></button></picker><text class="small muted">{{ now.picked ? '手动选的季节，用到下次换季为止' : '季节随日历自动更新，不是实时天气' }}</text></view>
      <view class="look-heading"><text class="section-title">给今天的一套</text><text class="small muted">{{ wardrobe.ui.demo ? '示例搭配' : '衣橱规则推荐' }}</text></view>
      <OutfitBoard :garment-ids="ids" />
      <view class="look-caption"><view><text class="look-title">{{ ids.length ? '舒服自在，也有自己的样子' : '从第一件喜欢的衣服开始' }}</text><text class="look-reason">{{ suggestion.reason }}</text><text v-for="note in suggestion.highlights" :key="note" class="look-highlight">· {{ note }}</text></view></view>
      <view v-if="ids.length" class="actions today-actions"><button class="primary" @click="saveAndPlan"><AppIcon name="calendar" color="#FFFFFF" :size="17" />安排穿这套</button><button class="secondary" @click="tryOn"><AppIcon name="mirror" :size="17" />看上身</button><button class="text-button" @click="offset++"><AppIcon name="shuffle" :size="17" color="#344B9B" />换一套</button></view>
      <view v-else class="actions today-actions"><button class="primary" @click="emit('navigate','wardrobe')">整理我的衣橱</button><button class="text-button" @click="wardrobe.beginDemo()">先看看示例</button></view>
      <text v-if="suggestion.incomplete && ids.length" class="incomplete-note">这还不是完整的一套，可以添加下装或连衣裙来完善搭配。</text>
    </view>
    <view class="today-aside">
      <view class="week-preview"><view class="between row"><text class="section-title">这一周，慢慢穿</text><button class="text-button small" @click="emit('navigate','planner')">查看</button></view><view class="week-row"><button v-for="(day,i) in days" :key="day" class="week-day" :class="{ current: day === today }" @click="emit('navigate','planner')"><text class="small">{{ ['一','二','三','四','五','六','日'][i] }}</text><text class="week-number">{{ Number(day.slice(-2)) }}</text><view class="day-indicator" :class="{ planned: wardrobe.ui.data.plans.some(p=>p.date===day) }" /></button></view><view class="week-tip"><AppIcon name="calendar" :size="24" color="#8999B0" /><text>{{ wardrobe.ui.data.plans.length ? '搭配已经安排好，早晨可以从容一点。' : '把想穿的搭配放进日历，早晨少一份纠结。' }}</text></view></view>
      <view class="shopping-note"><view class="row"><AppIcon name="bag" color="#344B9B" :size="24" /><text class="section-title">喜欢，先别急着买</text></view><text class="shopping-copy">把商品截图放进「想买」，看看它能和衣橱里的哪些衣服搭在一起。</text><button class="text-button" @click="emit('navigate','wishlist')">去想买清单<AppIcon name="arrow" color="#344B9B" :size="14" /></button></view>
      <view class="privacy-caption"><AppIcon name="lock" :size="16" /><text>你的衣橱，默认只属于你。<br />照片试穿前会单独确认处理方式。</text></view>
    </view>
  </view>
  <view class="section-heading"><view><text class="section-title">衣橱里的老朋友</text><text class="subtitle">多穿一次喜欢，比多买一件更有意思。</text></view><button class="text-button" @click="emit('navigate','wardrobe')">全部衣物<AppIcon name="arrow" :size="14" color="#344B9B" /></button></view>
  <view v-if="favorites.length" class="garment-grid"><GarmentCard v-for="g in favorites" :key="g.id" :garment="g" @open="emit('edit',g.id)" @favorite="wardrobe.favorite(g.id)" /></view>
  <view v-else class="quiet-empty"><AppIcon name="heart" :size="24" color="#91A0B5" /><text>给常穿的衣服点个喜欢，它们会出现在这里。</text></view>
</template>
<style scoped>
.today-layout { display:grid; grid-template-columns:minmax(0,1.7fr) minmax(250px,1fr); gap:28px; }
.today-controls { display:flex; align-items:center; flex-wrap:wrap; gap:9px; margin-bottom:20px; }
.context-chip { display:flex; gap:8px; align-items:center; border:1px solid var(--line); border-radius:7px; padding:7px 10px; background:white; font-size:12px; min-height:36px; }
.look-heading { display:flex; align-items:center; justify-content:space-between; margin:0 0 14px; }
.look-title { display:block; font-size:18px; font-weight:550; margin-top:19px; }
.look-reason { display:block; font-size:12px; line-height:1.8; color:var(--muted); margin-top:7px; max-width:58ch; }
.look-highlight { display:block; font-size:12px; line-height:1.7; color:#465a86; margin-top:4px; max-width:58ch; }
.today-actions { margin-top:19px; }
.week-preview { background:white; border:1px solid var(--line); padding:21px 20px; border-radius:13px; }
.week-row { display:flex; justify-content:space-between; gap:2px; margin-top:20px; }
.week-day { display:flex; flex-direction:column; align-items:center; gap:10px; padding:8px 5px; border-radius:20px; min-width:28px; color:var(--muted); }
.week-day.current { background:var(--accent); color:white; }
.week-number { font-size:15px; font-weight:550; }
.day-indicator { width:4px; height:4px; border-radius:50%; background:transparent; }
.day-indicator.planned { background:var(--accent); }.current .day-indicator.planned { background:white; }
.week-tip { margin-top:20px; border-top:1px solid var(--line); padding-top:18px; display:flex; gap:12px; align-items:center; font-size:12px; line-height:1.8; color:var(--muted); }
.shopping-note { padding:26px 21px 20px; margin-top:22px; background:#EAEFF8; border-radius:13px; }
.shopping-copy { display:block; font-size:13px; color:#596B86; line-height:1.9; margin:16px 0 8px; }
.shopping-note .text-button { margin-left:-8px; }
.privacy-caption { display:flex; gap:10px; font-size:11px; color:var(--muted); margin:22px 8px; line-height:1.9; }
.quiet-empty { border-top:1px solid var(--line); display:flex; align-items:center; gap:14px; padding:26px 10px; font-size:13px; color:var(--muted); }
.incomplete-note { display:block; color:#80612e; font-size:12px; margin-top:13px; }
@media(max-width:1050px) { .today-layout { grid-template-columns:minmax(0,1fr); gap:24px; } .today-aside { display:grid; grid-template-columns:1fr 1fr; gap:20px; } .shopping-note { margin:0; } .privacy-caption { display:none; } }
@media(max-width:760px) { .today-aside { grid-template-columns:1fr; gap:18px; } .shopping-note { padding:22px; } .look-title { font-size:17px; } .week-preview { padding:18px; }.week-day{min-width:35px} .today-controls .small { width:100%; margin-top:2px; } }
</style>
