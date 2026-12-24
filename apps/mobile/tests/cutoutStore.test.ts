import { beforeEach, describe, expect, it, vi } from 'vitest'
import { defaultState, stateSchema, validateRelations, type MediaAsset } from '../src/domain/schema'
import { findUnusedMedia } from '../src/domain/mediaAudit'

const removed: string[] = []
vi.mock('../src/platform/media', () => ({
  listStoredIds: async () => [],
  removeMedia: async (asset: MediaAsset) => { if (asset.id.startsWith('fail-')) throw new Error('locked'); removed.push(asset.id) },
  removeStoredBlob: async (id: string) => { removed.push(id) },
}))
/** The heavy part is a stand-in here: it waits until the test lets it finish, and counts how often it was asked. */
const made: string[] = []
let finish: () => void = () => undefined, quality: 'good' | 'poor' = 'good'
vi.mock('../src/platform/cutout', () => ({
  cutoutSupported: () => true,
  makeCutout: async (photo: MediaAsset) => {
    made.push(photo.id)
    await new Promise<void>((resolve) => { finish = resolve })
    if (photo.id.startsWith('broken-')) throw new Error('图片打不开')
    return { asset: asset(`auto-${made.length}`, 'cutout'), result: { quality } }
  },
}))
const { wardrobe } = await import('../src/stores/wardrobe')
const { cutoutState, ensureCutout, needsCutout, tryOnPictureId } = await import('../src/stores/cutouts')

const asset = (id: string, kind: MediaAsset['kind'] = 'garment'): MediaAsset => ({ id, kind, storage: 'indexeddb', path: id, mime: kind === 'cutout' ? 'image/png' : 'image/jpeg', size: 1000, createdAt: new Date().toISOString(), name: id })
const META = { quality: 'good' as const, tolerance: 50, background: null, marks: [], enabled: true, tryOn: true, checked: false, method: 2 }
let storage: Map<string, string>
beforeEach(async () => {
  if (wardrobe.ui.demo) wardrobe.endDemo()
  wardrobe.ui.data = defaultState(); wardrobe.ui.loadingError = ''; wardrobe.ui.initialized = true
  storage = new Map(); removed.length = 0; made.length = 0; quality = 'good'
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
    expect(wardrobe.ui.data.garments[0]!.cutout).toMatchObject({ mediaId: 'cut-1', enabled: false, checked: true })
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
    expect(() => validateRelations(stateSchema.parse(state))).toThrow('有的照片找不到')
    const legacy = JSON.parse(JSON.stringify(wardrobe.snapshot())) as { garments: Array<Record<string, unknown>> }
    delete legacy.garments[0]!.cutout
    expect(stateSchema.parse(legacy).garments[0]!.cutout).toBeNull()
  })
  it('上一个版本保存的抠图记录能读：没有记号，AI 试穿也用它，但算旧方法做的', async () => {
    await wardrobe.setCutout(garmentId(), asset('cut-1', 'cutout'), META)
    const state = JSON.parse(JSON.stringify(wardrobe.snapshot())) as { garments: Array<Record<string, unknown>> }
    state.garments[0]!.cutout = { mediaId: 'cut-1', quality: 'good', tolerance: 60, background: [240, 238, 230], enabled: true }
    expect(stateSchema.parse(state).garments[0]!.cutout).toEqual({ mediaId: 'cut-1', quality: 'good', tolerance: 60, background: [240, 238, 230], marks: [], enabled: true, tryOn: true, checked: false, method: 1 })
  })
})

/** Let the stand-in finish: it starts only after the wardrobe has queued the work. */
const settle = async (work: Promise<void>) => { await vi.waitFor(() => expect(made.length).toBeGreaterThan(0)); finish(); await work }

describe('自动抠图什么时候做', () => {
  it('没有抠过的照片做一次；同时要两次也只做一次，两边都等到它做完', async () => {
    expect(needsCutout(garmentId())).toBe(true)
    const first = ensureCutout(garmentId()), second = ensureCutout(garmentId())
    expect(cutoutState.working[garmentId()]).toBe(true)
    await settle(first); await second
    expect(made).toEqual(['photo-1'])
    expect(wardrobe.ui.data.garments[0]!.cutout).toMatchObject({ mediaId: 'auto-1', enabled: true, checked: false, method: 2 })
    expect(cutoutState.working[garmentId()]).toBeUndefined()
    expect(needsCutout(garmentId())).toBe(false)
  })
  it('抠得不好就先不用，但留着给人看', async () => {
    quality = 'poor'
    await settle(ensureCutout(garmentId()))
    expect(wardrobe.ui.data.garments[0]!.cutout).toMatchObject({ quality: 'poor', enabled: false })
  })
  it('旧方法自动做的重做一次；自己调过的、决定过用不用的，不去动它', async () => {
    const old = { ...META, method: 1 }
    await wardrobe.setCutout(garmentId(), asset('cut-1', 'cutout'), old); expect(needsCutout(garmentId())).toBe(true)
    await wardrobe.setCutout(garmentId(), asset('cut-2', 'cutout'), { ...old, tolerance: 60 }); expect(needsCutout(garmentId())).toBe(false)
    await wardrobe.setCutout(garmentId(), asset('cut-3', 'cutout'), { ...old, background: [240, 240, 240] }); expect(needsCutout(garmentId())).toBe(false)
    await wardrobe.setCutout(garmentId(), asset('cut-4', 'cutout'), old); wardrobe.useCutout(garmentId(), false); expect(needsCutout(garmentId())).toBe(false)
  })
  it('正在自动抠的时候，自己抠好了或者换了照片：自动的结果作废，文件删掉', async () => {
    const work = ensureCutout(garmentId())
    await vi.waitFor(() => expect(made).toEqual(['photo-1']))
    await wardrobe.setCutout(garmentId(), asset('by-hand', 'cutout'), { ...META, checked: true })
    finish(); await work
    expect(wardrobe.ui.data.garments[0]!.cutout!.mediaId).toBe('by-hand')
    expect(removed).toEqual(['auto-1'])
  })
  it('照片打不开：记下原因，不反复尝试，也不算错误', async () => {
    wardrobe.replaceGarmentMedia(garmentId(), asset('broken-photo'))
    await settle(ensureCutout(garmentId()))
    expect(cutoutState.failed[garmentId()]).toBe('图片打不开')
    expect(needsCutout(garmentId())).toBe(false)
    expect(wardrobe.ui.data.garments[0]!.cutout).toBeNull()
  })
})

describe('AI 试穿发送哪张图', () => {
  it('有抠图就发送抠图；抠图没启用、选了原照片或还没有抠图时，发送原照片', async () => {
    const sent = () => tryOnPictureId(wardrobe.ui.data.garments[0]!)
    expect(sent()).toBe('photo-1')
    await wardrobe.setCutout(garmentId(), asset('cut-1', 'cutout'), META); expect(sent()).toBe('cut-1')
    wardrobe.sendCutout(garmentId(), false); expect(sent()).toBe('photo-1')
    expect(wardrobe.ui.data.garments[0]!.cutout!.enabled).toBe(true) // The studio goes on using it.
    wardrobe.sendCutout(garmentId(), true); expect(sent()).toBe('cut-1')
    wardrobe.useCutout(garmentId(), false); expect(sent()).toBe('photo-1')
  })
})
