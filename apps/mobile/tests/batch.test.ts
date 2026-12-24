import { beforeEach, describe, expect, it, vi } from 'vitest'
import { defaultState, type MediaAsset } from '../src/domain/schema'
import { wardrobe } from '../src/stores/wardrobe'
import { applyBatch, isEmptyPatch } from '../src/domain/batch'
import { CSV_HEADER, csvCell, garmentsToCsv } from '../src/domain/csv'
import { demoState } from '../src/domain/demo'

const fixture = (id: string): MediaAsset => ({ id, kind: 'garment', storage: 'bundled', path: '/static/demo/shirt.svg', mime: 'image/svg+xml', size: 0, createdAt: new Date().toISOString(), name: id })
let storage: Map<string, string>
beforeEach(() => {
  if (wardrobe.ui.demo) wardrobe.endDemo()
  wardrobe.ui.data = defaultState(); wardrobe.ui.loadingError = ''; wardrobe.ui.initialized = true
  storage = new Map()
  vi.stubGlobal('uni', { getStorageSync: (k: string) => storage.get(k) ?? '', setStorageSync: (k: string, v: string) => storage.set(k, v), removeStorageSync: (k: string) => storage.delete(k) })
})
const importThree = () => wardrobe.importGarments([fixture('a'), fixture('b'), fixture('c')], 'owned')

describe('批量修改', () => {
  it('一次修改多件，只改选中的字段', async () => {
    const [a, b, c] = await importThree()
    const before = wardrobe.snapshot().garments.find((g) => g.id === c)!
    expect(wardrobe.batchUpdate([a!, b!], { category: 'bottoms', seasons: ['夏', '秋'], favorite: true })).toBe(2)
    const [ga, gb, gc] = [a, b, c].map((id) => wardrobe.ui.data.garments.find((g) => g.id === id)!)
    expect([ga!.category, gb!.category]).toEqual(['bottoms', 'bottoms'])
    expect(ga!.seasons).toEqual(['夏', '秋'])
    expect(ga!.favorite && gb!.favorite).toBe(true)
    expect(ga!.name).toBe(wardrobe.snapshot().garments.find((g) => g.id === a)!.name)
    expect(gc).toEqual(before) // Unselected garments are untouched.
  })
  it('重复编号只算一次；空选择、空修改被拒绝', async () => {
    const [a] = await importThree()
    expect(wardrobe.batchUpdate([a!, a!], { favorite: true })).toBe(1)
    expect(() => wardrobe.batchUpdate([], { favorite: true })).toThrow('先选几件衣服')
    expect(() => wardrobe.batchUpdate([a!], {})).toThrow('至少改一项')
  })
  it('任何一件失败则全部不改（原子）', async () => {
    const [a, b] = await importThree()
    const before = JSON.stringify(wardrobe.snapshot())
    expect(() => wardrobe.batchUpdate([a!, 'missing', b!], { availability: 'stored' })).toThrow('已经不在了')
    expect(JSON.stringify(wardrobe.snapshot())).toBe(before)
  })
  it('想买转已有衣橱；已有衣物不受影响', async () => {
    const [wish] = await wardrobe.importGarments([fixture('w')], 'wishlist')
    const [own] = await wardrobe.importGarments([fixture('o')], 'owned')
    wardrobe.batchUpdate([wish!, own!], { markPurchased: true })
    const g = wardrobe.ui.data.garments
    expect(g.find((x) => x.id === wish)).toMatchObject({ collection: 'owned', shoppingStatus: 'purchased' })
    expect(g.find((x) => x.id === own)!.collection).toBe('owned')
  })
  it('洗护/收起会让搭配记录穿着时给出提醒', async () => {
    const [a] = await importThree()
    const outfit = wardrobe.createOutfit([a!], '测试')
    wardrobe.batchUpdate([a!], { availability: 'laundry' })
    expect(() => wardrobe.wear(outfit.id)).toThrow('洗护')
  })
  it('保存失败时不改变界面状态', async () => {
    const [a] = await importThree()
    const before = wardrobe.snapshot()
    vi.stubGlobal('uni', { getStorageSync: () => '', setStorageSync: () => { throw new Error('disk full') } })
    expect(() => wardrobe.batchUpdate([a!], { favorite: true })).toThrow('disk full')
    expect(wardrobe.snapshot()).toEqual(before)
  })
  it('applyBatch 去重季节并校验', () => {
    const garment = demoState().garments[0]!
    expect(applyBatch(garment, { seasons: ['春', '春'] }, 'now').seasons).toEqual(['春'])
    expect(isEmptyPatch({})).toBe(true)
    expect(isEmptyPatch({ favorite: false })).toBe(false) // false is a real choice, not "unset".
  })
})

describe('批量删除', () => {
  it('只删除没有搭配和穿着记录引用的衣物，其余保留并计数', async () => {
    const [a, b, c] = await importThree()
    wardrobe.createOutfit([a!], '用到了a')
    expect(wardrobe.deleteGarments([a!, b!, c!, 'ghost'])).toEqual({ deleted: 2, kept: 2 })
    expect(wardrobe.ui.data.garments.map((g) => g.id)).toEqual([a])
  })
  it('没有可删除的衣物时不写入', async () => {
    const [a] = await importThree()
    wardrobe.createOutfit([a!], 'x')
    const raw = storage.get('yixu.wardrobe.v1')
    expect(wardrobe.deleteGarments([a!])).toEqual({ deleted: 0, kept: 1 })
    expect(storage.get('yixu.wardrobe.v1')).toBe(raw)
  })
})

describe('CSV 导出', () => {
  it('转义逗号、引号和换行', () => {
    expect(csvCell('a,b')).toBe('"a,b"')
    expect(csvCell('say "hi"')).toBe('"say ""hi"""')
    expect(csvCell('line1\nline2')).toBe('"line1\nline2"')
    expect(csvCell(null)).toBe('')
    expect(csvCell(0)).toBe('0')
  })
  it('防止公式注入：以 = + - @ 开头的文本被中和', () => {
    for (const text of ['=HYPERLINK("http://x")', '+1+1', '-2+3', '@SUM(A1)', '\tcmd']) expect(csvCell(text).replace(/^"/, '').startsWith("'")).toBe(true)
    expect(csvCell('正常名称')).toBe('正常名称')
    expect(csvCell(-5)).toBe("'-5") // Negative numbers are also neutralised; prices are never negative in this app.
  })
  it('导出含表头、BOM、每件一行，并带穿着次数与最近穿着', () => {
    const state = demoState()
    state.wearLogs.push({ id: 'w1', date: '2026-11-10', outfitId: 'demo-outfit-1', garmentIds: ['demo-garment-0'], planId: null })
    state.garments[1]!.name = '=恶意公式'
    const csv = garmentsToCsv(state, '2026-11-18')
    const lines = csv.trim().split('\r\n')
    expect(csv.startsWith('﻿')).toBe(true)
    expect(lines).toHaveLength(1 + state.garments.length)
    expect(lines[0]!.replace('﻿', '')).toBe(CSV_HEADER.join(','))
    expect(lines[1]).toContain('蓝色条纹衬衫')
    expect(lines[1]).toContain(',1,2026-11-10,')
    expect(lines[2]!.startsWith("'=恶意公式")).toBe(true)
  })
  it('想买清单也导出，并标明清单', () => {
    const state = demoState(); state.garments[0]!.collection = 'wishlist'
    expect(garmentsToCsv(state).split('\r\n')[1]).toContain('想买清单')
  })
})
