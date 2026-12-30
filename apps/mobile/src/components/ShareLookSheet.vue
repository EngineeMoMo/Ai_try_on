<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { CATALOG_GARMENTS } from '../domain/catalog'
import { pictureFileName } from '../domain/lookPicture'
import { canSharePicture, drawLook, savePicture, sharePicture, type LookPiece } from '../platform/lookPicture'
import { pwa } from '../platform/pwa'
import { today } from '../platform/today'
import { messageOf, notify } from '../platform/utils'
import { wardrobe } from '../stores/wardrobe'
import { findPicture } from './assetUrl'
import ModalSheet from './ModalSheet.vue'

/**
 * An outfit as one picture, to keep or to send to someone: the board as the app shows it everywhere. The picture is made when the sheet
 * opens, so that the tap on 分享 leads straight to the system's sheet. `name`: that of a saved outfit; a look that is not saved has none.
 */
const props = withDefaults(defineProps<{ garmentIds: string[], name?: string }>(), { name: '' })
const emit = defineEmits<{ close: [] }>()
const sheet = ref<{ close: () => void } | null>(null)
const garments = computed(() => props.garmentIds.map((id) => wardrobe.ui.data.garments.find((g) => g.id === id) ?? CATALOG_GARMENTS.find((g) => g.id === id)).filter((g) => !!g))
const label = computed(() => `搭配图：${garments.value.map((g) => g.name).join('、')}`)
const picture = ref<Blob | null>(null), shown = ref(''), failed = ref(''), busy = ref(false)
/** The system's sheet of an iPhone keeps a picture in its photos; what a browser there downloads lands among the files, where nobody looks for a picture. */
const shareable = canSharePicture(), saves = !shareable || !pwa.ios
const fileName = () => pictureFileName(props.name, today.value)

/** Drawing the picture takes a moment, and the sheet can be closed in it. A picture that arrives after that is not given an address: nobody would give it back. */
let open = true
onMounted(async () => {
  try {
    const pieces: LookPiece[] = garments.value.map((garment) => {
      // As on the board: the cut-out where there is one; a photo with its backdrop otherwise, and built-in pieces are see-through already.
      const cut = garment.cutout?.enabled ? garment.cutout.mediaId : null, found = findPicture(cut ?? garment.mediaId)
      return { category: garment.category, name: garment.name, picture: found, photo: !cut && found?.storage !== 'bundled' }
    })
    const made = await drawLook(pieces)
    if (!open) return
    picture.value = made; shown.value = URL.createObjectURL(made)
  } catch (e) { if (open) failed.value = messageOf(e) }
})
onBeforeUnmount(() => { open = false; if (shown.value) URL.revokeObjectURL(shown.value) })

async function save() {
  if (!picture.value || busy.value) return
  busy.value = true
  try { notify(await savePicture(picture.value, fileName()) || '已保存图片') } catch (e) { notify(messageOf(e)) } finally { busy.value = false }
}
async function share() {
  if (!picture.value || busy.value) return
  busy.value = true
  try { if (await sharePicture(picture.value, fileName(), props.name || '搭配')) sheet.value?.close() } catch (e) { notify(messageOf(e)) } finally { busy.value = false }
}
</script>
<template>
  <ModalSheet ref="sheet" title="分享搭配" @close="emit('close')">
    <view class="look-picture daylight">
      <img v-if="shown" class="look-image" :src="shown" :alt="label" />
      <view v-else-if="failed" class="look-failed" role="alert"><text>{{ failed }}</text></view>
    </view>
    <text v-if="!saves" class="look-note">要存到相册，在分享里选“存储图像”</text>
    <template #footer>
      <button v-if="saves" :class="shareable ? 'secondary' : 'primary'" :disabled="!picture || busy" @click="save">保存图片</button>
      <button v-if="shareable" class="primary" :disabled="!picture || busy" @click="share">分享</button>
    </template>
  </ModalSheet>
</template>
<style scoped>
/* The place has the shape of the picture from the start, in the colour of its ground: nothing jumps when the picture is there. */
.look-picture { width: 100%; aspect-ratio: 1440 / 1286; background: var(--tile); border-radius: 8px; overflow: hidden; }
.look-image { display: block; width: 100%; height: 100%; }
.look-failed { height: 100%; display: flex; align-items: center; justify-content: center; padding: 20px; text-align: center; font-size: 14px; color: var(--muted); }
.look-note { display: block; margin-top: 10px; font-size: 13px; color: var(--muted); }
</style>
