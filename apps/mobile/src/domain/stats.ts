import { CATEGORIES, SEASONS, type Garment, type WardrobeState } from './schema'
import { dateKey, shiftDay } from './outfits'
import { conditions } from './conditions'

export interface GarmentUsage {
  garment: Garment
  wears: number
  lastWorn: string | null
  /** Whole days since the last recorded wear; null when never worn. */
  daysSince: number | null
  /** Price divided by recorded wears; null without a price or any wear. */
  costPerWear: number | null
}

const DAY = 86_400_000
const dayNumber = (key: string): number => Math.round(new Date(`${key}T12:00:00`).getTime() / DAY)
export const daysBetween = (from: string, to: string): number => dayNumber(to) - dayNumber(from)

export function inSeason(garment: Garment, season: string): boolean {
  return garment.seasons.length === 0 || (garment.seasons as string[]).includes(season)
}

/** Usage for every garment the user owns. Only actual wear logs count; planned outfits never do. */
export function garmentUsage(state: WardrobeState, today = dateKey()): GarmentUsage[] {
  const wears = new Map<string, { count: number, last: string }>()
  for (const log of state.wearLogs) {
    for (const id of new Set(log.garmentIds)) {
      const entry = wears.get(id)
      if (!entry) wears.set(id, { count: 1, last: log.date })
      else { entry.count++; if (log.date > entry.last) entry.last = log.date }
    }
  }
  return state.garments.filter((g) => g.collection === 'owned').map((garment) => {
    const entry = wears.get(garment.id)
    const count = entry?.count ?? 0
    return {
      garment, wears: count, lastWorn: entry?.last ?? null,
      daysSince: entry ? Math.max(0, daysBetween(entry.last, today)) : null,
      costPerWear: garment.price !== null && garment.price > 0 && count > 0 ? garment.price / count : null,
    }
  })
}

export interface IdleOptions { days?: number, graceDays?: number, today?: string, season?: string }

/**
 * Garments worth wearing more: in season, not deliberately stored, and either unworn for `days`
 * or never worn despite being in the wardrobe longer than `graceDays`. Never-worn items come first.
 */
export function idleGarments(state: WardrobeState, options: IdleOptions = {}): GarmentUsage[] {
  const { days = 60, graceDays = 14, today = dateKey(), season = conditions(state.settings, today).season } = options
  return garmentUsage(state, today)
    .filter((u) => u.garment.availability !== 'stored' && inSeason(u.garment, season))
    .filter((u) => u.daysSince !== null ? u.daysSince >= days : daysBetween(u.garment.createdAt.slice(0, 10), today) >= graceDays)
    .sort((a, b) => {
      if ((a.daysSince === null) !== (b.daysSince === null)) return a.daysSince === null ? -1 : 1
      if (a.daysSince === null) return a.garment.createdAt.localeCompare(b.garment.createdAt)
      return (b.daysSince ?? 0) - (a.daysSince ?? 0)
    })
}

export function mostWorn(state: WardrobeState, limit = 5, today = dateKey()): GarmentUsage[] {
  return garmentUsage(state, today).filter((u) => u.wears > 0)
    .sort((a, b) => b.wears - a.wears || (b.lastWorn ?? '').localeCompare(a.lastWorn ?? '') || a.garment.id.localeCompare(b.garment.id))
    .slice(0, limit)
}

export interface WardrobeSummary {
  owned: number
  /** Sum of known prices; pricedCount says how many items that covers. */
  totalValue: number
  pricedCount: number
  wearsLast30: number
  neverWorn: number
  idle: number
  favorites: number
}

export function summarize(state: WardrobeState, today = dateKey()): WardrobeSummary {
  const usage = garmentUsage(state, today)
  const since = shiftDay(today, -29)
  const priced = usage.filter((u) => u.garment.price !== null)
  return {
    owned: usage.length,
    totalValue: priced.reduce((sum, u) => sum + (u.garment.price ?? 0), 0),
    pricedCount: priced.length,
    wearsLast30: state.wearLogs.filter((w) => w.date >= since && w.date <= today).length,
    neverWorn: usage.filter((u) => u.wears === 0).length,
    idle: idleGarments(state, { today }).length,
    favorites: usage.filter((u) => u.garment.favorite).length,
  }
}

export interface Slice { key: string, label: string, count: number, hex?: string }

const byCount = (a: Slice, b: Slice) => b.count - a.count || a.label.localeCompare(b.label, 'zh-CN')

export function categoryBreakdown(state: WardrobeState): Slice[] {
  const owned = state.garments.filter((g) => g.collection === 'owned')
  return CATEGORIES.map((c) => ({ key: c.id, label: c.label, count: owned.filter((g) => g.category === c.id).length })).filter((s) => s.count > 0).sort(byCount)
}

export function colorBreakdown(state: WardrobeState): Slice[] {
  const groups = new Map<string, Slice>()
  for (const g of state.garments) {
    if (g.collection !== 'owned') continue
    const key = g.color || '未设置'
    const slice = groups.get(key)
    if (slice) slice.count++
    else groups.set(key, { key, label: key, count: 1, hex: g.colorHex })
  }
  return [...groups.values()].sort(byCount)
}

/** A garment tagged for several seasons counts toward each. Items with no season set are reported separately. */
export function seasonBreakdown(state: WardrobeState): Slice[] {
  const owned = state.garments.filter((g) => g.collection === 'owned')
  const slices: Slice[] = SEASONS.map((s) => ({ key: s, label: s, count: owned.filter((g) => (g.seasons as string[]).includes(s)).length }))
  const unset = owned.filter((g) => g.seasons.length === 0).length
  return unset ? [...slices, { key: 'unset', label: '未设置', count: unset }] : slices
}

export function formatMoney(value: number): string {
  if (!Number.isFinite(value)) return '—'
  return `¥${value >= 100 ? Math.round(value).toLocaleString('zh-CN') : value.toFixed(value % 1 === 0 ? 0 : 1)}`
}

export function idleLabel(usage: GarmentUsage): string {
  return usage.daysSince === null ? '还没穿过' : usage.daysSince >= 365 ? '一年多没穿' : `${usage.daysSince}天没穿`
}
