import type { Category } from './schema'
import { layFlat } from './flatlay'

/** The picture of an outfit that is saved or handed to another app: the board as it is on the screen (1.12 wide to 1 high), 1440 dots wide. */
export const PICTURE = { width: 1440, height: 1286 } as const

export interface Rect { x: number, y: number, width: number, height: number }

/** Where every piece lies on the picture, in dots, in the order given: the places of the board on the screen. */
export function placePieces(categories: Category[], size: { width: number, height: number } = PICTURE): Rect[] {
  return layFlat(categories).map((box) => ({ x: box.left / 100 * size.width, y: box.top / 100 * size.height, width: box.width / 100 * size.width, height: box.height / 100 * size.height }))
}

/** A picture of the given size fitted into a box and centred there, the way the board shows a garment. */
export function fitInside(box: Rect, width: number, height: number): Rect {
  if (!(width > 0) || !(height > 0)) return { x: box.x + box.width / 2, y: box.y + box.height / 2, width: 0, height: 0 }
  const scale = Math.min(box.width / width, box.height / height)
  return { x: box.x + (box.width - width * scale) / 2, y: box.y + (box.height - height * scale) / 2, width: width * scale, height: height * scale }
}

/** What a file system does not take in a name: its own signs, and whatever cannot be seen. */
const unfit = (sign: string): boolean => '\\/:*?"<>|'.includes(sign) || sign.codePointAt(0)! < 32 || sign === '\u007f'
/**
 * The name of the file: that of the outfit, or the day for a look that has no name yet. Windows takes no name that ends in a dot or a space,
 * and a very long one gets in the way wherever it is shown.
 */
export function pictureFileName(name: string, day: string): string {
  const plain = Array.from(name, (sign) => unfit(sign) ? ' ' : sign).join('').replace(/\s+/g, ' ').trim()
  const clean = Array.from(plain).slice(0, 40).join('').replace(/^[. ]+|[. ]+$/g, '')
  return `${clean || `搭配-${day}`}.jpg`
}
