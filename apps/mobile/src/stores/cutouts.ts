import { reactive } from 'vue'
import { wardrobe } from './wardrobe'
import { cutoutSupported, makeCutout } from '../platform/cutout'

/**
 * Cuts garments out in the background as they are put on the stage, one at a time so the page stays responsive.
 * Each garment is attempted once per photo: a failed or poor result is remembered (and shown honestly in the editor)
 * rather than retried on every visit.
 */
export const cutoutState = reactive({ working: {} as Record<string, boolean>, failed: {} as Record<string, string> })
const attempted = new Set<string>()
let chain: Promise<void> = Promise.resolve()

export function needsCutout(garmentId: string): boolean {
  const g = wardrobe.ui.data.garments.find((x) => x.id === garmentId)
  if (!g || !g.mediaId || g.cutout || wardrobe.ui.demo) return false
  const asset = wardrobe.ui.data.media.find((m) => m.id === g.mediaId)
  return !!asset && asset.storage === 'indexeddb' && !attempted.has(`${g.id}:${g.mediaId}`)
}

export function ensureCutout(garmentId: string): Promise<void> {
  if (!cutoutSupported() || !needsCutout(garmentId)) return Promise.resolve()
  const g = wardrobe.ui.data.garments.find((x) => x.id === garmentId)!
  const key = `${g.id}:${g.mediaId}`
  attempted.add(key)
  cutoutState.working[g.id] = true
  chain = chain.then(async () => {
    try {
      const current = wardrobe.ui.data.garments.find((x) => x.id === g.id)
      const asset = wardrobe.ui.data.media.find((m) => m.id === current?.mediaId)
      if (!current || !asset || current.mediaId !== g.mediaId) return
      const { asset: saved, result } = await makeCutout(asset)
      // A poor result is stored (so the editor can show why and let you retry) but not used until you switch it on.
      await wardrobe.setCutout(g.id, saved, { quality: result.quality, tolerance: 50, background: null, enabled: result.quality !== 'poor' })
    } catch (error) {
      cutoutState.failed[g.id] = error instanceof Error ? error.message : '抠图失败'
    } finally { delete cutoutState.working[g.id] }
  })
  return chain
}

/** Forget that a photo was attempted, so the next visit tries again (used by "重新抠图"). */
export function forgetCutoutAttempt(garmentId: string): void {
  for (const key of [...attempted]) if (key.startsWith(`${garmentId}:`)) attempted.delete(key)
  delete cutoutState.failed[garmentId]
}
