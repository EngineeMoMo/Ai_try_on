import { computed, type Ref } from 'vue'
import { CATALOG_GARMENTS } from '../domain/catalog'
import { TRY_ON_CATEGORIES, type Garment } from '../domain/schema'
import { fittingView } from './views'
import { wardrobe } from './wardrobe'

/** What the try-on models know: clothes for the upper body, for the lower body, and for both at once. */
export const builtIn = CATALOG_GARMENTS.filter(g => TRY_ON_CATEGORIES.includes(g.category))

/**
 * The clothes one can try on, and the ones that are picked. The pick itself lives in stores/views, so the page, the
 * list of clothes on it, and the page one comes back to later all see the same one.
 */
export function usePicking(pairs: Ref<boolean>) {
  const mine = computed(() => wardrobe.ui.data.garments.filter(g => TRY_ON_CATEGORIES.includes(g.category)))
  const garments = computed(() => [...mine.value, ...builtIn])
  // Which clothes are on offer. Somebody without photos of their own starts with the built-in ones; a pick stays when the list changes.
  if (!fittingView.source) fittingView.source = mine.value.length ? 'mine' : 'catalog'
  /** One garment, or a top and a bottom. A service that does one at a time gets the first of a pair; the pair is back when a service can do it again. */
  const chosen = computed(() => {
    const list = fittingView.picked.map(id => garments.value.find(g => g.id === id)).filter((g): g is Garment => !!g)
    return pairs.value ? list : list.slice(0, 1)
  })
  const chosenIds = computed(() => chosen.value.map(g => g.id))
  return { mine, garments, chosen, chosenIds }
}
