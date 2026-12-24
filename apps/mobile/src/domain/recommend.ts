import type { Category, Garment, WardrobeState } from './schema'
import { isCatalogId } from './catalog'
import { conditions, type Conditions } from './conditions'
import { dateKey } from './outfits'
import { daysBetween, idleLabel, inSeason, type GarmentUsage } from './stats'

/**
 * Rule-based daily outfit suggestion. It is a transparent heuristic, not a style model: it only knows the
 * season, occasion, a temperature typed in for today, wear history and the colour names the user picked.
 */

const NEUTRALS = new Set(['白色', '黑色', '灰色', '米色'])
const CLASHES: Array<[string, string]> = [['红色', '绿色'], ['红色', '粉色'], ['红色', '黄色'], ['粉色', '黄色'], ['粉色', '绿色']]

/** 2 neutral involved, 1 same or earthy tone, 0 no opinion, -3 known strong clash. Unknown colour names get no opinion. */
export function colorCompatibility(a: Garment, b: Garment): number {
  const x = a.color, y = b.color
  if (NEUTRALS.has(x) || NEUTRALS.has(y)) return 2
  if (x === y || x === '棕色' || y === '棕色') return 1
  return CLASHES.some(([p, q]) => (p === x && q === y) || (p === y && q === x)) ? -3 : 0
}

function lastWorn(state: WardrobeState): Map<string, string> {
  const map = new Map<string, string>()
  for (const log of state.wearLogs) for (const id of log.garmentIds) if (!map.has(id) || log.date > map.get(id)!) map.set(id, log.date)
  return map
}

interface Context { state: WardrobeState, today: string, worn: Map<string, string>, now: Conditions }
const contextOf = (state: WardrobeState, today: string): Context => ({ state, today, worn: lastWorn(state), now: conditions(state.settings, today) })

function sinceWorn(ctx: Context, garment: Garment): number | null {
  const last = ctx.worn.get(garment.id)
  return last ? Math.max(0, daysBetween(last, ctx.today)) : null
}

/** A garment counts as resting when worn 30+ days ago, or never worn although owned for two weeks. A built-in piece is nobody's yet, so it cannot rest. */
function isResting(ctx: Context, garment: Garment): boolean {
  if (isCatalogId(garment.id)) return false
  const since = sinceWorn(ctx, garment)
  return since === null ? daysBetween(garment.createdAt.slice(0, 10), ctx.today) >= 14 : since >= 30
}

export function garmentScore(ctx: Context, garment: Garment): number {
  const { occasion } = ctx.state.settings, { season } = ctx.now
  let score = garment.occasions.includes(occasion) ? 4 : garment.occasions.length === 0 ? 1 : 0
  score += (garment.seasons as string[]).includes(season) ? 3 : garment.seasons.length === 0 ? 1.5 : 0
  if (garment.favorite) score += 1
  const since = sinceWorn(ctx, garment)
  if (since !== null && since <= 7) score -= since === 0 ? 6 : since === 1 ? 5 : since <= 3 ? 3 : 1.5
  else if (isResting(ctx, garment)) score += 1.5
  return score
}

export function rankGarments(state: WardrobeState, today = dateKey()): Garment[] {
  const ctx = contextOf(state, today)
  return pool(ctx).sort((a, b) => garmentScore(ctx, b) - garmentScore(ctx, a) || a.id.localeCompare(b.id))
}

function pool(ctx: Context): Garment[] {
  return ctx.state.garments.filter((g) => g.collection === 'owned' && g.availability === 'ready' && inSeason(g, ctx.now.season))
}

export interface Suggestion {
  garments: Garment[]
  reason: string
  incomplete: boolean
  /** Short, factual notes on why these pieces were picked (at most three). */
  highlights: string[]
}

const byScore = (ctx: Context) => (a: Garment, b: Garment) => garmentScore(ctx, b) - garmentScore(ctx, a) || a.id.localeCompare(b.id)
const average = (values: number[]) => values.reduce((sum, v) => sum + v, 0) / Math.max(1, values.length)

export function suggestOutfit(state: WardrobeState, offset = 0, today = dateKey()): Suggestion {
  const ctx = contextOf(state, today)
  const { occasion } = state.settings, { temperature, season, wantsOuterwear, cold } = ctx.now
  const available = pool(ctx)
  const of = (category: Category, limit = 99) => available.filter((g) => g.category === category).sort(byScore(ctx)).slice(0, limit)
  const score = (g: Garment) => garmentScore(ctx, g)

  const bases: Array<{ items: Garment[], value: number }> = []
  for (const top of of('tops', 5)) {
    for (const bottom of of('bottoms', 5)) bases.push({ items: [top, bottom], value: (score(top) + score(bottom)) / 2 + colorCompatibility(top, bottom) * 1.5 })
  }
  for (const dress of of('one-pieces', 3)) bases.push({ items: [dress], value: score(dress) })
  bases.sort((a, b) => b.value - a.value || a.items.map((g) => g.id).join().localeCompare(b.items.map((g) => g.id).join()))

  // "换一套" walks the ranked bases first; once they are used up it rotates accessories instead.
  const baseCount = Math.max(1, bases.length)
  const round = Math.floor(offset / baseCount)
  let base = bases.length ? bases[offset % bases.length]!.items : []
  const incomplete = bases.length === 0
  if (incomplete) base = [...of('tops'), ...of('bottoms')].sort(byScore(ctx)).slice(0, 1)

  const accessory = (category: Category): Garment | undefined => {
    const options = available.filter((g) => g.category === category)
      .map((g) => ({ g, value: score(g) + average(base.map((b) => colorCompatibility(g, b))) }))
      .sort((a, b) => b.value - a.value || a.g.id.localeCompare(b.g.id))
    return options.length ? options[round % options.length]!.g : undefined
  }
  const outerwear = wantsOuterwear && base.length ? accessory('outerwear') : undefined
  const garments = [...base, outerwear, base.length ? accessory('shoes') : undefined, base.length ? accessory('bags') : undefined].filter((g): g is Garment => !!g)

  const highlights: string[] = []
  if (garments.length) {
    const pairs = base.length === 2 ? colorCompatibility(base[0]!, base[1]!) : null
    const resting = garments.map((g) => ({ g, since: sinceWorn(ctx, g) })).filter(({ g }) => isResting(ctx, g))
      .sort((a, b) => (a.since === null ? -1 : b.since === null ? 1 : b.since - a.since))[0]
    if (resting) highlights.push(`「${resting.g.name}」${idleLabel({ daysSince: resting.since } as GarmentUsage)}，今天让它出场。`)
    if (pairs !== null && pairs >= 2) highlights.push(`${base[0]!.color}与${base[1]!.color}搭配稳妥，不容易出错。`)
    else if (pairs === 1) highlights.push(base[0]!.color === base[1]!.color ? '同色系搭配，看起来干净统一。' : '色调接近，整体比较协调。')
    else if (pairs !== null && pairs < 0) highlights.push('这两件颜色对比较强，不喜欢可以换一套。')
    if (outerwear) highlights.push(`${temperature !== null ? `气温 ${temperature}℃` : cold ? '冬季天冷' : `${season}季早晚偏凉`}，加了一件${outerwear.name}。`)
    else if (cold) highlights.push(`${temperature !== null ? `气温 ${temperature}℃ 偏低` : '冬季天冷'}，但衣橱里没有可穿的外套。`)
    const recentlyWorn = [...ctx.worn.values()].some((d) => daysBetween(d, today) <= 3)
    if (recentlyWorn && garments.every((g) => (sinceWorn(ctx, g) ?? 99) > 3)) highlights.push('避开了最近三天穿过的衣物。')
  }
  return {
    garments, incomplete, highlights: highlights.slice(0, 3),
    reason: garments.length ? `从可穿衣物中挑选，优先${season}季与${occasion}场景，并减少近期重复。` : '先添加几件这个季节常穿的衣服，再试着组合一套。',
  }
}
