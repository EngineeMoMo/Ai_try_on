import { describe, expect, it } from 'vitest'
import { defaultState, dateKeySchema, stateSchema, validateRelations } from '../src/domain/schema'
import { demoState } from '../src/domain/demo'
import { dateKey, monthDays, shiftDay, wearCount, weekDays, outfitWarnings } from '../src/domain/outfits'
import { suggestOutfit } from '../src/domain/recommend'
import { createRepository, type KeyValueStore } from '../src/repositories/state'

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
