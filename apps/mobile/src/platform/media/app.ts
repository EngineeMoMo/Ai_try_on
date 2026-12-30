import type { MediaAsset } from '../../domain/schema'
import { makeId } from '../utils'
import { MAX_VIDEO, storageEstimate, type MediaPlatform } from './platform'

/**
 * Photos and videos in the Android App (App-Plus): files in the App's own folders, picked through the album and the camera of the system.
 * The App tracks its files only through the wardrobe, so there is nothing to list or to tidy up, and no small copies are made.
 * None of this has run on a device yet (docs/verification.md).
 */

/** Where the App finds a file. Pictures that ship with the App lie in its own read-only folder. */
export function appPath(asset: MediaAsset): string { return asset.storage === 'bundled' ? `_www${asset.path}` : asset.path }

export async function persistAppFile(path: string, kind: MediaAsset['kind'], name: string, mime: string, size = 0): Promise<MediaAsset> {
  const savedFilePath = await new Promise<string>((resolve, reject) => uni.saveFile({ tempFilePath: path, success: (result) => resolve(result.savedFilePath), fail: () => reject(new Error('照片没有保存，请检查剩余空间和权限。')) }))
  return { id: makeId('media'), kind, storage: 'app-file', path: savedFilePath, mime, size, name: name.slice(0, 120), createdAt: new Date().toISOString() }
}

async function saveBlob(): Promise<MediaAsset> { throw new Error('App 里请从相册选。') }

async function readBlob(asset: MediaAsset): Promise<Blob> {
  // A photo that a browser keeps: the App has no way to it.
  if (asset.storage === 'indexeddb') throw new Error('读取不到这张照片。')
  return new Promise((resolve, reject) => {
    plus.io.resolveLocalFileSystemURL(appPath(asset), (entry: any) => entry.file((file: any) => {
      const reader = new plus.io.FileReader()
      reader.onloadend = () => {
        try {
          const raw = String(reader.result)
          const body = raw.slice(raw.indexOf(',') + 1)
          const bytes = Uint8Array.from(atob(body), (c) => c.charCodeAt(0))
          resolve(new Blob([bytes], { type: asset.mime }))
        } catch { reject(new Error('读取不到这张照片。')) }
      }
      reader.onerror = () => reject(new Error('读取不到这张照片。'))
      reader.readAsDataURL(file)
    }, reject), reject)
  })
}

/** A picture that ships with the App, copied into the App's own folder. */
function copyFile(asset: MediaAsset): Promise<MediaAsset> {
  return new Promise<MediaAsset>((resolve, reject) => {
    const failed = () => reject(new Error('图片没有保存，请检查剩余空间。'))
    const done = (copy: any) => resolve({ id: makeId('media'), kind: asset.kind, storage: 'app-file', path: copy.toLocalURL(), mime: asset.mime, size: asset.size, name: asset.name, createdAt: new Date().toISOString() })
    plus.io.resolveLocalFileSystemURL(appPath(asset), (entry: any) => plus.io.resolveLocalFileSystemURL('_doc/', (folder: any) => entry.copyTo(folder, `${makeId('piece')}.webp`, done, failed), failed), failed)
  })
}
async function copyBundled(photo: MediaAsset, cutout: MediaAsset): Promise<{ photo: MediaAsset, cutout: MediaAsset }> {
  const kept = await copyFile(photo)
  try { return { photo: kept, cutout: await copyFile(cutout) } }
  catch (error) { await removeMedia(kept).catch(() => undefined); throw error }
}

/** A file of the App is shown from where it lies. */
async function mediaUrl(asset: MediaAsset): Promise<string> {
  if (asset.storage === 'indexeddb') throw new Error('读取不到这张照片。')
  return asset.path
}

async function removeMedia(asset: MediaAsset): Promise<void> {
  if (asset.storage === 'app-file') await new Promise<void>((resolve, reject) => {
    plus.io.resolveLocalFileSystemURL(asset.path, (entry: any) => entry.remove(resolve, reject), reject)
  })
}

async function chooseImages(kind: MediaAsset['kind'], camera: boolean, many: boolean): Promise<MediaAsset[]> {
  const result = await new Promise<UniApp.ChooseImageSuccessCallbackResult>((resolve, reject) => uni.chooseImage({ count: many ? 9 : 1, sizeType: ['compressed'], sourceType: camera ? ['camera'] : ['album'], success: resolve, fail: (e) => /cancel/i.test(e.errMsg) ? resolve({ tempFilePaths: [], tempFiles: [] }) : reject(new Error('打不开相机或相册，请检查权限。')) }))
  const list: MediaAsset[] = []
  try {
    for (const path of result.tempFilePaths) list.push(await persistAppFile(path, kind, kind === 'garment' ? '新衣服' : '本人照片', 'image/jpeg'))
    return list
  } catch (error) { await Promise.allSettled(list.map(removeMedia)); throw error }
}

async function chooseVideo(): Promise<MediaAsset | null> {
  const video = await new Promise<UniApp.ChooseVideoSuccess | null>((resolve, reject) => uni.chooseVideo({ sourceType: ['album', 'camera'], maxDuration: 10, compressed: true, success: resolve, fail: (e) => /cancel/i.test(e.errMsg) ? resolve(null) : reject(new Error('打不开相机或相册，请检查权限。')) }))
  if (!video) return null
  if (video.duration > 10 || video.size > MAX_VIDEO) throw new Error('请选 10 秒以内、50MB 以内的视频。')
  return persistAppFile(video.tempFilePath, 'person-video', '本人短视频', 'video/mp4', video.size)
}

export const appMedia: MediaPlatform = {
  chooseImages, chooseVideo, saveBlob, readBlob, copyBundled, mediaUrl, removeMedia, storageEstimate,
  readLocalBlob: async () => null,
  // Sent as it is: the App cannot lay a transparent picture on white.
  photoForUpload: readBlob,
  croppedCopy: async () => { throw new Error('App 里还不能裁剪，请先在系统相册里裁好再添加。') },
  smallUrl: mediaUrl,
  listStoredIds: async () => [],
  removeStoredBlob: async () => undefined,
  dropSmallExcept: async () => undefined,
  isMediaProtectedFromCleanup: () => false,
}
