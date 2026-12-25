import { afterEach, describe, expect, it, vi } from 'vitest'
import { defaultState, dateKeySchema, stateSchema, validateRelations } from '../src/domain/schema'
import { demoState } from '../src/domain/demo'
import { dateKey, monthDays, shiftDay, wearCount, weekDays, outfitWarnings } from '../src/domain/outfits'
import { suggestOutfit } from '../src/domain/recommend'
import { checked, createRepository, type KeyValueStore } from '../src/repositories/state'

function memoryStore():KeyValueStore{
  const data=new Map<string,string>()
  return {get:key=>data.get(key)??null,set:(key,value)=>{data.set(key,value)},remove:key=>{data.delete(key)}}
}
describe('衣橱数据与推荐',()=>{
  it('默认衣橱为空，不用示例污染真人数据',()=>{const state=defaultState();expect(state.garments).toEqual([]);expect(state.people).toEqual([])})
  it('示例数据符合真实业务格式并有完整引用',()=>{const state=stateSchema.parse(demoState());expect(()=>validateRelations(state)).not.toThrow()})
  it('推荐排除洗护、收起、想买和季节不符的衣物',()=>{
    const state=demoState();const first=state.garments[0]!;first.collection='wishlist';state.garments[1]!.availability='stored';state.garments[3]!.seasons=['夏'];
    const ids=suggestOutfit(state,0,'2026-11-18').garments.map(g=>g.id)
    expect(ids).not.toContain(first.id);expect(ids).not.toContain('demo-garment-1');expect(ids).not.toContain('demo-garment-2');expect(ids).not.toContain('demo-garment-3')
  })
  it('不会因为安排日历而增加穿着次数',()=>{const state=demoState();expect(state.plans.length).toBeGreaterThan(0);expect(wearCount(state,'demo-garment-0')).toBe(0)})
  it('实际穿着才计数',()=>{const state=demoState();state.wearLogs.push({id:'w1',date:dateKey(),outfitId:'demo-outfit-1',garmentIds:['demo-garment-0'],planId:null});expect(wearCount(state,'demo-garment-0')).toBe(1)})
  it('缺失衣物或照片引用拒绝恢复',()=>{const state=demoState();state.garments=[];expect(()=>validateRelations(state)).toThrow();const second=demoState();second.media=[];expect(()=>validateRelations(second)).toThrow()})
  it('状态变更后给日历搭配提醒',()=>{const state=demoState();state.garments[0]!.availability='laundry';expect(outfitWarnings(state,state.outfits[0]!)[0]).toContain('洗护')})
})
describe('本地日期',()=>{
  it('跨月、跨年不产生UTC偏移',()=>{expect(shiftDay('2026-12-31',1)).toBe('2027-01-01');expect(shiftDay('2024-03-01',-1)).toBe('2024-02-29')})
  it('拒绝无效日期',()=>{expect(dateKeySchema.safeParse('2026-02-31').success).toBe(false)})
  it('以周一开始一周',()=>{expect(weekDays('2026-11-08')[0]).toBe('2026-11-02');expect(weekDays('2026-11-08')[6]).toBe('2026-11-08')})
  it('月历不丢最后一天',()=>{const days=monthDays('2026-11-12');expect(days.filter(Boolean)).toHaveLength(30);expect(days.at(-1)).toBe('2026-11-30')})
})
describe('版本化保存与恢复',()=>{
  it('保存与读取完整一致',()=>{const repo=createRepository(memoryStore());const state=demoState();repo.save(state);expect(repo.load().state).toEqual(state)})
  it('主数据损坏时从上次完整快照恢复',()=>{const store=memoryStore(),repo=createRepository(store,'test');const state=defaultState();repo.save(state);repo.save(demoState());store.set('test','broken');expect(repo.load().recovered).toBe(true);expect(repo.load().state).toEqual(state)})
  it('所有副本损坏时保留数据不默认清空',()=>{const store=memoryStore();store.set('test','bad');expect(()=>createRepository(store,'test').load()).toThrow('原来的数据还在');expect(store.get('test')).toBe('bad')})
  it('备份写入失败时不覆盖主数据',()=>{const store=memoryStore(),repo=createRepository(store,'test');repo.save(defaultState());const failing={...store,set:(key:string,value:string)=>{if(key.endsWith('.previous'))throw new Error('storage full');store.set(key,value)}};expect(()=>createRepository(failing,'test').save(demoState())).toThrow('storage full');expect(repo.load().state.garments).toHaveLength(0)})
})

describe('保存一次改动：整个衣橱只完整看一遍', () => {
  afterEach(() => { vi.restoreAllMocks() })
  /** The page's copy, changed the way the store changes it. */
  const changed = (state: ReturnType<typeof demoState>, name: string) => { const next = structuredClone(state); next.settings.displayName = name; return next }

  it('平常的一次改动：校验一遍，写两份（新的一份和上一次的），不再把存着的读出来重看', () => {
    const store = memoryStore(), repo = createRepository(store, 'test')
    repo.save(demoState())
    let shown = repo.load().state
    const parse = vi.spyOn(stateSchema, 'parse'), reads = vi.spyOn(JSON, 'parse'), get = vi.spyOn(store, 'get'), set = vi.spyOn(store, 'set')
    for (const name of ['第一次', '第二次', '第三次']) { const next = checked(changed(shown, name)); repo.write(next, shown); shown = next }
    expect(parse).toHaveBeenCalledTimes(3)
    expect(reads).not.toHaveBeenCalled()
    expect(get).toHaveBeenCalledTimes(3)
    expect(set.mock.calls.map(([key]) => key)).toEqual(['test.previous', 'test', 'test.previous', 'test', 'test.previous', 'test'])
    expect(createRepository(store, 'test').load().state.settings.displayName).toBe('第三次')
    expect(JSON.parse(store.get('test.previous')!).settings.displayName).toBe('第二次')
  })
  it('退出示例以后页面拿的是一份复制的衣橱，也走快的那条路', () => {
    const store = memoryStore(), repo = createRepository(store, 'test')
    repo.save(demoState())
    const copy = JSON.parse(JSON.stringify(repo.load().state)) as ReturnType<typeof demoState>
    const parse = vi.spyOn(stateSchema, 'parse')
    repo.write(checked(changed(copy, '回来了')), copy)
    expect(parse).toHaveBeenCalledTimes(1)
  })
  it('另一个页面改过：照样发现，不覆盖', () => {
    const store = memoryStore(), mine = createRepository(store, 'test'), other = createRepository(store, 'test')
    mine.save(demoState())
    const shown = mine.load().state, theirs = other.load().state
    other.write(checked(changed(theirs, '另一个页面')), theirs)
    const before = [store.get('test'), store.get('test.previous')]
    expect(() => mine.write(checked(changed(shown, '这个页面')), shown)).toThrow('另一个页面')
    expect([store.get('test'), store.get('test.previous')]).toEqual(before)
  })
  it('页面上的和存着的对不上：不保存', () => {
    const store = memoryStore(), repo = createRepository(store, 'test')
    repo.save(demoState())
    const shown = repo.load().state, drifted = changed(shown, '没存过的')
    expect(() => repo.write(checked(changed(drifted, '再改')), drifted)).toThrow('另一个页面')
    expect(createRepository(store, 'test').load().state.settings.displayName).toBe(shown.settings.displayName)
  })
  it('存着的坏了、从上一份恢复以后：第一次保存不把坏的那份当成恢复点', () => {
    const store = memoryStore(), repo = createRepository(store, 'test')
    repo.save(defaultState()); repo.save(demoState())
    const good = store.get('test.previous')
    store.set('test', 'broken')
    const loaded = repo.load()
    expect(loaded.recovered).toBe(true)
    repo.write(checked(changed(loaded.state as ReturnType<typeof demoState>, '恢复后')), loaded.state)
    expect(store.get('test.previous')).toBe(good)
    expect(repo.load().state.settings.displayName).toBe('恢复后')
  })
})
