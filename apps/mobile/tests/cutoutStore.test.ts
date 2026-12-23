import { beforeEach, describe, expect, it, vi } from 'vitest'
import { defaultState, stateSchema, validateRelations, type MediaAsset } from '../src/domain/schema'
import { findUnusedMedia } from '../src/domain/mediaAudit'

const removed: string[] = []
vi.mock('../src/platform/media', () => ({
  listStoredIds: async () => [],
  removeMedia: async (asset: MediaAsset) => { if (asset.id.startsWith('fail-')) throw new Error('locked'); removed.push(asset.id) },
  removeStoredBlob: async (id: string) => { removed.push(id) },
}))
const { wardrobe } = await import('../src/stores/wardrobe')

const asset = (id: string, kind: MediaAsset['kind'] = 'garment'): MediaAsset => ({ id, kind, storage: 'indexeddb', path: id, mime: kind === 'cutout' ? 'image/png' : 'image/jpeg', size: 1000, createdAt: new Date().toISOString(), name: id })
const META = { quality: 'good' as const, tolerance: 50, background: null, enabled: true }
let storage: Map<string, string>
beforeEach(async () => {
  if (wardrobe.ui.demo) wardrobe.endDemo()
  wardrobe.ui.data = defaultState(); wardrobe.ui.loadingError = ''; wardrobe.ui.initialized = true
  storage = new Map(); removed.length = 0
  vi.stubGlobal('uni', { getStorageSync: (k: string) => storage.get(k) ?? '', setStorageSync: (k: string, v: string) => storage.set(k, v), removeStorageSync: (k: string) => storage.delete(k) })
  await wardrobe.importGarments([asset('photo-1')], 'owned')
})
const garmentId = () => wardrobe.ui.data.garments[0]!.id

describe('抠图的保存与引用', () => {
  it('保存抠图：记录和文件登记在衣物上，原照片不变；它不算“未使用的照片”', async () => {
    await wardrobe.setCutout(garmentId(), asset('cut-1', 'cutout'), META)
    const g = wardrobe.ui.data.garments[0]!
    expect(g.mediaId).toBe('photo-1')
    expect(g.cutout).toEqual({ mediaId: 'cut-1', ...META })
    expect(wardrobe.ui.data.media.map((m) => m.id).sort()).toEqual(['cut-1', 'photo-1'])
    expect(findUnusedMedia(wardrobe.snapshot())).toEqual([])
  })
  it('重新抠图：新的取代旧的，旧文件在保存成功之后才删除', async () => {
    await wardrobe.setCutout(garmentId(), asset('cut-1', 'cutout'), META)
    await wardrobe.setCutout(garmentId(), asset('cut-2', 'cutout'), { ...META, tolerance: 70 })
    expect(wardrobe.ui.data.garments[0]!.cutout!.mediaId).toBe('cut-2')
    expect(wardrobe.ui.data.media.map((m) => m.id)).not.toContain('cut-1')
    expect(removed).toEqual(['cut-1'])
  })
  it('不使用抠图：清除记录并删除文件', async () => {
    await wardrobe.setCutout(garmentId(), asset('cut-1', 'cutout'), META)
    await wardrobe.setCutout(garmentId(), null)
    expect(wardrobe.ui.data.garments[0]!.cutout).toBeNull()
    expect(removed).toEqual(['cut-1'])
  })
  it('保存失败时不改界面状态，并把刚存的新文件删掉', async () => {
    const before = JSON.stringify(wardrobe.snapshot())
    vi.stubGlobal('uni', { getStorageSync: () => '', setStorageSync: () => { throw new Error('disk full') } })
    await expect(wardrobe.setCutout(garmentId(), asset('cut-9', 'cutout'), META)).rejects.toThrow('disk full')
    expect(JSON.stringify(wardrobe.snapshot())).toBe(before)
    expect(removed).toContain('cut-9')
  })
  it('开关：关掉后保留文件，只是搭配台不用', async () => {
    await wardrobe.setCutout(garmentId(), asset('cut-1', 'cutout'), META)
    wardrobe.useCutout(garmentId(), false)
    expect(wardrobe.ui.data.garments[0]!.cutout).toMatchObject({ mediaId: 'cut-1', enabled: false })
    expect(removed).toEqual([])
  })
  it('换了衣物照片，旧抠图失效（记录清掉，文件交给清理）', async () => {
    await wardrobe.setCutout(garmentId(), asset('cut-1', 'cutout'), META)
    wardrobe.replaceGarmentMedia(garmentId(), asset('photo-2'))
    const g = wardrobe.ui.data.garments[0]!
    expect(g.cutout).toBeNull()
    expect(findUnusedMedia(wardrobe.snapshot()).map((m) => m.id).sort()).toEqual(['cut-1', 'photo-1'])
  })
  it('完整性校验：抠图文件不存在时拒绝；旧数据没有这个字段也能读', async () => {
    await wardrobe.setCutout(garmentId(), asset('cut-1', 'cutout'), META)
    const state = wardrobe.snapshot()
    state.media = state.media.filter((m) => m.id !== 'cut-1')
    expect(() => validateRelations(stateSchema.parse(state))).toThrow('素材引用不完整')
    const legacy = JSON.parse(JSON.stringify(wardrobe.snapshot())) as { garments: Array<Record<string, unknown>> }
    delete legacy.garments[0]!.cutout
    expect(stateSchema.parse(legacy).garments[0]!.cutout).toBeNull()
  })
})
