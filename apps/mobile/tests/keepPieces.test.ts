import { beforeEach, describe, expect, it, vi } from 'vitest'
import { defaultState, type MediaAsset } from '../src/domain/schema'
import { wardrobe } from '../src/stores/wardrobe'
import { keepPieces, keeping } from '../src/stores/catalog'

const stored = new Map<string, MediaAsset>(), storage = new Map<string, string>()
let next = 0, fail = '', withCutout = true
vi.mock('../src/platform/media', () => ({
  isApp: () => false,
  copyBundled: async (asset: MediaAsset) => {
    await new Promise((resolve) => setTimeout(resolve, 5))
    if (fail && asset.path.includes(fail)) throw new Error('存储空间不足')
    const save = (kind: MediaAsset['kind']): MediaAsset => { const made: MediaAsset = { id: `copy-${++next}`, kind, storage: 'indexeddb', path: `copy-${next}`, mime: 'image/webp', size: 10, createdAt: '2026-12-23T00:00:00.000Z', name: asset.name }; stored.set(made.id, made); return made }
    return { photo: save('garment'), cutout: withCutout ? save('cutout') : null }
  },
  removeMedia: async (asset: MediaAsset) => { stored.delete(asset.id) },
  removeStoredBlob: async (id: string) => { stored.delete(id) },
  listStoredIds: async () => [...stored.keys()], readLocalBlob: async () => null, setBlobFallback: () => undefined,
}))

beforeEach(() => {
  if (wardrobe.ui.demo) wardrobe.endDemo()
  stored.clear(); storage.clear(); fail = ''; withCutout = true
  vi.stubGlobal('uni', { getStorageSync: (key: string) => storage.get(key) ?? '', setStorageSync: (key: string, value: string) => storage.set(key, value), removeStorageSync: (key: string) => storage.delete(key) })
  wardrobe.ui.data = defaultState(); wardrobe.ui.initialized = true; wardrobe.ui.loadingError = ''; wardrobe.ui.notice = ''
})
const garments = () => wardrobe.ui.data.garments

describe('把内置款式留进自己的衣橱', () => {
  it('放进想买清单，图片复制一份在本机，备份和云存储因此都带得上它', async () => {
    const kept = await keepPieces(['catalog-white-tee'])
    expect(garments()).toHaveLength(1)
    expect(garments()[0]).toMatchObject({ id: kept.get('catalog-white-tee'), name: '白色圆领 T 恤', collection: 'wishlist', catalogId: 'catalog-white-tee', cutout: { enabled: true, quality: 'good' } })
    expect(wardrobe.ui.data.media.map((m) => m.storage)).toEqual(['indexeddb', 'indexeddb'])
    expect(garments()[0]!.mediaId).not.toBe(garments()[0]!.cutout!.mediaId)
    expect(JSON.parse(storage.get('yixu.wardrobe.v1')!).garments).toHaveLength(1)
  })
  it('连点几下、或者几处同时留同一件，只会有一件', async () => {
    const [a, b, c] = await Promise.all([keepPieces(['catalog-white-tee']), keepPieces(['catalog-white-tee', 'catalog-red-dress']), keepPieces(['catalog-white-tee', 'catalog-white-tee'])])
    expect(garments().map((g) => g.name).sort()).toEqual(['白色圆领 T 恤', '红色无袖连衣裙'])
    expect(a.get('catalog-white-tee')).toBe(b.get('catalog-white-tee')); expect(c.get('catalog-white-tee')).toBe(a.get('catalog-white-tee'))
    expect(Object.keys(keeping)).toEqual([])
  })
  it('中途保存失败：什么都不留下，也没有多余的图片，之后可以再试', async () => {
    fail = 'red-dress'
    await expect(keepPieces(['catalog-white-tee', 'catalog-red-dress'])).rejects.toThrow('存储空间不足')
    expect(garments()).toEqual([]); expect(stored.size).toBe(0); expect(Object.keys(keeping)).toEqual([])
    fail = ''
    expect((await keepPieces(['catalog-white-tee', 'catalog-red-dress'])).size).toBe(2)
  })
  it('已经买下的那件不会再变回想买的', async () => {
    const id = (await keepPieces(['catalog-white-tee'])).get('catalog-white-tee')!
    wardrobe.saveGarment({ ...garments()[0]!, collection: 'owned', shoppingStatus: 'purchased' })
    expect((await keepPieces(['catalog-white-tee'])).get('catalog-white-tee')).toBe(id)
    expect(garments()).toHaveLength(1); expect(garments()[0]!.collection).toBe('owned')
  })
  it('不是内置款式的编号直接忽略', async () => {
    expect((await keepPieces(['garment-1', 'catalog-nothing'])).size).toBe(0)
    expect(garments()).toEqual([])
  })
  it('没有抠图的那份（App）也能留下', async () => {
    withCutout = false
    await keepPieces(['catalog-caramel-bag'])
    expect(garments()[0]).toMatchObject({ name: '焦糖色手提包', cutout: null })
  })
  it('示例衣橱里可以随便试，不写进真实衣橱，也不占空间', async () => {
    wardrobe.beginDemo()
    const before = garments().length
    await keepPieces(['catalog-pink-polo'])
    expect(garments()).toHaveLength(before + 1); expect(stored.size).toBe(0); expect(storage.size).toBe(0)
    wardrobe.endDemo()
    expect(garments()).toEqual([])
  })
})
