import { reactive } from 'vue'
import type { Category, Garment, Outfit } from '../domain/schema'
import type { Look } from '../domain/studio'

/**
 * Where one was on each page. A page is built anew every time its tab is opened, so what should still be there
 * on coming back lives here: the words searched for, the filters, how far a list had grown, how far down one
 * had scrolled. The tabs bring one back to that; a link inside the app (“衣橱”, “想买”, “试穿这件”) starts the page
 * afresh, and so does another wardrobe (the sample, a backup).
 */

/** Whole rows with two, three or four columns. */
export const WARDROBE_PART = 24

const wardrobeStart = () => ({
  collection: 'owned' as Garment['collection'], showStats: false,
  query: '', category: 'all' as Garment['category'] | 'all', state: '' as Garment['availability'] | '', tagFilter: [] as string[],
  /** How many cards the list had grown to, so the place scrolled to is still there. */
  limit: WARDROBE_PART,
})
const browseStart = () => ({ category: 'all' as Category | 'all', query: '' })
/**
 * `who` is dressed: 'me' or a sample model (domain/models.ts), and `personId` the photo of them, which is the pose. An empty `who` or
 * `source` means nobody has chosen yet: the page starts with oneself and one's own clothes when there are photos of them.
 */
const fittingStart = () => ({ who: '', personId: '', picked: [] as string[], source: '' as '' | 'mine' | 'catalog', kind: 'all' as Category | 'all' })

/**
 * The look that is being put together on the stage (“搭配”). It is not in the wardrobe until somebody saves it; what can be done with it is in
 * stores/studio.
 */
const studioStart = () => ({
  look: {} as Look, name: '', occasion: '' as Outfit['occasion'] | '',
  /** Set while editing a saved outfit; empty for a new one. */
  outfitId: '',
  /** How the stage looked before each of the last changes, the latest at the end. */
  past: [] as Array<{ look: Look, name: string, occasion: Outfit['occasion'] | '', outfitId: string }>,
  includeWishlist: false,
  /** Whether the built-in pieces hang on the rail too. Null means nobody has chosen yet: they do as long as the wardrobe is empty. */
  includeCatalog: null as boolean | null,
})

export const wardrobeView = reactive(wardrobeStart())
export const browseView = reactive(browseStart())
export const fittingView = reactive(fittingStart())
export const studio = reactive(studioStart())
/** How far down each tab was scrolled when it was left. */
export const places: Record<string, number> = {}

/** Start one page afresh, as a link inside the app expects it. */
export function freshView(tab: string): void {
  if (tab === 'wardrobe') Object.assign(wardrobeView, wardrobeStart())
  else if (tab === 'browse') Object.assign(browseView, browseStart())
  else if (tab === 'fitting') Object.assign(fittingView, fittingStart())
  delete places[tab]
}

/** Another wardrobe: nothing that was looked for in the old one says anything about this one. */
export function forgetViews(): void {
  for (const tab of ['wardrobe', 'browse', 'fitting']) freshView(tab)
  Object.assign(studio, studioStart())
  for (const tab of Object.keys(places)) delete places[tab]
}
