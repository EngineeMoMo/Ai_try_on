<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { catalogGarment, catalogItem, keptPiece } from '../domain/catalog'
import { CATEGORIES, SEASONS, TRY_ON_CATEGORIES, type Garment } from '../domain/schema'
import { daysBetween, formatMoney } from '../domain/stats'
import { garmentWords, linkName, shopLinks } from '../domain/shops'
import { openConfirmation } from '../platform/a11y'
import { openLink } from '../platform/openLink'
import { today } from '../platform/today'
import { tick, useSwipe, useZoom, type TouchLike } from '../platform/touch'
import { offerUndo } from '../platform/undo'
import { messageOf, notify } from '../platform/utils'
import { keeping, keepPieces } from '../stores/catalog'
import { wardrobe } from '../stores/wardrobe'
import AppIcon from './AppIcon.vue'
import GarmentImage from './GarmentImage.vue'
import ModalSheet from './ModalSheet.vue'
import OutfitBoard from './OutfitBoard.vue'
import PopMenu, { type MenuItem } from './PopMenu.vue'
import ShopLinks from './ShopLinks.vue'

/** One piece to look at: a garment of the wardrobe or the wish list, or a built-in piece. `list` are its neighbours on the page behind. */
const props = withDefaults(defineProps<{ id: string, list?: string[] }>(), { list: () => [] })
const emit = defineEmits<{ close: [], edit: [id: string], studio: [id: string], fitting: [id: string], outfit: [id: string] }>()
const shown = ref(props.id)
const data = computed(() => wardrobe.ui.data)
const piece = computed(() => catalogItem(shown.value))
const garment = computed<Garment | undefined>(() => data.value.garments.find((g) => g.id === shown.value) ?? (piece.value && catalogGarment(piece.value)))
const kept = computed(() => piece.value ? keptPiece(data.value.garments, piece.value.id) : undefined)
const owned = computed(() => !piece.value && garment.value?.collection === 'owned')
const category = computed(() => CATEGORIES.find((c) => c.id === garment.value?.category)?.label ?? '')
const canTryOn = computed(() => !!garment.value && TRY_ON_CATEGORIES.includes(garment.value.category))
const outfits = computed(() => data.value.outfits.filter((o) => o.garmentIds.includes(shown.value)))
/** A piece with a cut-out has two pictures: the cut-out is what is used everywhere, the photo it was made from is kept and can be looked at. */
const original = ref(false)
const twoPictures = computed(() => !!garment.value?.cutout?.enabled && !!garment.value.mediaId)
const similar = computed(() => piece.value ? shopLinks(piece.value.search, piece.value.offers) : garment.value ? shopLinks(catalogItem(garment.value.catalogId)?.search ?? garmentWords(garment.value)) : [])

const numbers = computed(() => {
  const g = garment.value
  if (!g || !owned.value) return []
  const days = data.value.wearLogs.filter((w) => w.garmentIds.includes(g.id)).map((w) => w.date).sort(), last = days.at(-1), ago = last ? Math.max(0, daysBetween(last, today.value)) : 0
  return [{ value: `${days.length} 次`, label: '穿过' }, ...(last ? [{ value: ago ? `${ago} 天前` : '今天', label: '上次穿' }] : []),
    ...(g.price === null ? [] : [{ value: formatMoney(g.price), label: '买入价' }, ...(days.length > 1 ? [{ value: formatMoney(g.price / days.length), label: '平均每次' }] : [])])]
})
const facts = computed(() => {
  const g = garment.value
  if (!g) return []
  return [['季节', g.seasons.length === SEASONS.length ? '四季' : g.seasons.join('、')], ['场合', g.occasions.join('、')], ['标价', !owned.value && g.price !== null ? formatMoney(g.price) : ''], ['品牌', g.brand], ['尺码', g.size], ['放在', g.location], ['标签', g.tags.join('、')], ['备注', g.note]]
    .filter(([, value]) => value) as Array<[string, string]>
})

/* ---- its neighbours: swipe the photo, or use the arrows ---- */
const place = computed(() => props.list.indexOf(shown.value))
const can = (step: number) => place.value >= 0 && !!props.list[place.value + step]
function go(step: number) { if (can(step)) shown.value = props.list[place.value + step]! }
const { pull, pulling, on } = useSwipe(go, { can })

/* ---- up close: two fingers pull the photo larger, one moves it about; the magnifying glass does the same for a mouse ---- */
const photo = ref<{ $el: HTMLElement } | null>(null)
const zoom = useZoom(() => photo.value?.$el.getBoundingClientRect()), { scale, x, y, moving, zoomed } = zoom
watch(shown, () => zoom.reset())
let touched = 0
/** A touch is either for looking closer or for going to the next piece, never both. */
const touch = {
  touchstart(event: TouchLike) { touched = Date.now(); if (zoom.on.touchstart(event)) on.touchcancel(); else on.touchstart(event) },
  touchmove(event: TouchLike) { if (!zoom.on.touchmove(event)) on.touchmove(event) },
  touchend(event: TouchLike) { touched = Date.now(); if (!zoom.on.touchend(event)) on.touchend() },
  touchcancel() { zoom.on.touchcancel(); on.touchcancel() },
}
/** Only a real mouse: a phone also reports a mouse where a finger has just tapped. */
function point(event: MouseEvent) { const box = photo.value?.$el.getBoundingClientRect(); if (box && zoomed.value && Date.now() - touched > 800) zoom.look((event.clientX - box.left) / box.width, (event.clientY - box.top) / box.height) }
const placed = computed(() => zoomed.value ? { transform: `translate(${x.value}px, ${y.value}px) scale(${scale.value})`, transition: moving.value ? 'none' : undefined } : pull.value ? { transform: `translateX(${pull.value}px)`, transition: pulling.value ? 'none' : undefined } : undefined)
function onKey(event: KeyboardEvent) { if ((event.key === 'ArrowLeft' || event.key === 'ArrowRight') && !openConfirmation() && !(event.target instanceof Element && event.target.closest('.pop'))) go(event.key === 'ArrowLeft' ? -1 : 1) }
onMounted(() => { if (typeof document !== 'undefined') document.addEventListener('keydown', onKey) })
onBeforeUnmount(() => { if (typeof document !== 'undefined') document.removeEventListener('keydown', onKey) })

/* ---- what can be done with it ---- */
const run = (task: () => void) => { try { task() } catch (e) { notify(messageOf(e)) } }
const like = () => run(() => { wardrobe.favorite(shown.value) })
let tapped = 0
const burst = ref(0)
/** Two quick taps on the photo like it. */
function tapPhoto() { const now = Date.now(); if (now - tapped < 320 && !piece.value) { burst.value = now; tick(); if (!garment.value?.favorite) like(); tapped = 0 } else tapped = now }
const setAvailability = (availability: Garment['availability'], done: string) => run(() => { wardrobe.saveGarment({ ...garment.value!, availability }); notify(done) })
const state = computed(() => ({ ready: { label: '送洗', icon: 'wash' as const, go: () => setAvailability('laundry', '已标为洗护中') }, laundry: { label: '洗好了', icon: 'check' as const, go: () => setAvailability('ready', '可以穿了') }, stored: { label: '拿出来', icon: 'box' as const, go: () => setAvailability('ready', '可以穿了') } }[garment.value?.availability ?? 'ready']))
/** Wanting a built-in piece puts it on the wish list, pressing again takes it off. */
async function want() {
  const own = kept.value
  if (own) { run(() => offerUndo('已从想买移除', wardrobe.undoable(() => wardrobe.deleteGarment(own.id)))); return }
  try { await keepPieces([shown.value]); notify('已加入想买') } catch (e) { notify(messageOf(e)) }
}
const bought = () => run(() => { const before = garment.value!; wardrobe.saveGarment({ ...before, collection: 'owned', shoppingStatus: 'purchased' }); offerUndo('已放进衣橱', () => wardrobe.saveGarment({ ...wardrobe.ui.data.garments.find((g) => g.id === before.id)!, collection: before.collection, shoppingStatus: before.shoppingStatus })) })
const more = computed<MenuItem[]>(() => [...(owned.value && garment.value?.availability !== 'stored' ? [{ id: 'store', label: '收起来', icon: 'box' as const }] : []), { id: 'delete', label: '删除', icon: 'delete', danger: true }])
function pickMore(id: string) {
  if (id === 'store') { setAvailability('stored', '已收起'); return }
  run(() => { const g = garment.value!; const restore = wardrobe.undoable(() => wardrobe.deleteGarment(g.id)); offerUndo(`已删除「${g.name}」`, restore); emit('close') })
}
const visit = () => run(() => openLink(garment.value!.productUrl))
</script>
<template>
  <ModalSheet v-if="garment" :title="garment.name" wide bare full @close="emit('close')">
    <view class="view">
      <view ref="photo" class="photo daylight" :class="{ zoomed }" v-on="touch" @click="tapPhoto" @mousemove="point">
        <view :key="shown" class="photo-piece" :class="{ above: twoPictures }" :style="placed"><GarmentImage :garment="garment" :original="original && twoPictures" /></view>
        <text v-if="garment.availability !== 'ready' && !piece" class="photo-tag">{{ garment.availability === 'laundry' ? '洗护中' : '已收起' }}</text>
        <text v-if="place >= 0 && list.length > 1" class="photo-count">{{ place + 1 }}/{{ list.length }}</text>
        <view v-if="twoPictures" class="two-pictures" role="group" aria-label="看哪一张" @click.stop><button class="picture-choice reach" :class="{ on: !original }" :aria-pressed="!original" @click="original = false">抠图</button><button class="picture-choice reach" :class="{ on: original }" :aria-pressed="original" @click="original = true">原图</button></view>
        <button v-if="garment.mediaId" class="zoom" :aria-label="zoomed ? '缩小' : '放大'" @click.stop="zoom.toggle()"><AppIcon :name="zoomed ? 'zoomOut' : 'zoomIn'" /></button>
        <view v-if="burst" :key="burst" class="burst"><AppIcon name="heartFull" :size="88" tone="brand" /></view>
        <template v-if="list.length > 1"><button class="step before" aria-label="上一件" :disabled="!can(-1)" @click.stop="go(-1)"><AppIcon name="back" :tone="can(-1) ? 'ink' : 'faint'" /></button><button class="step after" aria-label="下一件" :disabled="!can(1)" @click.stop="go(1)"><AppIcon name="right" :tone="can(1) ? 'ink' : 'faint'" /></button></template>
      </view>
      <view class="words">
        <view class="name-row"><text class="title view-name">{{ garment.name }}</text><button v-if="!piece" class="icon-button like" :aria-label="garment.favorite ? '取消喜欢' : '喜欢'" :aria-pressed="garment.favorite" @click="like"><AppIcon :name="garment.favorite ? 'heartFull' : 'heart'" :tone="garment.favorite ? 'brand' : 'ink'" /></button></view>
        <text class="muted">{{ garment.color }}{{ category }}{{ piece ? '，内置款式' : owned ? '' : '，想买' }}</text>
        <view v-if="numbers.length" class="numbers"><view v-for="n in numbers" :key="n.label"><text class="number">{{ n.value }}</text><text class="number-label">{{ n.label }}</text></view></view>
        <view v-if="facts.length" class="facts"><view v-for="[label, value] in facts" :key="label" class="fact"><text class="fact-label">{{ label }}</text><text class="fact-value">{{ value }}</text></view></view>
        <template v-if="!owned">
          <button v-if="!piece && garment.productUrl" class="secondary visit" @click="visit">去{{ linkName(garment.productUrl) }}看看<AppIcon name="outside" :size="16" /></button>
          <text class="section-title block">找同款</text><ShopLinks :links="similar" />
        </template>
        <template v-if="outfits.length"><text class="section-title block">搭过 {{ outfits.length }} 套</text><view class="worn-with"><button v-for="o in outfits.slice(0, 8)" :key="o.id" class="worn-look" @click="emit('outfit', o.id)"><OutfitBoard :garment-ids="o.garmentIds" compact /><text class="worn-name">{{ o.name }}</text></button></view></template>
      </view>
    </view>
    <template #footer>
      <view class="tools">
        <template v-if="piece"><button class="tool" :disabled="keeping[piece.id] || kept?.collection === 'owned'" :aria-pressed="!!kept" @click="want"><AppIcon :name="kept ? 'heartFull' : 'heart'" :size="22" :tone="kept ? 'brand' : 'ink'" /><text>{{ kept ? (kept.collection === 'owned' ? '已在衣橱' : '已想买') : '想买' }}</text></button></template>
        <template v-else>
          <button class="tool" @click="emit('edit', garment.id)"><AppIcon name="edit" :size="22" /><text>编辑</text></button>
          <button v-if="owned" class="tool" @click="state.go"><AppIcon :name="state.icon" :size="22" /><text>{{ state.label }}</text></button>
          <button v-else class="tool" @click="bought"><AppIcon name="hanger" :size="22" /><text>买下了</text></button>
          <PopMenu label="更多" :items="more" up start @pick="pickMore"><template #default="{ open }"><button class="tool" aria-label="更多" aria-haspopup="menu" :aria-expanded="open"><AppIcon name="more" :size="22" /><text>更多</text></button></template></PopMenu>
        </template>
      </view>
      <view class="ways">
        <button :class="canTryOn ? 'secondary' : 'primary'" @click="emit('studio', garment.id)">去搭配</button>
        <button v-if="canTryOn" class="primary" @click="emit('fitting', garment.id)">AI 试穿</button>
      </view>
    </template>
  </ModalSheet>
</template>
<style scoped>
.view { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); gap: 32px; padding: 14px 0 4px; }
.photo { position: relative; height: 480px; background: var(--tile); border-radius: 8px; overflow: hidden; touch-action: pan-y; }
.photo-piece { width: 100%; height: 100%; padding: 20px; transition: transform .2s cubic-bezier(.2, 0, 0, 1); animation: appear .2s; }
.photo-tag { position: absolute; left: 0; bottom: 0; padding: 2px 12px; background: #000000a6; color: #fff; font-size: 13px; border-radius: 0 8px 0 0; }
.two-pictures { position: absolute; left: 50%; bottom: 10px; transform: translateX(-50%); display: flex; padding: 2px; background: #ffffffe6; border-radius: 8px; }
/* The picture ends above the two buttons, so that they do not lie on a hem or on shoes. */
.photo-piece.above { padding-bottom: 56px; }
.picture-choice { display: flex; align-items: center; justify-content: center; min-width: 56px; height: 32px; padding: 0 10px; border-radius: 6px; font-size: 13px; line-height: 1; color: var(--muted); } .picture-choice.on { background: var(--ink); color: var(--white); } .picture-choice:active { opacity: .6; }
.photo-count { position: absolute; right: 12px; bottom: 12px; padding: 0 8px; background: #000000a6; color: #fff; font-size: 12px; line-height: 20px; border-radius: 10px; }
.step { position: absolute; top: 50%; width: 40px; height: 40px; margin-top: -20px; display: flex; align-items: center; justify-content: center; border-radius: 50%; background: #ffffffe6; }
.before { left: 10px; } .after { right: 10px; }
.photo.zoomed { touch-action: none; }
.zoom { position: absolute; right: 10px; top: 10px; width: 40px; height: 40px; display: flex; align-items: center; justify-content: center; border-radius: 50%; background: #ffffffe6; } .zoom:active { opacity: .6; }
.burst { position: absolute; left: 50%; top: 50%; margin: -44px; pointer-events: none; animation: burst .7s forwards; }
@keyframes burst { 0% { transform: scale(.3); opacity: 0; } 25% { transform: scale(1.1); opacity: 1; } 60% { transform: scale(1); opacity: 1; } 100% { transform: scale(1.2); opacity: 0; } }
.words { min-width: 0; padding-right: 20px; }
.name-row { display: flex; align-items: center; gap: 8px; padding-right: 24px; } .view-name { flex: 1; min-width: 0; font-size: 22px; white-space: normal; } .like:active { transform: scale(.85); }
.numbers { display: flex; flex-wrap: wrap; gap: 10px 32px; margin-top: 18px; }
.number { display: block; font-size: 20px; font-weight: 600; line-height: 1.3; } .number-label { display: block; font-size: 12px; color: var(--muted); }
.facts { margin-top: 18px; border-top: 1px solid var(--line); }
.fact { display: flex; gap: 20px; padding: 10px 0; border-bottom: 1px solid var(--line); } .fact-label { flex-shrink: 0; white-space: nowrap; color: var(--muted); } .fact-value { min-width: 0; overflow-wrap: anywhere; }
.block { display: block; margin: 24px 0 10px; } .visit { width: 100%; margin-top: 18px; }
.worn-with { display: flex; gap: 8px; overflow-x: auto; scrollbar-width: none; } .worn-with::-webkit-scrollbar { display: none; }
.worn-look { width: 148px; flex-shrink: 0; text-align: left; } .worn-name { display: block; margin-top: 4px; font-size: 13px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.tools { display: flex; gap: 4px; margin-right: auto; }
/* The two ways on stay together: where there is no room for them next to the tools they get a row of their own. */
.ways { display: flex; gap: 8px; }
.tool { display: flex; flex-direction: column; align-items: center; justify-content: center; min-width: 48px; height: 44px; padding: 0 4px; border-radius: 6px; font-size: calc(11px * var(--bar-text)); line-height: 1.3; gap: 1px; } .tool text { white-space: nowrap; }
.tool:hover { background: var(--tile); } .tool:active { opacity: .6; }
@media (max-width: 760px) {
  .view { display: block; margin: -8px -16px 0; padding: 0; }
  .photo { height: min(116vw, 58vh); border-radius: 0; } .photo-piece { padding: calc(44px + env(safe-area-inset-top)) 28px 22px; }
  .step { display: none; }
  .two-pictures { bottom: 8px; } .picture-choice { height: 40px; } .photo-piece.above { padding-bottom: 60px; }
  .zoom { right: 4px; top: calc(4px + env(safe-area-inset-top)); width: 44px; height: 44px; background: none; }
  .words { padding: 14px 16px 8px; } .name-row { padding-right: 0; } .view-name { font-size: 20px; } .like { margin-right: -10px; }
  .numbers { margin-top: 12px; } .facts { margin-top: 14px; }
  .tools { gap: 0; padding-right: 4px; } .tool { min-width: 44px; }
  .ways { flex: 1 1 auto; } .ways > uni-button { flex: 1; min-width: min-content; padding: 0 10px; }
}
</style>
