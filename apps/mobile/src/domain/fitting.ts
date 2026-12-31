import { CATEGORIES, type Garment } from './schema'

/**
 * What is picked for one AI try-on: a single garment, or a top together with a bottom when the service can do both in one job (`pairs`).
 * Of a pair the top always comes first: it is the job's main garment. Tapping a picked garment takes it off again.
 */
export function pickForFitting(picked: string[], garment: Garment, garments: Garment[], pairs: boolean): string[] {
  if (picked.includes(garment.id)) return picked.filter((id) => id !== garment.id)
  const partner = garment.category === 'tops' ? 'bottoms' : garment.category === 'bottoms' ? 'tops' : null
  const kept = pairs && partner ? picked.find((id) => garments.find((g) => g.id === id)?.category === partner) : undefined
  if (!kept) return [garment.id]
  return garment.category === 'tops' ? [garment.id, kept] : [kept, garment.id]
}

/** The kinds of clothes, by name, that had to give way to the new pick. Another one of the same kind is not among them: that one is simply exchanged. */
export function gaveWay(before: string[], after: string[], garments: Garment[]): string[] {
  const kinds = (ids: string[]) => new Set(garments.filter((g) => ids.includes(g.id)).map((g) => g.category))
  const now = kinds(after), was = kinds(before)
  return CATEGORIES.filter((kind) => was.has(kind.id) && !now.has(kind.id)).map((kind) => kind.label)
}
