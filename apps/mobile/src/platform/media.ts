import type { MediaAsset } from '../domain/schema'
import { makeId } from './utils'

const urls = new Map<string, string>()
const MAX_IMAGE = 15 * 1024 * 1024
const MAX_VIDEO = 50 * 1024 * 1024
const CLEANUP_PROTECTION_MS = 10 * 60 * 1000
const cleanupProtected = new Map<string, number>()
let database: Promise<IDBDatabase> | undefined

function protectFromCleanup(id: string): void {
  const now = Date.now()
  if (cleanupProtected.size >= 64) {
    for (const [key, expiresAt] of cleanupProtected) if (expiresAt <= now) cleanupProtected.delete(key)
  }
  cleanupProtected.set(id, now + CLEANUP_PROTECTION_MS)
}

export function isMediaProtectedFromCleanup(id: string): boolean {
  const expiresAt = cleanupProtected.get(id)
  if (expiresAt === undefined) return false
  if (expiresAt <= Date.now()) { cleanupProtected.delete(id); return false }
  return true
}

export function isApp(): boolean {
  // #ifdef APP-PLUS
  return typeof plus !== 'undefined'
  // #endif
  // #ifndef APP-PLUS
  return false
  // #endif
}
function db(): Promise<IDBDatabase> {
  database ??= new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') { reject(new Error('此环境暂不支持持久媒体存储。')); return }
    const request = indexedDB.open('yixu-media-v1', 1)
    request.onupgradeneeded = () => request.result.createObjectStore('assets')
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(new Error('无法打开媒体存储，请检查浏览器是否允许保存数据。'))
  })
  return database
}
async function withStore<T>(mode: IDBTransactionMode, action: (store: IDBObjectStore) => IDBRequest<T>, guard: () => void = () => undefined): Promise<T> {
  const database = await db()
  guard()
  return new Promise((resolve, reject) => {
    const tx = database.transaction('assets', mode)
    const request = action(tx.objectStore('assets'))
    let result: T
    request.onsuccess = () => { try { guard(); result = request.result } catch (error) { tx.abort(); reject(error) } }
    tx.oncomplete = () => { try { guard(); resolve(result) } catch (error) { reject(error) } }
    tx.onerror = () => reject(new Error('媒体保存失败，可能是剩余空间不足。'))
    tx.onabort = () => reject(new Error('媒体保存已中断。'))
  })
}
export async function saveBlob(blob: Blob, kind: MediaAsset['kind'], name: string, forcedId?: string): Promise<MediaAsset> {
  if (isApp()) throw new Error('App端请使用相册或文件选择器导入。')
  const assetId = forcedId ?? makeId('media')
  protectFromCleanup(assetId)
  try { await withStore('readwrite', (store) => store.put(blob, assetId)) }
  catch (error) { cleanupProtected.delete(assetId); throw error }
  return { id: assetId, kind, storage: 'indexeddb', path: assetId, mime: blob.type, size: blob.size, name: name.slice(0, 120), createdAt: new Date().toISOString() }
}
/** Set by the cloud vault: fetch a photo this device does not have yet (another device added it). */
let remoteFallback: ((asset: MediaAsset) => Promise<Blob | null>) | null = null
let fallbackGuard: (() => () => void) | undefined
export function setBlobFallback(fn: ((asset: MediaAsset) => Promise<Blob | null>) | null, guard?: () => () => void): void { remoteFallback = fn; fallbackGuard = guard }
export async function readLocalBlob(asset: MediaAsset): Promise<Blob | null> {
  if (asset.storage !== 'indexeddb') return null
  return (await withStore<Blob | undefined>('readonly', (store) => store.get(asset.id))) ?? null
}
export async function readBlob(asset: MediaAsset): Promise<Blob> {
  if (asset.storage === 'indexeddb') {
    const guard = fallbackGuard?.() ?? (() => undefined)
    const blob = await withStore<Blob | undefined>('readonly', (store) => store.get(asset.id))
    if (blob) return blob
    guard()
    const fetched = remoteFallback ? await remoteFallback(asset) : null
    guard()
    if (!fetched) throw new Error('这份素材已丢失，请重新导入。')
    protectFromCleanup(asset.id)
    try { await withStore('readwrite', (store) => store.put(fetched, asset.id), guard) }
    catch (error) { cleanupProtected.delete(asset.id); throw error }
    return fetched
  }
  if (asset.storage === 'bundled' && !isApp()) {
    const response = await fetch(asset.path)
    if (!response.ok) throw new Error('自带的图片无法读取，请刷新后再试。')
    return response.blob()
  }
  return new Promise((resolve, reject) => {
    plus.io.resolveLocalFileSystemURL(appPath(asset), (entry: any) => entry.file((file: any) => {
      const reader = new plus.io.FileReader()
      reader.onloadend = () => {
        try {
          const raw = String(reader.result)
          const body = raw.slice(raw.indexOf(',') + 1)
          const bytes = Uint8Array.from(atob(body), (c) => c.charCodeAt(0))
          resolve(new Blob([bytes], { type: asset.mime }))
        } catch { reject(new Error('无法读取本地素材。')) }
      }
      reader.onerror = () => reject(new Error('无法读取本地素材。'))
      reader.readAsDataURL(file)
    }, reject), reject)
  })
}
/** Where the App finds a file. Pictures that ship with the App lie in its own read-only folder. */
export function appPath(asset: MediaAsset): string { return asset.storage === 'bundled' ? `_www${asset.path}` : asset.path }
/** The same picture laid on a white 3:4 sheet with some air around it, the way shops photograph clothes. */
async function onWhiteSheet(picture: Blob): Promise<Blob> {
  const image = await createImageBitmap(picture)
  try {
    const width = 900, height = 1200, scale = Math.min(width * 0.88 / image.width, height * 0.88 / image.height)
    const canvas = document.createElement('canvas')
    canvas.width = width; canvas.height = height
    const context = canvas.getContext('2d')
    if (!context) throw new Error('此浏览器无法处理图片。')
    context.fillStyle = '#FFFFFF'; context.fillRect(0, 0, width, height)
    context.drawImage(image, (width - image.width * scale) / 2, (height - image.height * scale) / 2, image.width * scale, image.height * scale)
    return await new Promise<Blob>((resolve, reject) => canvas.toBlob((blob) => blob ? resolve(blob) : reject(new Error('图片处理失败。')), 'image/jpeg', 0.92))
  } finally { image.close() }
}
/** What is sent to a try-on service: photos as they are, transparent pictures (built-in pieces, cut-outs) on white. */
export async function photoForUpload(asset: MediaAsset): Promise<Blob> {
  const blob = await readBlob(asset)
  return asset.storage === 'bundled' || asset.kind === 'cutout' ? onWhiteSheet(blob) : blob
}
/**
 * Copy a built-in picture into this wardrobe's own files, so it is backed up and stays even if a later version ships other pieces:
 * the photo on white, and the transparent picture as its finished cut-out. The App keeps the transparent picture as the photo.
 */
export async function copyBundled(asset: MediaAsset): Promise<{ photo: MediaAsset, cutout: MediaAsset | null }> {
  if (isApp()) {
    const path = await new Promise<string>((resolve, reject) => {
      const failed = () => reject(new Error('无法保存这件衣服的图片，请检查剩余空间。'))
      plus.io.resolveLocalFileSystemURL(appPath(asset), (entry: any) => plus.io.resolveLocalFileSystemURL('_doc/', (folder: any) => entry.copyTo(folder, `${makeId('piece')}.webp`, (copy: any) => resolve(copy.toLocalURL()), failed), failed), failed)
    })
    return { photo: { id: makeId('media'), kind: 'garment', storage: 'app-file', path, mime: asset.mime, size: asset.size, name: asset.name, createdAt: new Date().toISOString() }, cutout: null }
  }
  const picture = await readBlob(asset)
  const photo = await saveBlob(await onWhiteSheet(picture), 'garment', asset.name)
  try { return { photo, cutout: await saveBlob(picture, 'cutout', `${asset.name}-抠图`) } }
  catch (error) { await removeMedia(photo).catch(() => undefined); throw error }
}
export async function mediaUrl(asset: MediaAsset): Promise<string> {
  if (asset.storage === 'bundled' || asset.storage === 'app-file') return asset.path
  const cached = urls.get(asset.id)
  if (cached) return cached
  const url = URL.createObjectURL(await readBlob(asset))
  urls.set(asset.id, url)
  return url
}
export async function removeMedia(asset: MediaAsset): Promise<void> {
  const url = urls.get(asset.id)
  if (url) { URL.revokeObjectURL(url); urls.delete(asset.id) }
  if (asset.storage === 'indexeddb') await withStore('readwrite', (store) => store.delete(asset.id))
  if (asset.storage === 'app-file') await new Promise<void>((resolve, reject) => {
    plus.io.resolveLocalFileSystemURL(asset.path, (entry: any) => entry.remove(resolve, reject), reject)
  })
}
/** Keys of every blob in the browser media store; App files are tracked only through wardrobe state. */
export async function listStoredIds(): Promise<string[]> {
  if (isApp() || typeof indexedDB === 'undefined') return []
  const keys = await withStore<IDBValidKey[]>('readonly', (store) => store.getAllKeys())
  return keys.filter((key): key is string => typeof key === 'string')
}
export async function removeStoredBlob(id: string): Promise<void> {
  if (isApp()) return
  const url = urls.get(id)
  if (url) { URL.revokeObjectURL(url); urls.delete(id) }
  await withStore('readwrite', (store) => store.delete(id))
}
export async function storageEstimate(): Promise<{ usage: number, quota: number } | null> {
  try {
    if (typeof navigator === 'undefined' || !navigator.storage?.estimate) return null
    const { usage, quota } = await navigator.storage.estimate()
    return usage === undefined || quota === undefined ? null : { usage, quota }
  } catch { return null }
}
export async function persistAppFile(path: string, kind: MediaAsset['kind'], name: string, mime: string, size = 0): Promise<MediaAsset> {
  const savedFilePath = await new Promise<string>((resolve, reject) => uni.saveFile({ tempFilePath: path, success: (result) => resolve(result.savedFilePath), fail: () => reject(new Error('无法永久保存照片，请检查剩余空间和文件权限。')) }))
  return { id: makeId('media'), kind, storage: 'app-file', path: savedFilePath, mime, size, name: name.slice(0, 120), createdAt: new Date().toISOString() }
}
async function normalizeImage(file: Blob, crop = false): Promise<Blob> {
  if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type)) throw new Error('请选择 JPG、PNG 或 WebP 图片；暂不支持 HEIC。')
  if (file.size > MAX_IMAGE) throw new Error('单张图片不能超过15MB，请先压缩。')
  const image = await createImageBitmap(file)
  try {
    if (!image.width || !image.height || image.width * image.height > 36_000_000) throw new Error('图片像素过大，请选择3600万像素以内的图片。')
    const size = crop ? Math.min(image.width, image.height) : undefined
    const width = size ?? image.width, height = size ?? image.height
    const scale = Math.min(1, 1800 / Math.max(width, height))
    const canvas = document.createElement('canvas')
    canvas.width = Math.round(width * scale); canvas.height = Math.round(height * scale)
    const context = canvas.getContext('2d')
    if (!context) throw new Error('此浏览器无法处理图片。')
    context.fillStyle = '#FFFFFF'; context.fillRect(0, 0, canvas.width, canvas.height)
    context.drawImage(image, crop ? (image.width - width) / 2 : 0, crop ? (image.height - height) / 2 : 0, width, height, 0, 0, canvas.width, canvas.height)
    return await new Promise<Blob>((resolve, reject) => canvas.toBlob((blob) => blob ? resolve(blob) : reject(new Error('图片处理失败。')), 'image/jpeg', 0.9))
  } finally { image.close() }
}
function browserChoose(accept: string, multiple: boolean, capture?: boolean): Promise<File[]> {
  return new Promise((resolve, reject) => {
    const input = document.createElement('input')
    input.type = 'file'; input.accept = accept; input.multiple = multiple
    if (capture) input.setAttribute('capture', 'environment')
    input.style.display = 'none'
    const finish = (files: File[]) => { input.remove(); resolve(files) }
    input.onchange = () => finish(Array.from(input.files ?? []))
    input.oncancel = () => finish([])
    input.onerror = () => { input.remove(); reject(new Error('无法打开文件选择器。')) }
    document.body.appendChild(input)
    input.click()
  })
}
export async function chooseImages(kind: MediaAsset['kind'] = 'garment', camera = false, many = kind === 'garment'): Promise<MediaAsset[]> {
  if (isApp()) {
    const result = await new Promise<UniApp.ChooseImageSuccessCallbackResult>((resolve, reject) => uni.chooseImage({ count: many ? 9 : 1, sizeType: ['compressed'], sourceType: camera ? ['camera'] : ['album'], success: resolve, fail: (e) => /cancel/i.test(e.errMsg) ? resolve({ tempFilePaths: [], tempFiles: [] }) : reject(new Error('无法打开相机或相册，请检查权限。')) }))
    const list: MediaAsset[] = []
    try {
      for (const path of result.tempFilePaths) list.push(await persistAppFile(path, kind, kind === 'garment' ? '新衣物' : '本人照片', 'image/jpeg'))
      return list
    } catch (error) { await Promise.allSettled(list.map(removeMedia)); throw error }
  }
  const files = await browserChoose('image/jpeg,image/png,image/webp', many, camera)
  if (files.length > 12) throw new Error('一次最多添加12张照片，请分批导入。')
  const list: MediaAsset[] = []
  try {
    for (const file of files) list.push(await saveBlob(await normalizeImage(file), kind, file.name))
    return list
  } catch (error) { await Promise.allSettled(list.map(removeMedia)); throw error }
}
export async function chooseVideo(): Promise<MediaAsset | null> {
  if (isApp()) {
    const video = await new Promise<UniApp.ChooseVideoSuccess | null>((resolve, reject) => uni.chooseVideo({ sourceType: ['album', 'camera'], maxDuration: 10, compressed: true, success: resolve, fail: (e) => /cancel/i.test(e.errMsg) ? resolve(null) : reject(new Error('无法选择视频，请检查相机/相册权限。')) }))
    if (!video) return null
    if (video.duration > 10 || video.size > MAX_VIDEO) throw new Error('请选择10秒以内、50MB以内的短视频。')
    return persistAppFile(video.tempFilePath, 'person-video', '本人短视频', 'video/mp4', video.size)
  }
  const file = (await browserChoose('video/mp4', false))[0]
  if (!file) return null
  if (file.type !== 'video/mp4' || file.size > MAX_VIDEO) throw new Error('请选择50MB以内的MP4视频。')
  const url = URL.createObjectURL(file)
  try {
    const duration = await new Promise<number>((resolve, reject) => {
      const video = document.createElement('video'); video.preload = 'metadata'
      const timer = setTimeout(() => { video.src = ''; reject(new Error('视频信息读取超时。')) }, 10000)
      video.onloadedmetadata = () => { clearTimeout(timer); resolve(video.duration); video.src = '' }
      video.onerror = () => { clearTimeout(timer); reject(new Error('无法解码该视频，请使用H.264 MP4。')) }; video.src = url
    })
    if (!Number.isFinite(duration) || duration > 10) throw new Error('请选择10秒以内的视频。')
    return saveBlob(file, 'person-video', file.name)
  } finally { URL.revokeObjectURL(url) }
}
export async function croppedCopy(asset: MediaAsset): Promise<MediaAsset> {
  if (isApp()) throw new Error('App端请在系统相册中裁剪后重新添加；原图不会被改动。')
  return saveBlob(await normalizeImage(await readBlob(asset), true), asset.kind, `${asset.name.slice(0, 90)}-居中裁剪`)
}
export { browserChoose }
