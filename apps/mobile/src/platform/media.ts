import type { MediaAsset } from '../domain/schema'
import { appMedia, appPath, persistAppFile } from './media/app'
import { SMALL_SIDE, browserChoose, browserMedia, setBlobFallback, smallFormat, smallSize } from './media/browser'
import type { MediaPlatform } from './media/platform'

/*
 * Photos and videos, wherever the app runs. The rest of the app asks here; the work is done by whoever keeps them in this place:
 * a browser (media/browser.ts) or the Android App (media/app.ts). media/platform.ts says what each of them has to be able to do.
 */

export function isApp(): boolean {
  // #ifdef APP-PLUS
  return typeof plus !== 'undefined'
  // #endif
  // #ifndef APP-PLUS
  return false
  // #endif
}
/** Decided at every call, so that nothing depends on when this file is first read. */
const media = (): MediaPlatform => isApp() ? appMedia : browserMedia

export const chooseImages = (kind: MediaAsset['kind'] = 'garment', camera = false, many = kind === 'garment'): Promise<MediaAsset[]> => media().chooseImages(kind, camera, many)
export const chooseVideo = (): Promise<MediaAsset | null> => media().chooseVideo()
export const saveBlob = (blob: Blob, kind: MediaAsset['kind'], name: string, forcedId?: string): Promise<MediaAsset> => media().saveBlob(blob, kind, name, forcedId)
export const readBlob = (asset: MediaAsset): Promise<Blob> => media().readBlob(asset)
export const readLocalBlob = (asset: MediaAsset): Promise<Blob | null> => media().readLocalBlob(asset)
/** What is sent to a try-on service: photos as they are, transparent pictures (built-in pieces, cut-outs) on white. */
export const photoForUpload = (asset: MediaAsset): Promise<Blob> => media().photoForUpload(asset)
/**
 * Copy a built-in picture into this wardrobe's own files, so it is backed up and stays even if a later version ships other pieces:
 * the photo on white, and the transparent picture as its finished cut-out. The App keeps the transparent picture as the photo.
 */
export const copyBundled = (asset: MediaAsset): Promise<{ photo: MediaAsset, cutout: MediaAsset | null }> => media().copyBundled(asset)
export const croppedCopy = (asset: MediaAsset): Promise<MediaAsset> => media().croppedCopy(asset)
export const mediaUrl = (asset: MediaAsset): Promise<string> => media().mediaUrl(asset)
/** The address of a photo for a list: its small copy. Pictures that ship with the app, and files of the App, are used as they are. */
export const smallUrl = (asset: MediaAsset): Promise<string> => media().smallUrl(asset)
export const removeMedia = (asset: MediaAsset): Promise<void> => media().removeMedia(asset)
/** Keys of every blob in the browser media store; App files are tracked only through wardrobe state. */
export const listStoredIds = (): Promise<string[]> => media().listStoredIds()
export const removeStoredBlob = (id: string): Promise<void> => media().removeStoredBlob(id)
/** Small copies of photos that are no longer in the wardrobe: one was being made while its photo was deleted, or the wardrobe was replaced. */
export const dropSmallExcept = (keep: Set<string>): Promise<void> => media().dropSmallExcept(keep)
export const isMediaProtectedFromCleanup = (id: string): boolean => media().isMediaProtectedFromCleanup(id)
export const storageEstimate = (): Promise<{ usage: number, quota: number } | null> => media().storageEstimate()

// What belongs to one place only, for the code that has made sure it runs there.
export { appPath, persistAppFile, browserChoose, setBlobFallback, SMALL_SIDE, smallFormat, smallSize }
