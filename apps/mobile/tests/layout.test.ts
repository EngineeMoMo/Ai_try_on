import { describe, expect, it } from 'vitest'
import { layFlat, type Box } from '../src/domain/flatlay'
import type { Category } from '../src/domain/schema'

const overlap = (a: Box, b: Box) => Math.min(a.left + a.width, b.left + b.width) - Math.max(a.left, b.left) > 0.01 && Math.min(a.top + a.height, b.top + b.height) - Math.max(a.top, b.top) > 0.01

describe('平铺一套搭配', () => {
  const KINDS: Category[] = ['tops', 'bottoms', 'one-pieces', 'outerwear', 'shoes', 'bags', 'accessories']
  it('任何组合都摆在画面里、互不遮挡，每件都有位置', () => {
    const looks: Category[][] = [[], ...KINDS.map((kind) => [kind])]
    for (let mask = 1; mask < 1 << KINDS.length; mask++) looks.push(KINDS.filter((_, at) => mask & (1 << at)))
    looks.push(Array<Category>(12).fill('accessories'), Array<Category>(5).fill('tops'), [...KINDS, ...KINDS].slice(0, 12))
    for (const look of looks) {
      const boxes = layFlat(look), name = look.join('+')
      expect(boxes, name).toHaveLength(look.length)
      for (const box of boxes) {
        expect(box.width, name).toBeGreaterThan(8); expect(box.height, name).toBeGreaterThan(8)
        expect(box.left, name).toBeGreaterThanOrEqual(0); expect(box.top, name).toBeGreaterThanOrEqual(0)
        expect(box.left + box.width, name).toBeLessThanOrEqual(100.01); expect(box.top + box.height, name).toBeLessThanOrEqual(100.01)
      }
      boxes.forEach((a, at) => boxes.slice(at + 1).forEach((b) => expect(overlap(a, b), name).toBe(false)))
    }
  })
  it('位置按传入的顺序给出：衬衫在左，裤子在中间，鞋在右', () => {
    const [shoes, top, trousers] = layFlat(['shoes', 'tops', 'bottoms'])
    expect(top!.left).toBeLessThan(trousers!.left); expect(trousers!.left).toBeLessThan(shoes!.left)
  })
})
