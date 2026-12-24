import { describe, expect, it } from 'vitest'
import { defaultState, type Category, type Garment, type WardrobeState } from '../src/domain/schema'
import { conditions } from '../src/domain/conditions'
import { colorCompatibility, garmentScore, rankGarments, suggestOutfit } from '../src/domain/recommend'

const TODAY = '2026-11-18'
let counter = 0
function garment(category: Category, name: string, color: string, patch: Partial<Garment> = {}): Garment {
  const id = `g-${++counter}`
  return {
    id, name, category, mediaId: null, color, colorHex: '#888888', seasons: ['春', '夏', '秋', '冬'], occasions: ['通勤'],
    availability: 'ready', collection: 'owned', shoppingStatus: 'purchased', brand: '', size: '', price: null, location: '', note: '',
    productUrl: '', catalogId: '', accessory: 'other', cutout: null, tags: [], favorite: false, createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z', ...patch,
  }
}
function wardrobe(garments: Garment[], temperature = 18): WardrobeState {
  const s = defaultState()
  s.settings = { ...s.settings, season: '秋', seasonSetOn: TODAY, occasion: '通勤', temperature, temperatureSetOn: TODAY }
  s.garments = garments
  return s
}
const wear = (s: WardrobeState, date: string, ids: string[]) => s.wearLogs.push({ id: `w-${s.wearLogs.length}`, date, outfitId: 'o', garmentIds: ids, planId: null })
const names = (s: WardrobeState, offset = 0) => suggestOutfit(s, offset, TODAY).garments.map((g) => g.name)

describe('颜色规则', () => {
  const g = (color: string) => garment('tops', color, color)
  it('中性色与任何颜色都搭；同色和大地色较稳；已知冲突扣分；未知颜色不表态', () => {
    expect(colorCompatibility(g('白色'), g('红色'))).toBe(2)
    expect(colorCompatibility(g('蓝色'), g('蓝色'))).toBe(1)
    expect(colorCompatibility(g('棕色'), g('绿色'))).toBe(1)
    expect(colorCompatibility(g('红色'), g('绿色'))).toBe(-3)
    expect(colorCompatibility(g('绿色'), g('红色'))).toBe(-3)
    expect(colorCompatibility(g('蓝色'), g('绿色'))).toBe(0)
    expect(colorCompatibility(g('青色'), g('红色'))).toBe(0)
  })
})

describe('每日搭配推荐', () => {
  it('红上衣配绿裤会避开，改选中性色下装', () => {
    const s = wardrobe([garment('tops', '红上衣', '红色'), garment('bottoms', '绿裤', '绿色', { favorite: true }), garment('bottoms', '白裤', '白色')])
    expect(names(s)).toEqual(['红上衣', '白裤'])
  })
  it('洗护、收起、想买和不应季的衣物不会被推荐', () => {
    const s = wardrobe([
      garment('tops', '可穿上衣', '白色'), garment('tops', '洗护中', '白色', { availability: 'laundry' }), garment('tops', '已收起', '白色', { availability: 'stored' }),
      garment('tops', '想买', '白色', { collection: 'wishlist' }), garment('tops', '夏季', '白色', { seasons: ['夏'] }), garment('bottoms', '长裤', '黑色'),
    ])
    for (let offset = 0; offset < 6; offset++) expect(names(s, offset)).toEqual(['可穿上衣', '长裤'])
  })
  it('刚穿过的衣物让位给别的，隔了很久不穿的衣物优先', () => {
    const s = wardrobe([garment('tops', '昨天穿的', '白色'), garment('tops', '好久没穿', '白色'), garment('bottoms', '长裤', '黑色', { createdAt: '2026-11-15T00:00:00.000Z' })])
    wear(s, '2026-11-17', [s.garments[0]!.id]); wear(s, '2026-08-01', [s.garments[1]!.id])
    const result = suggestOutfit(s, 0, TODAY)
    expect(result.garments.map((g) => g.name)).toEqual(['好久没穿', '长裤'])
    expect(result.highlights.some((h) => h.includes('好久没穿') && h.includes('没穿'))).toBe(true)
  })
  it('“换一套”依次走遍不同组合，不重复直到轮完', () => {
    const s = wardrobe([garment('tops', '上衣A', '白色'), garment('tops', '上衣B', '灰色'), garment('bottoms', '裤A', '黑色'), garment('bottoms', '裤B', '米色'), garment('one-pieces', '连衣裙', '蓝色')])
    const seen = new Set(Array.from({ length: 5 }, (_, offset) => names(s, offset).join('+')))
    expect(seen.size).toBe(5)
    expect(names(s, 5)).toHaveLength(names(s, 0).length) // Wraps around instead of failing.
  })
  it('只有一种组合时，换一套轮换配饰而不是原地不动', () => {
    const s = wardrobe([garment('tops', '上衣', '白色'), garment('bottoms', '裤', '黑色'), garment('shoes', '鞋A', '白色'), garment('shoes', '鞋B', '黑色')])
    expect(names(s, 0)).not.toEqual(names(s, 1))
  })
  it('气温≤20℃加外套，更热则不加；太冷却没有外套时如实说明', () => {
    const items = () => [garment('tops', '上衣', '白色'), garment('bottoms', '裤', '黑色'), garment('outerwear', '风衣', '米色')]
    expect(names(wardrobe(items(), 15))).toContain('风衣')
    expect(names(wardrobe(items(), 27))).not.toContain('风衣')
    const cold = suggestOutfit(wardrobe([garment('tops', '上衣', '白色'), garment('bottoms', '裤', '黑色')], 8), 0, TODAY)
    expect(cold.highlights.some((h) => h.includes('没有可穿的外套'))).toBe(true)
  })
  it('连衣裙可以单独成套，且不要求上下装', () => {
    const result = suggestOutfit(wardrobe([garment('one-pieces', '连衣裙', '蓝色')]), 0, TODAY)
    expect(result.garments.map((g) => g.name)).toEqual(['连衣裙'])
    expect(result.incomplete).toBe(false)
  })
  it('只有上装时给出不完整的提示，衣橱为空时给空结果', () => {
    const partial = suggestOutfit(wardrobe([garment('tops', '上衣', '白色')]), 0, TODAY)
    expect(partial.garments).toHaveLength(1)
    expect(partial.incomplete).toBe(true)
    const empty = suggestOutfit(wardrobe([]), 0, TODAY)
    expect(empty).toMatchObject({ garments: [], incomplete: true, highlights: [] })
    expect(empty.reason).toContain('先添加')
  })
  it('说明最多三条，且是真实依据', () => {
    const s = wardrobe([garment('tops', '白上衣', '白色'), garment('bottoms', '蓝裤', '蓝色'), garment('outerwear', '风衣', '米色')], 12)
    const { highlights } = suggestOutfit(s, 0, TODAY)
    expect(highlights.length).toBeLessThanOrEqual(3)
    expect(highlights.length).toBeGreaterThan(0)
  })
  it('结果稳定：同样的数据和偏移每次一样', () => {
    const s = wardrobe(Array.from({ length: 6 }, (_, i) => garment(i % 2 ? 'tops' : 'bottoms', `衣${i}`, '白色')))
    expect(names(s, 2)).toEqual(names(s, 2))
  })
})

describe('评分', () => {
  it('场景、季节、喜欢加分；近期穿过扣分，扣分随时间减轻', () => {
    const s = wardrobe([garment('tops', 'a', '白色', { occasions: ['通勤'], favorite: true }), garment('tops', 'b', '白色', { occasions: ['运动'] })])
    const ctx = (worn = new Map<string, string>()) => ({ state: s, today: TODAY, worn, now: conditions(s.settings, TODAY) })
    expect(garmentScore(ctx(), s.garments[0]!)).toBeGreaterThan(garmentScore(ctx(), s.garments[1]!))
    const score = (date: string) => garmentScore(ctx(new Map([[s.garments[0]!.id, date]])), s.garments[0]!)
    expect(score('2026-11-18')).toBeLessThan(score('2026-11-17'))
    expect(score('2026-11-17')).toBeLessThan(score('2026-11-15'))
    expect(score('2026-11-15')).toBeLessThan(score('2026-11-11'))
    expect(score('2026-11-11')).toBeLessThan(score('2026-10-01')) // Long-rested pieces get a bonus.
  })
  it('rankGarments 只含可穿且应季的已有衣物', () => {
    const s = wardrobe([garment('tops', 'ok', '白色'), garment('tops', '洗护', '白色', { availability: 'laundry' }), garment('tops', '想买', '白色', { collection: 'wishlist' })])
    expect(rankGarments(s, TODAY).map((g) => g.name)).toEqual(['ok'])
  })
})
