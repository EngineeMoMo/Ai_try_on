<script setup lang="ts">
import { computed } from 'vue'
import { isCatalogId } from '../domain/catalog'
import type { Garment } from '../domain/schema'
import { cutoutSupported } from '../platform/cutout'
import { messageOf, notify } from '../platform/utils'
import { cutoutState, tryOnPictureId } from '../stores/cutouts'
import { wardrobe } from '../stores/wardrobe'
import AssetImage from './AssetImage.vue'
import { findPicture } from './assetUrl'

/** One of the clothes that are about to be tried on: exactly the picture that will be sent, what it is, and a way to send the other one. */
const props = withDefaults(defineProps<{ garment: Garment, disabled?: boolean }>(), { disabled: false })
const emit = defineEmits<{ adjust: [] }>()
const builtIn = computed(() => isCatalogId(props.garment.id))
const pictureId = computed(() => tryOnPictureId(props.garment))
const clean = computed(() => pictureId.value !== props.garment.mediaId)
/** Pictures that come with the app are drawn without a background. */
const drawn = computed(() => findPicture(pictureId.value)?.storage === 'bundled')
const working = computed(() => !!cutoutState.working[props.garment.id])
const adjustable = computed(() => cutoutSupported() && !builtIn.value && !wardrobe.ui.demo && !!props.garment.mediaId && !working.value)
const note = computed(() => {
  const cutout = props.garment.cutout
  if (builtIn.value) return '内置款式'
  if (!props.garment.mediaId) return '还没有照片，先去衣橱补一张'
  if (working.value) return '正在去掉背景'
  if (drawn.value) return '只发送衣服，不带背景'
  if (clean.value) return cutout!.quality === 'good' || cutout!.checked ? '只发送衣服，不带背景' : '已去掉背景，边缘可能不准，先看一眼'
  if (cutout && !cutout.enabled && !cutout.checked) return '背景没有去干净，先发送原照片。点“调整抠图”处理一下'
  if (!cutoutSupported()) return 'App 里还不能抠图，发送原照片'
  return `${cutoutState.failed[props.garment.id] ? '这张照片没能抠图，' : ''}发送原照片，背景可能会画到身上`
})
function send(cut: boolean) { try { wardrobe.sendCutout(props.garment.id, cut) } catch (e) { notify(messageOf(e)) } }
</script>
<template>
  <view class="try-on-piece">
    <view class="sheet daylight" :class="{ laid: clean || drawn, working }"><AssetImage :media-id="pictureId" :label="`要发送的图片：${garment.name}`" /></view>
    <view class="words">
      <text class="picked-name">{{ garment.name }}</text>
      <text class="piece-note">{{ note }}</text>
      <view v-if="adjustable" class="choices">
        <button v-if="garment.cutout?.enabled" class="secondary small" :disabled="disabled" @click="send(!clean)">{{ clean ? '改用原照片' : '改用抠图' }}</button>
        <button class="secondary small" :disabled="disabled" @click="emit('adjust')">调整抠图</button>
      </view>
    </view>
  </view>
</template>
<style scoped>
.try-on-piece { display: flex; gap: 12px; align-items: center; min-width: 0; }
.sheet { width: 66px; height: 88px; flex-shrink: 0; background: var(--white); box-shadow: inset 0 0 0 1px var(--line); border-radius: 6px; overflow: hidden; }
.sheet.laid { padding: 5px; } .sheet.working { opacity: .5; }
.words { min-width: 0; } .picked-name { display: block; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.piece-note { display: block; font-size: 12px; line-height: 1.5; color: var(--muted); }
.choices { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 6px; } .choices .small { min-height: 28px; padding: 0 10px; font-size: 12px; }
</style>
