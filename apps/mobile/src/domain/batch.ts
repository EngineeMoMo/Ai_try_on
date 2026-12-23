import { garmentSchema, MAX_TAGS, type Garment, type SEASONS, type OCCASIONS } from './schema'
import { mergeTags } from './tags'

type Season = typeof SEASONS[number]
type Occasion = typeof OCCASIONS[number]

/** Fields a batch edit may change. Anything left undefined is untouched. */
export interface BatchPatch {
  category?: Garment['category']
  availability?: Garment['availability']
  /** Replaces the seasons list when present. */
  seasons?: Season[]
  /** Replaces the occasions list when present. */
  occasions?: Occasion[]
  favorite?: boolean
  /** Tags to add to / remove from each garment (the rest of their tags stay). Empty lists mean "do nothing", so leave them out. */
  addTags?: string[]
  removeTags?: string[]
  /** Move a wish-list item into the wardrobe as purchased. Items already owned are left as they are. */
  markPurchased?: boolean
}

export function isEmptyPatch(patch: BatchPatch): boolean {
  return Object.values(patch).every((value) => value === undefined)
}

export function applyBatch(garment: Garment, patch: BatchPatch, now: string): Garment {
  const next: Garment = { ...garment, seasons: [...garment.seasons], occasions: [...garment.occasions], tags: [...garment.tags] }
  if (patch.category !== undefined) next.category = patch.category
  if (patch.availability !== undefined) next.availability = patch.availability
  if (patch.seasons !== undefined) next.seasons = [...new Set(patch.seasons)]
  if (patch.occasions !== undefined) next.occasions = [...new Set(patch.occasions)]
  if (patch.favorite !== undefined) next.favorite = patch.favorite
  if (patch.addTags?.length || patch.removeTags?.length) {
    const merged = mergeTags(garment.tags, patch.addTags, patch.removeTags)
    if (merged.overflow) throw new Error(`「${garment.name}」的标签会超过 ${MAX_TAGS} 个，请先去掉一些。`)
    next.tags = merged.tags
  }
  if (patch.markPurchased && garment.collection === 'wishlist') { next.collection = 'owned'; next.shoppingStatus = 'purchased' }
  next.updatedAt = now
  return garmentSchema.parse(next)
}
