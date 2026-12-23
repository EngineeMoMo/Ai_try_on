import type { MediaAsset, WardrobeState } from './schema'

export interface MediaAudit {
  /** Tracked media that no garment, person profile or saved result points at. */
  unused: MediaAsset[]
  /** Bytes the unused tracked media occupy. */
  unusedBytes: number
  /** Blob keys that exist in storage but are not tracked by the wardrobe at all. */
  untrackedIds: string[]
}

/**
 * Saved try-on results are user content, not orphans, even though nothing else references them.
 * Bundled demo media never occupies user storage.
 */
export function findUnusedMedia(state: WardrobeState): MediaAsset[] {
  const referenced = new Set<string>()
  for (const garment of state.garments) { if (garment.mediaId) referenced.add(garment.mediaId); if (garment.cutout) referenced.add(garment.cutout.mediaId) }
  for (const person of state.people) referenced.add(person.mediaId)
  for (const media of state.media) if (media.sourcePersonMediaId) referenced.add(media.sourcePersonMediaId)
  return state.media.filter((media) => media.kind !== 'result' && media.storage !== 'bundled' && !referenced.has(media.id))
}

export function auditMedia(state: WardrobeState, storedIds: string[] = []): MediaAudit {
  const unused = findUnusedMedia(state)
  const tracked = new Set(state.media.map((media) => media.id))
  return {
    unused,
    unusedBytes: unused.reduce((total, media) => total + media.size, 0),
    untrackedIds: storedIds.filter((id) => !tracked.has(id)),
  }
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 KB'
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MB`
  return `${(bytes / 1024 / 1024 / 1024).toFixed(2)} GB`
}
