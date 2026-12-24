import type { Category, Garment } from './schema'

/** How far a garment hangs down from the rail, in pixels: a coat is longer than a shirt, shoes stand on a short piece. */
const LENGTH: Record<Category, number> = { tops: 46, bottoms: 60, 'one-pieces': 82, outerwear: 72, shoes: 22, bags: 32, accessories: 28 }
const ORDER: Category[] = ['tops', 'bottoms', 'one-pieces', 'outerwear', 'shoes', 'bags', 'accessories']
export interface Strip { id: string, color: string, length: number, on: boolean }
/** More strips than this would be thinner than a line; the rail then shows the first ones and everything that is picked. */
export const MAX_STRIPS = 140

export function lightness(hex: string): number {
  const [r = 0, g = 0, b = 0] = [1, 3, 5].map((at) => Number.parseInt(hex.slice(at, at + 2), 16))
  return (r * 299 + g * 587 + b * 114) / 255000
}

/** The wardrobe as strips on the rail: kind by kind, and light to dark within a kind. */
export function stripsOf(garments: Garment[], picked: string[] = []): Strip[] {
  const on = new Set(picked)
  const sorted = [...garments].sort((a, b) => ORDER.indexOf(a.category) - ORDER.indexOf(b.category) || lightness(b.colorHex) - lightness(a.colorHex) || a.id.localeCompare(b.id))
  let spare = MAX_STRIPS - sorted.filter((g) => on.has(g.id)).length
  return sorted.filter((g) => on.has(g.id) || spare-- > 0).map((g) => ({ id: g.id, color: g.colorHex, length: LENGTH[g.category], on: on.has(g.id) }))
}
