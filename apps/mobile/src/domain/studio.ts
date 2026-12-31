import type { Category, Garment, WardrobeState, AccessoryType } from './schema'
import { colorCompatibility, suggestOutfit } from './recommend'
import { conditions } from './conditions'
import { inSeason } from './stats'
import { borrowCatalog, CATALOG_GARMENTS, isCatalogId } from './catalog'

/**
 * The outfit studio ("搭配"): a look is one garment per body slot, like pieces hung on a mannequin.
 * This is a layered preview for judging a combination, not an AI try-on and not a fit simulation.
 */
export const SLOTS = ['head', 'neck', 'outer', 'top', 'dress', 'waist', 'bottom', 'shoes', 'bag', 'extra'] as const
export type Slot = typeof SLOTS[number]
export const SLOT_LABELS: Record<Slot, string> = {
  head: '帽子', neck: '围巾', outer: '外套', top: '上装', dress: '连衣裙', waist: '腰带', bottom: '下装', shoes: '鞋履', bag: '包袋', extra: '首饰配饰',
}
/** A look maps a slot to the garment id worn there. */
export type Look = Partial<Record<Slot, string>>

const NAME_HINTS: Array<[RegExp, AccessoryType]> = [[/围巾|丝巾|披肩/, 'scarf'], [/帽/, 'hat'], [/腰带|皮带/, 'belt'], [/项链|耳环|耳饰|手链|戒指|胸针|首饰/, 'jewelry']]

/** The stored type wins; an unset one ("other") is guessed from the name so older wardrobes work without editing. */
export function accessoryKind(garment: Garment): AccessoryType {
  if (garment.accessory !== 'other') return garment.accessory
  return NAME_HINTS.find(([pattern]) => pattern.test(garment.name))?.[1] ?? 'other'
}

export function slotOf(garment: Garment): Slot {
  const bySlot: Record<Exclude<Category, 'accessories'>, Slot> = { tops: 'top', bottoms: 'bottom', 'one-pieces': 'dress', outerwear: 'outer', shoes: 'shoes', bags: 'bag' }
  if (garment.category !== 'accessories') return bySlot[garment.category]
  const kind = accessoryKind(garment)
  return kind === 'scarf' ? 'neck' : kind === 'hat' ? 'head' : kind === 'belt' ? 'waist' : 'extra'
}

/** What cannot be worn together: a dress is a top and a skirt in one. */
const INSTEAD_OF: Partial<Record<Slot, readonly Slot[]>> = { dress: ['top', 'bottom'], top: ['dress'], bottom: ['dress'] }
const replaces = (slot: Slot, look: Look): Slot[] => (INSTEAD_OF[slot] ?? []).filter((other) => look[other])

/** Hang a piece in its place. What was there goes, and so does what cannot be worn with it. */
function put(look: Look, garment: Garment): Look {
  const slot = slotOf(garment), next: Look = { ...look, [slot]: garment.id }
  for (const other of replaces(slot, look)) delete next[other]
  return next
}

export function takeOff(look: Look, slot: Slot): Look {
  const next = { ...look }
  delete next[slot]
  return next
}

/**
 * Put a garment on, or take it off if it is worn already. Changing from a top and trousers into a dress, or back, takes the coat off too:
 * closed over the new piece it would hide the very thing that was just chosen. It can go on again over it.
 */
export function wear(look: Look, garment: Garment): Look {
  const slot = slotOf(garment)
  if (look[slot] === garment.id) return takeOff(look, slot)
  const next = put(look, garment)
  return replaces(slot, look).length ? takeOff(next, 'outer') : next
}

/** What had to come off for the piece that was just put on, from the top down. Another one of the same kind is not among it: that one is simply exchanged. */
export function cameOff(before: Look, after: Look): Slot[] {
  return SLOTS.filter((slot) => before[slot] && !after[slot])
}

/** Build a look from garment ids. Unknown ids are skipped; if two compete for a place the later one wins (`leftOut` says which did not make it). */
export function lookFromIds(ids: string[], garments: Garment[]): Look {
  const byId = new Map(garments.map((g) => [g.id, g]))
  return ids.reduce<Look>((look, id) => { const g = byId.get(id); return g ? put(look, g) : look }, {})
}

/** The garments of these that have no place in the look made of them, because another one has it. */
export function leftOut(ids: string[], garments: Garment[]): Garment[] {
  const worn = new Set(lookIds(lookFromIds(ids, garments)))
  return garments.filter((g) => ids.includes(g.id) && !worn.has(g.id))
}

/** Garment ids in body order, top to bottom: the order a saved outfit lists them in. */
export function lookIds(look: Look): string[] {
  return SLOTS.map((slot) => look[slot]).filter((id): id is string => !!id)
}

export function lookGarments(look: Look, garments: Garment[]): Garment[] {
  const byId = new Map(garments.map((g) => [g.id, g]))
  return lookIds(look).map((id) => byId.get(id)).filter((g): g is Garment => !!g)
}

/** Whether a look is made of exactly these garments, in whatever order. A saved outfit that was changed on the stage is not that outfit any more. */
export function sameGarments(look: Look, garmentIds: string[]): boolean {
  const worn = lookIds(look)
  return worn.length === new Set(garmentIds).size && garmentIds.every((id) => worn.includes(id))
}

/** Pieces that can be picked: the wardrobe, optionally with the wish list and the built-in pieces, so a purchase can be tried against what you own. */
export function pickable(state: WardrobeState, includeWishlist: boolean, includeCatalog = false): Garment[] {
  const own = state.garments.filter((g) => g.collection === 'owned' || includeWishlist)
  const kept = new Set(own.map((g) => g.catalogId))
  return includeCatalog ? [...own, ...CATALOG_GARMENTS.filter((g) => !kept.has(g.id))] : own
}

/** Step to the next (or previous) garment for one slot, among wearable ones, to try variations quickly. */
export function cycle(state: WardrobeState, look: Look, slot: Slot, step = 1, includeWishlist = false, includeCatalog = false): Look {
  const options = pickable(state, includeWishlist, includeCatalog).filter((g) => slotOf(g) === slot && (g.collection === 'wishlist' || g.availability === 'ready'))
    .sort((a, b) => a.id.localeCompare(b.id))
  if (!options.length) return look
  const at = options.findIndex((g) => g.id === look[slot])
  const next = options[(at < 0 ? (step > 0 ? 0 : options.length - 1) : (at + step + options.length) % options.length)]!
  return put(look, next)
}

/** Start from the daily suggestion, then "换一套" with a different offset. With the built-in pieces, those are suggested like clothes one owns. */
export function randomLook(state: WardrobeState, offset = 0, today?: string, includeCatalog = false): Look {
  const source = includeCatalog ? borrowCatalog(state) : state
  return lookFromIds(suggestOutfit(source, offset, today).garments.map((g) => g.id), source.garments)
}

export interface LookReview {
  /** Things that stop this from being worn for real (laundry, wish list, stored). */
  problems: string[]
  /** Plain observations about colour and weather. */
  notes: string[]
  /** The places that would normally have something on but are empty, in one sentence. */
  missing: string[]
  /** What there is to know before it is saved: the same facts with what follows from them. The window for saving has room for that, the figure has not. */
  saving: string[]
}

/** The words stand next to the clothes, so they are short whatever a piece is called: one piece goes by its place on the figure, several are counted. */
const who = (pieces: Garment[]) => (pieces.length > 1 ? `有 ${pieces.length} 件` : SLOT_LABELS[slotOf(pieces[0]!)])

export function reviewLook(state: WardrobeState, look: Look): LookReview {
  const items = lookGarments(look, [...state.garments, ...CATALOG_GARMENTS])
  const review: LookReview = { problems: [], notes: [], missing: [], saving: [] }
  if (!items.length) return review
  const { season, temperature, cold, hot } = conditions(state.settings)
  const mine = items.filter((g) => !isCatalogId(g.id)), builtIn = items.length - mine.length
  const problem = (pieces: Garment[], what: string, so = '') => { if (pieces.length) { review.problems.push(who(pieces) + what); review.saving.push(who(pieces) + what + so) } }
  const wished = mine.filter((g) => g.collection === 'wishlist'), bought = mine.filter((g) => g.collection !== 'wishlist')
  problem(wished, '还没买', '，不能安排哪天穿')
  problem(bought.filter((g) => g.availability === 'laundry'), '在洗护中')
  problem(bought.filter((g) => g.availability === 'stored'), '已收起')
  const untimely = mine.filter((g) => !inSeason(g, season))
  if (untimely.length) review.notes.push(`${who(untimely)}不是${season}季的`)
  if (builtIn) { review.notes.push(`有 ${builtIn} 件内置款式`); review.saving.push(`有 ${builtIn} 件内置款式，保存时会加入想买`) }
  const core = (['outer', 'top', 'dress', 'bottom', 'shoes'] as const).map((slot) => items.find((g) => slotOf(g) === slot)).filter((g): g is Garment => !!g)
  let worst: [Garment, Garment, number] | null = null
  let best = Infinity
  for (let i = 0; i < core.length; i++) for (let j = i + 1; j < core.length; j++) {
    const score = colorCompatibility(core[i]!, core[j]!)
    best = Math.min(best, score)
    if (!worst || score < worst[2]) worst = [core[i]!, core[j]!, score]
  }
  if (worst && worst[2] < 0) review.notes.push(`${who([worst[0]])}和${who([worst[1]])}撞色`)
  else if (core.length >= 2 && best >= 1) review.notes.push('颜色协调')
  const hasOuter = !!look.outer
  if (cold && !hasOuter) review.notes.push(`${temperature !== null ? `${temperature}℃` : '天冷'}，加件外套`)
  if (hot && hasOuter) review.notes.push(`${temperature !== null ? `${temperature}℃` : '天热'}，穿外套可能热`)
  const empty = [!look.dress && !look.top && '上装', !look.dress && !look.bottom && '下装', !look.shoes && '鞋'].filter(Boolean)
  if (empty.length) review.missing.push(`没选${empty.join('、')}`)
  return review
}
