import type { MediaAsset } from '../../domain/schema'

/**
 * What photos and videos need from the place the app runs in: where they are kept, how they are picked, read, shown and removed.
 * A browser keeps them in IndexedDB (browser.ts), the Android App as files of its own (app.ts). One more place, HarmonyOS or iOS,
 * is one more file that fills this in and one more line in ../media.ts, where the choice is made; the rest of the app asks ../media.ts
 * and does not know where a photo lies.
 */
export interface MediaPlatform {
  /** Photos from the album or the camera, brought into the app's own keeping. Nothing chosen: an empty list. */
  chooseImages(kind: MediaAsset['kind'], camera: boolean, many: boolean): Promise<MediaAsset[]>
  /** A short video of oneself; null when nothing was chosen. */
  chooseVideo(): Promise<MediaAsset | null>
  /** Keeps bytes that the app made or received (a cut-out, a restored backup, a try-on result). */
  saveBlob(blob: Blob, kind: MediaAsset['kind'], name: string, forcedId?: string): Promise<MediaAsset>
  /** The bytes of a picture or video, fetched from the cloud where this device does not have them yet. */
  readBlob(asset: MediaAsset): Promise<Blob>
  /** The bytes only if this device has them; null otherwise. */
  readLocalBlob(asset: MediaAsset): Promise<Blob | null>
  /** What is sent to a try-on service. */
  photoForUpload(asset: MediaAsset): Promise<Blob>
  /** The photo of a built-in piece and its cut-out, copied into the wardrobe's own files. Both or neither. */
  copyBundled(photo: MediaAsset, cutout: MediaAsset): Promise<{ photo: MediaAsset, cutout: MediaAsset }>
  croppedCopy(asset: MediaAsset): Promise<MediaAsset>
  /** An address a page can show. */
  mediaUrl(asset: MediaAsset): Promise<string>
  /** The same for a list, where a small copy is enough. */
  smallUrl(asset: MediaAsset): Promise<string>
  removeMedia(asset: MediaAsset): Promise<void>
  /** What is kept that the wardrobe may no longer know of: the ids, and the means to tidy up. A place that tracks its files only through the wardrobe has nothing to list. */
  listStoredIds(): Promise<string[]>
  removeStoredBlob(id: string): Promise<void>
  dropSmallExcept(keep: Set<string>): Promise<void>
  /** Just stored and perhaps not in the wardrobe yet: tidying up leaves it alone. */
  isMediaProtectedFromCleanup(id: string): boolean
  storageEstimate(): Promise<{ usage: number, quota: number } | null>
}

export const MAX_IMAGE = 15 * 1024 * 1024
export const MAX_VIDEO = 50 * 1024 * 1024

/** How much room is used and left, where the place the app runs in says so. */
export async function storageEstimate(): Promise<{ usage: number, quota: number } | null> {
  try {
    if (typeof navigator === 'undefined' || !navigator.storage?.estimate) return null
    const { usage, quota } = await navigator.storage.estimate()
    return usage === undefined || quota === undefined ? null : { usage, quota }
  } catch { return null }
}
