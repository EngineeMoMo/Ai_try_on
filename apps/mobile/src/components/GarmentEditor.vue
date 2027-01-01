<script setup lang="ts">
import { computed, onBeforeUnmount, ref } from 'vue'
import type { Garment } from '../domain/schema'
import { ACCESSORY_TYPES, CATEGORIES, COLORS, MAX_TAG_LENGTH, MAX_TAGS, OCCASIONS, SEASONS } from '../domain/schema'
import { linkInText, linkName } from '../domain/shops'
import { collectTags, parseTags, tagKey } from '../domain/tags'
import { cutoutSupported } from '../platform/cutout'
import { chooseImages, croppedCopy, removeMedia } from '../platform/media'
import { confirmAction, messageOf, notify } from '../platform/utils'
import { holdPictures } from '../stores/catalog'
import { cutoutState } from '../stores/cutouts'
import { wardrobe } from '../stores/wardrobe'
import AppIcon from './AppIcon.vue'
import CutoutSheet from './CutoutSheet.vue'
import GarmentImage from './GarmentImage.vue'
import ModalSheet from './ModalSheet.vue'

/** What is known about one garment, to be filled in. What can be done with it is in GarmentView. */
const props = defineProps<{ id: string }>()
const emit = defineEmits<{ close: [] }>()
const original = wardrobe.ui.data.garments.find((g) => g.id === props.id)!
const live = computed(() => wardrobe.ui.data.garments.find((g) => g.id === props.id))
const form = ref<Garment>(JSON.parse(JSON.stringify(original)))
const price = ref(original.price === null ? '' : String(original.price)), busy = ref(false)
const asset = computed(() => wardrobe.ui.data.media.find((m) => m.id === form.value.mediaId))
const AVAILABILITY = [{ id: 'ready', label: '可穿' }, { id: 'laundry', label: '洗护中' }, { id: 'stored', label: '已收起' }] as const
const SHOPPING = [{ id: 'considering', label: '考虑中' }, { id: 'purchased', label: '已买入' }, { id: 'passed', label: '暂时不买' }, { id: 'returned', label: '已退货' }] as const
/** Brand, size and so on stay folded until somebody wants them, or has filled in one of them. */
const more = ref(!!(original.brand || original.size || original.location || original.note || (original.collection === 'owned' && original.price !== null)))

const tagText = ref(original.tags.join(' '))
const tagSuggestions = computed(() => { const used = new Set(parseTags(tagText.value).tags.map(tagKey)); return collectTags(wardrobe.ui.data.garments).filter((t) => !used.has(tagKey(t.tag))).slice(0, 10) })
function addTag(tag: string) { tagText.value = (tagText.value.trim() + ' ' + tag).trim() }
function applyTags() {
  const parsed = parseTags(tagText.value)
  if (parsed.tooLong.length) throw new Error('标签「' + parsed.tooLong[0]!.slice(0, 12) + '…」太长，每个标签最多' + MAX_TAG_LENGTH + '个字。')
  if (parsed.overflow.length) throw new Error('一件衣服最多' + MAX_TAGS + '个标签，请去掉' + parsed.overflow.length + '个。')
  form.value.tags = parsed.tags
}
function toggle<T>(list: T[], value: T): T[] { return list.includes(value) ? list.filter((x) => x !== value) : [...list, value] }
/** The shops' apps copy a whole sentence with the address in it; only the address is kept. Other text stays as typed, so saving can say what is wrong. */
const linkText = ref(original.productUrl)
const link = computed(() => linkInText(linkText.value))

onBeforeUnmount(holdPictures(props.id))

/* ---- the photo is saved at once, the rest with the button ---- */
const cutoutOpen = ref(false)
const canCutout = computed(() => cutoutSupported() && !wardrobe.ui.demo && asset.value?.storage === 'indexeddb')
const cutoutText = computed(() => {
  const cutout = live.value?.cutout
  if (cutoutState.working[props.id]) return '正在抠图'
  if (!cutout) return '搭配或试穿时会自动抠图'
  if (!cutout.enabled) return cutout.checked ? '用原照片，没有抠图' : '背景没有去干净，暂时用原照片'
  return `${cutout.quality === 'good' || cutout.checked ? '已抠图' : '已抠图，边缘可能不准'}${cutout.tryOn ? '' : '，AI 试穿用原照片'}`
})
async function changePhoto() {
  if (busy.value) return
  try {
    wardrobe.assertReal(); busy.value = true
    const photo = (await chooseImages('garment', false, false))[0]
    if (!photo) return
    try { wardrobe.replaceGarmentMedia(props.id, photo) } catch (e) { await removeMedia(photo); throw e }
    form.value.mediaId = photo.id; notify('照片已更新')
  } catch (e) { notify(messageOf(e)) } finally { busy.value = false }
}
async function crop() {
  if (!asset.value || busy.value) return
  try {
    busy.value = true
    const result = await croppedCopy(asset.value)
    try { wardrobe.replaceGarmentMedia(props.id, result); form.value.mediaId = result.id; notify('已裁剪') } catch (e) { await removeMedia(result); throw e }
  } catch (e) { notify(messageOf(e)) } finally { busy.value = false }
}

const typed = () => JSON.stringify([{ ...form.value, mediaId: null, tags: [] }, price.value, tagText.value.trim(), linkText.value.trim()])
const before = typed()
let saved = false
/** Closing by accident, for example by pulling the sheet down, must not lose what was typed. */
const leave = async () => saved || typed() === before || confirmAction('放弃修改', '刚才改的内容会丢失。', '放弃')
const sheet = ref<{ close: () => void } | null>(null)
function save() {
  try {
    applyTags(); form.value.productUrl = link.value || linkText.value.trim()
    wardrobe.saveGarment({ ...form.value, cutout: live.value?.cutout ?? null, price: price.value.trim() === '' ? null : Number(price.value) })
    saved = true; notify('已保存'); sheet.value?.close()
  } catch (e) { notify(messageOf(e)) }
}
</script>
<template>
  <ModalSheet ref="sheet" title="编辑衣服" :ask="leave" @close="emit('close')">
    <view class="top">
      <button class="photo daylight" :aria-label="form.mediaId ? '换照片' : '添加照片'" :disabled="busy || wardrobe.ui.demo" @click="changePhoto"><GarmentImage v-if="form.mediaId && live" :garment="{ ...live, mediaId: form.mediaId }" /><view v-else class="photo-empty"><AppIcon name="camera" :size="28" tone="muted" /></view></button>
      <view class="top-words">
        <view class="field"><text class="field-label">名称</text><input v-model="form.name" class="field-input" maxlength="80" aria-label="名称" /></view>
        <view class="photo-actions"><button class="secondary small" :disabled="busy || wardrobe.ui.demo" @click="changePhoto">{{ form.mediaId ? '换照片' : '添加照片' }}</button><button v-if="form.mediaId" class="secondary small" :disabled="busy || wardrobe.ui.demo" @click="crop">居中裁剪</button><button v-if="canCutout" class="secondary small" @click="cutoutOpen = true">调整抠图</button></view>
        <text v-if="canCutout" class="cutout-note">{{ cutoutText }}</text>
      </view>
    </view>
    <template v-if="form.collection === 'wishlist'">
      <view class="field"><text class="field-label">商品链接</text><input v-model="linkText" class="field-input" maxlength="2048" placeholder="粘贴链接，或整段分享文字" aria-label="商品链接" /><text v-if="link" class="panel-note">{{ linkName(link) }}</text></view>
      <view class="field"><text class="field-label">标价（元）</text><input v-model="price" class="field-input" type="digit" placeholder="选填" aria-label="标价" /></view>
      <view class="field"><text class="field-label">进度</text><view class="chips"><button v-for="s in SHOPPING" :key="s.id" class="chip" :class="{ selected: form.shoppingStatus === s.id }" :aria-pressed="form.shoppingStatus === s.id" @click="form.shoppingStatus = s.id">{{ s.label }}</button></view></view>
    </template>
    <view class="field"><text class="field-label">类别</text><view class="chips"><button v-for="c in CATEGORIES" :key="c.id" class="chip" :class="{ selected: form.category === c.id }" :aria-pressed="form.category === c.id" @click="form.category = c.id">{{ c.label }}</button></view></view>
    <view v-if="form.category === 'accessories'" class="field"><text class="field-label">哪种配饰</text><view class="chips"><button v-for="t in ACCESSORY_TYPES" :key="t.id" class="chip" :class="{ selected: form.accessory === t.id }" :aria-pressed="form.accessory === t.id" @click="form.accessory = t.id">{{ t.label }}</button></view></view>
    <view class="field"><text class="field-label">颜色 {{ form.color }}</text><view class="colors"><button v-for="c in COLORS" :key="c.name" :aria-label="c.name" class="color-choice" :class="{ chosen: form.color === c.name }" :aria-pressed="form.color === c.name" :style="{ background: c.hex }" @click="form.color = c.name; form.colorHex = c.hex" /></view></view>
    <view class="field"><text class="field-label">季节</text><view class="chips"><button v-for="s in SEASONS" :key="s" class="chip" :class="{ selected: form.seasons.includes(s) }" :aria-pressed="form.seasons.includes(s)" @click="form.seasons = toggle(form.seasons, s)">{{ s }}</button></view></view>
    <view class="field"><text class="field-label">场合</text><view class="chips"><button v-for="s in OCCASIONS" :key="s" class="chip" :class="{ selected: form.occasions.includes(s) }" :aria-pressed="form.occasions.includes(s)" @click="form.occasions = toggle(form.occasions, s)">{{ s }}</button></view></view>
    <view class="field"><text class="field-label">状态</text><view class="chips"><button v-for="a in AVAILABILITY" :key="a.id" class="chip" :class="{ selected: form.availability === a.id }" :aria-pressed="form.availability === a.id" @click="form.availability = a.id">{{ a.label }}</button></view></view>
    <view class="field"><text class="field-label">标签</text><input v-model="tagText" class="field-input" maxlength="240" placeholder="用空格隔开，例如 面试 出差" aria-label="标签" /><view v-if="tagSuggestions.length" class="chips tag-suggest" role="group" aria-label="常用标签"><button v-for="t in tagSuggestions" :key="t.tag" class="chip" @click="addTag(t.tag)"><AppIcon name="plus" :size="14" />{{ t.tag }}</button></view></view>
    <button v-if="!more" class="more" @click="more = true"><text>品牌、尺码、价格、备注</text><AppIcon name="down" :size="18" tone="muted" /></button>
    <template v-else>
      <view class="field-grid"><view class="field"><text class="field-label">品牌</text><input v-model="form.brand" class="field-input" maxlength="120" placeholder="选填" aria-label="品牌" /></view><view class="field"><text class="field-label">尺码</text><input v-model="form.size" class="field-input" maxlength="120" placeholder="例如 M" aria-label="尺码" /></view><view v-if="form.collection === 'owned'" class="field"><text class="field-label">买入价（元）</text><input v-model="price" class="field-input" type="digit" placeholder="选填" aria-label="买入价" /></view><view class="field"><text class="field-label">放在</text><input v-model="form.location" class="field-input" maxlength="120" placeholder="例如 衣柜左侧" aria-label="放在" /></view></view>
      <view class="field"><text class="field-label">备注</text><textarea v-model="form.note" class="field-textarea" maxlength="2000" placeholder="选填" aria-label="备注" /></view>
    </template>
    <CutoutSheet v-if="cutoutOpen" :garment-id="props.id" @close="cutoutOpen = false" />
    <template #footer><button class="primary save" @click="save">保存</button></template>
  </ModalSheet>
</template>
<style scoped>
.top { display: flex; gap: 16px; margin-bottom: 18px; }
.photo { position: relative; width: 120px; height: 160px; flex-shrink: 0; background: var(--tile); border-radius: 8px; overflow: hidden; } button.photo[disabled][disabled]:not([type]) { opacity: 1; background: var(--tile); }
.photo-empty { height: 100%; display: flex; align-items: center; justify-content: center; }
.top-words { flex: 1; min-width: 0; } .top-words .field { margin-bottom: 10px; }
.photo-actions { display: flex; flex-wrap: wrap; gap: 6px; } .photo-actions .small { min-height: 32px; padding: 0 12px; }
.cutout-note { display: block; margin-top: 6px; font-size: 12px; color: var(--muted); }
.colors { display: flex; gap: 10px; flex-wrap: wrap; }
.color-choice { width: 32px; height: 32px; border-radius: 50%; box-shadow: inset 0 0 0 1px var(--swatch-edge); } .color-choice.chosen { box-shadow: inset 0 0 0 1px var(--swatch-edge), 0 0 0 2px var(--white), 0 0 0 4px var(--ink); }
.tag-suggest { margin-top: 8px; } .tag-suggest .chip { min-height: 32px; padding: 0 12px 0 8px; font-size: 13px; }
.more { display: flex; align-items: center; justify-content: space-between; width: 100%; min-height: 48px; border-top: 1px solid var(--line); text-align: left; color: var(--muted); }
.save { min-width: 120px; }
</style>
