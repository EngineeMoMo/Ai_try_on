import { beforeEach, describe, expect, it, vi } from 'vitest'
import { defaultState, type MediaAsset } from '../src/domain/schema'
import { auditMedia, findUnusedMedia, formatBytes } from '../src/domain/mediaAudit'

const media = vi.hoisted(() => ({
  stored: new Set<string>(),
  removed: [] as string[],
  protectedIds: new Set<string>(),
  listing: null as null | (() => Promise<string[]>),
  onRemove: null as null | ((id: string) => Promise<void>),
}))
vi.mock('../src/platform/media', () => ({
  isMediaProtectedFromCleanup: (id: string) => media.protectedIds.has(id),
  listStoredIds: () => media.listing ? media.listing() : Promise.resolve([...media.stored]),
  removeMedia: async (asset: MediaAsset) => { await media.onRemove?.(asset.id); if (asset.id.startsWith('fail-')) throw new Error('locked'); media.removed.push(asset.id); media.stored.delete(asset.id) },
  removeStoredBlob: async (id: string) => { await media.onRemove?.(id); media.removed.push(id); media.stored.delete(id) },
}))
const { wardrobe } = await import('../src/stores/wardrobe')

const asset = (id: string, patch: Partial<MediaAsset> = {}): MediaAsset => ({
  id, kind: 'garment', storage: 'indexeddb', path: id, mime: 'image/jpeg', size: 2048, createdAt: new Date().toISOString(), name: id, ...patch,
})
let storage: Map<string, string>
beforeEach(() => {
  if (wardrobe.ui.demo) wardrobe.endDemo()
  wardrobe.ui.data = defaultState()
  wardrobe.ui.loadingError = ''; wardrobe.ui.initialized = true
  storage = new Map(); media.stored.clear(); media.removed.length = 0; media.protectedIds.clear(); media.listing = null; media.onRemove = null
  vi.stubGlobal('uni', {
    getStorageSync: (key: string) => storage.get(key) ?? '',
    setStorageSync: (key: string, value: string) => storage.set(key, value),
    removeStorageSync: (key: string) => storage.delete(key),
  })
})

describe('未使用照片识别', () => {
  it('被衣物或本人档案引用的照片、已保存的结果、示例素材都不算未使用', async () => {
    const [kept] = await wardrobe.importGarments([asset('kept')], 'owned')
    expect(kept).toBeTruthy()
    const state = wardrobe.snapshot()
    state.media.push(asset('orphan'), asset('result-1', { kind: 'result' }), asset('demo', { storage: 'bundled', size: 0 }))
    expect(findUnusedMedia(state).map((m) => m.id)).toEqual(['orphan'])
  })
  it('结果引用的本人照片被保留，避免破坏来源关系', () => {
    const state = defaultState()
    state.media.push(asset('person-source', { kind: 'person-image' }), asset('result-2', { kind: 'result', sourcePersonMediaId: 'person-source' }))
    expect(findUnusedMedia(state)).toEqual([])
  })
  it('统计未登记的存储残留与字节数', () => {
    const state = defaultState()
    state.media.push(asset('a', { size: 1000 }), asset('b', { size: 3000 }))
    const report = auditMedia(state, ['a', 'ghost-1', 'ghost-2'])
    expect(report.unusedBytes).toBe(4000)
    expect(report.untrackedIds).toEqual(['ghost-1', 'ghost-2'])
  })
  it('容量格式化', () => {
    expect([formatBytes(0), formatBytes(500), formatBytes(5 * 1024 * 1024), formatBytes(3 * 1024 ** 3)]).toEqual(['0 KB', '1 KB', '5.0 MB', '3.00 GB'])
  })
})

describe('清理未使用照片', () => {
  it('只清理孤立与残留文件，保留仍在使用的照片', async () => {
    const [id] = await wardrobe.importGarments([asset('used')], 'owned')
    const state = wardrobe.snapshot(); state.media.push(asset('old-1'), asset('old-2')); wardrobe.restore(state)
    ;['used', 'old-1', 'old-2', 'ghost'].forEach((x) => media.stored.add(x))
    const result = await wardrobe.cleanupUnusedMedia()
    expect(result).toMatchObject({ removed: 3, failed: 0 })
    expect(media.removed.sort()).toEqual(['ghost', 'old-1', 'old-2'])
    expect(wardrobe.ui.data.media.map((m) => m.id)).toEqual(['used'])
    expect(wardrobe.ui.data.garments.find((g) => g.id === id)?.mediaId).toBe('used')
  })
  it('文件删除失败时记录已更新，只报告失败数，不留下指向缺失文件的记录', async () => {
    const state = defaultState(); state.media.push(asset('fail-1')); wardrobe.restore(state)
    media.stored.add('fail-1')
    const result = await wardrobe.cleanupUnusedMedia()
    expect(result.failed).toBe(1)
    expect(wardrobe.ui.data.media).toHaveLength(0)
    // The blob is now untracked, so the next cleanup retries it as a leftover.
    const retry = await wardrobe.cleanupUnusedMedia()
    expect(retry.removed).toBe(1)
  })
  it('媒体枚举期间新导入的照片会按最新衣橱引用保留', async () => {
    const photo = asset('imported-during-cleanup')
    media.stored.add(photo.id)
    let finishListing!: (ids: string[]) => void
    media.listing = () => new Promise((resolve) => { finishListing = resolve })
    const cleaning = wardrobe.cleanupUnusedMedia()
    const [garmentId] = await wardrobe.importGarments([photo], 'owned')
    finishListing([photo.id])
    await cleaning
    expect(wardrobe.ui.data.garments.find((garment) => garment.id === garmentId)?.mediaId).toBe(photo.id)
    expect(media.stored.has(photo.id)).toBe(true)
    expect(media.removed).toEqual([])
  })
  it('媒体枚举期间云端同步采用的新缓存会保留', async () => {
    const photo = asset('cloud-photo-during-cleanup', { kind: 'result' })
    media.stored.add(photo.id)
    let finishListing!: (ids: string[]) => void
    media.listing = () => new Promise((resolve) => { finishListing = resolve })
    const cleaning = wardrobe.cleanupUnusedMedia()
    const remote = defaultState(); remote.media.push(photo)
    wardrobe.applyRemote(remote)
    finishListing([photo.id])
    await cleaning
    expect(wardrobe.ui.data.media.some((item) => item.id === photo.id)).toBe(true)
    expect(media.stored.has(photo.id)).toBe(true)
    expect(media.removed).toEqual([])
  })
  it('暂存文件在短暂导入窗口内不会作为孤立文件删除', async () => {
    media.stored.add('staged-photo'); media.stored.add('left-over')
    media.protectedIds.add('staged-photo')
    expect((await wardrobe.auditMedia()).untrackedIds, '显示的数量就是会清理的数量').toEqual(['left-over'])
    expect((await wardrobe.cleanupUnusedMedia()).removed).toBe(1)
    expect(media.stored.has('staged-photo')).toBe(true)
    expect(media.removed).toEqual(['left-over'])
    expect((await wardrobe.auditMedia()).untrackedIds).toEqual([])
  })
  it('已开始删除的照片不能被同步重新引用', async () => {
    media.stored.add('being-deleted')
    let started!: () => void
    const deletionStarted = new Promise<void>((resolve) => { started = resolve })
    let finishDeletion!: () => void
    media.onRemove = async () => { started(); await new Promise<void>((resolve) => { finishDeletion = resolve }) }
    const cleaning = wardrobe.cleanupUnusedMedia()
    await deletionStarted
    const remote = defaultState(); remote.media.push(asset('being-deleted'))
    expect(() => wardrobe.applyRemote(remote)).toThrow('照片正在清理')
    finishDeletion()
    await cleaning
    expect(media.stored.has('being-deleted')).toBe(false)
  })
  it('删除保存结果期间不能通过云端同步重新引用', async () => {
    const result = asset('result-being-deleted', { kind: 'result' })
    wardrobe.saveResult(result)
    media.stored.add(result.id)
    let started!: () => void
    const deletionStarted = new Promise<void>((resolve) => { started = resolve })
    let finishDeletion!: () => void
    media.onRemove = async () => { started(); await new Promise<void>((resolve) => { finishDeletion = resolve }) }
    const deleting = wardrobe.deleteResult(result.id)
    await deletionStarted
    const remote = defaultState(); remote.media.push(result)
    expect(() => wardrobe.applyRemote(remote)).toThrow('照片正在清理')
    finishDeletion()
    await deleting
    expect(media.stored.has(result.id)).toBe(false)
  })
  it('示例衣橱中拒绝清理', async () => {
    wardrobe.beginDemo()
    await expect(wardrobe.cleanupUnusedMedia()).rejects.toThrow('示例')
  })
  it('没有可清理内容时不写入', async () => {
    const before = JSON.stringify(wardrobe.snapshot())
    const result = await wardrobe.cleanupUnusedMedia()
    expect(result).toMatchObject({ removed: 0, failed: 0 })
    expect(JSON.stringify(wardrobe.snapshot())).toBe(before)
  })
})
