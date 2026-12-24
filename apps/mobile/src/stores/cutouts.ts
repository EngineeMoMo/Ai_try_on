import { reactive } from 'vue'
import { CUTOUT_METHOD } from '../domain/cutout'
import type { CutoutRecord, Garment } from '../domain/schema'
import { cutoutSupported, makeCutout } from '../platform/cutout'
import { removeMedia } from '../platform/media'
import { wardrobe } from './wardrobe'

/**
 * Cuts garments out in the background as they are put on the stage or picked for AI try-on, one after the other.
 * Each photo is attempted once: a failed or poor result is remembered (and shown honestly) rather than retried on every visit.
 */
export const cutoutState = reactive({ working: {} as Record<string, boolean>, failed: {} as Record<string, string> })
const attempted = new Set<string>()
const running = new Map<string, Promise<void>>()
let chain: Promise<void> = Promise.resolve()

/** Made by an earlier, less reliable method, and nobody has touched it since. */
const outdated = (cutout: CutoutRecord) => cutout.method < CUTOUT_METHOD && !cutout.checked && cutout.tolerance === 50 && !cutout.background

export function needsCutout(garmentId: string): boolean {
  const g = wardrobe.ui.data.garments.find((x) => x.id === garmentId)
  if (!g || !g.mediaId || (g.cutout && !outdated(g.cutout)) || wardrobe.ui.demo) return false
  const asset = wardrobe.ui.data.media.find((m) => m.id === g.mediaId)
  return !!asset && asset.storage === 'indexeddb' && !attempted.has(`${g.id}:${g.mediaId}`)
}

/** Resolves when the garment's cut-out is there, or when it is clear that there will be none. */
export function ensureCutout(garmentId: string): Promise<void> {
  if (!cutoutSupported() || !needsCutout(garmentId)) return running.get(garmentId) ?? Promise.resolve()
  const g = wardrobe.ui.data.garments.find((x) => x.id === garmentId)!
  attempted.add(`${g.id}:${g.mediaId}`)
  cutoutState.working[g.id] = true
  delete cutoutState.failed[g.id]
  const photoId = g.mediaId, earlier = g.cutout?.mediaId
  /** By the time it is this garment's turn, its photo may be another one, or the user has made a cut-out by hand. */
  const wanted = () => wardrobe.ui.data.garments.some((x) => x.id === garmentId && x.mediaId === photoId && x.cutout?.mediaId === earlier)
  chain = chain.then(async () => {
    try {
      const asset = wardrobe.ui.data.media.find((m) => m.id === photoId)
      if (!asset || !wanted()) return
      const { asset: saved, result } = await makeCutout(asset)
      if (!wanted()) { await removeMedia(saved).catch(() => undefined); return }
      // A poor result is stored (so the editor can show why and let you retry) but not used until you switch it on.
      await wardrobe.setCutout(garmentId, saved, { quality: result.quality, tolerance: 50, background: null, marks: [], enabled: result.quality !== 'poor', tryOn: true, checked: false, method: CUTOUT_METHOD })
    } catch (error) {
      cutoutState.failed[garmentId] = error instanceof Error ? error.message : '抠图失败'
    } finally { delete cutoutState.working[garmentId]; running.delete(garmentId) }
  })
  running.set(garmentId, chain)
  return chain
}

/** Forget that a photo was attempted and why it failed, because the user has just made a cut-out by hand. */
export function forgetCutoutAttempt(garmentId: string): void {
  for (const key of [...attempted]) if (key.startsWith(`${garmentId}:`)) attempted.delete(key)
  delete cutoutState.failed[garmentId]
}

/** The picture that AI try-on sends for a garment: its finished cut-out while that is in use, otherwise the photo. */
export const tryOnPictureId = (garment: Garment): string | null => garment.cutout?.enabled && garment.cutout.tryOn ? garment.cutout.mediaId : garment.mediaId
