import { computed, ref, toRaw, watch, type Ref } from 'vue'
import { wardrobe } from '../stores/wardrobe'
import { mediaUrl, smallUrl } from '../platform/media'
import { CATALOG_PICTURES } from '../domain/catalog'
import { MODEL_PICTURES } from '../domain/models'
import type { MediaAsset } from '../domain/schema'

const assets = computed(() => new Map([...CATALOG_PICTURES, ...MODEL_PICTURES, ...toRaw(wardrobe.ui.data.media)].map((asset) => [asset.id, asset])))
/** A picture of the wardrobe, of the built-in pieces or of the sample models. */
export const findPicture = (id: string | null | undefined): MediaAsset | undefined => assets.value.get(id ?? '')

/**
 * The address of a photo. Every save replaces the whole wardrobe state, so a photo that is on screen stays there until
 * its own record changes; only one that could not be read is tried again. `small`: for a list, where the small copy of the photo is enough.
 * Reading takes a moment, and there is no address yet then; `missing` is only said of a photo that there is none of.
 */
export function useAssetUrl(mediaId: () => string | null | undefined, small = false): { src: Ref<string>, failed: Ref<boolean>, missing: Ref<boolean> } {
  const src = ref(''), failed = ref(false), missing = computed(() => !findPicture(mediaId()))
  let version = 0, shown = ''
  watch([mediaId, assets], async () => {
    const asset = findPicture(mediaId())
    const wanted = asset ? `${asset.id} ${asset.storage} ${asset.path}` : ''
    if (wanted === shown && !failed.value) return
    const current = ++version
    shown = wanted; src.value = ''; failed.value = false
    if (!asset) return
    try { const url = await (small ? smallUrl(asset) : mediaUrl(asset)); if (current === version) src.value = url } catch { if (current === version) failed.value = true }
  }, { immediate: true })
  return { src, failed, missing }
}
