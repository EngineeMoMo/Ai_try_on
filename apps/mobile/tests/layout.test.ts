import { describe, expect, it } from 'vitest'
import { layFlat, type Box } from '../src/domain/flatlay'
import { lightness, MAX_STRIPS, stripsOf } from '../src/domain/strips'
import { CATALOG_GARMENTS } from '../src/domain/catalog'
import type { Category, Garment } from '../src/domain/schema'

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

describe('衣杆上的色条', () => {
  const many = (count: number): Garment[] => Array.from({ length: count }, (_, at) => ({ ...CATALOG_GARMENTS[at % CATALOG_GARMENTS.length]!, id: `g${at}` }))
  it('同类放在一起，同类里由浅到深；选中的有标记；颜色就是衣服的颜色', () => {
    const strips = stripsOf([...CATALOG_GARMENTS], ['catalog-red-dress'])
    const kinds = strips.map((s) => CATALOG_GARMENTS.find((g) => g.id === s.id)!.category)
    expect(kinds.filter((kind, at) => kind !== kinds[at - 1])).toEqual(['tops', 'bottoms', 'one-pieces', 'outerwear', 'shoes', 'bags', 'accessories'])
    const tops = strips.filter((_, at) => kinds[at] === 'tops').map((s) => lightness(s.color))
    expect(tops).toEqual([...tops].sort((a, b) => b - a))
    expect(strips.filter((s) => s.on).map((s) => s.color)).toEqual(['#C23F42'])
  })
  it('衣服再多也不会画成看不见的细线，选中的那件一定在', () => {
    const garments = many(900), strips = stripsOf(garments, ['g899'])
    expect(strips).toHaveLength(MAX_STRIPS)
    expect(strips.find((s) => s.id === 'g899')?.on).toBe(true)
    expect(stripsOf(garments.slice(0, 30))).toHaveLength(30)
  })
  it('不改动传入的列表', () => {
    const garments = many(5), before = garments.map((g) => g.id)
    stripsOf(garments); expect(garments.map((g) => g.id)).toEqual(before)
  })
})
