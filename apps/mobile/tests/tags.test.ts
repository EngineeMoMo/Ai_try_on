import { describe, expect, it } from 'vitest'
import { defaultState, garmentSchema, MAX_TAGS, type Garment, type WardrobeState } from '../src/domain/schema'
import { applyBatch } from '../src/domain/batch'
import { collectTags, hasAllTags, mergeTags, normalizeTag, parseTags } from '../src/domain/tags'
import { demoState } from '../src/domain/demo'
import { garmentsToCsv } from '../src/domain/csv'

const NOW = '2026-01-01T00:00:00.000Z'
function garment(patch: Partial<Garment> = {}): Garment {
  return garmentSchema.parse({ id: 'g1', name: '白衬衫', category: 'tops', mediaId: null, color: '白色', colorHex: '#F4F4F0', seasons: ['春'], occasions: ['通勤'], availability: 'ready', collection: 'owned', shoppingStatus: 'purchased', accessory: 'other', cutout: null, brand: '', size: '', price: null, location: '', note: '', productUrl: '', favorite: false, createdAt: NOW, updatedAt: NOW, ...patch })
}

describe('标签：解析与规范化', () => {
  it('用空格、逗号、顿号、分号、斜杠分隔；去掉 #；重复（不分大小写）只留第一个', () => {
    expect(parseTags('面试 出差，基础款、#夏天; Casual / casual |CASUAL').tags).toEqual(['面试', '出差', '基础款', '夏天', 'Casual'])
  })
  it('全角字符规范化；控制字符被去掉；空输入得到空列表', () => {
    expect(normalizeTag('　＃ＡＢＣ　')).toBe('ABC')
    expect(normalizeTag('a\u0000b\u0007c')).toBe('abc')
    expect(parseTags('   ,， ').tags).toEqual([])
  })
  it('超长的标签被截断并报告；超过 10 个的被丢弃并报告', () => {
    const long = '长'.repeat(30)
    const parsed = parseTags(`${long} ${Array.from({ length: 12 }, (_, i) => `t${i}`).join(' ')}`)
    expect(parsed.tags[0]).toHaveLength(20)
    expect(parsed.tooLong).toEqual([long])
    expect(parsed.tags).toHaveLength(MAX_TAGS)
    expect(parsed.overflow).toEqual(['t9', 't10', 't11'])
  })
  it('标签里不会出现分隔符，所以导出再导入不会被拆开', () => {
    expect(normalizeTag('a/b')).toBe('ab')
    expect(parseTags('a/b').tags).toEqual(['a', 'b'])
  })
})

describe('标签：统计、筛选、合并', () => {
  const list = [garment({ id: 'a', tags: ['面试', '基础款'] }), garment({ id: 'b', tags: ['基础款', 'Casual'] }), garment({ id: 'c', tags: ['Casual'] }), garment({ id: 'd', tags: ['CASUAL'] })]
  it('按使用次数排序，大小写不同的算同一个', () => {
    expect(collectTags(list)).toEqual([{ tag: 'Casual', count: 3 }, { tag: '基础款', count: 2 }, { tag: '面试', count: 1 }])
  })
  it('多个标签是“并且”；不选标签不限制；不分大小写', () => {
    expect(list.filter((g) => hasAllTags(g, ['基础款'])).map((g) => g.id)).toEqual(['a', 'b'])
    expect(list.filter((g) => hasAllTags(g, ['基础款', 'casual'])).map((g) => g.id)).toEqual(['b'])
    expect(list.filter((g) => hasAllTags(g, [])).length).toBe(4)
    expect(list.filter((g) => hasAllTags(g, ['不存在'])).length).toBe(0)
  })
  it('mergeTags：添加、移除（不分大小写）、不重复，超过上限会报告', () => {
    expect(mergeTags(['a', 'B'], ['b', 'c'], ['A'])).toEqual({ tags: ['B', 'c'], overflow: false })
    const full = Array.from({ length: MAX_TAGS }, (_, i) => `t${i}`)
    expect(mergeTags(full, ['extra']).overflow).toBe(true)
    expect(mergeTags(full, ['extra'], ['t0']).overflow).toBe(false)
  })
})

describe('标签：数据与兼容', () => {
  it('以前保存的衣物（没有 tags 字段）读出来是空列表', () => {
    const legacy: Record<string, unknown> = { ...garment() }
    delete legacy.tags
    expect(garmentSchema.parse(legacy).tags).toEqual([])
  })
  it('超过 10 个或单个超过 20 个字的标签被数据校验拒绝', () => {
    expect(() => garment({ tags: Array.from({ length: 11 }, (_, i) => `t${i}`) })).toThrow()
    expect(() => garment({ tags: ['长'.repeat(21)] })).toThrow()
  })
  it('批量：添加和移除标签只动标签；超过上限时整批失败并说明是哪件', () => {
    const base = garment({ tags: ['a', 'b'] })
    expect(applyBatch(base, { addTags: ['c'], removeTags: ['a'] }, NOW).tags).toEqual(['b', 'c'])
    expect(applyBatch(base, { addTags: [] }, NOW).tags).toEqual(['a', 'b'])
    const full = garment({ name: '满标签', tags: Array.from({ length: MAX_TAGS }, (_, i) => `t${i}`) })
    expect(() => applyBatch(full, { addTags: ['x'] }, NOW)).toThrow('满标签')
  })
  it('示例衣橱带有标签，导出的表格里有“标签”列，用 / 连接', () => {
    const state: WardrobeState = demoState()
    expect(collectTags(state.garments).length).toBeGreaterThan(3)
    const [header, first] = garmentsToCsv(state).replace('﻿', '').split('\r\n')
    expect(header!.split(',')).toContain('标签')
    expect(first).toContain('通勤/基础款')
    expect(defaultState().garments).toEqual([])
  })
})
