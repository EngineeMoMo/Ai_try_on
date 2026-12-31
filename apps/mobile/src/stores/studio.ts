import { computed } from 'vue'
import type { Garment, Outfit } from '../domain/schema'
import { SLOT_LABELS, cameOff, cycle, leftOut, lookFromIds, lookIds, slotOf, takeOff, wear, type Look, type Slot } from '../domain/studio'
import { isCatalogId, withCatalog } from '../domain/catalog'
import { hiddenBy } from '../domain/placing'
import { inWords } from '../domain/words'
import { offer, offerUndo } from '../platform/undo'
import { notify } from '../platform/utils'
import { studio } from './views'
import { wardrobe } from './wardrobe'

/**
 * The work-in-progress look lives outside the page (stores/views), so leaving the tab and coming back keeps what you
 * were trying. It is never saved to the wardrobe until you choose "保存搭配".
 */
export { studio }
export const catalogOnRail = computed(() => studio.includeCatalog ?? !wardrobe.ui.data.garments.some((g) => g.collection === 'owned'))
/** The wardrobe and the built-in pieces together: whatever is on the stage is found here. */
export const everything = computed(() => withCatalog(wardrobe.ui.data).garments)
/** What is on the stage. A garment that was deleted since is not there any more, and is back as soon as the deletion is undone. */
export const stage = computed<Look>(() => { const there = new Set(everything.value.map((g) => g.id)); return Object.fromEntries(Object.entries(studio.look).filter(([, id]) => there.has(id))) })

/* ---- every change can be taken back, one after the other ---- */
/** What the bar at the bottom says is about the last change. With the next one it is out of date. */
let withdraw = () => {}
function remember(): void {
  withdraw()
  const { look, name, occasion, outfitId } = studio
  studio.past = [...studio.past.slice(-29), { look, name, occasion, outfitId }]
}
export function change(next: Look): void { if (lookIds(next).join() !== lookIds(stage.value).join()) { remember(); studio.look = next } }
export function stepBack(): void { withdraw(); const last = studio.past.at(-1); if (last) { studio.past = studio.past.slice(0, -1); Object.assign(studio, last) } }
export function resetStudio(): void { studio.look = {}; studio.name = ''; studio.occasion = ''; studio.outfitId = '' }
export function startOver(): void { remember(); resetStudio() }
/** On another page nobody can see what the bar is about. */
export function leaveStage(): void { withdraw() }

/**
 * Says what came of putting this piece on, where the figure alone does not show it: what had to come off for it, with the way back; or
 * that a coat lies over it so that there is nothing to see, with a way to take the coat off.
 */
function tell(before: Look, garment: Garment): void {
  const slot = slotOf(garment)
  if (before[slot] === garment.id || stage.value[slot] !== garment.id) return
  const gone = cameOff(before, stage.value), coat = everything.value.find((g) => g.id === stage.value.outer), step = studio.past.at(-1)
  if (gone.length) withdraw = offerUndo(`已换下${inWords(gone.map((one) => SLOT_LABELS[one]))}`, () => { if (studio.past.at(-1) !== step) throw new Error('衣橱已经换过，不能再恢复。'); stepBack() })
  else if (coat && hiddenBy(coat, garment)) withdraw = offer(`外套盖住了${SLOT_LABELS[slot]}`, '取下外套', () => change(takeOff(stage.value, 'outer')))
}
/** Put a piece on, or take it off when it is worn already. */
export function putOn(garment: Garment): void {
  const before = stage.value
  change(wear(before, garment))
  tell(before, garment)
}
/** The next piece for the same place, or the previous one. */
export function swapOn(slot: Slot, step: number): void {
  const before = stage.value
  change(cycle(wardrobe.ui.data, before, slot, step, studio.includeWishlist, catalogOnRail.value))
  const garment = everything.value.find((g) => g.id === stage.value[slot])
  if (garment) tell(before, garment)
}

/** Put one more piece on the stage, next to what is being tried there already. */
export function addToStudio(id: string): void {
  const garment = everything.value.find((g) => g.id === id)
  if (!garment) return
  if (!lookIds(stage.value).includes(id)) putOn(garment)
  if (isCatalogId(id)) studio.includeCatalog = true
  else if (garment.collection === 'wishlist') studio.includeWishlist = true
}

/** Dress the stage with these garments, optionally as an edit of a saved outfit. Of two for the same place only one fits on the figure, so the others are mentioned. */
export function openInStudio(ids: string[], outfit?: Outfit): void {
  const look = lookFromIds(ids, everything.value), before = lookIds(stage.value).join()
  if (before && (before !== lookIds(look).join() || studio.outfitId !== (outfit?.id ?? ''))) remember(); else withdraw()
  Object.assign(studio, { look, name: outfit?.name ?? '', occasion: outfit?.occasion ?? '', outfitId: outfit?.id ?? '' })
  studio.includeWishlist = ids.some((id) => wardrobe.ui.data.garments.find((g) => g.id === id)?.collection === 'wishlist')
  if (ids.some(isCatalogId)) studio.includeCatalog = true
  const others = leftOut(ids, everything.value).length
  if (others) notify(`同一个部位只能穿一件，有 ${others} 件没穿上`)
}
