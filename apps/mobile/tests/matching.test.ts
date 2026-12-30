import { describe, expect, it } from 'vitest'
import { CATALOG_GARMENTS, catalogGarment, catalogItem } from '../src/domain/catalog'
import { goesWith } from '../src/domain/matching'
import { planned } from '../src/domain/outfits'
import { defaultState, type Garment, type WardrobeState } from '../src/domain/schema'

const WINTER = '2026-12-23', SUMMER = '2026-07-15'
const piece = (slug: string, over: Partial<Garment> = {}): Garment => ({ ...catalogGarment(catalogItem(`catalog-${slug}`)!), id: `own-${slug}`, catalogId: '', collection: 'owned', ...over })
const state = (garments: Garment[] = []): WardrobeState => { const s = defaultState(); s.garments = garments; s.settings = { ...s.settings, occasion: '通勤' }; return s }
const kinds = (items: ReturnType<typeof goesWith>) => items.map((item) => item.category)

describe('内置款式里搭得上的几件', () => {
  it('缺的部位先补上，同一类不会排成一排', () => {
    const shirt = piece('stripe-shirt'), items = goesWith(state([shirt]), [shirt], 5, WINTER)
    expect(items).toHaveLength(5); expect(new Set(kinds(items)).size).toBe(5)
    expect(kinds(items)[0]).toBe('bottoms')
  })
  it('穿连衣裙时不再推荐上装和下装；穿上装和裤子时不推荐连衣裙', () => {
    const dress = piece('navy-tea-dress'), withDress = goesWith(state([dress]), [dress], 20, SUMMER)
    expect(kinds(withDress)).not.toContain('tops'); expect(kinds(withDress)).not.toContain('bottoms')
    const set = [piece('white-tee'), piece('straight-jeans')]
    expect(kinds(goesWith(state(set), set, 20, SUMMER))).not.toContain('one-pieces')
  })
  it('只给当季的；天热时不推荐外套', () => {
    const tee = piece('white-tee')
    const summer = goesWith(state([tee]), [tee], 28, SUMMER), winter = goesWith(state([tee]), [tee], 28, WINTER)
    expect(summer.every((item) => item.seasons.includes('夏'))).toBe(true); expect(kinds(summer)).not.toContain('outerwear')
    expect(winter.every((item) => item.seasons.includes('冬'))).toBe(true); expect(kinds(winter)).toContain('outerwear')
  })
  it('已经留下的款式、这一套里已有的都不再出现', () => {
    const shirt = piece('stripe-shirt'), kept = piece('caramel-bag', { id: 'kept', catalogId: 'catalog-caramel-bag', collection: 'wishlist' })
    expect(goesWith(state([shirt]), [shirt], 28, WINTER).map((i) => i.id)).toContain('catalog-caramel-bag')
    expect(goesWith(state([shirt, kept]), [shirt], 28, WINTER).map((i) => i.id)).not.toContain('catalog-caramel-bag')
    const boots = CATALOG_GARMENTS.find((g) => g.id === 'catalog-brown-boots')!
    expect(goesWith(state(), [boots], 28, WINTER).map((i) => i.id)).not.toContain('catalog-brown-boots')
  })
  it('没有搭配时也能给出几件，不出错', () => { expect(goesWith(state(), [], 4, WINTER)).toHaveLength(4) })
})

describe('日程条上的一天', () => {
  it('给出安排的名字和要穿的颜色；没有安排、搭配或衣物已删除时是空的', () => {
    const shirt = piece('stripe-shirt'), slacks = piece('charcoal-slacks'), s = state([shirt, slacks])
    s.outfits = [{ id: 'o', name: '去上班', garmentIds: ['own-stripe-shirt', 'own-charcoal-slacks', 'gone'], occasion: '通勤', note: '', createdAt: '2026-12-01T00:00:00.000Z' }]
    s.plans = [{ id: 'p', date: WINTER, outfitId: 'o', occasion: '通勤', note: '' }, { id: 'q', date: '2026-12-24', outfitId: 'gone', occasion: '日常', note: '' }]
    expect(planned(s, WINTER)).toEqual({ names: ['去上班'], colors: [shirt.colorHex, slacks.colorHex] })
    expect(planned(s, '2026-12-24')).toEqual({ names: [], colors: [] })
    expect(planned(s, '2026-12-25')).toEqual({ names: [], colors: [] })
  })
})
