<script setup lang="ts">
import { computed, ref } from 'vue'
import { wardrobe } from '../../stores/wardrobe'
import { adding, addPhotos } from '../../stores/adding'
import { borrowCatalog } from '../../domain/catalog'
import { conditions } from '../../domain/conditions'
import { goesWith } from '../../domain/matching'
import { dateKey, outfitWith, weekDays } from '../../domain/outfits'
import { suggestOutfit } from '../../domain/recommend'
import { CATEGORIES, SEASONS, OCCASIONS, type Garment } from '../../domain/schema'
import { today } from '../../platform/today'
import { messageOf, notify } from '../../platform/utils'
import AddMenu from '../../components/AddMenu.vue'
import AppIcon from '../../components/AppIcon.vue'
import DayGrid from '../../components/DayGrid.vue'
import GarmentCard from '../../components/GarmentCard.vue'
import GarmentImage from '../../components/GarmentImage.vue'
import LookDeck from '../../components/LookDeck.vue'
import OutfitBoard from '../../components/OutfitBoard.vue'
import PageBar from '../../components/PageBar.vue'
import PieceCard from '../../components/PieceCard.vue'
import PopMenu, { type MenuItem } from '../../components/PopMenu.vue'
const emit = defineEmits<{ navigate: [tab: string], open: [id: string, list: string[]], added: [id: string], studio: [ids: string[]], schedule: [id: string], plan: [day: string] }>()
const offset = ref(0)
const owned = computed(() => wardrobe.ui.data.garments.filter((g) => g.collection === 'owned'))
/** With nothing in the wardrobe yet, the look is put together from the built-in pieces: there is something to see and to try on the first day. */
const empty = computed(() => !owned.value.length)
const source = computed(() => empty.value ? borrowCatalog(wardrobe.ui.data) : wardrobe.ui.data)
const suggest = (index: number) => suggestOutfit(source.value, index, today.value)
const suggestion = computed(() => suggest(offset.value))
const ids = computed(() => suggestion.value.garments.map((g) => g.id))
const kindOf = (g: Garment) => CATEGORIES.find((c) => c.id === g.category)?.label ?? ''
const matching = computed(() => goesWith(wardrobe.ui.data, suggestion.value.garments, 6, today.value))
const days = computed(() => weekDays(today.value))
const lookOf = (day: string) => wardrobe.ui.data.outfits.find((o) => o.id === wardrobe.ui.data.plans.find((p) => p.date === day)?.outfitId)?.garmentIds
const favorites = computed(() => owned.value.filter((g) => g.favorite).slice(0, 12))
const date = computed(() => { const d = new Date(`${today.value}T12:00:00`); return `${d.getMonth() + 1}月${d.getDate()}日 周${'日一二三四五六'[d.getDay()]}` })
const now = computed(() => conditions(wardrobe.ui.data.settings, today.value))
const seasonChoices = computed<MenuItem[]>(() => [{ id: '', label: `自动（${conditions({ ...wardrobe.ui.data.settings, seasonSetOn: null }, today.value).season}季）`, checked: !now.value.picked }, ...SEASONS.map((s) => ({ id: s, label: `${s}季`, checked: now.value.picked && now.value.season === s }))])
const occasionChoices = computed<MenuItem[]>(() => OCCASIONS.map((o) => ({ id: o, label: o, checked: wardrobe.ui.data.settings.occasion === o })))
const set = (change: Parameters<typeof wardrobe.settings>[0]) => { try { wardrobe.settings(change) } catch (e) { notify(messageOf(e)) } }
function selectSeason(id: string) { const season = SEASONS.find((s) => s === id); set(season ? { season, seasonSetOn: dateKey() } : { seasonSetOn: null }) }
function selectOccasion(id: string) { const occasion = OCCASIONS.find((o) => o === id); if (occasion) set({ occasion }) }
/** The same look is saved once: planning it again uses the outfit that is already there. */
function saveAndPlan() { try { const outfit = outfitWith(wardrobe.ui.data, ids.value) ?? wardrobe.createOutfit(ids.value, `${wardrobe.ui.data.settings.occasion}的搭配`); emit('schedule', outfit.id) } catch (e) { notify(messageOf(e)) } }
async function start(camera: boolean) { const id = await addPhotos('owned', camera); if (id) emit('added', id) }
</script>
<template>
  <PageBar :title="date">
    <template #actions><button class="icon-button to-plan" aria-label="计划" @click="emit('navigate', 'planner')"><AppIcon name="calendar" /></button><AddMenu wide @added="emit('added', $event)" /></template>
  </PageBar>
  <view class="today-grid">
    <view class="today-look">
      <view class="today-controls">
        <PopMenu label="季节" one start :items="seasonChoices" @pick="selectSeason"><template #default="{ open }"><button class="context-chip" aria-haspopup="menu" :aria-expanded="open" :aria-label="`季节：${now.season}季`"><text>{{ now.season }}季</text><AppIcon name="down" :size="16" /></button></template></PopMenu>
        <PopMenu label="场合" one start :items="occasionChoices" @pick="selectOccasion"><template #default="{ open }"><button class="context-chip" aria-haspopup="menu" :aria-expanded="open" :aria-label="`场合：${wardrobe.ui.data.settings.occasion}`"><text>{{ wardrobe.ui.data.settings.occasion }}</text><AppIcon name="down" :size="16" /></button></template></PopMenu>
        <button v-if="ids.length" class="context-chip another" @click="offset++"><AppIcon name="refresh" :size="16" /><text>换一套</text></button>
      </view>
      <LookDeck v-if="ids.length" :at="offset" :looks="(index) => suggest(index).garments.map((g) => g.id)" @go="offset = $event" />
      <OutfitBoard v-else :garment-ids="[]"><text>{{ suggestion.reason }}</text></OutfitBoard>
    </view>
    <view class="today-info">
      <view v-if="ids.length" class="look-tags"><text v-if="empty" class="pill">内置款式</text><text v-if="suggestion.incomplete" class="pill">还缺{{ suggestion.garments[0]?.category === 'bottoms' ? '上装' : '下装' }}</text><text v-for="note in suggestion.highlights" :key="note" class="pill">{{ note }}</text></view>
      <view class="look-pieces" role="group" aria-label="这一套">
        <button v-for="g in suggestion.garments" :key="g.id" class="look-piece" @click="emit('open', g.id, ids)"><view class="look-thumb daylight"><GarmentImage :garment="g" small /></view><view class="look-words"><text class="look-name">{{ g.name }}</text><text class="look-kind">{{ kindOf(g) }}</text></view></button>
      </view>
      <view v-if="ids.length" class="today-actions"><button v-if="!empty" class="primary" @click="saveAndPlan">安排穿这套</button><button :class="empty ? 'primary' : 'secondary'" @click="emit('studio', ids)">去搭配</button></view>
      <view v-if="empty" class="start"><text class="section-title">添加自己的衣服</text><text class="muted start-copy">有了自己的衣服，每天就从你的衣橱里搭。</text><view class="actions"><button class="secondary" :disabled="adding.busy" @click="start(false)"><AppIcon name="photo" :size="20" />从相册选</button><button class="secondary" :disabled="adding.busy" @click="start(true)"><AppIcon name="camera" :size="20" />拍照</button><button class="text-button" @click="wardrobe.beginDemo()">看看示例</button></view></view>
    </view>
  </view>
  <template v-if="!empty">
    <view class="section-heading"><text class="section-title">本周</text><button class="section-more" @click="emit('navigate', 'planner')">计划<AppIcon name="right" :size="16" tone="muted" /></button></view>
    <DayGrid :days="days" @pick="emit('plan', $event)"><template #default="{ day }"><view class="day-look"><OutfitBoard v-if="lookOf(day)" :garment-ids="lookOf(day)!" compact /></view></template></DayGrid>
  </template>
  <view class="section-heading"><text class="section-title">配这套的新款</text><button class="section-more" @click="emit('navigate', 'browse')">挑衣服<AppIcon name="right" :size="16" tone="muted" /></button></view>
  <view class="shelf"><view v-for="item in matching" :key="item.id" class="shelf-item"><PieceCard :item="item" @open="emit('open', item.id, matching.map((m) => m.id))" /></view></view>
  <template v-if="favorites.length">
    <view class="section-heading"><text class="section-title">喜欢的</text><button class="section-more" @click="emit('navigate', 'wardrobe')">衣橱<AppIcon name="right" :size="16" tone="muted" /></button></view>
    <view class="shelf"><view v-for="g in favorites" :key="g.id" class="shelf-item"><GarmentCard :garment="g" @open="emit('open', g.id, favorites.map((f) => f.id))" @favorite="wardrobe.favorite(g.id)" /></view></view>
  </template>
</template>
<style scoped>
.today-grid { display: grid; grid-template-columns: minmax(0, 56fr) minmax(0, 44fr); gap: 0 36px; align-items: start; }
.today-controls { display: flex; align-items: center; gap: 4px 18px; min-height: 44px; margin-bottom: 6px; }
.context-chip { display: inline-flex; align-items: center; gap: 3px; min-height: 40px; font-size: calc(15px * var(--bar-text)); white-space: nowrap; }
.context-chip:hover { color: var(--muted); } .context-chip:active { opacity: .6; }
.another { margin-left: auto; }
.today-info { padding-top: 50px; }
.look-tags { display: flex; flex-wrap: wrap; gap: 6px; }
.look-pieces { margin-top: 10px; }
.look-piece { display: flex; align-items: center; gap: 14px; width: 100%; padding: 6px 8px 6px 0; text-align: left; border-radius: 8px; }
.look-piece:hover { background: var(--tile); }
.look-thumb { width: 54px; height: 64px; flex-shrink: 0; background: var(--tile); border-radius: 6px; overflow: hidden; }
.look-words { min-width: 0; } .look-name { display: block; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; } .look-kind { display: block; font-size: 13px; color: var(--muted); }
.today-actions { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 16px; } .today-actions > uni-button { flex: 1; min-width: min-content; padding: 0 10px; }
.start { margin-top: 24px; padding: 18px 20px; background: var(--tile); border-radius: 12px; } .start-copy { display: block; margin-bottom: 14px; font-size: 14px; } .start .secondary { background: var(--white); }
.day-look { width: 100%; padding: 4px 4px 0; min-height: 46px; } .day-look :deep(.outfit-board) { border-radius: 6px; aspect-ratio: 1; }
.shelf { display: grid; grid-template-columns: repeat(6, minmax(0, 1fr)); gap: 24px 16px; }
@media (min-width: 761px) { .to-plan { display: none; } .day-look :deep(.outfit-board) { max-width: 132px; margin: 0 auto; } }
@media (max-width: 1000px) { .shelf { grid-template-columns: repeat(4, minmax(0, 1fr)); } .today-grid { gap: 0 24px; } }
@media (max-width: 760px) {
  .today-grid { display: block; }
  .today-controls { min-height: 44px; margin: 0; } .context-chip { min-height: 44px; font-size: calc(14px * var(--bar-text)); }
  .today-info { padding-top: 10px; display: flex; flex-direction: column; }
  .today-actions { order: 1; margin-top: 12px; } .look-pieces { order: 2; } .start { order: 3; margin-top: 18px; padding: 16px; }
  .look-pieces { display: flex; gap: 8px; margin: 16px calc(-1 * var(--edge)) 0; padding: 0 var(--edge); overflow-x: auto; scrollbar-width: none; } .look-pieces::-webkit-scrollbar { display: none; }
  .look-piece { display: block; flex: 0 0 72px; padding: 0; } .look-thumb { width: 72px; height: 92px; } .look-name { margin-top: 4px; font-size: calc(12px * var(--bar-text)); } .look-kind { display: none; }
  .day-look { min-height: 40px; padding: 2px 2px 0; }
  .shelf { display: flex; gap: 8px; margin: 0 calc(-1 * var(--edge)); padding: 0 var(--edge); overflow-x: auto; scrollbar-width: none; } .shelf::-webkit-scrollbar { display: none; } .shelf-item { flex: 0 0 116px; }
}
</style>
