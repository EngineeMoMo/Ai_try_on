import { reactive } from 'vue'
import { catalogGarment, catalogItem, catalogPicture, isCatalogId, keptPiece } from '../domain/catalog'
import { CUTOUT_METHOD } from '../domain/cutout'
import type { Garment, MediaAsset } from '../domain/schema'
import { copyBundled, removeMedia } from '../platform/media'
import { makeId } from '../platform/utils'
import { wardrobe } from './wardrobe'

/** Pieces that are being kept right now, so a second tap waits for the first instead of making a second garment. */
export const keeping = reactive<Record<string, boolean>>({})
let chain: Promise<unknown> = Promise.resolve()

async function keepNow(ids: string[]): Promise<Map<string, string>> {
  const known = new Map<string, string>(), garments: Garment[] = [], media: MediaAsset[] = []
  const now = new Date().toISOString(), sample = wardrobe.ui.demo
  try {
    for (const id of new Set(ids)) {
      const item = catalogItem(id)
      if (!item) continue
      const kept = keptPiece(wardrobe.ui.data.garments, id)
      if (kept) { known.set(id, kept.id); continue }
      const piece: Garment = { ...catalogGarment(item), id: makeId('garment'), note: '从内置款式加入。', createdAt: now, updatedAt: now }
      if (sample) { // The sample wardrobe is never saved, so it borrows the picture instead of copying it.
        const picture = { ...catalogPicture(item), id: makeId('media') }
        media.push(picture); piece.mediaId = picture.id
      } else {
        const { photo, cutout } = await copyBundled(catalogPicture(item))
        media.push(photo); piece.mediaId = photo.id
        if (cutout) { media.push(cutout); piece.cutout = { mediaId: cutout.id, quality: 'good', tolerance: 50, background: null, marks: [], enabled: true, tryOn: true, checked: true, method: CUTOUT_METHOD } }
      }
      garments.push(piece); known.set(id, piece.id)
    }
    if (wardrobe.ui.demo !== sample) throw new Error('衣橱刚刚切换过，请再点一次。')
  } catch (error) {
    if (!sample) await Promise.allSettled(media.map(removeMedia))
    throw error
  }
  if (garments.length) await wardrobe.adopt(garments, media)
  return known
}

/**
 * Make built-in pieces part of the wardrobe: they go on the wish list, with their own copy of the picture. Pieces that were kept before are
 * reused. Returns which garment each piece became.
 */
export function keepPieces(ids: string[]): Promise<Map<string, string>> {
  const wanted = ids.filter(isCatalogId)
  if (!wanted.length) return Promise.resolve(new Map())
  if (!wardrobe.ui.demo) { try { wardrobe.assertReal() } catch (error) { return Promise.reject(error) } }
  wanted.forEach((id) => { keeping[id] = true })
  const work = chain.then(() => keepNow(wanted)).finally(() => wanted.forEach((id) => { delete keeping[id] }))
  chain = work.catch(() => undefined)
  return work
}
