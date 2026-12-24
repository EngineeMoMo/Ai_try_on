import { readdirSync, readFileSync, statSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { borrowCatalog, CATALOG, CATALOG_GARMENTS, CATALOG_PICTURES, catalogItem, isCatalogId, keptPiece, withCatalog } from '../src/domain/catalog'
import { CATEGORIES, defaultState, garmentSchema, mediaSchema, SEASONS, type Garment } from '../src/domain/schema'
import { conditions } from '../src/domain/conditions'
import { inSeason } from '../src/domain/stats'
import { pickable, randomLook } from '../src/domain/studio'

const FOLDER = fileURLToPath(new URL('../src/static/catalog/', import.meta.url))
const files = readdirSync(FOLDER)

describe('内置款式：目录本身', () => {
  it('编号不能改也不能重用：加进衣橱的衣物靠它认回原来的款式', () => {
    expect(CATALOG.map((item) => item.id.replace('catalog-', ''))).toEqual([
      'white-tee', 'breton-tee', 'stripe-shirt', 'oat-knit', 'green-hoodie', 'black-turtleneck', 'wine-cardigan', 'pink-polo',
      'straight-jeans', 'khaki-chinos', 'charcoal-slacks', 'grey-joggers', 'teal-pleats', 'caramel-skirt', 'denim-shorts',
      'navy-tea-dress', 'black-slip-dress', 'red-dress', 'sage-shirt-dress', 'navy-blazer', 'beige-trench', 'cream-puffer',
      'white-sneakers', 'brown-boots', 'canvas-tote', 'caramel-bag', 'plaid-scarf', 'mustard-beanie',
    ])
    expect(new Set(CATALOG.map((item) => item.name)).size).toBe(CATALOG.length)
  })
  it('每一件都有图片，图片文件夹里也没有多余的；它们都是透明底的 WebP，全部加起来不到 1.5 MB（离线时也要能用）', () => {
    expect(CATALOG.map((item) => item.image.split('/').pop()).sort()).toEqual([...files].sort())
    for (const file of files) {
      const bytes = readFileSync(FOLDER + file)
      expect(`${file} ${bytes.toString('latin1', 0, 4)} ${bytes.toString('latin1', 8, 16)}`).toBe(`${file} RIFF WEBPVP8X`)
      expect(bytes[20]! & 0x10, `${file} has an alpha channel`).toBe(0x10)
    }
    expect(files.reduce((sum, file) => sum + statSync(FOLDER + file).size, 0)).toBeLessThan(1.5 * 1024 * 1024)
  })
  it('都是合格的衣物和图片记录，中英文搜索词齐全', () => {
    for (const garment of CATALOG_GARMENTS) expect(garmentSchema.safeParse(garment).success, garment.name).toBe(true)
    for (const picture of CATALOG_PICTURES) expect(mediaSchema.safeParse(picture).success, picture.name).toBe(true)
    for (const item of CATALOG) { expect(item.search.zh, item.name).toMatch(/[一-鿿]/); expect(item.search.en, item.name).toMatch(/^[a-z0-9 -]+$/) }
  })
  it('每个类别都有，每个季节都凑得出一整套', () => {
    for (const category of CATEGORIES) expect(CATALOG.some((item) => item.category === category.id), category.label).toBe(true)
    for (const season of SEASONS) for (const kind of ['tops', 'bottoms', 'shoes']) expect(CATALOG_GARMENTS.some((g) => g.category === kind && inSeason(g, season)), `${season} ${kind}`).toBe(true)
  })
})

describe('内置款式：和自己的衣橱', () => {
  const own = (over: Partial<Garment>): Garment => ({ ...structuredClone(CATALOG_GARMENTS[0]!), id: 'mine', catalogId: '', name: '我的 T 恤', collection: 'owned', ...over })
  it('只是挂在旁边看看，不会写进衣橱', () => {
    const state = defaultState()
    expect(withCatalog(state).garments).toHaveLength(CATALOG.length)
    expect(borrowCatalog(state).garments.every((g) => g.collection === 'owned')).toBe(true)
    expect(state.garments).toHaveLength(0)
    expect(CATALOG_GARMENTS.every((g) => g.collection === 'wishlist')).toBe(true)
  })
  it('认得出已经留下的那件；留下后搭配台不再把同一件显示两次', () => {
    const state = defaultState(), kept = own({ catalogId: 'catalog-white-tee' })
    state.garments.push(kept)
    expect(keptPiece(state.garments, 'catalog-white-tee')?.id).toBe('mine')
    expect(keptPiece(state.garments, 'catalog-oat-knit')).toBeUndefined()
    const shown = pickable(state, true, true).map((g) => g.id)
    expect(shown).toContain('mine'); expect(shown).not.toContain('catalog-white-tee'); expect(shown).toContain('catalog-oat-knit')
  })
  it('没有选“内置款式”时，搭配台只有自己的衣服', () => {
    const state = defaultState(); state.garments.push(own({}))
    expect(pickable(state, true, false).map((g) => g.id)).toEqual(['mine'])
  })
  it('空衣橱也能随机出一整套，用的都是内置款式', () => {
    const look = Object.values(randomLook(defaultState(), 0, undefined, true)).filter(Boolean) as string[]
    expect(look.length).toBeGreaterThanOrEqual(2)
    expect(look.every(isCatalogId)).toBe(true)
    const season = conditions(defaultState().settings).season
    expect(look.every((id) => catalogItem(id)!.seasons.includes(season))).toBe(true)
  })
})
