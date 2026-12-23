import type { Garment } from './schema'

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
