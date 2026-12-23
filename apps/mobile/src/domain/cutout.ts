/**
 * Automatic background removal for garment photos, with no model and no network.
 *
 * It works the way a person would cut out a flat-lay photo: learn what the backdrop looks like from the edges of the
 * picture, wipe everything connected to the edge that still looks like that backdrop, keep the main object(s), and soften
 * the cut. It is reliable for plain or softly shaded backdrops (a bed sheet, a wall, a table, a hanger against a door)
 * and honest about failing on busy ones: the result carries a quality grade so callers can fall back to the original photo.
 */

export interface RgbaImage { data: Uint8ClampedArray | Uint8Array, width: number, height: number }
export type Rgb = [number, number, number]
export type CutoutQuality = 'good' | 'fair' | 'poor'

export interface CutoutOptions {
  /** 0 (strict) to 100 (generous). 50 suits most photos; raise it for soft shadows, lower it for pale garments. */
  tolerance?: number
  /** Treat this colour as the backdrop instead of guessing it from the picture's edges (the "tap the background" case). */
  background?: Rgb | null
}

export interface CutoutResult {
  /** Cropped to the garment (plus a small margin), straight (non-premultiplied) RGBA. */
  rgba: Uint8ClampedArray
  width: number
  height: number
  quality: CutoutQuality
  /** Plain-language explanation when quality is not "good". */
  reason: string
  /** Share of the original picture that was kept. */
  foreground: number
  /** The backdrop colour that was removed. */
  background: Rgb
}

const srgbToLinear = (v: number) => { const c = v / 255; return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4 }
const labF = (t: number) => t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116

/** CIE Lab, so that "how different two colours look" is a plain distance. */
export function toLab(r: number, g: number, b: number): Rgb {
  const R = srgbToLinear(r), G = srgbToLinear(g), B = srgbToLinear(b)
  const x = labF((0.4124564 * R + 0.3575761 * G + 0.1804375 * B) / 0.95047)
  const y = labF(0.2126729 * R + 0.7151522 * G + 0.072175 * B)
  const z = labF((0.0193339 * R + 0.119192 * G + 0.9503041 * B) / 1.08883)
  return [116 * y - 16, 500 * (x - y), 200 * (y - z)]
}
const dist = (a: Rgb, l: number, A: number, B: number) => Math.hypot(a[0] - l, a[1] - A, a[2] - B)

interface Cluster { lab: Rgb, rgb: Rgb, count: number, spread: number }

function ringIndices(width: number, height: number): number[] {
  const t = Math.max(2, Math.round(Math.min(width, height) * 0.015))
  const out: number[] = []
  for (let y = 0; y < height; y++) {
    const edgeRow = y < t || y >= height - t
    for (let x = 0; x < width; x++) if (edgeRow || x < t || x >= width - t) out.push(y * width + x)
  }
  return out
}

/** Group edge pixels into a few colour clusters; the dominant one is the backdrop, a second only if it is nearly as common. */
function backdropClusters(lab: Float32Array, rgb: Uint8ClampedArray | Uint8Array, ring: number[]): { clusters: Cluster[], coverage: number } {
  const step = Math.max(1, Math.floor(ring.length / 1500))
  const sample = ring.filter((_, i) => i % step === 0)
  const centers: Rgb[] = []
  for (const i of sample) {
    const p: Rgb = [lab[i * 3]!, lab[i * 3 + 1]!, lab[i * 3 + 2]!]
    if (centers.length < 3 && centers.every((c) => Math.hypot(c[0] - p[0], c[1] - p[1], c[2] - p[2]) > 14)) centers.push(p)
  }
  if (!centers.length) centers.push([lab[ring[0]! * 3]!, lab[ring[0]! * 3 + 1]!, lab[ring[0]! * 3 + 2]!])
  for (let round = 0; round < 3; round++) {
    const sums = centers.map(() => [0, 0, 0, 0])
    for (const i of sample) {
      let best = 0, bestD = Infinity
      centers.forEach((c, k) => { const d = dist(c, lab[i * 3]!, lab[i * 3 + 1]!, lab[i * 3 + 2]!); if (d < bestD) { bestD = d; best = k } })
      const s = sums[best]!; s[0]! += lab[i * 3]!; s[1]! += lab[i * 3 + 1]!; s[2]! += lab[i * 3 + 2]!; s[3]!++
    }
    sums.forEach((s, k) => { if (s[3]) centers[k] = [s[0]! / s[3]!, s[1]! / s[3]!, s[2]! / s[3]!] })
  }
  const clusters: Cluster[] = centers.map((c) => ({ lab: c, rgb: [0, 0, 0], count: 0, spread: 0 }))
  const rgbSum = clusters.map(() => [0, 0, 0])
  const sq = clusters.map(() => 0)
  for (const i of ring) {
    let best = 0, bestD = Infinity
    clusters.forEach((c, k) => { const d = dist(c.lab, lab[i * 3]!, lab[i * 3 + 1]!, lab[i * 3 + 2]!); if (d < bestD) { bestD = d; best = k } })
    const c = clusters[best]!; c.count++; sq[best]! += bestD * bestD
    rgbSum[best]![0]! += rgb[i * 4]!; rgbSum[best]![1]! += rgb[i * 4 + 1]!; rgbSum[best]![2]! += rgb[i * 4 + 2]!
  }
  clusters.forEach((c, k) => { if (c.count) { c.rgb = [rgbSum[k]![0]! / c.count, rgbSum[k]![1]! / c.count, rgbSum[k]![2]! / c.count]; c.spread = Math.sqrt(sq[k]! / c.count) } })
  clusters.sort((a, b) => b.count - a.count)
  const main = clusters[0]!
  const kept = clusters.filter((c) => c.count >= main.count * 0.35)
  return { clusters: kept, coverage: kept.reduce((n, c) => n + c.count, 0) / ring.length }
}

/**
 * Flood fill over `allowed` pixels from every allowed seed; returns a 0/1 mask. 4-connected.
 * The fill may not step across a sharp colour change (`step` in Lab distance between neighbours): a backdrop is smooth,
 * whereas the edge of a garment, or the boundary between its stripes, is not. This keeps pale garments on pale backdrops intact.
 */
function flood(allowed: Uint8Array, seeds: number[], width: number, height: number, lab: Float32Array, step: number): Uint8Array {
  const out = new Uint8Array(allowed.length)
  const stack = new Int32Array(allowed.length)
  const near = (i: number, j: number) => Math.hypot(lab[i * 3]! - lab[j * 3]!, lab[i * 3 + 1]! - lab[j * 3 + 1]!, lab[i * 3 + 2]! - lab[j * 3 + 2]!) <= step
  let top = 0
  for (const s of seeds) if (allowed[s] && !out[s]) { out[s] = 1; stack[top++] = s }
  while (top) {
    const i = stack[--top]!, x = i % width, y = (i - x) / width
    if (x > 0 && allowed[i - 1] && !out[i - 1] && near(i, i - 1)) { out[i - 1] = 1; stack[top++] = i - 1 }
    if (x < width - 1 && allowed[i + 1] && !out[i + 1] && near(i, i + 1)) { out[i + 1] = 1; stack[top++] = i + 1 }
    if (y > 0 && allowed[i - width] && !out[i - width] && near(i, i - width)) { out[i - width] = 1; stack[top++] = i - width }
    if (y < height - 1 && allowed[i + width] && !out[i + width] && near(i, i + width)) { out[i + width] = 1; stack[top++] = i + width }
  }
  return out
}

/** Box blur of the Lab image (radius r), to judge a region's colour without the camera noise. */
function blurLab(lab: Float32Array, width: number, height: number, r: number): Float32Array {
  const pass = (src: Float32Array, horizontal: boolean) => {
    const out = new Float32Array(src.length)
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
      let n = 0, a = 0, b = 0, c = 0
      for (let d = -r; d <= r; d++) {
        const xx = horizontal ? x + d : x, yy = horizontal ? y : y + d
        if (xx < 0 || xx >= width || yy < 0 || yy >= height) continue
        const j = (yy * width + xx) * 3
        a += src[j]!; b += src[j + 1]!; c += src[j + 2]!; n++
      }
      const i = (y * width + x) * 3
      out[i] = a / n; out[i + 1] = b / n; out[i + 2] = c / n
    }
    return out
  }
  return pass(pass(lab, true), false)
}

/** Morphological opening with a 4-neighbour kernel: removes anything thinner than about 2 * radius pixels. */
function open(mask: Uint8Array, width: number, height: number, radius: number): Uint8Array {
  let current = mask
  for (let pass = 0; pass < radius; pass++) {
    const next = new Uint8Array(current.length)
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
      const i = y * width + x
      next[i] = current[i] && x > 0 && x < width - 1 && y > 0 && y < height - 1 && current[i - 1] && current[i + 1] && current[i - width] && current[i + width] ? 1 : 0
    }
    current = next
  }
  for (let pass = 0; pass < radius; pass++) {
    const next = new Uint8Array(current.length)
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
      const i = y * width + x
      next[i] = current[i] || (x > 0 && current[i - 1]) || (x < width - 1 && current[i + 1]) || (y > 0 && current[i - width]) || (y < height - 1 && current[i + width]) ? 1 : 0
    }
    current = next
  }
  return current
}

/** Label 4-connected components of mask===value. Returns per-pixel labels (0 = other) and each component's area. */
function components(mask: Uint8Array, value: number, width: number, height: number): { labels: Int32Array, areas: number[] } {
  const labels = new Int32Array(mask.length)
  const areas: number[] = [0]
  const stack = new Int32Array(mask.length)
  for (let start = 0; start < mask.length; start++) {
    if (mask[start] !== value || labels[start]) continue
    const id = areas.length
    let top = 0, area = 0
    labels[start] = id; stack[top++] = start
    while (top) {
      const i = stack[--top]!, x = i % width, y = (i - x) / width
      area++
      if (x > 0 && mask[i - 1] === value && !labels[i - 1]) { labels[i - 1] = id; stack[top++] = i - 1 }
      if (x < width - 1 && mask[i + 1] === value && !labels[i + 1]) { labels[i + 1] = id; stack[top++] = i + 1 }
      if (y > 0 && mask[i - width] === value && !labels[i - width]) { labels[i - width] = id; stack[top++] = i - width }
      if (y < height - 1 && mask[i + width] === value && !labels[i + width]) { labels[i + width] = id; stack[top++] = i + width }
    }
    areas.push(area)
  }
  return { labels, areas }
}

export function cutout(image: RgbaImage, options: CutoutOptions = {}): CutoutResult {
  const { width, height, data } = image
  const total = width * height
  const lab = new Float32Array(total * 3)
  for (let i = 0; i < total; i++) { const [l, a, b] = toLab(data[i * 4]!, data[i * 4 + 1]!, data[i * 4 + 2]!); lab[i * 3] = l; lab[i * 3 + 1] = a; lab[i * 3 + 2] = b }

  const ring = ringIndices(width, height)
  let clusters: Cluster[], coverage: number
  if (options.background) {
    const [r, g, b] = options.background
    clusters = [{ lab: toLab(r, g, b), rgb: [r, g, b], count: ring.length, spread: 4 }]
    coverage = 1
  } else ({ clusters, coverage } = backdropClusters(lab, data, ring))
  const slider = Math.min(100, Math.max(0, options.tolerance ?? 50))
  const base = 6 + (slider / 100) * 30
  const limits = clusters.map((c) => base + Math.min(14, 2.5 * c.spread))

  // Pixels that look like the backdrop, then only those connected to the picture's edge are really backdrop.
  // A hole shows the real backdrop, not merely something pale. Judge that on the smoothed colour with a much tighter limit,
  // so a pale collar or light print inside a garment is kept while a bag-handle loop (true backdrop) is cut out.
  const smooth = blurLab(lab, width, height, 2)
  const tightLimits = clusters.map((c, k) => Math.min(limits[k]!, 3.5 + 0.8 * c.spread))
  const looksLikeBackdrop = new Uint8Array(total), tight = new Uint8Array(total)
  for (let i = 0; i < total; i++) {
    for (let k = 0; k < clusters.length; k++) {
      const d = dist(clusters[k]!.lab, lab[i * 3]!, lab[i * 3 + 1]!, lab[i * 3 + 2]!)
      if (d <= limits[k]!) looksLikeBackdrop[i] = 1
      if (dist(clusters[k]!.lab, smooth[i * 3]!, smooth[i * 3 + 1]!, smooth[i * 3 + 2]!) <= tightLimits[k]!) tight[i] = 1
    }
  }
  const smoothness = Math.min(14, Math.max(6, 3 * Math.max(...clusters.map((c) => c.spread))))
  const backdrop = flood(looksLikeBackdrop, ring, width, height, lab, smoothness)
  // How much of the picture's edge looks like one or two steady colours. Low means a busy backdrop.
  coverage = ring.reduce((n, i) => n + (looksLikeBackdrop[i] ? 1 : 0), 0) / ring.length

  // Keep the main object(s); drop specks (dust, label corners) but keep a second part such as the other shoe.
  const foreground = new Uint8Array(total)
  for (let i = 0; i < total; i++) foreground[i] = backdrop[i] ? 0 : 1
  let { labels, areas } = components(foreground, 1, width, height)
  const largest = Math.max(0, ...areas)
  const minArea = Math.max(largest * 0.04, total * 0.002)
  for (let i = 0; i < total; i++) if (foreground[i] && areas[labels[i]!]! < minArea) foreground[i] = 0

  // Small enclosed pockets that still look like the backdrop are holes (bag handle, scarf loop). A big pocket is a pale
  // garment on a pale backdrop, so it stays. Tiny gaps inside the garment also stay.
  const fgArea = foreground.reduce((n, v) => n + v, 0)
  const pockets = new Uint8Array(total)
  for (let i = 0; i < total; i++) pockets[i] = foreground[i] && tight[i] ? 1 : 0
  // Only thick pockets count: thin ones are the light stripes of a pattern, not holes.
  const thick = open(pockets, width, height, Math.max(2, Math.round(Math.min(width, height) * 0.02)))
  ;({ labels, areas } = components(thick, 1, width, height))
  for (let i = 0; i < total; i++) {
    if (thick[i] && pockets[i] && areas[labels[i]!]! >= total * 0.004 && areas[labels[i]!]! <= fgArea * 0.25) foreground[i] = 0
  }

  // Pull the cut in by a pixel (removes the halo), then soften it.
  const eroded = new Uint8Array(total)
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const i = y * width + x
    eroded[i] = foreground[i] && (x === 0 || foreground[i - 1]) && (x === width - 1 || foreground[i + 1]) && (y === 0 || foreground[i - width]) && (y === height - 1 || foreground[i + width]) ? 1 : 0
  }
  const alpha = new Float32Array(total)
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    let sum = 0, n = 0
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
      const xx = x + dx, yy = y + dy
      if (xx >= 0 && xx < width && yy >= 0 && yy < height) { sum += eroded[yy * width + xx]!; n++ }
    }
    alpha[y * width + x] = sum / n
  }

  // Bounding box of what is clearly kept.
  let minX = width, minY = height, maxX = -1, maxY = -1, kept = 0
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) if (alpha[y * width + x]! > 0.5) { kept++; if (x < minX) minX = x; if (x > maxX) maxX = x; if (y < minY) minY = y; if (y > maxY) maxY = y }
  const ratio = kept / total
  const bg = clusters[0]!.rgb
  const borderForeground = ring.reduce((n, i) => n + (foreground[i] ? 1 : 0), 0) / ring.length

  const boxArea = kept ? (maxX - minX + 1) * (maxY - minY + 1) : total
  const fill = kept / boxArea
  let quality: CutoutQuality = 'good', reason = ''
  if (kept === 0 || ratio < 0.03) { quality = 'poor'; reason = '几乎没有抠出衣物，可能背景和衣服颜色太接近。' }
  else if (ratio > 0.9) { quality = 'poor'; reason = '背景没有被去掉，衣物可能占满了整张照片。' }
  else if (coverage < 0.55) { quality = 'poor'; reason = '背景太杂，无法判断哪里是背景。' }
  else if (borderForeground > 0.35) { quality = 'poor'; reason = '衣物贴着照片边缘，抠图不可靠。' }
  else if (fill < 0.2) { quality = 'poor'; reason = '只抠出了衣服的一小部分，衣服和背景的颜色可能太接近。' }
  else if (borderForeground > 0.12 || ratio > 0.8 || coverage < 0.8 || fill < 0.32) { quality = 'fair'; reason = '背景不够干净，边缘可能不完整。' }
  if (kept === 0) { minX = 0; minY = 0; maxX = width - 1; maxY = height - 1 }

  const pad = Math.max(1, Math.round(Math.max(maxX - minX, maxY - minY) * 0.02))
  const x0 = Math.max(0, minX - pad), y0 = Math.max(0, minY - pad), x1 = Math.min(width - 1, maxX + pad), y1 = Math.min(height - 1, maxY + pad)
  const outW = x1 - x0 + 1, outH = y1 - y0 + 1
  const rgba = new Uint8ClampedArray(outW * outH * 4)
  for (let y = 0; y < outH; y++) for (let x = 0; x < outW; x++) {
    const src = (y + y0) * width + (x + x0), dst = (y * outW + x) * 4
    const a = alpha[src]!
    // Remove the backdrop's tint from the soft edge so a dark garment does not keep a pale fringe.
    let r = data[src * 4]!, g = data[src * 4 + 1]!, bl = data[src * 4 + 2]!
    if (a < 1) {
      // A soft-edge pixel is part backdrop, so its own colour is tinted. Take the colour of the garment pixels next to it instead.
      let sr = 0, sg = 0, sb = 0, n = 0
      const sx = (src % width), sy = (src - sx) / width
      for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) {
        const xx = sx + dx, yy = sy + dy
        if (xx < 0 || xx >= width || yy < 0 || yy >= height) continue
        const j = yy * width + xx
        if (eroded[j]) { sr += data[j * 4]!; sg += data[j * 4 + 1]!; sb += data[j * 4 + 2]!; n++ }
      }
      if (n) { r = sr / n; g = sg / n; bl = sb / n }
    }
    rgba[dst] = r; rgba[dst + 1] = g; rgba[dst + 2] = bl
    rgba[dst + 3] = Math.round(a * 255)
  }
  return { rgba, width: outW, height: outH, quality, reason, foreground: ratio, background: [Math.round(bg[0]), Math.round(bg[1]), Math.round(bg[2])] }
}

/** Scale (width, height) down so the longer side is at most `max`; never up. */
export function fitWithin(width: number, height: number, max: number): { width: number, height: number } {
  const scale = Math.min(1, max / Math.max(width, height))
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) }
}
