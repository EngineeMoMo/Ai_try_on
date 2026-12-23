import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { conditions } from '../src/domain/conditions'
import { demoState } from '../src/domain/demo'
import { outfitWith } from '../src/domain/outfits'
import { suggestOutfit } from '../src/domain/recommend'
import { defaultState, stateSchema, type MediaAsset, type Settings } from '../src/domain/schema'
import { reviewLook } from '../src/domain/studio'
import { wardrobe } from '../src/stores/wardrobe'

const settings = (patch: Partial<Settings> = {}): Settings => ({ ...defaultState().settings, ...patch })
const seasonOn = (day: string, patch: Partial<Settings> = {}) => conditions(settings(patch), day).season

describe('季节自动更新', () => {
  it('没有手动选过时跟着日历走，换季当天就变', () => {
    expect(['2026-02-28', '2026-03-01', '2026-05-31', '2026-06-01', '2026-08-31', '2026-09-01', '2026-11-30', '2026-12-01', '2027-01-15'].map((day) => seasonOn(day)))
      .toEqual(['冬', '春', '春', '夏', '夏', '秋', '秋', '冬', '冬'])
  })
  it('旧数据只存了季节、没有日期：不再一直停在当时的季节', () => {
    const old = JSON.parse(JSON.stringify(defaultState()))
    old.settings.season = '秋'; delete old.settings.seasonSetOn; delete old.settings.temperatureSetOn
    const loaded = stateSchema.parse(old)
    expect(conditions(loaded.settings, '2026-12-23')).toMatchObject({ season: '冬', picked: false, temperature: null })
  })
  it('手动选的季节一直用到下次换季，之后自动恢复', () => {
    const summer = { season: '夏', seasonSetOn: '2026-09-02' } as const
    expect(conditions(settings(summer), '2026-09-02')).toMatchObject({ season: '夏', picked: true })
    expect(seasonOn('2026-11-30', summer)).toBe('夏')
    expect(conditions(settings(summer), '2026-12-01')).toMatchObject({ season: '冬', picked: false })
  })
  it('冬天跨年算同一个冬天；去年同一季节选的不算数', () => {
    const spring = { season: '春', seasonSetOn: '2026-12-20' } as const
    expect(seasonOn('2027-02-28', spring)).toBe('春')
    expect(seasonOn('2027-03-01', spring)).toBe('春') // now by the calendar
    expect(seasonOn('2027-12-20', spring)).toBe('冬')
  })
})

describe('气温只用当天填的', () => {
  it('第二天就不再使用，也不编一个数字出来', () => {
    const typed = settings({ temperature: 8, temperatureSetOn: '2026-09-10' })
    expect(conditions(typed, '2026-09-10')).toMatchObject({ temperature: 8, cold: true, wantsOuterwear: true })
    expect(conditions(typed, '2026-09-11')).toMatchObject({ temperature: null, cold: false, wantsOuterwear: true })
  })
  it('没填气温时按季节决定外套，说明里不出现温度', () => {
    const wearing = (day: string) => { const s = suggestOutfit(demoState(), 0, day); return { coat: s.garments.some((g) => g.category === 'outerwear'), text: s.highlights.join() } }
    expect(wearing('2026-07-15').coat).toBe(false)
    expect(wearing('2026-12-23')).toMatchObject({ coat: true, text: expect.stringContaining('冬季天冷，加了一件') })
    expect(wearing('2026-10-10').text).toContain('秋季早晚偏凉')
    for (const day of ['2026-07-15', '2026-10-10', '2026-12-23']) expect(wearing(day).text).not.toContain('℃')
  })
  it('填了气温就按气温：冬天的暖和日子不加外套，夏天的冷天加', () => {
    const state = demoState()
    const coat = (temperature: number, day: string) => { state.settings.temperature = temperature; state.settings.temperatureSetOn = day; return suggestOutfit(state, 0, day).garments.some((g) => g.category === 'outerwear') }
    expect(coat(24, '2026-12-23')).toBe(false)
    expect(coat(16, '2026-07-15')).toBe(true)
  })
})

describe('打开着的应用', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    if (wardrobe.ui.demo) wardrobe.endDemo()
    wardrobe.ui.data = defaultState(); wardrobe.ui.loadingError = ''; wardrobe.ui.initialized = true
    const storage = new Map<string, string>()
    vi.stubGlobal('uni', { getStorageSync: (key: string) => storage.get(key) ?? '', setStorageSync: (key: string, value: string) => storage.set(key, value), removeStorageSync: (key: string) => storage.delete(key) })
  })
  afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals() })

  it('新导入的衣物用现在的季节，不用很久以前存下的', async () => {
    vi.setSystemTime(new Date('2026-12-23T10:00:00'))
    wardrobe.ui.data.settings.season = '秋'
    const asset: MediaAsset = { id: 'p', kind: 'garment', storage: 'bundled', path: '/static/demo/shirt.svg', mime: 'image/svg+xml', size: 0, createdAt: new Date().toISOString(), name: '新衣服' }
    await wardrobe.importGarments([asset], 'owned')
    expect(wardrobe.ui.data.garments[0]!.seasons).toEqual(['冬'])
  })
  it('搭配台的季节和冷热提醒也跟着日历走', () => {
    vi.setSystemTime(new Date('2026-12-23T10:00:00'))
    const state = demoState(); state.garments[0]!.seasons = ['秋']
    expect(reviewLook(state, { top: 'demo-garment-0', bottom: 'demo-garment-3' }).notes).toEqual(expect.arrayContaining(['「蓝色条纹衬衫」不是冬季的衣服。', '冬季天冷，可以加一件外套。']))
    vi.setSystemTime(new Date('2026-07-15T10:00:00'))
    expect(reviewLook(state, { outer: 'demo-garment-6' }).notes).toContain('夏季天热，外套可能偏热。')
  })
})

describe('同一套搭配只存一份', () => {
  it('同样的衣物不管顺序都算同一套；多一件或少一件都不算', () => {
    const state = demoState(), saved = state.outfits[0]!
    expect(outfitWith(state, [...saved.garmentIds].reverse())?.id).toBe(saved.id)
    expect(outfitWith(state, saved.garmentIds.slice(1))).toBeUndefined()
    expect(outfitWith(state, [...saved.garmentIds, 'demo-garment-9'])).toBeUndefined()
    expect(outfitWith(state, [])).toBeUndefined()
  })
})
