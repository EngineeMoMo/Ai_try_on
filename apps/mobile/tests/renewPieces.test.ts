import { readFileSync } from 'node:fs'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { catalogGarment, catalogItem, finishedCutout } from '../src/domain/catalog'
import { defaultState, type Garment, type MediaAsset } from '../src/domain/schema'

/** What this device keeps, what the app hands out (a path that is not here is the file of today), and what was asked of the two. */
const stored = new Map<string, Uint8Array>(), handedOut = new Map<string, Uint8Array>(), read: string[] = [], storage = new Map<string, string>()
let next = 0, noRoomFor = '', meanwhile: (() => void) | undefined
const today = (path: string) => new Uint8Array(readFileSync(new URL(`../src${path}`, import.meta.url)))
const given = (path: string) => handedOut.get(path) ?? today(path)
/** The dress and the slacks as the first version of the app drew them. */
const drawn = (slug: string) => new Uint8Array(readFileSync(new URL(`./fixtures/former-cutouts/${slug}.webp`, import.meta.url)))
const blob = (bytes: Uint8Array) => new Blob([bytes as BlobPart], { type: 'image/webp' })
const keep = (kind: MediaAsset['kind'], bytes: Uint8Array, name: string): MediaAsset => {
  const id = `media-${++next}`
  stored.set(id, bytes)
  return { id, kind, storage: 'indexeddb', path: id, mime: 'image/webp', size: bytes.length, createdAt: '2026-12-24T00:00:00.000Z', name }
}
vi.mock('../src/platform/media', () => ({
  isApp: () => false, setBlobFallback: () => undefined, listStoredIds: async () => [...stored.keys()],
  readLocalBlob: async (asset: MediaAsset) => { read.push(asset.id); const bytes = stored.get(asset.id); return bytes ? blob(bytes) : null },
  readBlob: async (asset: MediaAsset) => { read.push(asset.path); return blob(given(asset.path)) },
  copyBundled: async (photo: MediaAsset, cut: MediaAsset) => {
    if (noRoomFor && photo.path.includes(noRoomFor)) throw new Error('照片没有保存，可能是空间不足。')
    const fresh = { photo: keep('garment', given(photo.path), photo.name), cutout: keep('cutout', given(cut.path), cut.name) }
    meanwhile?.()
    return fresh
  },
  removeMedia: async (asset: MediaAsset) => { stored.delete(asset.id) }, removeStoredBlob: async (id: string) => { stored.delete(id) },
}))
const { wardrobe } = await import('../src/stores/wardrobe')
const { holdPictures, renewPieces } = await import('../src/stores/catalog')

beforeEach(() => {
  if (wardrobe.ui.demo) wardrobe.endDemo()
  stored.clear(); handedOut.clear(); storage.clear(); read.length = 0; noRoomFor = ''; meanwhile = undefined
  vi.stubGlobal('uni', { getStorageSync: (key: string) => storage.get(key) ?? '', setStorageSync: (key: string, value: string) => storage.set(key, value), removeStorageSync: (key: string) => storage.delete(key) })
  wardrobe.ui.data = defaultState(); wardrobe.ui.initialized = true; wardrobe.ui.loadingError = ''; wardrobe.ui.notice = ''
})

/** A built-in piece as it was kept: with the photo and the cut-out of that day, and the colour of that picture. */
async function kept(slug: string, cut: Uint8Array, over: Partial<Garment> = {}): Promise<Garment> {
  const item = catalogItem(`catalog-${slug}`)!, photo = keep('garment', new Uint8Array(500).fill(7), item.name), cutout = keep('cutout', cut, `${item.name}-抠图`)
  const garment: Garment = { ...catalogGarment(item), id: `garment-${slug}`, mediaId: photo.id, colorHex: '#2B2C34', note: '从内置款式加入。', createdAt: '2026-12-24T01:00:00.000Z', updatedAt: '2026-12-24T01:00:00.000Z', ...over, cutout: { ...finishedCutout(cutout.id), ...over.cutout, mediaId: cutout.id } }
  await wardrobe.adopt([garment], [photo, cutout])
  return structuredClone(one(slug))
}
const one = (slug: string) => JSON.parse(JSON.stringify(wardrobe.ui.data.garments.find((g) => g.id === `garment-${slug}`)!)) as Garment
const bytesOf = (id: string | null | undefined) => stored.get(id ?? '')
/** It has the photo and the cut-out that the app comes with today. */
function expectToday(slug: string) {
  expect(bytesOf(one(slug).mediaId)).toEqual(today(`/static/catalog/${slug}-photo.webp`)); expect(bytesOf(one(slug).cutout?.mediaId)).toEqual(today(`/static/catalog/${slug}-cut.webp`))
}
/** Nothing is stored that no record names, and every record has its file. */
const expectTidy = () => expect([...stored.keys()].sort()).toEqual(wardrobe.ui.data.media.map((m) => m.id).sort())

describe('以前留下的内置款式换成现在的图', () => {
  it('照片和抠图一起换，旧的两张从本机删掉；名字、价格、标签、备注、收藏、日期和用到它的搭配都不变', async () => {
    const before = await kept('black-slip-dress', drawn('black-slip-dress'), { name: '年会穿的', price: 399, tags: ['年会'], note: '配银色的鞋', favorite: true, collection: 'owned', shoppingStatus: 'purchased', size: 'M' })
    const outfit = wardrobe.createOutfit([before.id], '年会')
    await renewPieces()
    expectToday('black-slip-dress'); expectTidy()
    expect(stored.size).toBe(2)
    expect(one('black-slip-dress')).toEqual({ ...before, mediaId: expect.not.stringMatching(new RegExp(`^${before.mediaId}$`)), colorHex: catalogItem('catalog-black-slip-dress')!.colorHex, cutout: { ...before.cutout, mediaId: expect.not.stringMatching(new RegExp(`^${before.cutout!.mediaId}$`)) } })
    expect(wardrobe.ui.data.outfits).toEqual([outfit])
    expect(JSON.parse(storage.get('yixu.wardrobe.v1')!)).toEqual(JSON.parse(JSON.stringify(wardrobe.ui.data)))
  })
  it('选过“用原照片”，或者 AI 试穿发原照片的，换了图以后还是这样', async () => {
    await kept('black-slip-dress', drawn('black-slip-dress'), { cutout: { ...finishedCutout(''), enabled: false } })
    await kept('charcoal-slacks', drawn('charcoal-slacks'), { cutout: { ...finishedCutout(''), tryOn: false } })
    await renewPieces()
    expectToday('black-slip-dress'); expectToday('charcoal-slacks')
    expect([one('black-slip-dress').cutout, one('charcoal-slacks').cutout]).toMatchObject([{ enabled: false, tryOn: true }, { enabled: true, tryOn: false }])
  })
  it('颜色是照着图量的，跟着图换；自己选过的颜色不动', async () => {
    await kept('black-slip-dress', drawn('black-slip-dress'), { colorHex: '#2B2C34' })
    await kept('charcoal-slacks', drawn('charcoal-slacks'), { color: '蓝色', colorHex: '#6D89B4' })
    await renewPieces()
    expect([one('black-slip-dress').colorHex, one('charcoal-slacks').color, one('charcoal-slacks').colorHex]).toEqual([catalogItem('catalog-black-slip-dress')!.colorHex, '蓝色', '#6D89B4'])
    expectToday('charcoal-slacks')
  })
  it('自己换过照片的、手动调过抠图的、自己的衣服，都不动', async () => {
    await kept('black-slip-dress', drawn('black-slip-dress'))
    wardrobe.replaceGarmentMedia('garment-black-slip-dress', keep('garment', new Uint8Array(900).fill(3), '自己拍的'))
    await kept('charcoal-slacks', new Uint8Array(8000).fill(5), { cutout: { ...finishedCutout(''), marks: [{ x: .5, y: .5, keep: false }] } })
    await kept('red-dress', drawn('black-slip-dress'), { catalogId: '' })
    const before = JSON.stringify(wardrobe.ui.data), files = new Map(stored)
    await renewPieces()
    expect(JSON.stringify(wardrobe.ui.data)).toBe(before); expect(stored).toEqual(files)
  })
  it('自己调过的抠图碰巧和旧图一样大：读出来比过内容，不动', async () => {
    const mine = drawn('black-slip-dress').fill(1, 100, 200), before = await kept('black-slip-dress', mine)
    await renewPieces()
    expect(read).toEqual([before.cutout!.mediaId]); expect(one('black-slip-dress')).toEqual(before); expectTidy()
  })
  it('已经是现在这版的：不读也不写，每次打开都不多花时间', async () => {
    for (const slug of ['black-slip-dress', 'charcoal-slacks', 'beige-trench']) await kept(slug, today(`/static/catalog/${slug}-cut.webp`))
    const wrote = vi.spyOn(storage, 'set')
    await renewPieces()
    expect(read).toEqual([]); expect(wrote).not.toHaveBeenCalled(); expectTidy()
    wrote.mockRestore()
  })
  it('黑色高领衫的前一版和现在这版一样大：现在这版会读一下，不换', async () => {
    const before = await kept('black-turtleneck', today('/static/catalog/black-turtleneck-cut.webp'))
    await renewPieces()
    expect(read).toEqual([before.cutout!.mediaId]); expect(one('black-turtleneck')).toEqual(before)
  })
})

describe('什么时候换', () => {
  it('刚更新时拿到的还是上一版的文件：先不换，也不留下多余的图；拿得到这一版的以后再换', async () => {
    handedOut.set('/static/catalog/black-slip-dress-cut.webp', drawn('black-slip-dress'))
    const before = await kept('black-slip-dress', drawn('black-slip-dress'))
    await kept('charcoal-slacks', drawn('charcoal-slacks'))
    await renewPieces()
    expect(one('black-slip-dress')).toEqual(before); expectToday('charcoal-slacks'); expectTidy()
    handedOut.clear()
    await renewPieces()
    expectToday('black-slip-dress'); expectTidy()
  })
  it('空间不够：已经存好的先换上，剩下的还是原来的图，不留下多余的文件；下次再换', async () => {
    await kept('black-slip-dress', drawn('black-slip-dress'))
    const before = await kept('charcoal-slacks', drawn('charcoal-slacks'))
    noRoomFor = 'charcoal-slacks'
    await renewPieces()
    expectToday('black-slip-dress'); expect(one('charcoal-slacks')).toEqual(before); expectTidy()
    noRoomFor = ''
    await renewPieces()
    expectToday('charcoal-slacks'); expectTidy()
  })
  it('正在换的时候自己换了照片、调整了抠图：以自己的为准，准备好的新图删掉', async () => {
    await kept('black-slip-dress', drawn('black-slip-dress'))
    const mine = keep('garment', new Uint8Array(900).fill(3), '自己拍的')
    meanwhile = () => wardrobe.replaceGarmentMedia('garment-black-slip-dress', mine)
    await renewPieces()
    expect(one('black-slip-dress')).toMatchObject({ mediaId: mine.id, cutout: null }); expectTidy()

    const slacks = await kept('charcoal-slacks', drawn('charcoal-slacks')), adjusted = keep('cutout', new Uint8Array(700).fill(4), '调整过的')
    let saved: Promise<void> | undefined
    meanwhile = () => { meanwhile = undefined; saved = wardrobe.setCutout(slacks.id, adjusted, { ...finishedCutout(adjusted.id), tolerance: 70 }) }
    await renewPieces(); await saved
    expect(one('charcoal-slacks')).toMatchObject({ mediaId: slacks.mediaId, cutout: { mediaId: adjusted.id, tolerance: 70 } }); expectTidy()
  })
  it('只有照片和抠图都还是认出来的那两张才换；示例衣橱里不换。没用上的新图都删掉', async () => {
    const before = await kept('black-slip-dress', drawn('black-slip-dress'))
    const prepared = (photo: string) => { const fresh = [keep('garment', new Uint8Array(10), '新照片'), keep('cutout', new Uint8Array(20), '新抠图')]; return [{ garmentId: before.id, former: [photo, before.cutout!.mediaId] as [string, string], fresh, put: (garment: Garment) => { garment.mediaId = fresh[0]!.id; garment.cutout!.mediaId = fresh[1]!.id } }] }
    await wardrobe.exchangePictures(prepared('media-of-another-photo'))
    expect(one('black-slip-dress')).toEqual(before); expectTidy()
    wardrobe.beginDemo()
    await expect(wardrobe.exchangePictures(prepared(before.mediaId!))).rejects.toThrow('示例衣橱')
    wardrobe.endDemo()
    expect(one('black-slip-dress')).toEqual(before); expectTidy()
    await wardrobe.exchangePictures(prepared(before.mediaId!))
    expect([bytesOf(one('black-slip-dress').mediaId)?.length, bytesOf(one('black-slip-dress').cutout?.mediaId)?.length]).toEqual([10, 20]); expectTidy()
  })
  it('打开时、对过云端以后、新版接手以后都会来问一次，碰到一起也只换一次', async () => {
    await kept('black-slip-dress', drawn('black-slip-dress'))
    let copies = 0
    meanwhile = () => { copies++ }
    await Promise.all([renewPieces(), renewPieces(), renewPieces()])
    expect(copies).toBe(1); expectToday('black-slip-dress'); expectTidy()
  })
  it('正在编辑或调整抠图的那件先不动，关掉以后再换', async () => {
    const before = await kept('black-slip-dress', drawn('black-slip-dress'))
    await kept('charcoal-slacks', drawn('charcoal-slacks'))
    const form = holdPictures('garment-black-slip-dress'), sheet = holdPictures('garment-black-slip-dress')
    sheet()
    await renewPieces()
    expect(one('black-slip-dress')).toEqual(before); expectToday('charcoal-slacks'); expectTidy()
    form()
    await renewPieces()
    expectToday('black-slip-dress'); expectTidy()
  })
  it('示例衣橱里不换；换到一半切到示例，也不留下多余的图，回来以后再换', async () => {
    const before = await kept('black-slip-dress', drawn('black-slip-dress'))
    meanwhile = () => wardrobe.beginDemo()
    await renewPieces()
    meanwhile = undefined
    const sample = JSON.stringify(wardrobe.ui.data)
    await renewPieces()
    expect(JSON.stringify(wardrobe.ui.data)).toBe(sample)
    wardrobe.endDemo()
    expect(one('black-slip-dress')).toEqual(before); expectTidy()
    await renewPieces()
    expectToday('black-slip-dress')
  })
  it('照片还在云端、没有下载到这台设备的：先不动', async () => {
    const before = await kept('black-slip-dress', drawn('black-slip-dress'))
    stored.delete(before.cutout!.mediaId)
    await renewPieces()
    expect(one('black-slip-dress')).toEqual(before)
  })
})
