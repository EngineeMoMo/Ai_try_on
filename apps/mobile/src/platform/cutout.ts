import { cutout, fitWithin, type CutoutOptions, type CutoutResult, type RgbaImage } from '../domain/cutout'
import type { MediaAsset } from '../domain/schema'
import { isApp, readBlob, saveBlob } from './media'

/** Working size for the cut. The stage shows a garment at most a few hundred pixels wide, so this is plenty. */
const WORKING_SIZE = 640

export function cutoutSupported(): boolean {
  return !isApp() && typeof document !== 'undefined' && typeof createImageBitmap === 'function'
}

/** Decode a stored photo to pixels at working size (also used by the tuning screen to read the colour you tap). */
export async function loadPixels(asset: MediaAsset): Promise<RgbaImage> {
  if (!cutoutSupported()) throw new Error('这个版本暂不支持自动抠图，请在浏览器版使用。')
  const bitmap = await createImageBitmap(await readBlob(asset))
  try {
    const { width, height } = fitWithin(bitmap.width, bitmap.height, WORKING_SIZE)
    const canvas = document.createElement('canvas')
    canvas.width = width; canvas.height = height
    const context = canvas.getContext('2d', { willReadFrequently: true })
    if (!context) throw new Error('此浏览器无法处理图片。')
    context.drawImage(bitmap, 0, 0, width, height)
    const { data } = context.getImageData(0, 0, width, height)
    return { data, width, height }
  } finally { bitmap.close() }
}

export function canvasFor(result: CutoutResult): HTMLCanvasElement {
  const canvas = document.createElement('canvas')
  canvas.width = result.width; canvas.height = result.height
  const context = canvas.getContext('2d')
  if (!context) throw new Error('此浏览器无法处理图片。')
  context.putImageData(new ImageData(result.rgba, result.width, result.height), 0, 0)
  return canvas
}

const toPng = (canvas: HTMLCanvasElement) => new Promise<Blob>((resolve, reject) => canvas.toBlob((blob) => blob ? resolve(blob) : reject(new Error('图片处理失败。')), 'image/png'))

/** A throw-away URL for showing the result while tuning. The caller revokes it. */
export async function previewUrl(result: CutoutResult): Promise<string> {
  return URL.createObjectURL(await toPng(canvasFor(result)))
}

/** Cut one photo out and store the result as a new media file (PNG with transparency). Nothing is attached to a garment here. */
export async function makeCutout(asset: MediaAsset, options: CutoutOptions = {}, pixels?: RgbaImage): Promise<{ asset: MediaAsset, result: CutoutResult }> {
  const result = cutout(pixels ?? await loadPixels(asset), options)
  const saved = await saveBlob(await toPng(canvasFor(result)), 'cutout', `${asset.name.slice(0, 100)}-抠图`)
  return { asset: saved, result }
}
