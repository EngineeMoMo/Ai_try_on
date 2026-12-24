import type { Outfit, WardrobeState } from './schema'
import { SEASONS } from './schema'

export function dateKey(date = new Date()): string {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
}
export function shiftDay(key: string, amount: number): string {
  const date = new Date(`${key}T12:00:00`)
  date.setDate(date.getDate() + amount)
  return dateKey(date)
}
export function weekDays(key: string): string[] {
  const date = new Date(`${key}T12:00:00`)
  const start = shiftDay(key, -((date.getDay() + 6) % 7))
  return Array.from({ length: 7 }, (_, index) => shiftDay(start, index))
}
export function monthDays(key: string): Array<string | null> {
  const date = new Date(`${key}T12:00:00`)
  date.setDate(1)
  const first = dateKey(date)
  const padding = (date.getDay() + 6) % 7
  const count = new Date(date.getFullYear(), date.getMonth() + 1, 0).getDate()
  return [...Array.from({ length: padding }, () => null), ...Array.from({ length: count }, (_, i) => shiftDay(first, i))]
}
export function wearCount(state: WardrobeState, garmentId: string): number {
  return state.wearLogs.filter((entry) => entry.garmentIds.includes(garmentId)).length
}
/** A saved outfit made of exactly these garments, in whatever order. */
export function outfitWith(state: WardrobeState, garmentIds: string[]): Outfit | undefined {
  const wanted = new Set(garmentIds)
  return state.outfits.find((o) => o.garmentIds.length === wanted.size && o.garmentIds.every((id) => wanted.has(id)))
}
/** What is planned for a day: the outfits by name, and the colours of their clothes. */
export function planned(state: WardrobeState, day: string): { names: string[], colors: string[] } {
  const outfits = state.plans.filter((p) => p.date === day).map((p) => state.outfits.find((o) => o.id === p.outfitId)).filter((o): o is Outfit => !!o)
  const colors = outfits.flatMap((o) => o.garmentIds).map((id) => state.garments.find((g) => g.id === id)?.colorHex).filter((hex): hex is string => !!hex)
  return { names: outfits.map((o) => o.name), colors: colors.slice(0, 6) }
}
export function outfitWarnings(state: WardrobeState, outfit: Outfit): string[] {
  const items = outfit.garmentIds.map((id) => state.garments.find((g) => g.id === id))
  return items.flatMap((g) => !g ? ['一件衣物已不存在'] : g.collection !== 'owned' ? [`${g.name}还在想买清单`] : g.availability === 'laundry' ? [`${g.name}正在洗护`] : g.availability === 'stored' ? [`${g.name}已收起`] : [])
}
export function seasonLabel(seasons: string[]): string { return seasons.length === SEASONS.length ? '四季' : seasons.join(' / ') || '未设置季节' }
