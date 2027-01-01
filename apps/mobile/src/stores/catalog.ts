import { reactive, toRaw } from 'vue'
import { catalogCutout, catalogGarment, catalogItem, catalogPicture, finishedCutout, isCatalogId, keptPiece } from '../domain/catalog'
import { isCurrentCutout, isFormerCutout, maybeFormerCutout, printOf } from '../domain/pictureHistory'
import { COLORS, type Garment, type MediaAsset } from '../domain/schema'
import { copyBundled, readBlob, readLocalBlob, removeMedia } from '../platform/media'
import { makeId } from '../platform/utils'
import { inStepWithCloud } from '../platform/vaultSync'
import { wardrobe, type PictureExchange } from './wardrobe'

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
      // The sample wardrobe is never saved, so it borrows the two pictures instead of copying them.
      const { photo, cutout } = sample
        ? { photo: { ...catalogPicture(item), id: makeId('media') }, cutout: { ...catalogCutout(item), id: makeId('media') } }
        : await copyBundled(catalogPicture(item), catalogCutout(item))
      media.push(photo, cutout); piece.mediaId = photo.id; piece.cutout = finishedCutout(cutout.id)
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
 * Make built-in pieces part of the wardrobe: they go on the wish list, with their own copy of the photo and of its cut-out. Pieces that were kept before are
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

const held: string[] = []
/** The form of a garment and “调整抠图” go by the pictures they were opened with. Until the returned function is called, those are not exchanged. */
export function holdPictures(garmentId: string): () => void { held.push(garmentId); return () => { held.splice(held.indexOf(garmentId), 1) } }

const print = async (picture: Blob) => printOf(new Uint8Array(await picture.arrayBuffer()))
async function renewNow(): Promise<void> {
  if (!inStepWithCloud()) return
  const { garments, media } = toRaw(wardrobe.ui.data), exchanges: PictureExchange[] = []
  for (const { id, mediaId, cutout, catalogId } of garments) {
    const item = catalogItem(catalogId), had = item && cutout && media.find((asset) => asset.id === cutout.mediaId)
    if (!item || !had || !mediaId || !maybeFormerCutout(item.id, had.size)) continue
    try {
      const stored = await readLocalBlob(had)
      if (!stored || !isFormerCutout(item.id, await print(stored))) continue
      // Just after an update the files of the build before may still be handed out (public/sw.js). Then it is not time yet.
      if (!isCurrentCutout(item.id, await print(await readBlob(catalogCutout(item))))) continue
      const fresh = await copyBundled(catalogPicture(item), catalogCutout(item))
      exchanges.push({ garmentId: id, former: [mediaId, had.id], fresh: [fresh.photo, fresh.cutout], put(garment) {
        garment.mediaId = fresh.photo.id
        // Whether the cut-out is used, and sent to the try-on, is the person's word and stays.
        garment.cutout = { ...finishedCutout(fresh.cutout.id), enabled: garment.cutout!.enabled, tryOn: garment.cutout!.tryOn }
        // The colour of a built-in piece was measured on its picture. One that somebody has chosen is one of COLORS.
        if (!COLORS.some((color) => color.hex === garment.colorHex)) { garment.color = item.color; garment.colorHex = item.colorHex }
      } })
    } catch { break } // No room, or nobody hands out the files. What is there already is still put in.
  }
  if (exchanges.length) await wardrobe.exchangePictures(exchanges, held)
}

/**
 * Give the built-in pieces that were kept with an earlier version of the app the pictures they come with today, as long as they still have
 * those of that version. The cut-out tells: one that somebody adjusted is another file, and a garment that gets another photo loses its
 * cut-out. Nobody asked for this, so nothing is said about it, and whatever does not work out now is left for the next time.
 */
export function renewPieces(): Promise<void> {
  const work = chain.then(renewNow).catch(() => undefined)
  chain = work
  return work
}
