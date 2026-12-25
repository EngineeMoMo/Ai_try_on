import { describe, expect, it } from 'vitest'
import { defaultState, garmentSchema, stateSchema, validateRelations, CATEGORIES, COLORS, OCCASIONS, SEASONS, type Garment, type WardrobeState } from '../src/domain/schema'
import { suggestOutfit } from '../src/domain/recommend'
import { categoryBreakdown, colorBreakdown, idleGarments, mostWorn, summarize } from '../src/domain/stats'
import { createRepository, type KeyValueStore } from '../src/repositories/state'
import { auditMedia } from '../src/domain/mediaAudit'

/** Household-scale wardrobes are a few hundred items; these budgets are generous ceilings, not benchmarks. */
export function bigWardrobe(count: number, wears = count * 4): WardrobeState {
  const s = defaultState()
  const now = '2026-01-01T00:00:00.000Z'
  for (let i = 0; i < count; i++) {
    const color = COLORS[i % COLORS.length]!
    s.media.push({ id: `m${i}`, kind: 'garment', storage: 'indexeddb', path: `m${i}`, mime: 'image/jpeg', size: 200_000, createdAt: now, name: `m${i}` })
    s.garments.push(garmentSchema.parse({
      id: `g${i}`, name: `衣物${i}`, category: CATEGORIES[i % CATEGORIES.length]!.id, mediaId: `m${i}`, color: color.name, colorHex: color.hex,
      seasons: [SEASONS[i % 4]!, SEASONS[(i + 1) % 4]!], occasions: [OCCASIONS[i % OCCASIONS.length]!], availability: i % 17 === 0 ? 'laundry' : 'ready',
      collection: i % 11 === 0 ? 'wishlist' : 'owned', shoppingStatus: 'purchased', accessory: 'other', cutout: null, brand: '品牌', size: 'M', price: 100 + i, location: '衣柜', note: '', productUrl: '', catalogId: '', tags: [],
      favorite: i % 7 === 0, createdAt: now, updatedAt: now,
    } satisfies Garment))
  }
  const owned = s.garments.filter((g) => g.collection === 'owned').map((g) => g.id)
  for (let o = 0; o < Math.min(200, count); o++) s.outfits.push({ id: `o${o}`, name: `搭配${o}`, garmentIds: [owned[o % owned.length]!, owned[(o * 3 + 1) % owned.length]!], occasion: '通勤', note: '', createdAt: now })
  for (let w = 0; w < wears; w++) {
    const day = new Date(Date.UTC(2025, 0, 1) + (w % 700) * 86_400_000).toISOString().slice(0, 10)
    s.wearLogs.push({ id: `w${w}`, date: day, outfitId: `o${w % s.outfits.length}`, garmentIds: [owned[w % owned.length]!, owned[(w * 5 + 2) % owned.length]!], planId: null })
  }
  return s
}
const time = <T>(fn: () => T): [T, number] => { const t = performance.now(); const value = fn(); return [value, performance.now() - t] }
function memory(): KeyValueStore { const m = new Map<string, string>(); return { get: (k) => m.get(k) ?? null, set: (k, v) => { m.set(k, v) }, remove: (k) => { m.delete(k) } } }

describe('大衣橱（600件衣物、2400条穿着记录）', () => {
  const state = bigWardrobe(600)

  it('数据合法，且完整校验在预算内', () => {
    const [, ms] = time(() => { const parsed = stateSchema.parse(state); validateRelations(parsed) })
    expect(ms).toBeLessThan(1500)
  })
  it('保存与读取（含序列化、校验、恢复点）在预算内', () => {
    const repo = createRepository(memory(), 'perf')
    const [, saveMs] = time(() => { repo.save(state); repo.save(state) })
    const [loaded, loadMs] = time(() => repo.load())
    expect(loaded.state.garments).toHaveLength(600)
    expect(saveMs).toBeLessThan(3000)
    expect(loadMs).toBeLessThan(1500)
  })
  it('统计和推荐能在交互时间内完成', () => {
    const [, statsMs] = time(() => { summarize(state, '2026-11-18'); mostWorn(state, 5, '2026-11-18'); idleGarments(state, { today: '2026-11-18' }); categoryBreakdown(state); colorBreakdown(state) })
    const [, suggestMs] = time(() => { for (let offset = 0; offset < 20; offset++) suggestOutfit(state, offset, '2026-11-18') })
    expect(statsMs).toBeLessThan(500)
    expect(suggestMs).toBeLessThan(1000)
  })
  it('素材审计在预算内', () => {
    const stored = state.media.map((m) => m.id).concat(Array.from({ length: 300 }, (_, i) => `ghost${i}`))
    const [report, ms] = time(() => auditMedia(state, stored))
    expect(report.untrackedIds).toHaveLength(300)
    expect(ms).toBeLessThan(300)
  })
  it('序列化大小在浏览器存储配额内（localStorage 通常约5MB）', () => {
    const bytes = JSON.stringify(state).length * 2 // UTF-16 worst case
    expect(bytes).toBeLessThan(5 * 1024 * 1024)
  })
})
