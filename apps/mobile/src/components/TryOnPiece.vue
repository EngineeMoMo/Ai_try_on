<script setup lang="ts">
import { computed } from 'vue'
import { isCatalogId } from '../domain/catalog'
import type { Garment } from '../domain/schema'
import { cutoutSupported } from '../platform/cutout'
import { messageOf, notify } from '../platform/utils'
import { cutoutState, tryOnPictureId } from '../stores/cutouts'
import { wardrobe } from '../stores/wardrobe'
import AssetImage from './AssetImage.vue'

/** One of the clothes that are about to be tried on: exactly the picture that will be sent, what it is, and a way to send the other one. */
const props = withDefaults(defineProps<{ garment: Garment, disabled?: boolean }>(), { disabled: false })
const emit = defineEmits<{ adjust: [] }>()
const builtIn = computed(() => isCatalogId(props.garment.id))
const pictureId = computed(() => tryOnPictureId(props.garment))
const clean = computed(() => pictureId.value !== props.garment.mediaId)
const working = computed(() => !!cutoutState.working[props.garment.id])
const adjustable = computed(() => cutoutSupported() && !builtIn.value && !wardrobe.ui.demo && !!props.garment.mediaId && !working.value)
const note = computed(() => {
  const cutout = props.garment.cutout
  if (builtIn.value) return '内置款式，图里只有衣服。'
  if (!props.garment.mediaId) return '还没有照片，先在衣橱里补一张。'
  if (working.value) return '正在去掉照片里的背景…'
  if (clean.value) return cutout!.quality === 'good' || cutout!.checked ? '只发送衣服，不带背景。' : '只发送衣服，不带背景。边缘可能不准，看一眼再生成。'
  if (cutout && !cutout.enabled && !cutout.checked) return '自动抠图没有把握，先发送原照片，背景可能会画到身上。点“调整抠图”看一眼，没问题就保存。'
  const why = !cutoutSupported() ? 'App 里还不能抠图，' : cutoutState.failed[props.garment.id] ? '这张照片没能抠图，' : ''
  return `${why}发送原照片。照片里的背景可能会画到身上。`
})
function send(cut: boolean) { try { wardrobe.sendCutout(props.garment.id, cut) } catch (e) { notify(messageOf(e)) } }
</script>
<template>
  <view class="try-on-piece">
    <view class="sheet" :class="{ laid: clean || builtIn, working }"><AssetImage :media-id="pictureId" :label="`要发送的图片：${garment.name}`" /></view>
    <view class="words">
      <text class="picked-name">{{ garment.name }}</text>
      <text class="small muted piece-note">{{ note }}</text>
      <view v-if="adjustable" class="choices">
        <button v-if="garment.cutout?.enabled" class="text-button" :disabled="disabled" @click="send(!clean)">{{ clean ? '改用原照片' : '改用抠图' }}</button>
        <button class="text-button" :disabled="disabled" @click="emit('adjust')">调整抠图</button>
      </view>
    </view>
  </view>
</template>
<style scoped>
.try-on-piece { display: grid; grid-template-columns: 96px minmax(0, 1fr); gap: 16px; align-items: start; }
.sheet { aspect-ratio: 3 / 4; background: var(--white); box-shadow: inset 0 0 0 1px var(--line); border-radius: 4px; overflow: hidden; }
.sheet.laid { padding: 6px; }
.sheet.working { opacity: .55; }
.words { min-width: 0; }
.picked-name { display: block; font-weight: 600; }
.piece-note { display: block; margin-top: 2px; line-height: 1.6; }
.choices { display: flex; flex-wrap: wrap; gap: 0 6px; margin: 2px 0 0 -10px; }
</style>
