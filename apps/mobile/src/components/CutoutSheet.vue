<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { cutout, type CutoutResult, type Rgb, type RgbaImage } from '../domain/cutout'
import { wardrobe } from '../stores/wardrobe'
import { forgetCutoutAttempt } from '../stores/cutouts'
import { loadPixels, makeCutout, previewUrl } from '../platform/cutout'
import { mediaUrl } from '../platform/media'
import { messageOf, notify } from '../platform/utils'
import ModalSheet from './ModalSheet.vue'

const props = defineProps<{ garmentId: string }>()
const emit = defineEmits<{ close: [] }>()
const garment = computed(() => wardrobe.ui.data.garments.find((g) => g.id === props.garmentId))
const asset = computed(() => wardrobe.ui.data.media.find((m) => m.id === garment.value?.mediaId))
const pixels = ref<RgbaImage | null>(null)
const original = ref(''), preview = ref('')
const tolerance = ref(garment.value?.cutout?.tolerance ?? 50)
const background = ref<Rgb | null>(garment.value?.cutout?.background ?? null)
const result = ref<CutoutResult | null>(null)
const busy = ref(true), saving = ref(false), error = ref('')
let timer: ReturnType<typeof setTimeout> | undefined
let version = 0

const QUALITY = { good: '效果良好', fair: '效果一般', poor: '效果不理想' } as const

async function recompute() {
  if (!pixels.value) return
  const current = ++version
  busy.value = true
  await new Promise((resolve) => setTimeout(resolve, 0)) // Let the slider repaint before the (short) heavy work.
  try {
    const next = cutout(pixels.value, { tolerance: tolerance.value, background: background.value })
    const url = await previewUrl(next)
    if (current !== version) { URL.revokeObjectURL(url); return }
    if (preview.value) URL.revokeObjectURL(preview.value)
    result.value = next; preview.value = url
  } catch (e) { error.value = messageOf(e) } finally { if (current === version) busy.value = false }
}
const later = () => { clearTimeout(timer); timer = setTimeout(() => void recompute(), 180) }

onMounted(async () => {
  try {
    if (!asset.value) throw new Error('找不到这件衣物的照片。')
    original.value = await mediaUrl(asset.value)
    pixels.value = await loadPixels(asset.value)
    await recompute()
  } catch (e) { error.value = messageOf(e); busy.value = false }
})
onBeforeUnmount(() => { clearTimeout(timer); if (preview.value) URL.revokeObjectURL(preview.value) })

function onSlide(event: { detail: { value: number } }) { tolerance.value = event.detail.value; later() }
/** Tap the photo to say "this colour is the background". Maps the tap onto the fitted photo, then reads the pixels around it. */
function pickBackground(event: Event) {
  const frame = (event.currentTarget as HTMLElement | null)?.getBoundingClientRect?.()
  const image = pixels.value
  const point = (event as unknown as { detail?: { x: number, y: number } }).detail
  if (!frame || !image || !point) return
  const scale = Math.min(frame.width / image.width, frame.height / image.height)
  const shownW = image.width * scale, shownH = image.height * scale
  const x = Math.floor(((point.x - frame.left - (frame.width - shownW) / 2) / shownW) * image.width)
  const y = Math.floor(((point.y - frame.top - (frame.height - shownH) / 2) / shownH) * image.height)
  if (x < 0 || y < 0 || x >= image.width || y >= image.height) return
  let r = 0, g = 0, b = 0, n = 0
  for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
    const xx = x + dx, yy = y + dy
    if (xx < 0 || yy < 0 || xx >= image.width || yy >= image.height) continue
    const i = (yy * image.width + xx) * 4
    r += image.data[i]!; g += image.data[i + 1]!; b += image.data[i + 2]!; n++
  }
  background.value = [Math.round(r / n), Math.round(g / n), Math.round(b / n)]
  void recompute()
}
function reset() { tolerance.value = 50; background.value = null; void recompute() }

async function apply() {
  if (!asset.value || !pixels.value || !result.value) return
  saving.value = true
  try {
    const options = { tolerance: tolerance.value, background: background.value }
    const { asset: saved, result: final } = await makeCutout(asset.value, options, pixels.value)
    await wardrobe.setCutout(props.garmentId, saved, { quality: final.quality, tolerance: tolerance.value, background: background.value, enabled: true })
    forgetCutoutAttempt(props.garmentId)
    notify('抠图已保存，搭配台会使用它')
    emit('close')
  } catch (e) { notify(messageOf(e)) } finally { saving.value = false }
}
async function remove() {
  try { await wardrobe.setCutout(props.garmentId, null); notify('已不使用抠图，搭配台里显示原照片'); emit('close') } catch (e) { notify(messageOf(e)) }
}
const swatch = computed(() => result.value ? `rgb(${result.value.background.join(',')})` : '#ffffff')
</script>
<template>
  <ModalSheet title="调整抠图" wide @close="emit('close')">
    <view class="notice">抠图是自动识别背景再去掉，对白墙、床单、桌面这类干净的背景最好。原照片不会被修改。</view>
    <view v-if="error" class="notice error">{{ error }}</view>
    <view v-else class="cutout-layout">
      <view>
        <text class="field-label">原照片 · 点一下背景，指定要去掉的颜色</text>
        <view class="photo-frame original" role="button" aria-label="点击照片中的背景来指定要去掉的颜色" @click="pickBackground"><view class="photo-fill" :style="{ backgroundImage: original ? `url(${original})` : 'none' }" /></view>
      </view>
      <view>
        <text class="field-label">抠图效果</text>
        <view class="photo-frame checker"><view class="photo-fill" :style="{ backgroundImage: preview ? `url(${preview})` : 'none', opacity: busy ? .55 : 1 }" /><text v-if="busy" class="working">处理中…</text></view>
      </view>
    </view>
    <view v-if="result" class="result-line"><view class="swatch" :style="{ background: swatch }" /><text class="small">去掉的背景色{{ background ? '（你指定的）' : '（自动识别）' }} · {{ QUALITY[result.quality] }}</text></view>
    <view v-if="result && result.quality !== 'good'" class="notice warning">{{ result.reason }}{{ result.quality === 'poor' ? ' 建议在更干净的背景上重拍，或点一下照片里的背景再试。' : ' 可以点一下照片里的背景，或调整下面的力度。' }}</view>
    <view class="field"><text class="field-label">去背景的力度：{{ tolerance }}（柔和的阴影去不掉就调大；衣服边缘被吃掉就调小）</text><slider :value="tolerance" :min="0" :max="100" :step="5" active-color="#344B9B" aria-label="去背景的力度" @change="onSlide" /></view>
    <template #footer><button class="text-button" :disabled="saving" @click="remove">不使用抠图</button><button class="secondary" :disabled="saving || busy" @click="reset">恢复自动</button><button class="primary" :disabled="saving || busy || !result" @click="apply">{{ saving ? '保存中…' : '保存并使用' }}</button></template>
  </ModalSheet>
</template>
<style scoped>
.cutout-layout { display: grid; grid-template-columns: 1fr 1fr; gap: 16px; margin-bottom: 12px; }
.photo-frame { position: relative; height: 320px; border-radius: 12px; overflow: hidden; border: 1px solid var(--line); margin-top: 6px; }
.photo-frame.original { cursor: crosshair; background: #f1f4f8; }
.photo-frame.checker { background: conic-gradient(#e9edf3 25%, #fff 0 50%, #e9edf3 0 75%, #fff 0) 0 0 / 18px 18px; }
.photo-fill { position: absolute; inset: 0; background-repeat: no-repeat; background-size: contain; background-position: center; transition: opacity .15s; pointer-events: none; }
.working { position: absolute; left: 0; right: 0; bottom: 10px; text-align: center; font-size: 12px; color: var(--muted); }
.result-line { display: flex; align-items: center; gap: 8px; margin: 4px 0 10px; }
.swatch { width: 16px; height: 16px; border-radius: 50%; border: 1px solid #00000022; }
@media (max-width: 760px) { .cutout-layout { grid-template-columns: 1fr; } .photo-frame { height: 240px; } }
</style>
