<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { OCCASIONS, type Outfit } from '../../domain/schema'
import { SLOTS, SLOT_LABELS, cycle, lookGarments, lookIds, pickable, randomLook, reviewLook, takeOff, wear, type Slot } from '../../domain/studio'
import { wardrobe } from '../../stores/wardrobe'
import { catalogOnRail, studio, resetStudio, openInStudio } from '../../stores/studio'
import { ensureCutout } from '../../stores/cutouts'
import { keepPieces } from '../../stores/catalog'
import { isCatalogId, withCatalog } from '../../domain/catalog'
import { confirmAction, messageOf, notify } from '../../platform/utils'
import MannequinStage from '../../components/MannequinStage.vue'
import GarmentRack from '../../components/GarmentRack.vue'
import OutfitBoard from '../../components/OutfitBoard.vue'
import ModalSheet from '../../components/ModalSheet.vue'
import AppIcon from '../../components/AppIcon.vue'

const emit = defineEmits<{ schedule: [outfitId: string], navigate: [tab: string], ai: [] }>()
const data = computed(() => wardrobe.ui.data)
/** The wardrobe and the built-in pieces together: whatever is on the stage is found here. */
const everything = computed(() => withCatalog(data.value).garments)
const pool = computed(() => pickable(data.value, studio.includeWishlist, catalogOnRail.value))
const worn = computed(() => lookIds(studio.look))
const items = computed(() => lookGarments(studio.look, everything.value))
const rows = computed(() => SLOTS.map((slot) => ({ slot, garment: everything.value.find((g) => g.id === studio.look[slot]) })).filter((row): row is { slot: Slot, garment: NonNullable<typeof row.garment> } => !!row.garment))
const review = computed(() => reviewLook(data.value, studio.look))
const editing = computed(() => data.value.outfits.find((o) => o.id === studio.outfitId))
const occasion = computed(() => studio.occasion || data.value.settings.occasion)
const listOpen = ref(false)
// Cut each garment out the first time it is put on the stage; until then the original photo is shown.
watch(worn, (ids) => { ids.forEach((id) => { void ensureCutout(id) }) }, { immediate: true })
let shuffle = 0

function pick(garment: Parameters<typeof wear>[1]) { studio.look = wear(studio.look, garment) }
function takeoff(slot: Slot) { studio.look = takeOff(studio.look, slot) }
function swap(slot: Slot, step: number) { studio.look = cycle(data.value, studio.look, slot, step, studio.includeWishlist, catalogOnRail.value) }
function random() { studio.look = randomLook(data.value, shuffle++, undefined, catalogOnRail.value) }
function toggleCatalog() {
  studio.includeCatalog = !catalogOnRail.value
  if (!studio.includeCatalog) studio.look = Object.fromEntries(Object.entries(studio.look).filter(([, id]) => !isCatalogId(id as string)))
}
function toggleWishlist() {
  studio.includeWishlist = !studio.includeWishlist
  if (!studio.includeWishlist) {
    const wished = new Set(data.value.garments.filter((g) => g.collection === 'wishlist').map((g) => g.id))
    studio.look = Object.fromEntries(Object.entries(studio.look).filter(([, id]) => !wished.has(id as string)))
  }
}
async function startOver() {
  if (items.value.length && !editing.value && !(await confirmAction('清空这套搭配', '还没保存的搭配会丢掉。', '清空'))) return
  const keep = studio.includeWishlist
  resetStudio(); studio.includeWishlist = keep
}
const saving = ref(false)
async function save(asNew = false): Promise<Outfit | null> {
  if (!worn.value.length) { notify('先从衣帽架挑几件衣服'); return null }
  if (saving.value) return null
  saving.value = true
  try {
    // An outfit can only be made of garments that are in the wardrobe, so built-in pieces go on the wish list first.
    const kept = await keepPieces(worn.value)
    if (kept.size) { studio.includeWishlist = true; studio.look = Object.fromEntries(Object.entries(studio.look).map(([slot, id]) => [slot, kept.get(id as string) ?? id])) }
    const name = studio.name.trim() || `${occasion.value}的搭配`
    const isNew = asNew || !studio.outfitId
    const outfit = studio.outfitId && !asNew
      ? wardrobe.updateOutfit(studio.outfitId, { name, garmentIds: worn.value, occasion: occasion.value })
      : wardrobe.createOutfit(worn.value, name, occasion.value)
    studio.outfitId = outfit.id; studio.name = outfit.name; studio.occasion = outfit.occasion
    notify(kept.size ? `${isNew ? '搭配已保存' : '搭配已更新'}，内置款式已放进想买清单` : isNew ? '搭配已保存' : '搭配已更新')
    return outfit
  } catch (e) { notify(messageOf(e)); return null } finally { saving.value = false }
}
async function saveAndSchedule() { const outfit = await save(false); if (outfit) emit('schedule', outfit.id) }
function openSaved(outfit: Outfit) { openInStudio(outfit.garmentIds, outfit); listOpen.value = false }
</script>
<template>
  <view class="page-heading"><view><text class="title">搭配台</text><text class="subtitle">点一下穿上，再点一下取下。</text></view><button class="secondary" @click="listOpen = true">我的搭配 {{ data.outfits.length }}</button></view>

  <view class="studio-grid">
    <view class="stage-col">
      <MannequinStage :look="studio.look" :garments="everything" @takeoff="takeoff" />
      <text class="stage-note">搭配预览：把衣服摆在人台上看整体，不是 AI 试穿，也不反映真实上身效果。</text>
      <button class="text-button small to-ai" @click="emit('ai')">想看真人上身？去 AI 试穿</button>
    </view>

    <view class="rack-col">
      <view class="rack-head"><text class="section-title">衣帽架</text><view class="chips"><button class="chip" :class="{ selected: studio.includeWishlist }" :aria-pressed="studio.includeWishlist" @click="toggleWishlist">想买的</button><button class="chip" :class="{ selected: catalogOnRail }" :aria-pressed="catalogOnRail" @click="toggleCatalog">内置款式</button></view></view>
      <GarmentRack :garments="pool" :worn="worn" @pick="pick" />
    </view>

    <view class="look-list">
      <view class="between row look-head"><text class="section-title">{{ editing ? `正在编辑：${editing.name}` : '这一套' }}</text><text class="small muted">{{ items.length }} 件</text></view>
      <view v-for="row in rows" :key="row.slot" class="slot-row">
        <view class="slot-color" :style="{ background: row.garment.colorHex }" />
        <view class="slot-text"><text class="slot-label">{{ SLOT_LABELS[row.slot] }}</text><text class="slot-name">{{ row.garment.name }}</text></view>
        <view class="slot-actions"><button class="icon-button step" :aria-label="`${SLOT_LABELS[row.slot]}换上一件`" @click="swap(row.slot, -1)"><AppIcon name="back" :size="17" /></button><button class="icon-button step" :aria-label="`${SLOT_LABELS[row.slot]}换下一件`" @click="swap(row.slot, 1)"><AppIcon name="arrow" :size="17" /></button><button class="icon-button step" :aria-label="`取下${row.garment.name}`" @click="takeoff(row.slot)"><AppIcon name="close" :size="16" tone="muted" /></button></view>
      </view>
      <text v-if="!rows.length" class="small muted empty-hint">还没有挑衣服。从衣帽架点选，或者先随机来一套。</text>
      <view class="studio-actions"><button class="secondary" @click="random"><AppIcon name="shuffle" :size="17" />随机一套</button><button class="text-button" :disabled="!items.length && !studio.outfitId" @click="startOver">{{ editing ? '新建一套' : '清空' }}</button></view>
    </view>

    <view class="look-save">
      <view v-if="review.problems.length" class="notice warning review"><text v-for="p in review.problems" :key="p" class="review-line">{{ p }}</text></view>
      <view v-if="review.notes.length || review.missing.length" class="review"><text v-for="n in [...review.notes, ...review.missing]" :key="n" class="review-line muted">{{ n }}</text></view>
      <view class="field"><text class="field-label">搭配名称</text><input v-model="studio.name" class="field-input" maxlength="80" :placeholder="`${occasion}的搭配`" aria-label="搭配名称" /></view>
      <view class="field"><text class="field-label">适合的场景</text><view class="chips"><button v-for="o in OCCASIONS" :key="o" class="chip" :class="{ selected: occasion === o }" :aria-pressed="occasion === o" @click="studio.occasion = o">{{ o }}</button></view></view>
      <view class="save-actions">
        <button class="primary" :disabled="!items.length || saving" @click="save(false)">{{ saving ? '保存中…' : editing ? '保存修改' : '保存搭配' }}</button>
        <button v-if="editing" class="secondary" :disabled="!items.length || saving" @click="save(true)">另存为新搭配</button>
        <button class="secondary" :disabled="!items.length || saving" @click="saveAndSchedule">保存并排进日历</button>
      </view>
      <text class="small muted save-note">一个部位只穿一件，连衣裙会换掉上装和下装。想买的衣服可以试搭，但不能安排穿着。</text>
    </view>
  </view>

  <ModalSheet v-if="listOpen" title="我的搭配" wide @close="listOpen = false">
    <view v-if="data.outfits.length" class="saved-looks"><view v-for="o in data.outfits" :key="o.id" class="saved-look"><OutfitBoard :garment-ids="o.garmentIds" compact /><view class="saved-caption"><view><text class="saved-name">{{ o.name }}</text><text class="small muted">{{ o.occasion }}，{{ o.garmentIds.length }} 件</text></view><button class="secondary" @click="openSaved(o)">在搭配台打开</button></view></view></view>
    <text v-else class="muted">还没有保存的搭配。在搭配台挑好衣服，点“保存搭配”就会出现在这里。</text>
  </ModalSheet>
</template>
<style scoped>
.studio-grid { display: grid; grid-template: "stage rack list" auto "stage rack save" 1fr / 276px minmax(0, 1fr) 292px; gap: 0 40px; align-items: start; }
.stage-col { grid-area: stage; position: sticky; top: 96px; }
.rack-col { grid-area: rack; min-width: 0; }
.look-list { grid-area: list; }
.look-save { grid-area: save; }
.stage-note { display: block; font-size: 13px; line-height: 1.7; color: var(--muted); margin: 12px 0 2px; }
.to-ai { margin-left: -10px; }
.rack-head, .look-head { display: flex; align-items: center; justify-content: space-between; gap: 12px; min-height: 40px; margin-bottom: 14px; }
.slot-row { display: flex; align-items: center; gap: 12px; padding: 8px 0; border-top: 1px solid var(--line); }
.slot-color { width: 8px; align-self: stretch; border-radius: 0 0 3px 3px; margin-top: -8px; box-shadow: inset 0 0 0 1px #16243a24; flex-shrink: 0; }
.slot-text { min-width: 0; flex: 1; }
.slot-label { display: block; font-size: 13px; line-height: 1.5; color: var(--muted); }
.slot-name { display: block; font-weight: 600; line-height: 1.45; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.slot-actions { display: flex; flex-shrink: 0; }
.step { width: 32px; height: 36px; }
.empty-hint { display: block; padding: 14px 0 4px; border-top: 1px solid var(--line); }
.studio-actions { display: flex; align-items: center; gap: 8px; padding: 16px 0 22px; border-top: 1px solid var(--line); }
.review { margin: 0 0 16px; }
.review-line { display: block; font-size: 14px; line-height: 1.75; }
.save-actions { display: flex; flex-wrap: wrap; gap: 10px; }
.save-note { display: block; margin-top: 16px; }
.saved-looks { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 24px 20px; }
.saved-caption { display: flex; justify-content: space-between; align-items: center; gap: 8px; margin-top: 10px; }
.saved-name { display: block; font-weight: 600; }
@media (max-width: 1150px) { .studio-grid { grid-template: "stage rack" auto "stage list" auto "stage save" 1fr / 250px minmax(0, 1fr); gap: 0 32px; } .look-list { margin-top: 32px; } }
@media (max-width: 760px) {
  .studio-grid { grid-template: "stage list" auto "rack rack" auto "save save" auto / minmax(0, 46fr) minmax(0, 54fr); gap: 0 16px; }
  .stage-col { position: static; }
  .stage-note, .to-ai { display: none; }
  .look-list { margin-top: 0; align-self: stretch; display: flex; flex-direction: column; }
  .look-head { min-height: 0; margin-bottom: 8px; }
  .slot-row { gap: 8px; padding: 5px 0; } .slot-color { margin-top: -5px; width: 6px; }
  .slot-label { display: none; } .slot-name { font-size: 13px; white-space: normal; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; }
  .step { width: 28px; height: 36px; } .slot-actions .step:first-child { display: none; }
  .studio-actions { margin-top: auto; flex-wrap: wrap; gap: 4px; padding: 10px 0 0; }
  .rack-col { margin-top: 18px; } .rack-head { margin-bottom: 8px; }
  .look-save { margin-top: 26px; }
  .saved-looks { grid-template-columns: 1fr; }
}
</style>
