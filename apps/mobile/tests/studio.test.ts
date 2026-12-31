import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { demoState } from '../src/domain/demo'
import { defaultState, type Garment, type WardrobeState } from '../src/domain/schema'
import { accessoryKind, cycle, lookFromIds, lookGarments, lookIds, pickable, randomLook, reviewLook, sameGarments, slotOf, takeOff, wear, type Look } from '../src/domain/studio'
import { wardrobe } from '../src/stores/wardrobe'
import { openInStudio, resetStudio, studio } from '../src/stores/studio'
import { dateKey } from '../src/domain/outfits'
import { CATALOG_GARMENTS } from '../src/domain/catalog'

const state = (): WardrobeState => { const s = demoState(); s.garments.forEach((g) => { g.seasons = ['春', '夏', '秋', '冬'] }); return s }
const g = (s: WardrobeState, id: string): Garment => s.garments.find((x) => x.id === id)!
// Demo garments: 0 shirt, 1 knit, 2 tee, 3 jeans, 4 trousers, 5 dress, 6 coat, 7 shoes, 8 bag, 9 scarf, 10 hat

describe('部位规则', () => {
  it('每类衣物落在对应部位；配饰按类型分：围巾在颈、帽子在头、腰带在腰、其余在配饰位', () => {
    const s = state()
    expect(['0', '3', '5', '6', '7', '8', '9', '10'].map((i) => slotOf(g(s, `demo-garment-${i}`)))).toEqual(['top', 'bottom', 'dress', 'outer', 'shoes', 'bag', 'neck', 'head'])
    const belt = { ...g(s, 'demo-garment-9'), accessory: 'belt' as const }
    const ring = { ...g(s, 'demo-garment-9'), accessory: 'jewelry' as const }
    expect([slotOf(belt), slotOf(ring)]).toEqual(['waist', 'extra'])
  })
  it('没有填写配饰类型时，按名称猜：围巾、帽子、腰带、首饰', () => {
    const base = { ...demoState().garments[9]!, accessory: 'other' as const }
    const named = (name: string) => accessoryKind({ ...base, name })
    expect([named('格子围巾'), named('棒球帽'), named('真皮皮带'), named('银项链'), named('神秘小物')]).toEqual(['scarf', 'hat', 'belt', 'jewelry', 'other'])
    expect(accessoryKind({ ...base, name: '格子围巾', accessory: 'hat' })).toBe('hat') // The stored type always wins.
  })
})

describe('穿上与取下', () => {
  it('点一次穿上，再点一次取下；同部位后选的替换先选的', () => {
    const s = state()
    let look: Look = wear({}, g(s, 'demo-garment-0'))
    expect(look.top).toBe('demo-garment-0')
    look = wear(look, g(s, 'demo-garment-1'))
    expect(look.top).toBe('demo-garment-1')
    look = wear(look, g(s, 'demo-garment-1'))
    expect(look.top).toBeUndefined()
  })
  it('连衣裙与上装、下装互斥', () => {
    const s = state()
    let look = lookFromIds(['demo-garment-0', 'demo-garment-3', 'demo-garment-7'], s.garments)
    look = wear(look, g(s, 'demo-garment-5'))
    expect(look).toEqual({ dress: 'demo-garment-5', shoes: 'demo-garment-7' })
    look = wear(look, g(s, 'demo-garment-4'))
    expect(look).toEqual({ bottom: 'demo-garment-4', shoes: 'demo-garment-7' })
  })
  it('外套、围巾、帽子、包可以叠加，互不影响', () => {
    const s = state()
    const look = lookFromIds(['demo-garment-0', 'demo-garment-3', 'demo-garment-6', 'demo-garment-9', 'demo-garment-10', 'demo-garment-8'], s.garments)
    expect(Object.keys(look).sort()).toEqual(['bag', 'bottom', 'head', 'neck', 'outer', 'top'])
  })
  it('取下某个部位', () => {
    expect(takeOff({ top: 'a', shoes: 'b' }, 'top')).toEqual({ shoes: 'b' })
  })
  it('按身体从上到下的顺序给出编号，保存的搭配就按这个顺序', () => {
    const s = state()
    const look = lookFromIds(['demo-garment-7', 'demo-garment-3', 'demo-garment-0', 'demo-garment-9', 'demo-garment-6'], s.garments)
    expect(lookIds(look)).toEqual(['demo-garment-9', 'demo-garment-6', 'demo-garment-0', 'demo-garment-3', 'demo-garment-7'])
    expect(lookGarments(look, s.garments).map((x) => x.name)[0]).toBe('蓝灰格纹围巾')
  })
  it('从已保存的搭配还原：未知编号被跳过；同部位冲突时后者生效', () => {
    const s = state()
    expect(lookFromIds(['ghost', 'demo-garment-0', 'demo-garment-1'], s.garments)).toEqual({ top: 'demo-garment-1' })
  })
})

describe('挑选范围与换一件', () => {
  it('默认只看已有衣橱；打开“包含想买的”才会出现想买清单', () => {
    const s = state(); g(s, 'demo-garment-2').collection = 'wishlist'
    expect(pickable(s, false).map((x) => x.id)).not.toContain('demo-garment-2')
    expect(pickable(s, true).map((x) => x.id)).toContain('demo-garment-2')
  })
  it('换一件在同部位里循环，跳过洗护和收起的，且不影响其他部位', () => {
    const s = state(); g(s, 'demo-garment-1').availability = 'laundry'; g(s, 'demo-garment-2').availability = 'ready'
    let look: Look = { top: 'demo-garment-0', shoes: 'demo-garment-7' }
    look = cycle(s, look, 'top')
    expect(look.top).toBe('demo-garment-2') // demo-garment-1 is in the laundry.
    look = cycle(s, look, 'top')
    expect(look.top).toBe('demo-garment-0') // Wraps around.
    expect(look.shoes).toBe('demo-garment-7')
    expect(cycle(s, look, 'top', -1).top).toBe('demo-garment-2')
  })
  it('空部位上“换一件”从第一件开始；没有可选衣物时原样返回', () => {
    const s = state()
    expect(cycle(s, {}, 'top').top).toBe('demo-garment-0')
    expect(cycle(defaultState(), { top: 'x' }, 'top')).toEqual({ top: 'x' })
  })
  it('随机一套来自每日推荐，换偏移得到不同的搭配', () => {
    const s = state()
    const first = lookIds(randomLook(s, 0, '2026-11-18')), second = lookIds(randomLook(s, 1, '2026-11-18'))
    expect(first.length).toBeGreaterThan(2)
    expect(first).not.toEqual(second)
  })
})

describe('搭配检查', () => {
  it('洗护中、已收起、想买的会作为问题提示，想买的说明还不能安排', () => {
    const s = state(); g(s, 'demo-garment-0').availability = 'laundry'; g(s, 'demo-garment-3').availability = 'stored'; g(s, 'demo-garment-7').collection = 'wishlist'
    const { problems, saving } = reviewLook(s, lookFromIds(['demo-garment-0', 'demo-garment-3', 'demo-garment-7'], s.garments))
    expect(problems).toEqual(['鞋履还没买', '上装在洗护中', '下装已收起'])
    expect(saving).toEqual(['鞋履还没买，不能安排哪天穿', '上装在洗护中', '下装已收起'])
  })
  it('几件一样的合成一句，说有几件；名字再长，人台旁边的每一句也短', () => {
    const s = state(); s.settings.season = '夏'; s.settings.seasonSetOn = dateKey(); s.settings.temperature = 30; s.settings.temperatureSetOn = dateKey()
    s.garments.forEach((one) => { one.name = '名'.repeat(80); one.collection = 'wishlist'; one.seasons = ['冬'] })
    const look = lookFromIds(['demo-garment-0', 'demo-garment-3', 'demo-garment-6', 'demo-garment-7', 'demo-garment-8'], s.garments)
    const { problems, notes, missing, saving } = reviewLook(s, look)
    expect(problems).toEqual(['有 5 件还没买']); expect(saving).toEqual(['有 5 件还没买，不能安排哪天穿'])
    expect(notes).toContain('有 5 件不是夏季的')
    for (const slot of [['demo-garment-0'], ['demo-garment-3', 'demo-garment-6'], ['demo-garment-8']]) {
      const one = reviewLook(s, lookFromIds(slot, s.garments))
      for (const words of [...one.problems, ...one.notes, ...one.missing]) expect(words.length, words).toBeLessThanOrEqual(10)
    }
    for (const words of [...problems, ...notes, ...missing]) expect(words.length, words).toBeLessThanOrEqual(10)
  })
  it('用到内置款式时，保存前说明它们会加入想买；人台旁边只说有几件', () => {
    const look = lookFromIds([...CATALOG_GARMENTS.slice(0, 1), ...CATALOG_GARMENTS.filter((one) => one.category === 'shoes').slice(0, 1)].map((one) => one.id), [...CATALOG_GARMENTS])
    const review = reviewLook(state(), look)
    expect(review.problems).toEqual([]); expect(review.notes).toContain('有 2 件内置款式'); expect(review.saving).toEqual(['有 2 件内置款式，保存时会加入想买'])
  })
  it('缺少什么如实说：没有上装、下装、鞋', () => {
    const s = state()
    expect(reviewLook(s, lookFromIds(['demo-garment-8'], s.garments)).missing).toEqual(['没选上装、下装、鞋'])
    expect(reviewLook(s, lookFromIds(['demo-garment-5', 'demo-garment-7'], s.garments)).missing).toEqual([])
  })
  it('颜色冲突和协调都会说明；已知冲突如红配绿', () => {
    const s = state(); g(s, 'demo-garment-0').color = '红色'; g(s, 'demo-garment-3').color = '绿色'
    expect(reviewLook(s, lookFromIds(['demo-garment-0', 'demo-garment-3'], s.garments)).notes).toContain('上装和下装撞色')
    expect(reviewLook(s, lookFromIds(['demo-garment-4', 'demo-garment-2'], s.garments)).notes).toContain('颜色协调')
  })
  it('气温提示：冷天没外套、热天有外套', () => {
    const s = state()
    s.settings.temperature = 8; s.settings.temperatureSetOn = dateKey()
    expect(reviewLook(s, lookFromIds(['demo-garment-0', 'demo-garment-3'], s.garments)).notes).toContain('8℃，加件外套')
    s.settings.temperature = 30
    expect(reviewLook(s, lookFromIds(['demo-garment-0', 'demo-garment-3', 'demo-garment-6'], s.garments)).notes).toContain('30℃，穿外套可能热')
  })
  it('不是当季的衣物会提示；空搭配没有任何提示', () => {
    const s = state(); s.settings.season = '夏'; s.settings.seasonSetOn = dateKey(); g(s, 'demo-garment-1').seasons = ['冬']
    expect(reviewLook(s, lookFromIds(['demo-garment-1'], s.garments)).notes.some((n) => n.includes('不是夏季'))).toBe(true)
    expect(reviewLook(s, {})).toEqual({ problems: [], notes: [], missing: [], saving: [] })
  })
})

describe('保存与编辑搭配（store）', () => {
  beforeEach(() => {
    if (wardrobe.ui.demo) wardrobe.endDemo()
    wardrobe.ui.data = defaultState(); wardrobe.ui.loadingError = ''; wardrobe.ui.initialized = true
    const store = new Map<string, string>()
    vi.stubGlobal('uni', { getStorageSync: (k: string) => store.get(k) ?? '', setStorageSync: (k: string, v: string) => store.set(k, v), removeStorageSync: (k: string) => store.delete(k) })
    wardrobe.ui.data = demoState(); wardrobe.ui.data.plans = []; wardrobe.ui.data.outfits = []; wardrobe.ui.data.wearLogs = []
    resetStudio()
  })
  it('更新搭配：换衣物、改名、改场景；日历仍指向它', () => {
    const outfit = wardrobe.createOutfit(['demo-garment-0', 'demo-garment-3'], '旧名字')
    wardrobe.schedule(outfit.id, '2026-12-01')
    const updated = wardrobe.updateOutfit(outfit.id, { name: ' 新名字 ', garmentIds: ['demo-garment-1', 'demo-garment-4', 'demo-garment-7'], occasion: '约会' })
    expect(updated).toMatchObject({ name: '新名字', occasion: '约会', garmentIds: ['demo-garment-1', 'demo-garment-4', 'demo-garment-7'] })
    expect(wardrobe.ui.data.plans[0]!.outfitId).toBe(outfit.id)
  })
  it('更新搭配：空名字保留原名；不存在的搭配或衣物会拒绝且不改动', () => {
    const outfit = wardrobe.createOutfit(['demo-garment-0'], '保留')
    expect(wardrobe.updateOutfit(outfit.id, { name: '   ' }).name).toBe('保留')
    const before = JSON.stringify(wardrobe.snapshot())
    expect(() => wardrobe.updateOutfit('ghost', { name: 'x' })).toThrow('已经不在了')
    expect(() => wardrobe.updateOutfit(outfit.id, { garmentIds: ['ghost'] })).toThrow('已经不在了')
    expect(JSON.stringify(wardrobe.snapshot())).toBe(before)
  })
  it('草稿：用已保存的搭配打开，保留名字和场景；含想买衣物时自动打开“包含想买的”', () => {
    wardrobe.ui.data.garments[2]!.collection = 'wishlist'
    const outfit = wardrobe.createOutfit(['demo-garment-0', 'demo-garment-2'], '试搭')
    openInStudio(outfit.garmentIds, outfit)
    expect(studio).toMatchObject({ name: '试搭', outfitId: outfit.id, includeWishlist: true })
    expect(Object.values(studio.look)).toContain('demo-garment-2')
    resetStudio()
    expect(studio.look).toEqual({}); expect(studio.outfitId).toBe('')
  })
  it('人台上是不是保存的那一套：件数和每一件都一样才算，顺序无所谓', () => {
    const outfit = wardrobe.createOutfit(['demo-garment-7', 'demo-garment-0', 'demo-garment-3'], '通勤')
    openInStudio(outfit.garmentIds, outfit)
    expect(lookIds(studio.look)).toEqual(['demo-garment-0', 'demo-garment-3', 'demo-garment-7']) // from the top down, not as saved
    expect(sameGarments(studio.look, outfit.garmentIds)).toBe(true)
    const s = wardrobe.ui.data
    // One piece changed for another, one taken off, one put on: each time it is another look.
    expect(sameGarments(wear(studio.look, g(s, 'demo-garment-1')), outfit.garmentIds)).toBe(false)
    expect(sameGarments(takeOff(studio.look, 'shoes'), outfit.garmentIds)).toBe(false)
    expect(sameGarments(wear(studio.look, g(s, 'demo-garment-6')), outfit.garmentIds)).toBe(false)
    // Changed and changed back: the saved outfit again.
    expect(sameGarments(wear(wear(studio.look, g(s, 'demo-garment-1')), g(s, 'demo-garment-0')), outfit.garmentIds)).toBe(true)
    expect(sameGarments({}, [])).toBe(true)
    expect(sameGarments({}, outfit.garmentIds)).toBe(false)
    // A saved outfit with two pieces for one place cannot stand on the stage whole: what the stage shows is not it.
    expect(sameGarments(lookFromIds(['demo-garment-0', 'demo-garment-1'], s.garments), ['demo-garment-0', 'demo-garment-1'])).toBe(false)
  })
  it('分享时只有没改动的保存过的搭配带着名字；改了还没保存的，和没保存过的一样没有名字', () => {
    const page = readFileSync(fileURLToPath(new URL('../src/pages/studio/StudioPage.vue', import.meta.url)), 'utf8')
    expect(page).toContain('const unchanged = computed(() => (editing.value && sameGarments(studio.look, editing.value.garmentIds) ? editing.value : undefined))')
    expect(page).toContain('<ShareLookSheet v-if="shareOpen" :garment-ids="worn" :name="unchanged?.name" @close="shareOpen = false" />')
    expect(page).not.toContain(':name="editing?.name"')
    // The sheet itself: a picture that arrives after the sheet was closed gets no address, and says nothing.
    const sheet = readFileSync(fileURLToPath(new URL('../src/components/ShareLookSheet.vue', import.meta.url)), 'utf8')
    expect(sheet).toContain("const made = await drawLook(pieces)\n    if (!open) return\n    picture.value = made; shown.value = URL.createObjectURL(made)")
    expect(sheet).toContain('onBeforeUnmount(() => { open = false; if (shown.value) URL.revokeObjectURL(shown.value) })')
  })
})
