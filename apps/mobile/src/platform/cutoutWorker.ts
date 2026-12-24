import { cutout, type CutoutOptions, type RgbaImage } from '../domain/cutout'

/** Runs the cut-out beside the page (see findGarment in platform/cutout.ts), so that a phone does not freeze while it works. */
self.onmessage = ({ data: { id, image, options } }: MessageEvent<{ id: number, image: RgbaImage, options: CutoutOptions }>) => {
  try {
    const result = cutout(image, options)
    self.postMessage({ id, result }, { transfer: [result.rgba.buffer] })
  } catch (error) { self.postMessage({ id, problem: error instanceof Error ? error.message : '抠图失败' }) }
}
