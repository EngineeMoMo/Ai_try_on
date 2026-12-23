import { stateSchema, validateRelations, type WardrobeState, defaultState } from '../domain/schema'

const ROOT = 'yixu.wardrobe.v1'
export interface KeyValueStore { get(key: string): string | null; set(key: string, value: string): void; remove(key: string): void }
export const platformStorage: KeyValueStore = {
  get(key) { const value = uni.getStorageSync(key); return typeof value === 'string' && value ? value : null },
  set(key, value) { uni.setStorageSync(key, value) },
  remove(key) { uni.removeStorageSync(key) },
}
export function createRepository(storage: KeyValueStore, namespace = ROOT) {
  const read = (raw: string): WardrobeState => { const state = stateSchema.parse(JSON.parse(raw)); validateRelations(state); return state }
  let observed: string | null | undefined
  return {
    load(): { state: WardrobeState, recovered: boolean } {
      const primary = storage.get(namespace)
      observed = primary
      const backup = storage.get(`${namespace}.previous`)
      if (!primary && !backup) return { state: defaultState(), recovered: false }
      try { if (primary) return { state: read(primary), recovered: false } } catch { /* The previous committed snapshot is the recovery point. */ }
      if (backup) { try { return { state: read(backup), recovered: true } } catch { /* Never replace both unreadable copies with an empty wardrobe. */ } }
      throw new Error('本地衣橱数据无法读取。现有数据已保留，请先导出备份或联系维护者，不要清空应用。')
    },
    save(state: WardrobeState, expected?: WardrobeState): void {
      const validated = stateSchema.parse(state)
      validateRelations(validated)
      const serialized = JSON.stringify(validated)
      const previous = storage.get(namespace)
      let changed = observed !== undefined && previous !== observed
      if (expected && previous !== null) {
        const expectedJson = JSON.stringify(stateSchema.parse(expected))
        try { changed = JSON.stringify(read(previous)) !== expectedJson } catch {
          const backup = storage.get(`${namespace}.previous`)
          changed = previous !== observed || !backup || JSON.stringify(read(backup)) !== expectedJson
        }
      } else if (expected) changed = false
      if (changed) {
        throw new Error('衣橱已在另一页面更新，本次改动未保存。请重新打开页面后重试，或先导出当前内容。')
      }
      if (previous) {
        let valid = false
        try { read(previous); valid = true } catch { /* Preserve the last valid recovery point. */ }
        if (valid) storage.set(`${namespace}.previous`, previous)
      }
      storage.set(namespace, serialized)
      observed = serialized
    },
    raw(): string | null { return storage.get(namespace) },
  }
}
