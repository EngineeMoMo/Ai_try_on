import { beforeEach, describe, expect, it, vi } from 'vitest'
import { defaultState, type MediaAsset } from '../src/domain/schema'
import { wardrobe } from '../src/stores/wardrobe'
import { dateKey, shiftDay } from '../src/domain/outfits'

let storage: Map<string, string>
const fixture = (id: string): MediaAsset => ({
  id, kind: 'garment', storage: 'bundled', path: '/static/demo/shirt.svg', mime: 'image/svg+xml',
  size: 0, createdAt: new Date().toISOString(), name: '测试衬衫',
})
beforeEach(() => {
  if (wardrobe.ui.demo) wardrobe.endDemo()
  wardrobe.ui.data = defaultState()
  wardrobe.ui.loadingError = ''; wardrobe.ui.notice = ''; wardrobe.ui.initialized = true
  storage = new Map()
  vi.stubGlobal('uni', {
    getStorageSync: (key: string) => storage.get(key) ?? '',
    setStorageSync: (key: string, value: string) => storage.set(key, value),
    removeStorageSync: (key: string) => storage.delete(key),
  })
})

describe('应用状态完整操作', () => {
  it('示例模式中的编辑不会写入真实衣橱', async () => {
    await wardrobe.importGarments([fixture('real-test')], 'owned')
    const persisted = storage.get('yixu.wardrobe.v1')
    wardrobe.beginDemo()
    wardrobe.favorite('demo-garment-0')
    expect(storage.get('yixu.wardrobe.v1')).toBe(persisted)
    wardrobe.endDemo()
    expect(wardrobe.ui.data.garments).toHaveLength(1)
    expect(wardrobe.ui.data.garments[0]?.mediaId).toBe('real-test')
  })
  it('购物候选买入前不能安排实际穿着', async () => {
    const [id] = await wardrobe.importGarments([fixture('wish-test')], 'wishlist')
    const outfit = wardrobe.createOutfit([id!], '想买的组合')
    expect(() => wardrobe.schedule(outfit.id, dateKey())).toThrow('还没买')
    const garment = wardrobe.ui.data.garments[0]!
    wardrobe.saveGarment({ ...garment, collection: 'owned', shoppingStatus: 'purchased', price: 239 })
    wardrobe.schedule(outfit.id, dateKey())
    expect(wardrobe.ui.data.plans).toHaveLength(1)
    expect(wardrobe.ui.data.garments[0]?.price).toBe(239)
  })
  it('计划不计穿着，重复实际记录不重复计数', async () => {
    const [id] = await wardrobe.importGarments([fixture('wear-test')], 'owned')
    const outfit = wardrobe.createOutfit([id!], '上班搭配')
    wardrobe.schedule(outfit.id, dateKey())
    expect(wardrobe.ui.data.wearLogs).toHaveLength(0)
    wardrobe.wear(outfit.id)
    expect(() => wardrobe.wear(outfit.id)).toThrow('已经记录')
    expect(wardrobe.ui.data.wearLogs).toHaveLength(1)
    wardrobe.undoWear(wardrobe.ui.data.wearLogs[0]!.id)
    expect(wardrobe.ui.data.wearLogs).toHaveLength(0)
  })
  it('不把未来或洗护衣物记录成实际穿过', async () => {
    const [id] = await wardrobe.importGarments([fixture('future-test')], 'owned')
    const outfit = wardrobe.createOutfit([id!], '未来搭配')
    expect(() => wardrobe.wear(outfit.id, shiftDay(dateKey(), 1))).toThrow('还没到那一天')
    wardrobe.saveGarment({ ...wardrobe.ui.data.garments[0]!, availability: 'laundry' })
    expect(() => wardrobe.wear(outfit.id)).toThrow('洗护')
  })
  it('同一天同一个场合不可重复安排，不同场合可以', async () => {
    const [id] = await wardrobe.importGarments([fixture('plan-test')], 'owned')
    const outfit = wardrobe.createOutfit([id!], '全天搭配')
    wardrobe.schedule(outfit.id, dateKey(), '通勤')
    expect(() => wardrobe.schedule(outfit.id, dateKey(), '通勤')).toThrow('已经有安排了')
    wardrobe.schedule(outfit.id, dateKey(), '约会')
    expect(wardrobe.ui.data.plans).toHaveLength(2)
  })
  it('已有搭配引用时不删除衣物破坏历史', async () => {
    const [id] = await wardrobe.importGarments([fixture('history-test')], 'owned')
    wardrobe.createOutfit([id!], '保留历史')
    expect(() => wardrobe.deleteGarment(id!)).toThrow('在搭配或穿着记录里')
    expect(wardrobe.ui.data.garments).toHaveLength(1)
  })
  it('磁盘保存失败不把未保存状态展示为成功', async () => {
    await wardrobe.importGarments([fixture('failure-test')], 'owned')
    const before = wardrobe.snapshot()
    vi.stubGlobal('uni', { getStorageSync: () => '', setStorageSync: () => { throw new Error('disk full') } })
    expect(() => wardrobe.settings({ displayName: '未保存的名字' })).toThrow('disk full')
    expect(wardrobe.snapshot()).toEqual(before)
  })
})
