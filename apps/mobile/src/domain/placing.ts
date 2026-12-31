import { catalogItem } from './catalog'
import type { Garment } from './schema'
import { slotOf, type Slot } from './studio'

export interface Place { left: number, top: number, width: number, height: number, z: number }
/**
 * Where each slot sits on the 300 x 640 figure, as percentages of its box. Photos are fitted inside these boxes
 * ("aspectFit"), so a garment keeps its proportions; layering order is the z value (outerwear over top, scarf over all).
 * The middle of the figure's neck is at 14, its waist at 41 and its ankles at 93: trousers begin at the waist and end on the shoes.
 */
export const BOX: Record<Slot, Place> = {
  head: { left: 29, top: 0, width: 42, height: 9.4, z: 9 },
  neck: { left: 32, top: 12, width: 36, height: 25, z: 8 },
  outer: { left: 6, top: 13, width: 88, height: 41, z: 6 },
  top: { left: 11, top: 14, width: 78, height: 34, z: 4 },
  dress: { left: 11, top: 14, width: 78, height: 62, z: 4 },
  waist: { left: 25, top: 41, width: 50, height: 6, z: 7 },
  bottom: { left: 17, top: 41, width: 66, height: 52, z: 3 },
  shoes: { left: 30, top: 86, width: 40, height: 12, z: 5 },
  bag: { left: 66, top: 42, width: 32, height: 24, z: 7 },
  extra: { left: 1, top: 22, width: 24, height: 14, z: 7 },
}
/** The figure stands this much of its sheet tall, from the top of the head to the floor. */
const BODY = 94
/** Where the figure's shoulders slope down from the neck. */
const SHOULDERS = 17

/**
 * How tall a piece is drawn. One's own clothes fill the box of their slot. A built-in piece says how far it reaches down the body
 * (domain/catalog.ts), so a coat hangs longer than a jacket and shorts end above the knee.
 */
export const tall = (slot: Slot, garment: Garment): number => { const reach = catalogItem(garment.catalogId)?.reach; return reach ? reach * BODY : BOX[slot].height }
/**
 * How high a piece hangs. A built-in top, dress or coat hangs by its shoulders, so a high collar or a hood goes around the neck and
 * straps begin on the shoulders; everything else begins at the top of its box.
 */
export const high = (slot: Slot, garment: Garment): number => { const shoulders = catalogItem(garment.catalogId)?.shoulders; return shoulders ? SHOULDERS - shoulders * tall(slot, garment) : BOX[slot].top }
/** How far down it ends. */
export const low = (slot: Slot, garment: Garment): number => high(slot, garment) + tall(slot, garment)

type Point = [x: number, y: number]
/**
 * What a coat leaves to see of the top or the dress under it, as places on the figure: the collar in the coat's neck, the front between
 * its edges and, of a dress, the skirt from the hem of the coat on. The sleeves are inside those of the coat down to the cuffs and the
 * shoulders under its own, wherever the coat's shoulders happen to slope.
 */
export function showsUnder(slot: Slot, coat: Garment): Point[] | undefined {
  if (slot === 'top') return [[41, 0], [59, 0], [59, 17], [69.5, 24], [69.5, 100], [30.5, 100], [30.5, 24], [41, 17]]
  if (slot !== 'dress') return undefined
  const hem = low('outer', coat)
  return [[41, 0], [59, 0], [59, 17], [68.7, 24], [68.7, hem - 4], [89, hem], [89, 100], [11, 100], [11, hem], [31.3, hem - 4], [31.3, 24], [41, 17]]
}

/**
 * Whether somebody who puts this on under the coat hardly sees it. A coat is drawn closed: nothing is left of a top and little of a dress.
 * Trousers and a skirt are hidden when less than a third of them comes out below its hem.
 */
export function hiddenBy(coat: Garment, garment: Garment): boolean {
  const slot = slotOf(garment)
  if (slot !== 'bottom') return slot === 'top' || slot === 'dress'
  return low(slot, garment) - low('outer', coat) < tall(slot, garment) / 3
}
