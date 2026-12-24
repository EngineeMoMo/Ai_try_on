import { computed, reactive } from 'vue'
import type { Outfit } from '../domain/schema'
import { lookFromIds, lookIds, wear, type Look } from '../domain/studio'
import { CATALOG_GARMENTS, isCatalogId } from '../domain/catalog'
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
  /** Whether the built-in pieces hang on the rail too. Null means nobody has chosen yet: they do as long as the wardrobe is empty. */
  includeCatalog: null as boolean | null,
})
export const catalogOnRail = computed(() => studio.includeCatalog ?? !wardrobe.ui.data.garments.some((g) => g.collection === 'owned'))

export function resetStudio(): void {
  studio.look = {}; studio.name = ''; studio.occasion = ''; studio.outfitId = ''
}

/** Put one more piece on the stage, next to what is being tried there already. */
export function addToStudio(id: string): void {
  const garment = [...wardrobe.ui.data.garments, ...CATALOG_GARMENTS].find((g) => g.id === id)
  if (!garment) return
  if (!lookIds(studio.look).includes(id)) studio.look = wear(studio.look, garment)
  if (isCatalogId(id)) studio.includeCatalog = true
  else if (garment.collection === 'wishlist') studio.includeWishlist = true
}

/** Dress the stage with these garments, optionally as an edit of a saved outfit. */
export function openInStudio(ids: string[], outfit?: Outfit): void {
  studio.look = lookFromIds(ids, [...wardrobe.ui.data.garments, ...CATALOG_GARMENTS])
  studio.name = outfit?.name ?? ''
  studio.occasion = outfit?.occasion ?? ''
  studio.outfitId = outfit?.id ?? ''
  studio.includeWishlist = ids.some((id) => wardrobe.ui.data.garments.find((g) => g.id === id)?.collection === 'wishlist')
  if (ids.some(isCatalogId)) studio.includeCatalog = true
}
