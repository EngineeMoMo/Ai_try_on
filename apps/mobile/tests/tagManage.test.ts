import { beforeEach, describe, expect, it, vi } from 'vitest'
import { defaultState, garmentSchema, MAX_TAGS, type Garment } from '../src/domain/schema'
import { checkTagName, collectTags, replaceTag } from '../src/domain/tags'

// The store imports the platform layer; none of it is needed here.
vi.mock('../src/platform/media', () => ({ listStoredIds: async () => [], removeMedia: async () => undefined, removeStoredBlob: async () => undefined }))
const { wardrobe } = await import('../src/stores/wardrobe')

const NOW = '2026-01-01T00:00:00.000Z'
function garment(id: string, tags: string[], patch: Partial<Garment> = {}): Garment {
  return garmentSchema.parse({ id, name: `衣${id}`, category: 'tops', mediaId: null, color: '白色', colorHex: '#F4F4F0', seasons: ['春'], occasions: ['通勤'], availability: 'ready', collection: 'owned', shoppingStatus: 'purchased', accessory: 'other', cutout: null, tags, brand: '', size: '', price: null, location: '', note: '', productUrl: '', favorite: false, createdAt: NOW, updatedAt: NOW, ...patch })
}
let storage: Map<string, string>
beforeEach(() => {
  if (wardrobe.ui.demo) wardrobe.endDemo()
  const state = defaultState()
  state.garments = [garment('a', ['面试', '基础款']), garment('b', ['基础款', 'Casual']), garment('c', ['casual']), garment('d', ['面试'], { collection: 'wishlist', shoppingStatus: 'considering' }), garment('e', [])]
  wardrobe.ui.data = state; wardrobe.ui.loadingError = ''; wardrobe.ui.initialized = true
  storage = new Map()
  vi.stubGlobal('uni', { getStorageSync: (k: string) => storage.get(k) ?? '', setStorageSync: (k: string, v: string) => storage.set(k, v), removeStorageSync: (k: string) => storage.delete(k) })
})
const tagsOf = (id: string) => wardrobe.ui.data.garments.find((g) => g.id === id)!.tags

describe('replaceTag（单件衣物）', () => {
  it('原位置替换，不分大小写，不动别的标签', () => {
    expect(replaceTag(['面试', '基础款', '夏天'], '基础款', '百搭')).toEqual(['面试', '百搭', '夏天'])
    expect(replaceTag(['Casual', 'x'], 'casual', 'Daily')).toEqual(['Daily', 'x'])
  })
  it('改成已有的标签就合并成一个', () => {
    expect(replaceTag(['面试', '基础款'], '面试', '基础款')).toEqual(['基础款'])
    expect(replaceTag(['a', 'B', 'b2'], 'b2', 'b')).toEqual(['a', 'B'])
  })
  it('空的目标名表示删除；没有这个标签则原样返回', () => {
    expect(replaceTag(['面试', '基础款'], '面试', '')).toEqual(['基础款'])
    const same = ['x']
    expect(replaceTag(same, 'y', 'z')).toBe(same)
  })
  it('新名称的大小写写法被采用', () => {
    expect(replaceTag(['casual'], 'casual', 'Casual')).toEqual(['Casual'])
  })
})

describe('标签名检查', () => {
  it('去掉 # 和分隔符；空和过长会被指出', () => {
    expect(checkTagName(' #面试 ')).toEqual({ tag: '面试', problem: null })
    expect(checkTagName('  ##  ').problem).toBe('empty')
    expect(checkTagName('长'.repeat(21)).problem).toBe('too-long')
    expect(checkTagName('长'.repeat(20)).problem).toBeNull()
  })
})

describe('重命名与合并（所有衣物，含想买清单）', () => {
  it('改名：所有用到它的衣物一起改，其余不动', () => {
    const before = JSON.stringify(wardrobe.ui.data.garments.find((g) => g.id === 'e'))
    expect(wardrobe.renameTag('面试', '求职')).toBe(2)
    expect(tagsOf('a')).toEqual(['求职', '基础款'])
    expect(tagsOf('d')).toEqual(['求职'])
    expect(JSON.stringify(wardrobe.ui.data.garments.find((g) => g.id === 'e'))).toBe(before)
    expect(collectTags(wardrobe.ui.data.garments).map((t) => t.tag)).not.toContain('面试')
  })
  it('合并：改成已有标签后同一件衣物不会有重复，且不会超过上限', () => {
    expect(wardrobe.renameTag('面试', '基础款')).toBe(2)
    expect(tagsOf('a')).toEqual(['基础款'])
    expect(tagsOf('d')).toEqual(['基础款'])
    for (const g of wardrobe.ui.data.garments) expect(g.tags.length).toBeLessThanOrEqual(MAX_TAGS)
  })
  it('大小写不同的写法一起处理，并统一成新写法', () => {
    expect(wardrobe.renameTag('Casual', 'Casual')).toBe(2) // normalises the lower-case variant too
    expect(tagsOf('b')).toEqual(['基础款', 'Casual'])
    expect(tagsOf('c')).toEqual(['Casual'])
    expect(wardrobe.renameTag('Casual', '休闲')).toBe(2)
    expect(tagsOf('c')).toEqual(['休闲'])
  })
  it('空名称、过长名称、不存在的标签：报错，且什么都不改', () => {
    const before = JSON.stringify(wardrobe.snapshot())
    expect(() => wardrobe.renameTag('面试', '  # ')).toThrow('空')
    expect(() => wardrobe.renameTag('面试', '长'.repeat(21))).toThrow('太长')
    expect(() => wardrobe.renameTag('不存在', '新')).toThrow('已经没有衣服用这个标签')
    expect(JSON.stringify(wardrobe.snapshot())).toBe(before)
  })
  it('改成原样（写法也相同）不写入', () => {
    const raw = storage.get('yixu.wardrobe.v1')
    expect(wardrobe.renameTag('基础款', '基础款')).toBe(0)
    expect(storage.get('yixu.wardrobe.v1')).toBe(raw)
  })
  it('改名会更新被改衣物的修改时间，没被改的不变', () => {
    wardrobe.renameTag('基础款', '百搭')
    expect(wardrobe.ui.data.garments.find((g) => g.id === 'a')!.updatedAt).not.toBe(NOW)
    expect(wardrobe.ui.data.garments.find((g) => g.id === 'e')!.updatedAt).toBe(NOW)
  })
  it('保存失败时界面状态不变', () => {
    const before = wardrobe.snapshot()
    vi.stubGlobal('uni', { getStorageSync: () => '', setStorageSync: () => { throw new Error('disk full') } })
    expect(() => wardrobe.renameTag('面试', '求职')).toThrow('disk full')
    expect(wardrobe.snapshot()).toEqual(before)
  })
})

describe('删除标签', () => {
  it('从所有衣物上去掉该标签（不分大小写），衣物本身不受影响', () => {
    expect(wardrobe.deleteTag('casual')).toBe(2)
    expect(tagsOf('b')).toEqual(['基础款'])
    expect(tagsOf('c')).toEqual([])
    expect(wardrobe.ui.data.garments).toHaveLength(5)
  })
  it('没有衣物用到时返回 0 且不写入', () => {
    const raw = storage.get('yixu.wardrobe.v1')
    expect(wardrobe.deleteTag('没有')).toBe(0)
    expect(storage.get('yixu.wardrobe.v1')).toBe(raw)
  })
})
