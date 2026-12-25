import { stateSchema, validateRelations, type WardrobeState, defaultState } from '../domain/schema'

const ROOT = 'yixu.wardrobe.v1'
export interface KeyValueStore { get(key: string): string | null; set(key: string, value: string): void; remove(key: string): void }
export const platformStorage: KeyValueStore = {
  get(key) { const value = uni.getStorageSync(key); return typeof value === 'string' && value ? value : null },
  set(key, value) { uni.setStorageSync(key, value) },
  remove(key) { uni.removeStorageSync(key) },
}
/** The whole wardrobe looked through once: every field, then everything that points at something else. Gives it back the way it is saved. */
export function checked(state: WardrobeState): WardrobeState { const parsed = stateSchema.parse(state); validateRelations(parsed); return parsed }

export function createRepository(storage: KeyValueStore, namespace = ROOT) {
  const read = (raw: string): WardrobeState => checked(JSON.parse(raw))
  /**
   * `observed`: what this page last read from the storage or wrote to it. `known`: the same wardrobe as the text a save gives, when it was
   * looked through and found whole. While the storage still holds `observed`, nobody else has written, and nothing has to be read or looked
   * through again: a change used to cost five passes over the whole wardrobe, which a phone with a few hundred pieces could feel.
   */
  let observed: string | null | undefined, known: string | null = null
  /** Saves what `checked` gave, without looking it through again. `expected` is what the page showed before the change. */
  function write(state: WardrobeState, expected?: WardrobeState): void {
    const serialized = JSON.stringify(state)
    const previous = storage.get(namespace)
    const untouched = previous !== null && previous === observed && known !== null
    let changed = observed !== undefined && previous !== observed
    if (expected && previous !== null) {
      // The usual case: nobody wrote since, and the page still shows what is stored. Two texts are compared, nothing is read again.
      if (untouched && JSON.stringify(expected) === known) changed = false
      else {
        const expectedJson = JSON.stringify(stateSchema.parse(expected))
        try { changed = JSON.stringify(read(previous)) !== expectedJson } catch {
          const backup = storage.get(`${namespace}.previous`)
          changed = previous !== observed || !backup || JSON.stringify(read(backup)) !== expectedJson
        }
      }
    } else if (expected) changed = false
    if (changed) {
      throw new Error('衣橱在另一个页面里改过了，这次的改动没有保存。请刷新后再试。')
    }
    if (previous) {
      let valid = untouched
      if (!valid) { try { read(previous); valid = true } catch { /* Preserve the last valid recovery point. */ } }
      if (valid) storage.set(`${namespace}.previous`, previous)
    }
    storage.set(namespace, serialized)
    observed = serialized; known = serialized
  }
  return {
    load(): { state: WardrobeState, recovered: boolean } {
      const primary = storage.get(namespace)
      observed = primary; known = null
      const backup = storage.get(`${namespace}.previous`)
      if (!primary && !backup) return { state: defaultState(), recovered: false }
      try { if (primary) { const state = read(primary); known = JSON.stringify(state); return { state, recovered: false } } } catch { /* The previous committed snapshot is the recovery point. */ }
      if (backup) { try { return { state: read(backup), recovered: true } } catch { /* Never replace both unreadable copies with an empty wardrobe. */ } }
      throw new Error('衣橱数据读取不了。原来的数据还在，请不要清除浏览器数据。')
    },
    save(state: WardrobeState, expected?: WardrobeState): void { write(checked(state), expected) },
    write,
    raw(): string | null { return storage.get(namespace) },
  }
}
