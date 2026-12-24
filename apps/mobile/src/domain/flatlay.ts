import type { Category } from './schema'

export interface Box { left: number, top: number, width: number, height: number }
/** The board has up to three columns, like clothes laid out on a bed: what goes on top, what goes below it, and the small things. */
const COLUMN: Record<Category, 0 | 1 | 2> = { outerwear: 0, tops: 0, 'one-pieces': 1, bottoms: 1, shoes: 2, bags: 2, accessories: 2 }
const SHARE = [38, 33, 23]
const EDGE = 4, GAP = 3

/**
 * Where every piece of an outfit lies, in percent of the board, in the order given. No two boxes overlap: a photo without a cut-out lets
 * whatever is under it show through.
 */
export function layFlat(categories: Category[]): Box[] {
  const columns = ([0, 1, 2] as const).map((column) => categories.map((category, index) => ({ category, index })).filter((piece) => COLUMN[piece.category] === column))
  const used = columns.filter((column) => column.length)
  if (!used.length) return []
  const share = (column: typeof used[number]) => SHARE[COLUMN[column[0]!.category]]! * (column.length > 3 ? 1.35 : 1)
  // One or two columns are not stretched over the whole board; they stay together in the middle.
  const total = used.reduce((sum, column) => sum + share(column), 0), free = 100 - 2 * EDGE - GAP * (used.length - 1), scale = Math.min(free / total, 1.3)
  let left = (100 - total * scale - GAP * (used.length - 1)) / 2
  const boxes: Box[] = []
  for (const column of used) {
    const width = share(column) * scale, across = column.length > 3 ? 2 : 1, rows = Math.ceil(column.length / across)
    const cell = (width - GAP * (across - 1)) / across, height = (100 - 2 * EDGE - GAP * (rows - 1)) / rows
    column.forEach((piece, at) => { boxes[piece.index] = { left: left + (at % across) * (cell + GAP), top: EDGE + Math.floor(at / across) * (height + GAP), width: cell, height } })
    left += width + GAP
  }
  return boxes
}
