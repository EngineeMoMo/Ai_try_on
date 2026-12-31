import { describe, expect, it } from 'vitest'
import { CATALOG_GARMENTS } from '../src/domain/catalog'
import { demoState } from '../src/domain/demo'
import { hiddenBy, high, low, showsUnder, tall } from '../src/domain/placing'
import type { Garment } from '../src/domain/schema'
import { SLOTS, slotOf } from '../src/domain/studio'
import { inWords } from '../src/domain/words'

const piece = (id: string): Garment => CATALOG_GARMENTS.find((one) => one.id === `catalog-${id}`)!
const coats = CATALOG_GARMENTS.filter((one) => one.category === 'outerwear')
/** How wide the opening is at a height on the figure, between its two edges. */
function width(points: Array<[number, number]>, y: number): number {
  const across: number[] = []
  points.forEach(([x1, y1], at) => { const [x2, y2] = points[(at + 1) % points.length]!; if ((y1 <= y) !== (y2 <= y)) across.push(x1 + (x2 - x1) * (y - y1) / (y2 - y1)) })
  return Math.max(...across) - Math.min(...across)
}

describe('衣服挂在人台的什么地方', () => {
  it('内置款式按衣长挂：风衣比西装长，西装比短羽绒服长；自己的衣服用部位的框', () => {
    expect(low('outer', piece('beige-trench'))).toBeGreaterThan(low('outer', piece('navy-blazer')) + 10)
    expect(low('outer', piece('navy-blazer'))).toBeGreaterThan(low('outer', piece('cream-puffer')))
    const own = { ...demoState().garments.find((one) => one.category === 'outerwear')!, catalogId: '' }
    expect([high('outer', own), tall('outer', own), low('outer', own)]).toEqual([13, 41, 54])
  })
  it('外套里面的连衣裙：裙子从外套下摆开始整个露出来，袖口不从外套旁边露出来', () => {
    for (const coat of coats) {
      const places = showsUnder('dress', coat)!, hem = low('outer', coat)
      for (let y = 25; y < hem - 4; y += 1) expect(width(places, y), `${coat.name} ${y}`).toBeCloseTo(37.4, 1)
      for (const y of [hem + 0.5, 80, 95]) expect(width(places, y), `${coat.name} ${y}`).toBeCloseTo(78, 0)
    }
    expect(width(showsUnder('top', coats[0]!)!, 60)).toBeCloseTo(39, 1) // The hem of a shirt shows, its sleeves do not.
    for (const slot of SLOTS) if (slot !== 'top' && slot !== 'dress') expect(showsUnder(slot, coats[0]!), slot).toBeUndefined()
  })
  it('外套盖住哪些：上装和连衣裙总是，下装只在露出来的不到三分之一时，别的都不算', () => {
    const hidden = (coat: string) => CATALOG_GARMENTS.filter((one) => slotOf(one) === 'bottom' && hiddenBy(piece(coat), one)).map((one) => one.name).sort()
    expect(hidden('beige-trench')).toEqual(['孔雀蓝百褶长裙', '浅蓝牛仔短裤', '焦糖色排扣半裙'].sort())
    expect(hidden('navy-blazer')).toEqual([]); expect(hidden('cream-puffer')).toEqual([])
    for (const one of CATALOG_GARMENTS) {
      if (one.category === 'tops' || one.category === 'one-pieces') expect(hiddenBy(piece('cream-puffer'), one), one.name).toBe(true)
      if (['shoes', 'bags', 'accessories', 'outerwear'].includes(one.category)) expect(hiddenBy(piece('beige-trench'), one), one.name).toBe(false)
    }
  })
})

it('几样东西连成一句话', () => {
  expect([[], ['上装'], ['上装', '下装'], ['外套', '上装', '下装']].map((words) => inWords(words))).toEqual(['', '上装', '上装和下装', '外套、上装和下装'])
})
