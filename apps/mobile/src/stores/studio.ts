import { reactive } from 'vue'
import type { Outfit } from '../domain/schema'
import { lookFromIds, type Look } from '../domain/studio'
import { wardrobe } from './wardrobe'

/**
 * The work-in-progress look lives here, not in the page, so leaving the tab and coming back keeps what you
 * were trying. It is never saved to the wardrobe until you choose "保存搭配".
 */
export const studio = reactive({
  look: {} as Look,
  name: '',
  occasion: '' as Outfit['occasion'] | '',
  /** Set while editing a saved outfit; empty for a new one. */
  outfitId: '',
  includeWishlist: false,
})

export function resetStudio(): void {
  studio.look = {}; studio.name = ''; studio.occasion = ''; studio.outfitId = ''
}

/** Dress the stage with these garments, optionally as an edit of a saved outfit. */
export function openInStudio(ids: string[], outfit?: Outfit): void {
  studio.look = lookFromIds(ids, wardrobe.ui.data.garments)
  studio.name = outfit?.name ?? ''
  studio.occasion = outfit?.occasion ?? ''
  studio.outfitId = outfit?.id ?? ''
  studio.includeWishlist = ids.some((id) => wardrobe.ui.data.garments.find((g) => g.id === id)?.collection === 'wishlist')
}
