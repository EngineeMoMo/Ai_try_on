<script setup lang="ts">
import { computed, ref } from 'vue'
import { wardrobe } from '../../stores/wardrobe'
import { borrowCatalog, CATALOG_GARMENTS, isCatalogId } from '../../domain/catalog'
import { conditions } from '../../domain/conditions'
import { goesWith } from '../../domain/matching'
import { dateKey, outfitWith, planned, weekDays } from '../../domain/outfits'
import { suggestOutfit } from '../../domain/recommend'
import { CATEGORIES, SEASONS, OCCASIONS, type Garment } from '../../domain/schema'
import { today } from '../../platform/today'
import { messageOf, notify } from '../../platform/utils'
import AppIcon from '../../components/AppIcon.vue'
import DayRail from '../../components/DayRail.vue'
import GarmentCard from '../../components/GarmentCard.vue'
import OutfitBoard from '../../components/OutfitBoard.vue'
import PieceCard from '../../components/PieceCard.vue'
import RailStrips from '../../components/RailStrips.vue'
const emit = defineEmits<{ navigate: [tab: string], edit: [id: string], piece: [id: string], studio: [ids: string[]], schedule: [id: string], plan: [day: string] }>()
const offset = ref(0)
const owned = computed(() => wardrobe.ui.data.garments.filter((g) => g.collection === 'owned'))
/** With nothing in the wardrobe yet, the look is put together from the built-in pieces: there is something to see and to try on the first day. */
const empty = computed(() => !owned.value.length)
const suggestion = computed(() => suggestOutfit(empty.value ? borrowCatalog(wardrobe.ui.data) : wardrobe.ui.data, offset.value, today.value))
const ids = computed(() => suggestion.value.garments.map((g) => g.id))
const kindOf = (g: Garment) => CATEGORIES.find((c) => c.id === g.category)?.label ?? ''
const matching = computed(() => goesWith(wardrobe.ui.data, suggestion.value.garments, 4, today.value))
const days = computed(() => weekDays(today.value))
const plannedToday = computed(() => planned(wardrobe.ui.data, today.value).names.join('、'))
const favorites = computed(() => owned.value.filter((g) => g.favorite).slice(0, 4))
const todayText = computed(() => new Date(`${today.value}T12:00:00`).toLocaleDateString('zh-CN', { month: 'long', day: 'numeric', weekday: 'long' }))
const now = computed(() => conditions(wardrobe.ui.data.settings, today.value))
const seasonChoices = computed(() => [`自动（${conditions({ ...wardrobe.ui.data.settings, seasonSetOn: null }, today.value).season}季）`, ...SEASONS.map((s) => `${s}季`)])
function selectSeason(event: any) { const season = SEASONS[Number(event.detail.value) - 1]; try { wardrobe.settings(season ? { season, seasonSetOn: dateKey() } : { seasonSetOn: null }) } catch (e) { notify(messageOf(e)) } }
function selectOccasion(event: any) { try { wardrobe.settings({ occasion: OCCASIONS[Number(event.detail.value)] ?? '日常' }) } catch (e) { notify(messageOf(e)) } }
/** The same look is saved once: planning it again uses the outfit that is already there. */
function saveAndPlan() { try { const outfit = outfitWith(wardrobe.ui.data, ids.value) ?? wardrobe.createOutfit(ids.value, `${wardrobe.ui.data.settings.occasion}的轻松搭配`); emit('schedule', outfit.id) } catch (e) { notify(messageOf(e)) } }
function openPiece(id: string) { if (isCatalogId(id)) emit('piece', id); else emit('edit', id) }
</script>
<template>
  <view class="today">
    <view class="today-rail"><RailStrips :garments="empty ? [...CATALOG_GARMENTS] : owned" :picked="ids" :label="empty ? '衣杆上挂着内置款式，拉出来的是下面这一套' : `衣杆上挂着衣橱里的 ${owned.length} 件衣服，拉出来的是今天这一套`" /></view>
    <view class="today-grid">
      <view class="today-title">
        <text class="title">今天，穿喜欢的。</text>
        <text class="subtitle">{{ todayText }}</text>
        <view class="today-controls">
          <picker :range="seasonChoices" :value="now.picked ? SEASONS.indexOf(now.season) + 1 : 0" @change="selectSeason"><button class="context-chip"><view class="tag-string" /><text>{{ now.season }}季{{ now.picked ? '（手动）' : '' }}</text><AppIcon name="down" :size="14" /></button></picker>
          <picker :range="OCCASIONS" :value="OCCASIONS.indexOf(wardrobe.ui.data.settings.occasion)" @change="selectOccasion"><button class="context-chip"><view class="tag-string" /><text>{{ wardrobe.ui.data.settings.occasion }}</text><AppIcon name="down" :size="14" /></button></picker>
        </view>
      </view>
      <view class="today-board"><OutfitBoard :garment-ids="ids"><text class="board-hint">这个季节能穿的衣服都不在，看看是不是在洗护或收起来了。</text></OutfitBoard></view>
      <view class="today-info">
        <view class="look-notes">
          <text v-if="empty" class="look-note">衣橱还是空的，先用内置款式搭了一套。</text>
          <text v-for="note in suggestion.highlights" :key="note" class="look-note">{{ note }}</text>
          <text v-if="suggestion.incomplete && ids.length" class="look-note">还差一件才算完整的一套，下面有几件内置款式可以配。</text>
          <text class="look-reason">{{ empty ? '把自己的衣服拍进来以后，这里会改用你衣橱里的。' : suggestion.reason }}{{ now.picked ? '季节是手动选的，用到下次换季为止。' : '季节随日历更新，不是实时天气。' }}</text>
        </view>
        <view v-if="ids.length" class="look-pieces">
          <button v-for="g in suggestion.garments" :key="g.id" class="look-piece" @click="openPiece(g.id)"><view class="look-color" :style="{ background: g.colorHex }" /><text class="look-name">{{ g.name }}</text><text class="small muted">{{ kindOf(g) }}</text></button>
        </view>
        <view class="actions today-actions">
          <template v-if="empty"><button class="primary" @click="emit('navigate', 'wardrobe')">添加第一件衣服</button><button class="secondary" @click="emit('studio', ids)">看上身</button><button class="text-button" @click="offset++"><AppIcon name="shuffle" :size="17" tone="rail" />换一套</button><button class="text-button" @click="wardrobe.beginDemo()">先看看示例</button></template>
          <template v-else-if="ids.length"><button class="primary" @click="saveAndPlan">安排穿这套</button><button class="secondary" @click="emit('studio', ids)">看上身</button><button class="text-button" @click="offset++"><AppIcon name="shuffle" :size="17" tone="rail" />换一套</button></template>
          <button v-else class="primary" @click="emit('navigate', 'wardrobe')">整理我的衣橱</button>
        </view>
        <view v-if="!empty" class="today-week">
          <DayRail :days="days" @pick="emit('plan', $event)" />
          <text class="small muted week-line">{{ plannedToday ? `今天安排了「${plannedToday}」。` : '点一天，就能安排那天穿什么。' }}</text>
        </view>
      </view>
    </view>
  </view>
  <view class="section-heading"><view><text class="section-title">内置款式里，这几件搭得上</text><text class="subtitle">先试穿看看，喜欢再去找同款。</text></view><button class="text-button" @click="emit('navigate', 'browse')">去挑衣服</button></view>
  <view class="piece-row"><PieceCard v-for="item in matching" :key="item.id" :item="item" @open="emit('piece', item.id)" /></view>
  <template v-if="!empty">
    <view class="section-heading"><view><text class="section-title">衣橱里的老朋友</text><text class="subtitle">多穿一次喜欢，比多买一件更有意思。</text></view><button class="text-button" @click="emit('navigate', 'wardrobe')">全部衣物</button></view>
    <view v-if="favorites.length" class="piece-row"><GarmentCard v-for="g in favorites" :key="g.id" :garment="g" @open="emit('edit', g.id)" @favorite="wardrobe.favorite(g.id)" /></view>
    <view v-else class="quiet-empty"><AppIcon name="heart" :size="22" tone="muted" /><text>给常穿的衣服点个喜欢，它们会出现在这里。</text></view>
  </template>
</template>
<style scoped>
.today { position: relative; }
.today-rail { padding-right: 290px; }
.today-grid { display: grid; grid-template: "board title" auto "board info" 1fr / minmax(0, 54fr) minmax(0, 46fr); gap: 0 56px; margin-top: 26px; }
.today-title { grid-area: title; } .today-info { grid-area: info; } .today-board { grid-area: board; }
.today-title .title { font-size: 44px; margin-top: -4px; }
.today-controls { position: absolute; top: 0; right: 10px; display: flex; gap: 14px; }
/* Two price tags on strings: the season and the occasion the look is made for. */
.context-chip { position: relative; isolation: isolate; overflow: visible; display: flex; align-items: center; gap: 6px; min-height: 48px; margin-top: 22px; padding: 17px 14px 9px; font-size: 14px; }
.context-chip::before { content: ''; position: absolute; inset: 0; z-index: -1; background: var(--tile); clip-path: polygon(13px 0, calc(100% - 13px) 0, 100% 13px, 100% 100%, 0 100%, 0 13px); }
.context-chip:hover::before { background: #e2e8ee; }
.tag-string { position: absolute; left: 50%; top: -22px; width: 1.5px; height: 28px; margin-left: -.75px; background: var(--rail); }
.tag-string::after { content: ''; position: absolute; left: -3.25px; bottom: -6px; width: 8px; height: 8px; border-radius: 50%; background: var(--white); box-shadow: inset 0 0 0 1.5px var(--rail); }
.look-notes { margin-top: 20px; }
.look-note { display: block; line-height: 1.75; }
.look-reason { display: block; font-size: 13px; line-height: 1.7; color: var(--muted); margin-top: 6px; max-width: 44em; }
.look-pieces { margin-top: 18px; border-bottom: 1px solid var(--line); }
.look-piece { display: flex; align-items: center; gap: 12px; width: 100%; min-height: 44px; border-top: 1px solid var(--line); text-align: left; }
.look-piece:hover .look-name { text-decoration: underline; text-underline-offset: 4px; }
.look-color { width: 8px; height: 26px; align-self: flex-start; border-radius: 0 0 3px 3px; box-shadow: inset 0 0 0 1px #16243a24; flex-shrink: 0; }
.look-name { flex: 1; min-width: 0; font-weight: 600; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.today-actions { margin-top: 22px; }
.today-week { margin-top: 30px; }
.week-line { display: block; margin-top: 9px; }
.board-hint { max-width: 20em; text-align: center; padding: 20px; }
.piece-row { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 24px 20px; }
.quiet-empty { border-top: 1px solid var(--line); display: flex; align-items: center; gap: 14px; padding: 22px 4px; color: var(--muted); }
@media (max-width: 1150px) { .today-grid { gap: 0 36px; } .today-title .title { font-size: 38px; } }
@media (max-width: 980px) { .today-grid { grid-template: "title" auto "board" auto "info" auto / minmax(0, 1fr); } .today-board { margin-top: 18px; } }
@media (max-width: 760px) {
  .today-rail { padding-right: 0; margin: 0 calc(-1 * var(--edge)); }
  .today-grid { margin-top: 14px; }
  .today-title .title { font-size: 31px; margin-top: 0; }
  .today-controls { position: static; gap: 8px; margin-top: 12px; }
  .context-chip { margin-top: 0; min-height: 40px; padding: 6px 14px; }
  .context-chip::before { clip-path: none; border-radius: 20px; }
  .tag-string { display: none; }
  .today-board { margin-top: 16px; }
  .look-notes { margin-top: 16px; }
  .piece-row { grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 22px 12px; }
}
</style>
