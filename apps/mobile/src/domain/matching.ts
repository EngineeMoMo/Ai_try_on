import { CATALOG_GARMENTS, catalogItem, type CatalogItem } from './catalog'
import { conditions } from './conditions'
import { dateKey } from './outfits'
import { colorCompatibility } from './recommend'
import type { Category, Garment, WardrobeState } from './schema'
import { inSeason } from './stats'

/**
 * Built-in pieces that go with an outfit: the kinds it lacks come first, then what its colours agree with. Every kind is shown once before
 * any kind is shown twice, so the row is not four shirts. Pieces somebody already kept are left out.
 */
export function goesWith(state: WardrobeState, outfit: Garment[], limit = 4, today = dateKey()): CatalogItem[] {
  const { season, wantsOuterwear } = conditions(state.settings, today), { occasion } = state.settings
  const has = new Set(outfit.map((g) => g.category)), taken = new Set([...outfit.map((g) => g.id), ...state.garments.map((g) => g.catalogId)])
  const split = has.has('tops') || has.has('bottoms')
  const fits = (kind: Category) => kind === 'outerwear' ? wantsOuterwear : kind === 'one-pieces' ? !split : kind === 'tops' || kind === 'bottoms' ? !has.has('one-pieces') : true
  const value = (g: Garment) => outfit.reduce((sum, worn) => sum + colorCompatibility(g, worn), 0) / Math.max(1, outfit.length)
    + (g.occasions.includes(occasion) ? 1 : 0) + (has.has(g.category) ? 0 : split && (g.category === 'tops' || g.category === 'bottoms') ? 6 : 3)
  const ranked = CATALOG_GARMENTS.filter((g) => !taken.has(g.id) && fits(g.category) && inSeason(g, season))
    .map((g) => ({ g, value: value(g) })).sort((a, b) => b.value - a.value || a.g.id.localeCompare(b.g.id)).map(({ g }) => g)
  const seen = new Set<Category>(), first: Garment[] = [], rest: Garment[] = []
  for (const g of ranked) { (seen.has(g.category) ? rest : first).push(g); seen.add(g.category) }
  return [...first, ...rest].slice(0, limit).map((g) => catalogItem(g.id)!)
}
