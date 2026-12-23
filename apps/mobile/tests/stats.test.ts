import { describe, expect, it } from 'vitest'
import { demoState } from '../src/domain/demo'
import { categoryBreakdown, colorBreakdown, daysBetween, formatMoney, garmentUsage, idleGarments, idleLabel, mostWorn, seasonBreakdown, summarize } from '../src/domain/stats'
import type { WardrobeState } from '../src/domain/schema'

const TODAY = '2026-11-18'
function state(): WardrobeState {
  const s = demoState()
  s.settings.season = '秋'; s.settings.seasonSetOn = TODAY
  s.garments.forEach((g) => { g.createdAt = '2026-01-01T00:00:00.000Z'; g.seasons = ['春', '夏', '秋', '冬'] })
  return s
}
const wear = (s: WardrobeState, date: string, ids: string[], id = `w-${date}-${ids.join('')}`) =>
  s.wearLogs.push({ id, date, outfitId: 'demo-outfit-1', garmentIds: ids, planId: null })

describe('衣物使用统计', () => {
  it('日期差按本地日历日计算，跨月跨年正确', () => {
    expect(daysBetween('2026-10-31', '2026-11-18')).toBe(18)
    expect(daysBetween('2025-12-31', '2026-01-01')).toBe(1)
  })
  it('只有实际穿着计数，计划不算；同一天重复衣物只计一次', () => {
    const s = state()
    wear(s, '2026-11-10', ['demo-garment-0', 'demo-garment-0'])
    const usage = garmentUsage(s, TODAY).find((u) => u.garment.id === 'demo-garment-0')!
    expect(s.plans.length).toBeGreaterThan(0)
    expect(usage.wears).toBe(1)
    expect(usage.lastWorn).toBe('2026-11-10')
    expect(usage.daysSince).toBe(8)
    expect(garmentUsage(s, TODAY).find((u) => u.garment.id === 'demo-garment-1')!.wears).toBe(0)
  })
  it('想买清单不进入统计', () => {
    const s = state(); s.garments[0]!.collection = 'wishlist'
    expect(garmentUsage(s, TODAY).map((u) => u.garment.id)).not.toContain('demo-garment-0')
  })
  it('单次成本 = 价格 ÷ 穿着次数；没有价格或没穿过则为空', () => {
    const s = state()
    s.garments[0]!.price = 240
    wear(s, '2026-11-01', ['demo-garment-0']); wear(s, '2026-11-02', ['demo-garment-0']); wear(s, '2026-11-03', ['demo-garment-0'])
    s.garments[1]!.price = null; wear(s, '2026-11-01', ['demo-garment-1'])
    const usage = garmentUsage(s, TODAY)
    expect(usage.find((u) => u.garment.id === 'demo-garment-0')!.costPerWear).toBe(80)
    expect(usage.find((u) => u.garment.id === 'demo-garment-1')!.costPerWear).toBeNull()
    expect(usage.find((u) => u.garment.id === 'demo-garment-2')!.costPerWear).toBeNull()
  })
})

describe('闲置提醒', () => {
  it('超过阈值没穿或从未穿过的衣物才提醒；新买的有宽限期', () => {
    const s = state()
    wear(s, '2026-11-10', ['demo-garment-0'])
    wear(s, '2026-08-01', ['demo-garment-1'])
    s.garments[2]!.createdAt = '2026-11-10T00:00:00.000Z' // Bought 8 days ago, still in its grace period.
    const ids = idleGarments(s, { today: TODAY }).map((u) => u.garment.id)
    expect(ids).not.toContain('demo-garment-0')
    expect(ids).toContain('demo-garment-1')
    expect(ids).not.toContain('demo-garment-2')
    expect(ids).toContain('demo-garment-3')
  })
  it('从未穿过的排在最前，其余按未穿天数从多到少', () => {
    const s = state()
    s.garments.forEach((g, i) => { if (i > 2) g.availability = 'stored' })
    wear(s, '2026-06-01', ['demo-garment-0']); wear(s, '2026-08-01', ['demo-garment-1'])
    expect(idleGarments(s, { today: TODAY }).map((u) => u.garment.id)).toEqual(['demo-garment-2', 'demo-garment-0', 'demo-garment-1'])
  })
  it('不提醒应季之外和刻意收起的衣物', () => {
    const s = state()
    s.garments[0]!.seasons = ['夏']
    s.garments[1]!.availability = 'stored'
    const ids = idleGarments(s, { today: TODAY, season: '秋' }).map((u) => u.garment.id)
    expect(ids).not.toContain('demo-garment-0')
    expect(ids).not.toContain('demo-garment-1')
    expect(idleGarments(s, { today: TODAY, season: '夏' }).map((u) => u.garment.id)).toContain('demo-garment-0')
  })
  it('未设置季节视为四季皆宜', () => {
    const s = state(); s.garments[0]!.seasons = []
    expect(idleGarments(s, { today: TODAY, season: '冬' }).map((u) => u.garment.id)).toContain('demo-garment-0')
  })
  it('提示文案', () => {
    const s = state(); wear(s, '2025-01-01', ['demo-garment-0'])
    const usage = garmentUsage(s, TODAY)
    expect(idleLabel(usage.find((u) => u.garment.id === 'demo-garment-0')!)).toBe('一年多没穿')
    expect(idleLabel(usage.find((u) => u.garment.id === 'demo-garment-1')!)).toBe('还没穿过')
    wear(s, '2026-09-01', ['demo-garment-1'])
    expect(idleLabel(garmentUsage(s, TODAY).find((u) => u.garment.id === 'demo-garment-1')!)).toBe('78天没穿')
  })
})

describe('汇总与分布', () => {
  it('最常穿：次数多的在前，同次数最近穿的在前', () => {
    const s = state()
    wear(s, '2026-11-01', ['demo-garment-0', 'demo-garment-1']); wear(s, '2026-11-05', ['demo-garment-0', 'demo-garment-2']); wear(s, '2026-11-06', ['demo-garment-1'])
    const top = mostWorn(s, 3, TODAY).map((u) => [u.garment.id, u.wears])
    expect(top).toEqual([['demo-garment-1', 2], ['demo-garment-0', 2], ['demo-garment-2', 1]]) // 1 was worn most recently (11-06 vs 11-05).
  })
  it('汇总：件数、总价、近30天穿着、从未穿过、喜欢', () => {
    const s = state()
    s.garments[3]!.price = null
    wear(s, '2026-11-18', ['demo-garment-0']); wear(s, '2026-10-20', ['demo-garment-0']); wear(s, '2026-10-19', ['demo-garment-0'])
    const summary = summarize(s, TODAY)
    expect(summary.owned).toBe(11)
    expect(summary.pricedCount).toBe(10)
    expect(summary.totalValue).toBe(239 + 329 + 99 + 269 + 469 + 599 + 329 + 399 + 189 + 129)
    expect(summary.wearsLast30).toBe(2) // 10-19 is 30 days before the 18th: just outside the window.
    expect(summary.neverWorn).toBe(10)
    expect(summary.favorites).toBe(2)
  })
  it('类别、颜色、季节分布只统计已有衣物并按数量排序', () => {
    const s = state()
    s.garments[8]!.collection = 'wishlist'
    const categories = categoryBreakdown(s)
    expect(categories[0]).toMatchObject({ key: 'tops', count: 3 })
    expect(categories.find((c) => c.key === 'bags')).toBeUndefined()
    const colors = colorBreakdown(s)
    expect(colors.reduce((n, c) => n + c.count, 0)).toBe(10)
    expect(colors[0]!.count).toBeGreaterThanOrEqual(colors.at(-1)!.count)
    expect(colors.every((c) => /^#/.test(c.hex ?? ''))).toBe(true)
    s.garments[0]!.seasons = ['夏']; s.garments[1]!.seasons = []
    const seasons = seasonBreakdown(s)
    expect(seasons.find((x) => x.key === '夏')!.count).toBe(9)
    expect(seasons.find((x) => x.key === 'unset')!.count).toBe(1)
  })
  it('金额格式', () => {
    expect([formatMoney(0), formatMoney(12.34), formatMoney(80), formatMoney(1234.5), formatMoney(NaN)]).toEqual(['¥0', '¥12.3', '¥80', '¥1,235', '—'])
  })
})
