import { MAX_TAGS, MAX_TAG_LENGTH, type Garment } from './schema'

/** Characters that separate tags when typed or pasted in one line. Tags themselves never contain them. */
const SEPARATORS = /[\s,，、;；/|]+/
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f]/g

export const tagKey = (tag: string): string => tag.toLocaleLowerCase()

/** One tag as stored: trimmed, no leading "#", no separators or control characters. Empty string if nothing is left. */
export function normalizeTag(raw: string): string {
  return raw.normalize('NFKC').replace(CONTROL, '').trim().replace(/^#+/, '').replace(SEPARATORS, '')
}

export interface ParsedTags { tags: string[], tooLong: string[], overflow: string[] }

/**
 * Split a line such as "面试 出差，基础款 #夏天" into tags. Duplicates (ignoring case) collapse to the first spelling, tags longer
 * than the limit are cut and reported, and anything past the maximum count is dropped and reported.
 */
export function parseTags(text: string): ParsedTags {
  const seen = new Set<string>(), tags: string[] = [], tooLong: string[] = [], overflow: string[] = []
  for (const piece of text.split(SEPARATORS)) {
    let tag = normalizeTag(piece)
    if (!tag) continue
    if ([...tag].length > MAX_TAG_LENGTH) { tooLong.push(tag); tag = [...tag].slice(0, MAX_TAG_LENGTH).join('') }
    const key = tagKey(tag)
    if (seen.has(key)) continue
    seen.add(key)
    if (tags.length >= MAX_TAGS) overflow.push(tag); else tags.push(tag)
  }
  return { tags, tooLong, overflow }
}

/** Tags in use, most used first (ties alphabetical). Spellings that differ only in case count as one, shown as the commonest spelling. */
export function collectTags(garments: Pick<Garment, 'tags'>[]): Array<{ tag: string, count: number }> {
  const table = new Map<string, { counts: Map<string, number>, count: number }>()
  for (const garment of garments) {
    for (const tag of garment.tags) {
      const entry = table.get(tagKey(tag)) ?? { counts: new Map(), count: 0 }
      entry.count += 1; entry.counts.set(tag, (entry.counts.get(tag) ?? 0) + 1); table.set(tagKey(tag), entry)
    }
  }
  return [...table.values()].map((e) => ({ tag: [...e.counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0]![0], count: e.count }))
    .sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag, 'zh'))
}

/** Garments must carry every selected tag (AND), ignoring case. No selection means no restriction. */
export function hasAllTags(garment: Pick<Garment, 'tags'>, selected: string[]): boolean {
  if (!selected.length) return true
  const own = new Set(garment.tags.map(tagKey))
  return selected.every((tag) => own.has(tagKey(tag)))
}

/** Add and remove tags (case-insensitively) and report if the result would be over the limit. */
export function mergeTags(current: string[], add: string[] = [], remove: string[] = []): { tags: string[], overflow: boolean } {
  const drop = new Set(remove.map(tagKey))
  const out = current.filter((tag) => !drop.has(tagKey(tag)))
  const have = new Set(out.map(tagKey))
  for (const tag of add) { if (!have.has(tagKey(tag))) { have.add(tagKey(tag)); out.push(tag) } }
  return { tags: out.slice(0, MAX_TAGS), overflow: out.length > MAX_TAGS }
}

/**
 * Replace one tag with another in a garment's tag list, keeping its position. Spellings that differ only in case count as the same
 * tag. If the new tag is already there the two simply become one; an empty `to` removes the tag.
 */
export function replaceTag(tags: string[], from: string, to: string): string[] {
  const fromKey = tagKey(from)
  if (!tags.some((t) => tagKey(t) === fromKey)) return tags
  const out: string[] = [], seen = new Set<string>()
  for (const tag of tags) {
    const replacement = tagKey(tag) === fromKey ? to : tag
    if (!replacement) continue
    const key = tagKey(replacement)
    if (seen.has(key)) continue
    seen.add(key); out.push(replacement)
  }
  return out
}

export type TagNameProblem = 'empty' | 'too-long'
/** Check a new tag name typed by the person. `tag` is what to store when there is no problem. */
export function checkTagName(raw: string): { tag: string, problem: TagNameProblem | null } {
  const tag = normalizeTag(raw)
  if (!tag) return { tag, problem: 'empty' }
  if ([...tag].length > MAX_TAG_LENGTH) return { tag, problem: 'too-long' }
  return { tag, problem: null }
}
