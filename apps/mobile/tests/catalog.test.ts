import { readdirSync, readFileSync, statSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { borrowCatalog, CATALOG, CATALOG_GARMENTS, CATALOG_PICTURES, catalogItem, isCatalogId, keptPiece, withCatalog } from '../src/domain/catalog'
import { CATEGORIES, defaultState, garmentSchema, mediaSchema, SEASONS, type Garment } from '../src/domain/schema'
import { conditions } from '../src/domain/conditions'
import { cutoutsOf, isCurrentCutout, isFormerCutout, maybeFormerCutout, printOf } from '../src/domain/pictureHistory'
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
  it('每一件都有原图和抠图两张，图片文件夹里没有多余的；原图是不透明的照片，抠图是透明底，全部加起来不到 3 MB（离线时也要能用）。文件名和以前画的那批图不重名：旧版本存下的图不会被当成新的', () => {
    expect(CATALOG.flatMap((item) => [item.photo, item.image]).map((path) => path.split('/').pop()).sort()).toEqual([...files].sort())
    for (const item of CATALOG) expect([item.photo, item.image]).toEqual([`/static/catalog/${item.id.replace('catalog-', '')}-photo.webp`, `/static/catalog/${item.id.replace('catalog-', '')}-cut.webp`])
    for (const file of files) {
      const bytes = readFileSync(FOLDER + file), cut = file.endsWith('-cut.webp')
      expect(`${file} ${bytes.toString('latin1', 0, 4)} ${bytes.toString('latin1', 8, 12)}`).toBe(`${file} RIFF WEBP`)
      const transparent = bytes.toString('latin1', 12, 16) === 'VP8X' && (bytes[20]! & 0x10) === 0x10
      expect(transparent, `${file} ${cut ? 'has' : 'has no'} alpha channel`).toBe(cut)
    }
    expect(files.reduce((sum, file) => sum + statSync(FOLDER + file).size, 0)).toBeLessThan(3 * 1024 * 1024)
  })
  it('每一件既是照片也带着抠好的图：衣橱里显示抠图，看大图时两张都能看，试穿时发抠图', () => {
    for (const [index, garment] of CATALOG_GARMENTS.entries()) {
      const item = CATALOG[index]!, photo = CATALOG_PICTURES.find((picture) => picture.id === garment.mediaId), cut = CATALOG_PICTURES.find((picture) => picture.id === garment.cutout?.mediaId)
      expect([photo?.kind, photo?.storage, photo?.path], item.name).toEqual(['garment', 'bundled', item.photo])
      expect([cut?.kind, cut?.storage, cut?.path], item.name).toEqual(['cutout', 'bundled', item.image])
      expect(garment.cutout).toMatchObject({ enabled: true, tryOn: true, checked: true, quality: 'good' })
    }
    expect(CATALOG_PICTURES).toHaveLength(CATALOG.length * 2)
    expect(new Set(CATALOG_PICTURES.map((picture) => picture.id)).size).toBe(CATALOG_PICTURES.length)
  })
  it('上装、连衣裙和外套知道自己有多长、肩线在哪里，下装只知道多长，鞋、包和配饰都没有：人台按这两个数来挂', () => {
    for (const item of CATALOG) {
      const hung = ['tops', 'one-pieces', 'outerwear'].includes(item.category), worn = hung || item.category === 'bottoms'
      expect(item.reach !== undefined, item.name).toBe(worn)
      expect(!!item.shoulders, item.name).toBe(hung)
      if (worn) { expect(item.reach, item.name).toBeGreaterThan(0.2); expect(item.reach, item.name).toBeLessThan(0.75) }
      if (hung) expect(item.shoulders, item.name).toBeLessThan(0.2)
    }
    const of = (slug: string) => catalogItem(`catalog-${slug}`)!
    expect(of('beige-trench').reach!).toBeGreaterThan(of('navy-blazer').reach!)
    expect(of('denim-shorts').reach!).toBeLessThan(of('straight-jeans').reach!)
    expect(of('black-turtleneck').shoulders!).toBeGreaterThan(of('white-tee').shoulders!)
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

describe('内置款式：从前发过的每一版抠图都记着，靠它认出衣橱里存着的旧图', () => {
  it('每一件记着的最后一版就是现在这张。换了图就在末尾加上新的，前面的不能删', () => {
    for (const item of CATALOG) { const now = printOf(readFileSync(FOLDER + item.image.split('/').pop())); expect(isCurrentCutout(item.id, now), `${item.id}：在 src/domain/pictureHistory.ts 这一件的末尾加上 ${now}`).toBe(true) }
    expect(CATALOG.flatMap((item) => cutoutsOf(item.id)).length).toBeGreaterThanOrEqual(77)
    for (const item of CATALOG) for (const print of cutoutsOf(item.id)) expect(print, item.id).toMatch(/^\d{4,6}:[0-9a-f]{12}$/)
  })
  it('认得出第一版画的图；现在这张、别的款式的图、自己的图都不算旧图', () => {
    const drawn = printOf(readFileSync(fileURLToPath(new URL('./fixtures/former-cutouts/black-slip-dress.webp', import.meta.url)))), now = cutoutsOf('catalog-black-slip-dress').at(-1)!
    expect([isFormerCutout('catalog-black-slip-dress', drawn), isFormerCutout('catalog-black-slip-dress', now), isFormerCutout('catalog-red-dress', drawn), isFormerCutout('catalog-black-slip-dress', '11188:000000000000'), isFormerCutout('', drawn)]).toEqual([true, false, false, false, false])
    expect([maybeFormerCutout('catalog-black-slip-dress', 11188), maybeFormerCutout('catalog-black-slip-dress', 1118), maybeFormerCutout('catalog-black-slip-dress', Number(now.split(':')[0])), maybeFormerCutout('', 11188)]).toEqual([true, false, false, false])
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
