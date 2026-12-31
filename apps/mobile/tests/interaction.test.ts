import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { demoState } from '../src/domain/demo'
import { dateKey, shiftDay } from '../src/domain/outfits'
import { defaultState } from '../src/domain/schema'
import { useSwipe, useZoom, type TouchLike } from '../src/platform/touch'
import { canUndo, dropUndo, holdUndo, offer, offerUndo, takeOffer, undoOffer } from '../src/platform/undo'
import { notify } from '../src/platform/utils'
import { wardrobe } from '../src/stores/wardrobe'

const toasts: string[] = []
beforeEach(() => {
  toasts.length = 0
  if (wardrobe.ui.demo) wardrobe.endDemo()
  wardrobe.ui.data = defaultState(); wardrobe.ui.loadingError = ''; wardrobe.ui.initialized = true
  const store = new Map<string, string>()
  vi.stubGlobal('uni', {
    getStorageSync: (k: string) => store.get(k) ?? '', setStorageSync: (k: string, v: string) => store.set(k, v), removeStorageSync: (k: string) => store.delete(k),
    showToast: ({ title }: { title: string }) => toasts.push(title),
  })
  wardrobe.ui.data = { ...demoState(), plans: [], outfits: [], wearLogs: [] }
})
afterEach(() => { dropUndo(); vi.useRealTimers(); vi.unstubAllGlobals() })

describe('删掉以后可以撤销', () => {
  it('删掉的衣服回到原来的位置，期间改过的别的东西不受影响', () => {
    const order = wardrobe.ui.data.garments.map((g) => g.id)
    const restore = wardrobe.undoable(() => wardrobe.deleteGarment('demo-garment-3'))
    expect(wardrobe.ui.data.garments.map((g) => g.id)).not.toContain('demo-garment-3')
    const liked = wardrobe.ui.data.garments.find((g) => g.id === 'demo-garment-5')!.favorite
    wardrobe.favorite('demo-garment-5')
    restore()
    expect(wardrobe.ui.data.garments.map((g) => g.id)).toEqual(order)
    expect(wardrobe.ui.data.garments.find((g) => g.id === 'demo-garment-5')!.favorite).toBe(!liked)
    restore() // A second time changes nothing.
    expect(wardrobe.ui.data.garments.map((g) => g.id)).toEqual(order)
  })
  it('一次删掉几件，一次全部回来', () => {
    const before = wardrobe.ui.data.garments.map((g) => g.id)
    wardrobe.undoable(() => { wardrobe.deleteGarments([before[0]!, before[4]!, before.at(-1)!]) })()
    expect(wardrobe.ui.data.garments.map((g) => g.id)).toEqual(before)
  })
  it('移除安排后撤销，穿着记录仍和那天的安排连在一起', () => {
    const outfit = wardrobe.createOutfit(['demo-garment-0', 'demo-garment-3'], '上班')
    wardrobe.schedule(outfit.id, dateKey(), '通勤')
    const plan = wardrobe.ui.data.plans[0]!
    wardrobe.wear(outfit.id, dateKey(), plan.id)
    const log = () => wardrobe.ui.data.wearLogs[0]!
    const linked = log().planId
    const restore = wardrobe.undoable(() => wardrobe.removePlan(plan.id))
    expect(wardrobe.ui.data.plans).toHaveLength(0)
    restore()
    expect(wardrobe.ui.data.plans.map((p) => p.id)).toEqual([plan.id])
    expect(log().planId).toBe(linked)
  })
  it('换过衣橱（示例、备份、云端）以后不再恢复，免得放进别的衣橱', () => {
    const restore = wardrobe.undoable(() => wardrobe.deleteGarment('demo-garment-3'))
    wardrobe.beginDemo()
    const demo = JSON.stringify(wardrobe.ui.data.garments)
    expect(restore).toThrow('衣橱已经换过')
    expect(JSON.stringify(wardrobe.ui.data.garments)).toBe(demo)
  })
  it('提示条：六秒后消失，新的顶替旧的，恢复只做一次，出错时说明', () => {
    vi.useFakeTimers()
    const calls: string[] = []
    offerUndo('已删除衬衫', () => calls.push('衬衫')); offerUndo('已删除裤子', () => calls.push('裤子'))
    expect(undoOffer.text).toBe('已删除裤子')
    takeOffer(); takeOffer()
    expect(calls).toEqual(['裤子']); expect(toasts).toEqual(['已恢复']); expect(undoOffer.text).toBe('')
    offerUndo('已删除鞋', () => calls.push('鞋'))
    vi.advanceTimersByTime(5900); expect(undoOffer.text).toBe('已删除鞋')
    vi.advanceTimersByTime(200); expect(undoOffer.text).toBe('')
    takeOffer(); expect(calls).toEqual(['裤子']); holdUndo(false); vi.advanceTimersByTime(7000)
    offerUndo('已删除帽子', () => calls.push('帽子'))
    vi.advanceTimersByTime(5000); holdUndo(true); vi.advanceTimersByTime(60_000); expect(undoOffer.text, '鼠标或键盘停在上面时不消失').toBe('已删除帽子')
    holdUndo(false); vi.advanceTimersByTime(5900); expect(undoOffer.text).toBe('已删除帽子'); vi.advanceTimersByTime(200); expect(undoOffer.text).toBe('')
    offerUndo('已删除包', () => { throw new Error('衣橱已经换过，不能再恢复。') }); takeOffer()
    expect(toasts.at(-1)).toBe('衣橱已经换过，不能再恢复')
  })
  it('提示条也可以给别的按钮：Ctrl+Z 只管撤销；过时了可以收回，但收不走后来的一条', () => {
    const calls: string[] = []
    offer('外套盖住了上装', '取下外套', () => { calls.push('取下') })
    expect(undoOffer).toMatchObject({ text: '外套盖住了上装', label: '取下外套' }); expect(canUndo()).toBe(false)
    takeOffer(); expect(calls).toEqual(['取下']); expect(toasts).toEqual([]) // Nothing came back, so nothing says so.
    const first = offerUndo('已换下连衣裙', () => { calls.push('连衣裙') })
    expect(undoOffer.label).toBe('撤销'); expect(canUndo()).toBe(true)
    const second = offerUndo('已删除衬衫', () => { calls.push('衬衫') })
    first(); expect(undoOffer.text).toBe('已删除衬衫')
    second(); expect(undoOffer.text).toBe(''); expect(canUndo()).toBe(false)
    takeOffer(); expect(calls).toEqual(['取下'])
  })
})

describe('删除搭配时说清楚为什么不行', () => {
  it('排在哪天、穿过没有，各有各的说明', () => {
    const outfit = wardrobe.createOutfit(['demo-garment-0'], '上班'), day = shiftDay(dateKey(), 3)
    wardrobe.schedule(outfit.id, day, '通勤')
    expect(() => wardrobe.deleteOutfit(outfit.id)).toThrow(`${Number(day.slice(5, 7))}月${Number(day.slice(8))}日，先移除那天的安排`)
    wardrobe.removePlan(wardrobe.ui.data.plans[0]!.id)
    wardrobe.wear(outfit.id)
    expect(() => wardrobe.deleteOutfit(outfit.id)).toThrow('有穿着记录')
    wardrobe.undoWear(wardrobe.ui.data.wearLogs[0]!.id)
    wardrobe.deleteOutfit(outfit.id)
    expect(wardrobe.ui.data.outfits).toHaveLength(0)
  })
})

describe('短提示', () => {
  it('一句话不带句号，两句话保留标点', () => {
    notify('已保存。'); notify('已保存'); notify('没有网络。稍后再试。')
    expect(toasts).toEqual(['已保存', '已保存', '没有网络。稍后再试。'])
  })
})

describe('左右滑动', () => {
  const drag = (swipe: ReturnType<typeof useSwipe>, path: Array<[number, number]>, stopped = vi.fn()) => {
    const at = ([clientX, clientY]: [number, number]): TouchLike => ({ touches: [{ clientX, clientY }], changedTouches: [], preventDefault: stopped })
    swipe.on.touchstart(at(path[0]!)); for (const point of path.slice(1)) swipe.on.touchmove(at(point))
    return stopped
  }
  beforeEach(() => { vi.useFakeTimers() })
  it('横着拉够远就换：向左是下一个，向右是上一个', () => {
    const steps: number[] = [], swipe = useSwipe((step) => steps.push(step))
    drag(swipe, [[200, 100], [180, 101], [120, 102]]); vi.advanceTimersByTime(600)
    expect(swipe.pull.value).toBe(-80); expect(swipe.pulling.value).toBe(true)
    swipe.on.touchend()
    drag(swipe, [[100, 100], [130, 101], [190, 102]]); vi.advanceTimersByTime(600); swipe.on.touchend()
    expect(steps).toEqual([1, -1]); expect(swipe.pull.value).toBe(0); expect(swipe.pulling.value).toBe(false)
  })
  it('轻轻一拨也算，慢慢拉一点点不算', () => {
    const steps: number[] = [], swipe = useSwipe((step) => steps.push(step))
    drag(swipe, [[200, 100], [165, 100]]); vi.advanceTimersByTime(100); swipe.on.touchend()
    drag(swipe, [[200, 100], [165, 100]]); vi.advanceTimersByTime(900); swipe.on.touchend()
    expect(steps).toEqual([1])
  })
  it('上下滚动时不动，也不拦住页面；横着拉时才拦', () => {
    const steps: number[] = [], swipe = useSwipe((step) => steps.push(step))
    expect(drag(swipe, [[200, 100], [198, 140], [60, 300]])).not.toHaveBeenCalled()
    expect(swipe.pull.value).toBe(0); swipe.on.touchend(); expect(steps).toEqual([])
    expect(drag(swipe, [[200, 100], [150, 104]])).toHaveBeenCalled()
  })
  it('没有下一个时只让出一点，放手回到原位；两个手指不算', () => {
    const steps: number[] = [], swipe = useSwipe((step) => steps.push(step), { can: () => false })
    drag(swipe, [[300, 100], [100, 100]]); expect(swipe.pull.value).toBe(-50); swipe.on.touchend()
    swipe.on.touchstart({ touches: [{ clientX: 0, clientY: 0 }, { clientX: 50, clientY: 0 }], changedTouches: [] })
    swipe.on.touchmove({ touches: [{ clientX: 200, clientY: 0 }], changedTouches: [] }); swipe.on.touchend()
    expect(steps).toEqual([]); expect(swipe.pull.value).toBe(0)
  })
})

describe('手机的返回键', () => {
  /** A browser history that answers a step back a moment later, as the real one does. */
  async function browser(kept: unknown = null) {
    vi.useFakeTimers(); vi.resetModules()
    const entries: unknown[] = ['before', kept]; let at = 1, left = false, wheel: { click: () => void } | null = null
    const answer: Array<() => void> = []
    const history = {
      get state() { return entries[at] },
      pushState(state: unknown) { entries.splice(++at); entries.push(state) },
      back() { setTimeout(() => { at--; if (at < 1 && !kept) left = true; else answer.forEach((tell) => tell()) }, 5) },
    }
    vi.stubGlobal('window', { addEventListener: (_: string, tell: () => void) => answer.push(tell) }); vi.stubGlobal('history', history); vi.stubGlobal('document', { querySelector: () => wheel })
    const { holdBack } = await import('../src/platform/back')
    const settle = () => vi.advanceTimersByTime(200)
    return { holdBack, settle, press() { history.back(); settle() }, depth: () => at, gone: () => left, wheel: (click: () => void) => { wheel = { click: () => { wheel = null; click() } } } }
  }
  it('一次关一层，全部关完以后再按才离开', async () => {
    const page = await browser(), closed: string[] = []
    page.holdBack(() => closed.push('详情')); page.holdBack(() => closed.push('编辑')); page.settle()
    expect(page.depth()).toBe(2) // One entry however many are open.
    page.press(); expect(closed).toEqual(['编辑']); expect(page.gone()).toBe(false)
    page.press(); expect(closed).toEqual(['编辑', '详情']); expect(page.gone()).toBe(false)
    page.press(); expect(page.gone()).toBe(true)
  })
  it('用按钮关掉时，多出来的那一步也收回，不会让下一次返回落空', async () => {
    const page = await browser(), closed: string[] = []
    const release = page.holdBack(() => closed.push('详情')); page.settle(); release(); page.settle()
    expect(page.depth()).toBe(1); expect(closed).toEqual([])
    page.press(); expect(page.gone()).toBe(true)
  })
  it('关掉一个马上打开另一个，返回仍然关后来打开的', async () => {
    const page = await browser(), closed: string[] = []
    const release = page.holdBack(() => closed.push('菜单')); page.settle(); release(); page.holdBack(() => closed.push('窗口')); page.settle()
    expect(page.depth()).toBe(2); page.press(); expect(closed).toEqual(['窗口']); expect(page.gone()).toBe(false)
  })
  it('日期滚轮开着时先关滚轮', async () => {
    const page = await browser(), closed: string[] = []
    page.holdBack(() => closed.push('编辑')); page.settle(); page.wheel(() => closed.push('滚轮'))
    page.press(); expect(closed).toEqual(['滚轮']); page.press(); expect(closed).toEqual(['滚轮', '编辑'])
  })
  it('打开着窗口时刷新了页面：留下的那一步自动收回', async () => {
    const page = await browser({ over: true })
    page.settle(); expect(page.depth()).toBe(0)
  })
})

describe('两指放大照片', () => {
  const frame = () => ({ left: 0, top: 0, width: 300, height: 400 })
  const fingers = (points: Array<[number, number]>, stopped = vi.fn()): TouchLike => ({ touches: points.map(([clientX, clientY]) => ({ clientX, clientY })), changedTouches: [], preventDefault: stopped })
  it('两指张开就放大，两指中间的那一点留在原处；页面本身不跟着放大', () => {
    const zoom = useZoom(frame), stopped = vi.fn()
    expect(zoom.on.touchstart(fingers([[100, 200], [200, 200]]))).toBe(true)
    expect(zoom.on.touchmove(fingers([[50, 200], [250, 200]], stopped))).toBe(true)
    expect(zoom.scale.value).toBe(2); expect(zoom.x.value).toBe(0); expect(zoom.y.value).toBe(0); expect(zoom.zoomed.value).toBe(true); expect(stopped).toHaveBeenCalled()
    zoom.reset()
    zoom.on.touchstart(fingers([[200, 100], [300, 100]])); zoom.on.touchmove(fingers([[150, 100], [350, 100]])) // Around a point up on the right.
    expect(zoom.scale.value).toBe(2); expect(zoom.x.value).toBe(-100); expect(zoom.y.value).toBe(100)
  })
  it('最多放大四倍，不会比原来小；松手时几乎没放大就回到原样', () => {
    const zoom = useZoom(frame)
    zoom.on.touchstart(fingers([[140, 200], [160, 200]])); zoom.on.touchmove(fingers([[0, 200], [300, 200]]))
    expect(zoom.scale.value).toBe(4)
    zoom.on.touchmove(fingers([[149, 200], [151, 200]])); expect(zoom.scale.value).toBe(1); expect(zoom.x.value).toBe(0)
    zoom.on.touchmove(fingers([[139.6, 200], [160.4, 200]])); expect(zoom.scale.value).toBeCloseTo(1.04)
    zoom.on.touchend(fingers([])); expect(zoom.scale.value).toBe(1); expect(zoom.moving.value).toBe(false)
  })
  it('放大以后一个手指拖着看，照片的边不会进到框里；没放大时一个手指留给左右滑', () => {
    const zoom = useZoom(frame)
    expect(zoom.on.touchstart(fingers([[150, 200]]))).toBe(false); expect(zoom.on.touchmove(fingers([[90, 200]]))).toBe(false); expect(zoom.on.touchend(fingers([]))).toBe(false)
    zoom.toggle(); expect(zoom.scale.value).toBe(2.5)
    expect(zoom.on.touchstart(fingers([[150, 200]]))).toBe(true)
    expect(zoom.on.touchmove(fingers([[190, 230]]))).toBe(true); expect([zoom.x.value, zoom.y.value]).toEqual([40, 30])
    zoom.on.touchmove(fingers([[1150, -900]])); expect([zoom.x.value, zoom.y.value]).toEqual([225, -300]) // Half of what sticks out on each side.
    expect(zoom.on.touchend(fingers([]))).toBe(true); expect(zoom.scale.value).toBe(2.5)
  })
  it('放大时抬起一个手指，剩下的那个接着拖；按钮放大到两倍半，再按复原', () => {
    const zoom = useZoom(frame)
    zoom.on.touchstart(fingers([[100, 200], [200, 200]])); zoom.on.touchmove(fingers([[50, 200], [250, 200]]))
    zoom.on.touchend(fingers([[250, 200]])); zoom.on.touchmove(fingers([[270, 210]]))
    expect([zoom.scale.value, zoom.x.value, zoom.y.value]).toEqual([2, 20, 10])
    zoom.toggle(); expect([zoom.scale.value, zoom.x.value, zoom.y.value]).toEqual([1, 0, 0])
  })
  it('用鼠标时指到哪里看哪里', () => {
    const zoom = useZoom(frame)
    zoom.look(0, 0); expect(zoom.x.value).toBe(0) // Not zoomed: nothing moves.
    zoom.toggle(); zoom.look(0, 1); expect([zoom.x.value, zoom.y.value]).toEqual([225, -300])
    zoom.look(0.5, 0.5); expect([zoom.x.value, zoom.y.value]).toEqual([0, 0])
  })
})
