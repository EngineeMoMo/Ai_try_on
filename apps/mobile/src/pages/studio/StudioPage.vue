<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import type { Garment, Outfit } from '../../domain/schema'
import { SLOT_LABELS, cycle, lookGarments, lookIds, pickable, randomLook, reviewLook, sameGarments, slotOf, takeOff, wear, type Look, type Slot } from '../../domain/studio'
import { wardrobe } from '../../stores/wardrobe'
import { catalogOnRail, studio, resetStudio, openInStudio } from '../../stores/studio'
import { ensureCutout } from '../../stores/cutouts'
import { keepPieces } from '../../stores/catalog'
import { isCatalogId, withCatalog } from '../../domain/catalog'
import { messageOf, notify } from '../../platform/utils'
import { tick } from '../../platform/touch'
import AppIcon from '../../components/AppIcon.vue'
import FittingTabs, { type FittingMode } from '../../components/FittingTabs.vue'
import GarmentRack from '../../components/GarmentRack.vue'
import MannequinStage from '../../components/MannequinStage.vue'
import ModalSheet from '../../components/ModalSheet.vue'
import OutfitBoard from '../../components/OutfitBoard.vue'
import PageBar from '../../components/PageBar.vue'
import PopMenu, { type MenuItem } from '../../components/PopMenu.vue'
import SaveLookSheet from '../../components/SaveLookSheet.vue'
import ShareLookSheet from '../../components/ShareLookSheet.vue'
import ShowMore from '../../components/ShowMore.vue'

const emit = defineEmits<{ mode: [value: FittingMode], open: [id: string, list: string[]], schedule: [outfitId: string], navigate: [tab: string] }>()
const data = computed(() => wardrobe.ui.data)
/** The wardrobe and the built-in pieces together: whatever is on the stage is found here. */
const everything = computed(() => withCatalog(data.value).garments)
const pool = computed(() => pickable(data.value, studio.includeWishlist, catalogOnRail.value))
const worn = computed(() => lookIds(studio.look))
const items = computed(() => lookGarments(studio.look, everything.value))
const review = computed(() => reviewLook(data.value, studio.look))
/** The most important first: there is only so much room next to the figure, and what does not fit is left out. */
const hints = computed(() => (worn.value.length ? [...review.value.problems, ...review.value.notes, ...review.value.missing] : ['点衣服穿上']))
const editing = computed(() => data.value.outfits.find((o) => o.id === studio.outfitId))
/** The saved outfit, while the stage shows it as it was saved. Once a piece is changed it is a new look that has no name until it is saved. */
const unchanged = computed(() => (editing.value && sameGarments(studio.look, editing.value.garmentIds) ? editing.value : undefined))
// Cut each garment out the first time it is put on the stage; until then the original photo is shown.
watch(worn, (ids) => { ids.forEach((id) => { void ensureCutout(id) }) }, { immediate: true })

/* ---- every change can be taken back, one after the other ---- */
type Step = Pick<typeof studio, 'look' | 'name' | 'occasion' | 'outfitId'>
const past = ref<Step[]>([])
function remember() { past.value = [...past.value.slice(-29), { look: studio.look, name: studio.name, occasion: studio.occasion, outfitId: studio.outfitId }] }
function change(next: Look) { if (lookIds(next).join() === lookIds(studio.look).join()) return; remember(); studio.look = next }
function stepBack() { const last = past.value.at(-1); if (last) { past.value = past.value.slice(0, -1); Object.assign(studio, last) } }

/* ---- the piece that is being changed ---- */
const kind = ref<Slot | 'all'>('all'), active = ref<Slot | ''>('')
const current = computed(() => active.value ? everything.value.find((g) => g.id === studio.look[active.value as Slot]) : undefined)
watch(current, (garment) => { if (!garment) active.value = '' })
const others = computed(() => active.value ? pool.value.filter((g) => slotOf(g) === active.value) : [])
function choose(slot: Slot | '') { active.value = slot; if (slot) kind.value = slot }
function pick(garment: Garment) { change(wear(studio.look, garment)); active.value = worn.value.includes(garment.id) ? slotOf(garment) : '' }
function swap(slot: Slot, step: number) { active.value = slot; change(cycle(data.value, studio.look, slot, step, studio.includeWishlist, catalogOnRail.value)); tick() }
function takeoff() { if (active.value) change(takeOff(studio.look, active.value)) }
let shuffle = 0
function random() { active.value = ''; change(randomLook(data.value, shuffle++, undefined, catalogOnRail.value)) }
function startOver() { remember(); active.value = ''; resetStudio() }

/* ---- which clothes are offered ---- */
const range = computed<MenuItem[]>(() => [{ id: 'wishlist', label: '显示想买的', checked: studio.includeWishlist }, { id: 'catalog', label: '显示内置款式', checked: catalogOnRail.value }])
const without = (gone: (id: string) => boolean) => change(Object.fromEntries(Object.entries(studio.look).filter(([, id]) => !gone(id as string))))
function setRange(id: string) {
  if (id === 'catalog') { studio.includeCatalog = !catalogOnRail.value; if (!studio.includeCatalog) without(isCatalogId) }
  if (id === 'wishlist') {
    studio.includeWishlist = !studio.includeWishlist
    if (!studio.includeWishlist) { const wished = new Set(data.value.garments.filter((g) => g.collection === 'wishlist').map((g) => g.id)); without((one) => wished.has(one)) }
  }
}

/* ---- saving ---- */
const saveOpen = ref(false), saving = ref(false), listOpen = ref(false), shareOpen = ref(false)
// Every saved look is a board of several photos: a long list is shown in parts.
const PART = 12, limit = ref(PART)
function askSave() { if (worn.value.length) saveOpen.value = true; else notify('先选几件衣服') }
async function save(name: string, occasion: Outfit['occasion'], next: 'stay' | 'plan' | 'copy') {
  if (saving.value) return
  saving.value = true
  try {
    // An outfit can only be made of garments that are in the wardrobe, so built-in pieces go on the wish list first.
    const kept = await keepPieces(worn.value)
    if (kept.size) { studio.includeWishlist = true; studio.look = Object.fromEntries(Object.entries(studio.look).map(([slot, id]) => [slot, kept.get(id as string) ?? id])) }
    const update = !!studio.outfitId && next !== 'copy'
    const outfit = update ? wardrobe.updateOutfit(studio.outfitId, { name, garmentIds: worn.value, occasion }) : wardrobe.createOutfit(worn.value, name, occasion)
    studio.outfitId = outfit.id; studio.name = outfit.name; studio.occasion = outfit.occasion; past.value = []
    saveOpen.value = false
    notify(`${update ? '已保存修改' : '搭配已保存'}${kept.size ? '，内置款式已加入想买' : ''}`)
    if (next === 'plan') emit('schedule', outfit.id)
  } catch (e) { notify(messageOf(e)) } finally { saving.value = false }
}
function openSaved(outfit: Outfit) { openInStudio(outfit.garmentIds, outfit); past.value = []; active.value = ''; listOpen.value = false }
</script>
<template>
  <PageBar title="试衣间" quiet>
    <FittingTabs mode="studio" @mode="emit('mode', $event)" />
    <template #actions><button class="text-button my-looks" @click="listOpen = true">我的搭配</button><button class="primary save-look reach" @click="askSave">保存</button></template>
  </PageBar>
  <view class="studio">
    <view class="stage-col">
      <MannequinStage class="studio-stage" :look="studio.look" :garments="everything" :active="active" @pick="choose" @swap="swap">
        <view class="stage-words"><text v-if="editing" class="stage-name">{{ editing.name }}</text><view class="stage-hints"><text v-for="hint in hints" :key="hint" class="stage-hint">{{ hint }}</text></view></view>
        <view class="stage-tools">
          <button class="stage-tool" :disabled="!past.length" @click="stepBack"><AppIcon name="undo" :size="22" :tone="past.length ? 'ink' : 'faint'" /><text>撤销</text></button>
          <button class="stage-tool" @click="random"><AppIcon name="refresh" :size="22" /><text>随机</text></button>
          <button class="stage-tool" :disabled="!items.length" @click="shareOpen = true"><AppIcon name="share" :size="22" :tone="items.length ? 'ink' : 'faint'" /><text>分享</text></button>
          <button class="stage-tool" :disabled="!items.length && !editing" @click="startOver"><AppIcon :name="editing ? 'plus' : 'delete'" :size="22" :tone="items.length || editing ? 'ink' : 'faint'" /><text>{{ editing ? '新建' : '清空' }}</text></button>
        </view>
        <view v-if="current && active" class="piece-bar" role="group" :aria-label="SLOT_LABELS[active]">
          <button class="piece-step" :aria-label="`上一件${SLOT_LABELS[active]}`" :disabled="others.length < 2" @click="swap(active, -1)"><AppIcon name="back" :size="20" :tone="others.length < 2 ? 'faint' : 'ink'" /></button>
          <button class="piece-name" @click="emit('open', current.id, others.map((g) => g.id))"><text>{{ current.name }}</text></button>
          <button class="piece-step" :aria-label="`下一件${SLOT_LABELS[active]}`" :disabled="others.length < 2" @click="swap(active, 1)"><AppIcon name="right" :size="20" :tone="others.length < 2 ? 'faint' : 'ink'" /></button>
          <button class="piece-step piece-off" :aria-label="`取下${current.name}`" @click="takeoff"><AppIcon name="close" :size="18" /></button>
        </view>
      </MannequinStage>
    </view>
    <view class="rack-col"><GarmentRack v-model:kind="kind" :garments="pool" :worn="worn" @pick="pick"><PopMenu label="显示哪些衣服" icon="filter" :items="range" @pick="setRange" /></GarmentRack></view>
  </view>

  <SaveLookSheet v-if="saveOpen" :garment-ids="worn" :name="studio.name" :occasion="studio.occasion" :editing="!!editing" :problems="review.saving" :busy="saving" @close="saveOpen = false" @save="save" />
  <ShareLookSheet v-if="shareOpen" :garment-ids="worn" :name="unchanged?.name" @close="shareOpen = false" />
  <ModalSheet v-if="listOpen" title="我的搭配" wide @close="listOpen = false">
    <view v-if="data.outfits.length" class="look-grid"><button v-for="o in data.outfits.slice(0, limit)" :key="o.id" class="look-card" :aria-label="`打开${o.name}`" @click="openSaved(o)"><OutfitBoard :garment-ids="o.garmentIds" compact /><text class="look-name">{{ o.name }}</text><text class="look-about">{{ o.occasion }}，{{ o.garmentIds.length }} 件</text></button></view>
    <ShowMore v-if="data.outfits.length > limit" :key="limit" :rest="data.outfits.length - limit" unit="套" @more="limit += PART" />
    <view v-else-if="!data.outfits.length" class="empty"><text class="empty-title">还没有保存的搭配</text><text class="empty-copy">搭好一套，点右上角的“保存”。</text></view>
  </ModalSheet>
</template>
<style scoped>
/* The page leaves 72px free at its end, the stage 32px under itself. With the difference left in, the top of the stage went under the bar of the page at the end of the list. */
.studio { display: grid; grid-template-columns: minmax(320px, 9fr) minmax(0, 13fr); gap: 32px; align-items: start; margin-bottom: -40px; }
.stage-col { position: sticky; top: calc(var(--bar) + var(--pinned)); }
.studio-stage { height: calc(100vh - var(--bar) - var(--banner) - 32px); min-height: 440px; max-height: 820px; padding: 24px 0 64px; border-radius: 12px; }
/* The words stand next to the head, where nothing is worn, and end where the shoulders begin: a narrow column of at most four lines, or a name and three. */
.stage-words { position: absolute; left: 14px; top: 12px; z-index: 2; max-width: 32%; pointer-events: none; }
.stage-name { display: block; height: 24px; line-height: 24px; font-weight: 600; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.stage-hints { max-height: 6em; overflow: hidden; font-size: 12px; line-height: 1.5; color: var(--muted); } .stage-name + .stage-hints { max-height: 4.5em; } .stage-hint { display: block; }
.stage-tools { position: absolute; right: 10px; top: 10px; z-index: 2; display: flex; flex-direction: column; gap: 4px; }
.stage-tool { display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 1px; width: 48px; height: 50px; border-radius: 8px; font-size: 11px; line-height: 1.3; }
.stage-tool:hover { background: var(--fill); } .stage-tool:active { opacity: .6; } button.stage-tool[disabled][disabled]:not([type]) { opacity: 1; color: var(--hint); }
.piece-bar { position: absolute; left: 0; right: 0; bottom: 14px; z-index: 12; display: flex; align-items: center; width: fit-content; max-width: calc(100% - 24px); margin: 0 auto; padding: 0 2px; background: var(--white); border-radius: 8px; box-shadow: 0 2px 12px #0000001f; animation: appear .15s; }
.piece-step { width: 40px; height: 42px; flex-shrink: 0; display: flex; align-items: center; justify-content: center; border-radius: 6px; } .piece-step:hover { background: var(--tile); } .piece-step:active { opacity: .5; }
.piece-name { min-width: 0; max-width: 168px; height: 42px; padding: 0 4px; font-size: 14px; line-height: 42px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.piece-off { position: relative; margin-left: 5px; } .piece-off::before { content: ''; position: absolute; left: -3px; top: 12px; bottom: 12px; width: 1px; background: var(--line); }
.look-grid { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 20px 16px; }
.look-card { display: block; width: 100%; text-align: left; } .look-name { display: block; margin-top: 8px; font-size: 14px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; } .look-about { display: block; font-size: 12px; color: var(--muted); }
.look-card:active { opacity: .6; }
@media (max-width: 1180px) { .stage-hints { font-size: 11px; } }
@media (max-width: 760px) {
  /* The clothes stay in reach under the form: the page itself does not scroll, only the clothes do. */
  .studio { display: flex; flex-direction: column; align-items: stretch; gap: 0; height: calc(100vh - var(--bar) - var(--banner) - 55px - env(safe-area-inset-top) - env(safe-area-inset-bottom)); min-height: 480px; margin: 0 calc(-1 * var(--edge)) -21px; }
  /*
   * Where the browser's own bar comes and goes: the height that is free right now. Not as a second `height` in the rule above. A value
   * with var() in it is only checked when it is used, and a browser that does not know the unit then sets no height at all instead of
   * going back to the first one: on a phone whose web view is from before Chrome 108 the stage was nothing, and the clothes filled the page.
   */
  @supports (height: 100dvh) { .studio { height: calc(100dvh - var(--bar) - var(--banner) - 55px - env(safe-area-inset-top) - env(safe-area-inset-bottom)); } }
  .stage-col { position: relative; top: 0; flex: 1; min-height: 0; }
  /* Under the figure there is room for the bar of the piece in hand: over the figure it would cover the shoes, the very piece it may be about. */
  .studio-stage { height: 100%; min-height: 0; max-height: none; padding: 10px 0 62px; border-radius: 0; }
  .rack-col { flex: 0 0 37%; min-height: 0; }
  .stage-words { left: 16px; top: 10px; max-width: 34%; }
  .stage-tools { right: 6px; top: 6px; } .stage-tool { height: 46px; }
  .piece-bar { bottom: 10px; } .piece-step { width: 44px; height: 44px; } .piece-name { height: 44px; line-height: 44px; }
  .my-looks { font-size: 14px; } .save-look { min-height: 32px; margin-right: 10px; padding: 0 14px; border-radius: 6px; font-size: 14px; }
  .look-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 16px 10px; }
}
</style>
