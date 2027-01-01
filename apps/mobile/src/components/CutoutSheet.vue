<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, shallowRef } from 'vue'
import { CUTOUT_METHOD, type CutoutMark, type CutoutResult, type RgbaImage } from '../domain/cutout'
import { MAX_MARKS } from '../domain/schema'
import { wardrobe } from '../stores/wardrobe'
import { holdPictures } from '../stores/catalog'
import { forgetCutoutAttempt } from '../stores/cutouts'
import { findGarment, loadPixels, makeCutout, previewUrl } from '../platform/cutout'
import { mediaUrl } from '../platform/media'
import { messageOf, notify } from '../platform/utils'
import { PALETTE } from '../styles/palette'
import AppIcon from './AppIcon.vue'
import ModalSheet from './ModalSheet.vue'

const props = defineProps<{ garmentId: string }>()
const emit = defineEmits<{ close: [] }>()
const garment = computed(() => wardrobe.ui.data.garments.find((g) => g.id === props.garmentId))
const asset = computed(() => wardrobe.ui.data.media.find((m) => m.id === garment.value?.mediaId))
const pixels = shallowRef<RgbaImage | null>(null)
const original = ref(''), preview = ref('')
const tolerance = ref(garment.value?.cutout?.tolerance ?? 50)
const marks = ref<CutoutMark[]>([...(garment.value?.cutout?.marks ?? [])])
/** What the next tap says about the place: part of the garment, or backdrop. */
const keep = ref(false)
const result = shallowRef<CutoutResult | null>(null)
const busy = ref(true), saving = ref(false), error = ref('')
let timer: ReturnType<typeof setTimeout> | undefined
let version = 0

async function recompute() {
  if (!pixels.value) return
  const current = ++version
  busy.value = true
  try {
    const next = await findGarment(pixels.value, { tolerance: tolerance.value, marks: marks.value })
    if (current !== version) return
    const url = await previewUrl(next)
    if (current !== version) { URL.revokeObjectURL(url); return }
    if (preview.value) URL.revokeObjectURL(preview.value)
    result.value = next; preview.value = url
  } catch (e) { error.value = messageOf(e) } finally { if (current === version) busy.value = false }
}
const later = () => { clearTimeout(timer); timer = setTimeout(() => void recompute(), 180) }

onMounted(async () => {
  try {
    if (!asset.value) throw new Error('找不到这件衣服的照片。')
    original.value = await mediaUrl(asset.value)
    pixels.value = await loadPixels(asset.value)
    await recompute()
  } catch (e) { error.value = messageOf(e); busy.value = false }
})
onBeforeUnmount(() => { clearTimeout(timer); version++; if (preview.value) URL.revokeObjectURL(preview.value) })
onBeforeUnmount(holdPictures(props.garmentId))

function onSlide(event: { detail: { value: number } }) { tolerance.value = event.detail.value; later() }
type Frame = { $el: HTMLElement } | null
const photoFrame = ref<Frame>(null), cutFrame = ref<Frame>(null)
/**
 * A tap on either picture says what is there. `area` is the part of the photo that the tapped picture shows, fitted into its frame. The frame
 * is passed along because uni-app's click event only has a description of the element, but gives the place in the window.
 */
function tap(event: Event, view: Frame, area: { x: number, y: number, width: number, height: number } | null) {
  const frame = view?.$el.getBoundingClientRect(), point = (event as unknown as { detail?: { x: number, y: number } }).detail, image = pixels.value
  if (!frame || !point || !image || !area || saving.value) return
  const scale = Math.min(frame.width / area.width, frame.height / area.height)
  const x = (point.x - frame.left - (frame.width - area.width * scale) / 2) / scale, y = (point.y - frame.top - (frame.height - area.height * scale) / 2) / scale
  if (x < 0 || y < 0 || x >= area.width || y >= area.height) return
  if (marks.value.length >= MAX_MARKS) { notify(`最多点 ${MAX_MARKS} 处，可以先撤销几处。`); return }
  marks.value = [...marks.value, { x: (area.x + x) / image.width, y: (area.y + y) / image.height, keep: keep.value }]
  void recompute()
}
const wholePhoto = computed(() => pixels.value && { x: 0, y: 0, width: pixels.value.width, height: pixels.value.height })
/** The tapped places, drawn over the photo: a plus for the garment, a minus for the backdrop. */
const overlay = computed(() => {
  const image = pixels.value
  if (!image || !marks.value.length) return 'none'
  const r = Math.max(image.width, image.height) * 0.03
  const signs = marks.value.map((m) => {
    const x = (m.x * image.width).toFixed(1), y = (m.y * image.height).toFixed(1), arm = r * 0.5
    return `<g transform="translate(${x} ${y})"><circle r="${r}" fill="${m.keep ? PALETTE.ink : PALETTE.white}" stroke="${m.keep ? PALETTE.white : PALETTE.brand}" stroke-width="${r * 0.22}"/><path d="M${-arm} 0H${arm}${m.keep ? `M0 ${-arm}V${arm}` : ''}" stroke="${m.keep ? PALETTE.white : PALETTE.brand}" stroke-width="${r * 0.26}" stroke-linecap="round"/></g>`
  })
  return `url("data:image/svg+xml;charset=utf-8,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${image.width} ${image.height}">${signs.join('')}</svg>`)}")`
})
function undo() { marks.value = marks.value.slice(0, -1); void recompute() }
function reset() { tolerance.value = 50; marks.value = []; void recompute() }

async function store(enabled: boolean) {
  const options = { tolerance: tolerance.value, marks: marks.value.map((m) => ({ ...m })) }
  const { asset: saved, result: final } = await makeCutout(asset.value!, options)
  await wardrobe.setCutout(props.garmentId, saved, { quality: final.quality, ...options, background: null, enabled, tryOn: true, checked: true, method: CUTOUT_METHOD })
  forgetCutoutAttempt(props.garmentId)
}
async function finish(work: () => Promise<void> | void, done: string) {
  if (!asset.value || saving.value) return
  saving.value = true
  try { await work(); notify(done); emit('close') } catch (e) { notify(messageOf(e)) } finally { saving.value = false }
}
const apply = () => finish(() => store(true), '抠图已保存')
const refuse = () => finish(() => garment.value?.cutout ? wardrobe.useCutout(props.garmentId, false) : store(false), '已改用原照片')
</script>
<template>
  <ModalSheet title="调整抠图" wide @close="emit('close')">
    <view v-if="error" class="notice error">{{ error }}</view>
    <template v-else>
      <text class="panel-copy">选好是背景还是衣服，再点图上不对的地方。没去干净就再点一下。</text>
      <view class="chips tools" role="group" aria-label="点到的地方是什么">
        <button class="chip" :class="{ selected: !keep }" :aria-pressed="!keep" @click="keep = false">点到的是背景</button>
        <button class="chip" :class="{ selected: keep }" :aria-pressed="keep" @click="keep = true">点到的是衣服</button>
        <button class="icon-button" :class="{ unused: !marks.length }" aria-label="撤销" :disabled="saving || !marks.length" @click="undo"><AppIcon name="undo" :size="22" /></button>
      </view>
      <view class="cutout-layout">
        <view>
          <text class="field-label">原照片</text>
          <view ref="photoFrame" class="photo-frame original daylight" role="button" aria-label="原照片，点一下指出背景或衣服" @click="tap($event, photoFrame, wholePhoto)"><view class="photo-fill" :style="{ backgroundImage: original ? `url(${original})` : 'none' }" /><view class="photo-fill marks" :style="{ backgroundImage: overlay }" /></view>
        </view>
        <view>
          <text class="field-label">抠好的</text>
          <view ref="cutFrame" class="photo-frame checker daylight" role="button" aria-label="抠好的样子，点一下指出背景或衣服" @click="tap($event, cutFrame, result)"><view class="photo-fill" :style="{ backgroundImage: preview ? `url(${preview})` : 'none', opacity: busy ? .55 : 1 }" /><text v-if="busy" class="working">处理中</text></view>
        </view>
      </view>
      <view v-if="result && result.quality !== 'good'" class="notice warning">{{ result.reason }}{{ result.quality === 'poor' ? '没问题就直接保存；不对就在照片上点一点，或者换个颜色不同的背景重拍。' : '对照原照片看一眼。' }}</view>
      <view class="field"><text class="field-label">去背景的力度 {{ tolerance }}</text><slider :value="tolerance" :min="0" :max="100" :step="5" active-color="var(--ink)" background-color="var(--track)" :block-size="22" aria-label="去背景的力度" @change="onSlide" /><text class="panel-note">有阴影就调大，衣服边缘缺了就调小</text></view>
    </template>
    <template #footer><button class="text-button" :disabled="saving || !asset" @click="refuse">用原照片</button><button class="secondary" :disabled="saving || busy" @click="reset">重新来</button><button class="primary" :disabled="saving || busy || !result" @click="apply">{{ saving ? '保存中' : '保存' }}</button></template>
  </ModalSheet>
</template>
<style scoped>
.tools { align-items: center; margin-bottom: 16px; }
/* Nothing to take back yet: its place is kept, so that the photos do not move away under the finger after the first tap. */
.unused { visibility: hidden; }
.cutout-layout { display: grid; grid-template-columns: 1fr 1fr; gap: 20px; margin-bottom: 14px; }
.photo-frame { position: relative; height: 380px; border-radius: 8px; overflow: hidden; cursor: crosshair; touch-action: manipulation; }
.photo-frame.original { background: var(--tile); }
.photo-frame.checker { background: conic-gradient(#e4e4e4 25%, #fff 0 50%, #e4e4e4 0 75%, #fff 0) 0 0 / 16px 16px; }
.photo-fill { position: absolute; inset: 0; background-repeat: no-repeat; background-size: contain; background-position: center; transition: opacity .15s; pointer-events: none; }
.photo-fill.marks { transition: none; }
.working { position: absolute; left: 10px; bottom: 10px; padding: 2px 10px; border-radius: 4px; background: var(--white); font-size: 13px; pointer-events: none; }
@media (max-width: 760px) { .cutout-layout { gap: 10px; } .photo-frame { height: 56vw; } }
</style>
