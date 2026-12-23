<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { OCCASIONS, type Outfit } from '../../domain/schema'
import { SLOTS, SLOT_LABELS, cycle, lookGarments, lookIds, pickable, randomLook, reviewLook, takeOff, wear, type Slot } from '../../domain/studio'
import { wardrobe } from '../../stores/wardrobe'
import { studio, resetStudio, openInStudio } from '../../stores/studio'
import { ensureCutout } from '../../stores/cutouts'
import { confirmAction, messageOf, notify } from '../../platform/utils'
import MannequinStage from '../../components/MannequinStage.vue'
import GarmentRack from '../../components/GarmentRack.vue'
import OutfitBoard from '../../components/OutfitBoard.vue'
import ModalSheet from '../../components/ModalSheet.vue'
import AppIcon from '../../components/AppIcon.vue'

const emit = defineEmits<{ schedule: [outfitId: string], navigate: [tab: string], ai: [] }>()
const data = computed(() => wardrobe.ui.data)
const pool = computed(() => pickable(data.value, studio.includeWishlist))
const worn = computed(() => lookIds(studio.look))
const items = computed(() => lookGarments(studio.look, data.value.garments))
const rows = computed(() => SLOTS.map((slot) => ({ slot, garment: data.value.garments.find((g) => g.id === studio.look[slot]) })).filter((row): row is { slot: Slot, garment: NonNullable<typeof row.garment> } => !!row.garment))
const review = computed(() => reviewLook(data.value, studio.look))
const editing = computed(() => data.value.outfits.find((o) => o.id === studio.outfitId))
const occasion = computed(() => studio.occasion || data.value.settings.occasion)
const listOpen = ref(false)
// Cut each garment out the first time it is put on the stage; until then the original photo is shown.
watch(worn, (ids) => { ids.forEach((id) => { void ensureCutout(id) }) }, { immediate: true })
let shuffle = 0

function pick(garment: Parameters<typeof wear>[1]) { studio.look = wear(studio.look, garment) }
function takeoff(slot: Slot) { studio.look = takeOff(studio.look, slot) }
function swap(slot: Slot, step: number) { studio.look = cycle(data.value, studio.look, slot, step, studio.includeWishlist) }
function random() { studio.look = randomLook(data.value, shuffle++) }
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
function save(asNew = false): Outfit | null {
  if (!worn.value.length) { notify('先从衣帽架挑几件衣服'); return null }
  try {
    const name = studio.name.trim() || `${occasion.value}的搭配`
    const isNew = asNew || !studio.outfitId
    const outfit = studio.outfitId && !asNew
      ? wardrobe.updateOutfit(studio.outfitId, { name, garmentIds: worn.value, occasion: occasion.value })
      : wardrobe.createOutfit(worn.value, name, occasion.value)
    studio.outfitId = outfit.id; studio.name = outfit.name; studio.occasion = outfit.occasion
    notify(isNew ? '搭配已保存' : '搭配已更新')
    return outfit
  } catch (e) { notify(messageOf(e)); return null }
}
function saveAndSchedule() { const outfit = save(false); if (outfit) emit('schedule', outfit.id) }
function openSaved(outfit: Outfit) { openInStudio(outfit.garmentIds, outfit); listOpen.value = false }
</script>
<template>
  <view class="page-heading"><view><text class="title">搭配台</text><text class="subtitle">像在衣帽架上挑衣服：点一下穿上，再点一下取下，随意搭配。</text></view><view class="actions"><button class="secondary" @click="listOpen = true"><AppIcon name="hanger" :size="17" />我的搭配 {{ data.outfits.length }}</button></view></view>

  <view class="studio-grid">
    <view class="stage-col">
      <MannequinStage :look="studio.look" :garments="data.garments" @takeoff="takeoff" />
      <text class="stage-note">搭配预览：把衣服摆在人台上看整体，不是 AI 试穿，也不反映真实上身效果。</text>
      <button class="text-button small" @click="emit('ai')">想看真人上身？去 AI 试穿</button>
    </view>

    <view class="side-col">
      <view class="panel">
        <view class="between row"><text class="section-title">{{ editing ? `正在编辑：${editing.name}` : '这一套' }}</text><text class="small muted">{{ items.length }} 件</text></view>
        <view v-if="rows.length" class="slot-list">
          <view v-for="row in rows" :key="row.slot" class="slot-row">
            <view class="slot-text"><text class="slot-label">{{ SLOT_LABELS[row.slot] }}</text><text class="slot-name">{{ row.garment.name }}</text></view>
            <view class="slot-actions"><button class="text-button small" :aria-label="`${SLOT_LABELS[row.slot]}换上一件`" @click="swap(row.slot, -1)">上一件</button><button class="text-button small" :aria-label="`${SLOT_LABELS[row.slot]}换下一件`" @click="swap(row.slot, 1)">下一件</button><button class="text-button small" :aria-label="`取下${row.garment.name}`" @click="takeoff(row.slot)">取下</button></view>
          </view>
        </view>
        <text v-else class="small muted empty-hint">还没有挑衣服。从下面的衣帽架点选，或者点“随机一套”从今天的推荐开始。</text>

        <view v-if="review.problems.length" class="notice warning review"><text v-for="p in review.problems" :key="p" class="review-line">{{ p }}</text></view>
        <view v-if="review.notes.length || review.missing.length" class="review-notes"><text v-for="n in review.notes" :key="n" class="review-line">· {{ n }}</text><text v-for="m in review.missing" :key="m" class="review-line muted">· {{ m }}</text></view>

        <view class="studio-actions"><button class="secondary" @click="random"><AppIcon name="shuffle" :size="17" />随机一套</button><button class="text-button" :disabled="!items.length && !studio.outfitId" @click="startOver">{{ editing ? '新建一套' : '清空' }}</button></view>

        <view class="field save-field"><text class="field-label">搭配名称</text><input v-model="studio.name" class="field-input" maxlength="80" :placeholder="`${occasion}的搭配`" aria-label="搭配名称" /></view>
        <view class="field"><text class="field-label">适合的场景</text><view class="chips"><button v-for="o in OCCASIONS" :key="o" class="chip" :class="{ selected: occasion === o }" @click="studio.occasion = o">{{ o }}</button></view></view>
        <view class="save-actions">
          <button class="primary" :disabled="!items.length" @click="save(false)">{{ editing ? '保存修改' : '保存搭配' }}</button>
          <button v-if="editing" class="secondary" :disabled="!items.length" @click="save(true)">另存为新搭配</button>
          <button class="secondary" :disabled="!items.length" @click="saveAndSchedule"><AppIcon name="calendar" :size="17" />保存并排进日历</button>
        </view>
      </view>
    </view>
  </view>

  <view class="panel rack-panel">
    <view class="between row"><text class="section-title">衣帽架</text><button class="chip" :class="{ selected: studio.includeWishlist }" :aria-pressed="studio.includeWishlist" @click="toggleWishlist">{{ studio.includeWishlist ? '已包含想买的' : '包含想买的' }}</button></view>
    <text class="small muted rack-hint">一个部位只穿一件；连衣裙会换掉上装和下装。想买的衣服可以试搭，但不能安排穿着。</text>
    <GarmentRack :garments="pool" :worn="worn" @pick="pick" />
  </view>

  <ModalSheet v-if="listOpen" title="我的搭配" wide @close="listOpen = false">
    <view v-if="data.outfits.length" class="saved-looks"><view v-for="o in data.outfits" :key="o.id" class="saved-look"><OutfitBoard :garment-ids="o.garmentIds" compact /><view class="saved-caption"><view><text class="saved-name">{{ o.name }}</text><text class="small muted">{{ o.occasion }} · {{ o.garmentIds.length }} 件</text></view><button class="secondary small" @click="openSaved(o)">在搭配台打开</button></view></view></view>
    <text v-else class="small muted">还没有保存的搭配。在搭配台挑好衣服，点“保存搭配”就会出现在这里。</text>
  </ModalSheet>
</template>
<style scoped>
.studio-grid { display: grid; grid-template-columns: minmax(240px, 300px) minmax(0, 1fr); gap: 28px; align-items: start; margin-bottom: 26px; }
.stage-col { position: sticky; top: 76px; }
.stage-note { display: block; font-size: 11px; line-height: 1.8; color: var(--muted); margin: 12px 4px 2px; }
.slot-list { margin-top: 12px; }
.slot-row { display: flex; align-items: center; justify-content: space-between; gap: 10px; padding: 9px 0; border-top: 1px solid var(--line); }
.slot-text { min-width: 0; }
.slot-label { display: block; font-size: 11px; color: var(--muted); }
.slot-name { display: block; font-size: 14px; font-weight: 550; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.slot-actions { display: flex; flex-shrink: 0; }
.empty-hint { display: block; margin: 14px 0; line-height: 1.8; }
.review { margin: 14px 0 0; }
.review-notes { margin: 12px 0 0; }
.review-line { display: block; font-size: 12px; line-height: 1.8; }
.studio-actions { display: flex; align-items: center; gap: 8px; margin: 16px 0 6px; }
.save-field { margin-top: 12px; }
.save-actions { display: flex; flex-wrap: wrap; gap: 10px; margin-top: 8px; }
.rack-panel { margin-bottom: 20px; }
.rack-hint { display: block; margin: 6px 0 14px; line-height: 1.8; }
.saved-looks { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 16px; }
.saved-caption { display: flex; justify-content: space-between; align-items: center; gap: 8px; margin-top: 8px; }
.saved-name { display: block; font-size: 14px; font-weight: 550; }
@media (max-width: 760px) {
  .studio-grid { grid-template-columns: 1fr; gap: 18px; }
  .stage-col { position: static; width: min(64vw, 260px); margin: 0 auto; }
  .stage-col .text-button { margin-left: -8px; }
  .saved-looks { grid-template-columns: 1fr; }
}
</style>
