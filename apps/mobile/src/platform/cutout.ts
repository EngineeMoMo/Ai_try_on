import { cutout, fitWithin, type CutoutOptions, type CutoutResult, type RgbaImage } from '../domain/cutout'
import type { MediaAsset } from '../domain/schema'
import { isApp, readBlob, saveBlob } from './media'

/** The garment is looked for in a small copy of the photo; that is enough for a clean outline and quick enough for a phone. */
const WORKING_SIZE = 640
/** The finished picture has the photo's own detail up to this size, which is all that the studio and the try-on models can show. */
const FINISHED_SIZE = 1200

export function cutoutSupported(): boolean {
  return !isApp() && typeof document !== 'undefined' && typeof createImageBitmap === 'function'
}

function blank(width: number, height: number): { canvas: HTMLCanvasElement, context: CanvasRenderingContext2D } {
  const canvas = document.createElement('canvas')
  canvas.width = width; canvas.height = height
  const context = canvas.getContext('2d', { willReadFrequently: true })
  if (!context) throw new Error('此浏览器无法处理图片。')
  context.imageSmoothingQuality = 'high'
  return { canvas, context }
}

/** Decode a stored photo to pixels at working size. */
export async function loadPixels(asset: MediaAsset): Promise<RgbaImage> {
  if (!cutoutSupported()) throw new Error('这个版本暂不支持自动抠图，请在浏览器版使用。')
  const bitmap = await createImageBitmap(await readBlob(asset))
  try {
    const { width, height } = fitWithin(bitmap.width, bitmap.height, WORKING_SIZE), { context } = blank(width, height)
    context.drawImage(bitmap, 0, 0, width, height)
    return { data: context.getImageData(0, 0, width, height).data, width, height }
  } finally { bitmap.close() }
}

interface Task { image: RgbaImage, options: CutoutOptions, resolve: (result: CutoutResult) => void, reject: (error: Error) => void }
const tasks = new Map<number, Task>()
let helper: Worker | null | undefined, ticket = 0

function runHere({ image, options, resolve, reject }: Task): void {
  try { resolve(cutout(image, options)) } catch (error) { reject(error instanceof Error ? error : new Error('抠图失败。')) }
}
function startHelper(): Worker | null {
  // #ifdef H5
  if (typeof Worker === 'function') try {
    const worker = new Worker(new URL('./cutoutWorker.ts', import.meta.url), { type: 'module' })
    worker.onmessage = ({ data }: MessageEvent<{ id: number, result?: CutoutResult, problem?: string }>) => {
      const task = tasks.get(data.id)
      tasks.delete(data.id)
      if (data.result) task?.resolve(data.result); else task?.reject(new Error(data.problem))
    }
    // A browser that cannot start it does the work in the page instead.
    worker.onerror = () => { helper = null; worker.terminate(); const left = [...tasks.values()]; tasks.clear(); left.forEach(runHere) }
    return worker
  } catch { /* Not available here. */ }
  // #endif
  return null
}

/** Find the garment in a picture. This takes a phone about a second, so it runs beside the page where that is possible. */
export function findGarment({ data, width, height }: RgbaImage, { tolerance, marks = [] }: CutoutOptions = {}): Promise<CutoutResult> {
  helper ??= startHelper()
  return new Promise((resolve, reject) => {
    // Plain copies: what a page watches for changes cannot be handed to a worker.
    const image = { data, width, height }, options = { tolerance, marks: marks.map((mark) => ({ ...mark })) }, task = { image, options, resolve, reject }
    if (!helper) { runHere(task); return }
    tasks.set(++ticket, task)
    helper.postMessage({ id: ticket, image, options })
  })
}

function draw(result: CutoutResult, solidOnly = false): HTMLCanvasElement {
  const { canvas, context } = blank(result.width, result.height)
  const pixels = new ImageData(result.rgba.slice(), result.width, result.height)
  if (solidOnly) for (let i = 3; i < pixels.data.length; i += 4) if (pixels.data[i]! < 255) pixels.data[i] = 0
  context.putImageData(pixels, 0, 0)
  return canvas
}
const encode = (canvas: HTMLCanvasElement, type: string) => new Promise<Blob>((resolve, reject) => canvas.toBlob((blob) => blob ? resolve(blob) : reject(new Error('图片处理失败。')), type, 0.92))

/** A throw-away URL for showing the result while tuning. The caller revokes it. */
export async function previewUrl(result: CutoutResult): Promise<string> {
  return URL.createObjectURL(await encode(draw(result), 'image/png'))
}

/** The cut-out in the photo's own sharpness: its pixels inside, the soft and colour-cleaned edge of the small copy around them. */
async function finish(asset: MediaAsset, image: RgbaImage, result: CutoutResult): Promise<Blob> {
  const small = draw(result), photo = await createImageBitmap(await readBlob(asset))
  try {
    const larger = photo.width / image.width, scale = Math.min(larger, FINISHED_SIZE / Math.max(result.width, result.height))
    if (scale <= 1) return await encode(small, 'image/webp')
    const { canvas, context } = blank(Math.round(result.width * scale), Math.round(result.height * scale))
    context.drawImage(draw(result, true), 0, 0, canvas.width, canvas.height)
    context.globalCompositeOperation = 'source-in'
    context.drawImage(photo, result.x * larger, result.y * larger, result.width * larger, result.height * larger, 0, 0, canvas.width, canvas.height)
    context.globalCompositeOperation = 'destination-over'
    context.drawImage(small, 0, 0, canvas.width, canvas.height)
    // Browsers that cannot write WebP give a PNG instead.
    return await encode(canvas, 'image/webp')
  } finally { photo.close() }
}

/** Cut one photo out and store the result as a new media file with transparency. Nothing is attached to a garment here. */
export async function makeCutout(asset: MediaAsset, options: CutoutOptions = {}): Promise<{ asset: MediaAsset, result: CutoutResult }> {
  const image = await loadPixels(asset), result = await findGarment(image, options)
  const saved = await saveBlob(await finish(asset, image, result), 'cutout', `${asset.name.slice(0, 100)}-抠图`)
  return { asset: saved, result }
}
