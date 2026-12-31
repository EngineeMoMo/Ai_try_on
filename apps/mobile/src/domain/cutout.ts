import { findGaps, gapAt, type Pointed } from './gaps'
import { separate, study, type Studied, type Tap } from './graphcut'

/**
 * Automatic background removal for garment photos, with no model and no network.
 *
 * It works the way a person would cut out a flat-lay photo: what lies along the rim of the picture is backdrop, the garment is what has
 * other colours or a clear outline (graphcut.ts finds the best dividing line), small leftovers go, and the cut is softened. Wood, tiles and
 * carpets are fine; a garment in nearly the colour of its backdrop often needs a hint or two (`marks`). The result carries a quality grade
 * so callers can fall back to the original photo.
 */

/** Goes up whenever the automatic method gets so much better that earlier results are worth making again. */
export const CUTOUT_METHOD = 3

export interface RgbaImage { data: Uint8ClampedArray | Uint8Array, width: number, height: number }
export type Rgb = [number, number, number]
export type CutoutQuality = 'good' | 'fair' | 'poor'

/** A place on the photo somebody tapped: "this belongs to the garment" or "this is backdrop". As shares of the photo's width and height. */
export interface CutoutMark { x: number, y: number, keep: boolean }

export interface CutoutOptions {
  /** 0 (keep whatever is doubtful) to 100 (remove it). 50 suits most photos; raise it for soft shadows, lower it for pale garments. */
  tolerance?: number
  marks?: readonly CutoutMark[]
}

export interface CutoutResult {
  /** Cropped to the garment (plus a small margin), straight (non-premultiplied) RGBA. */
  rgba: Uint8ClampedArray
  width: number
  height: number
  /** Where the crop begins in the picture that was cut. */
  x: number
  y: number
  quality: CutoutQuality
  /** Plain-language explanation when quality is not "good". */
  reason: string
  /** Share of the original picture that was kept. */
  foreground: number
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

interface Cluster { lab: Rgb, count: number, spread: number }

function ringIndices(width: number, height: number): number[] {
  const t = Math.max(2, Math.round(Math.min(width, height) * 0.015))
  const out: number[] = []
  for (let y = 0; y < height; y++) {
    const edgeRow = y < t || y >= height - t
    for (let x = 0; x < width; x++) if (edgeRow || x < t || x >= width - t) out.push(y * width + x)
  }
  return out
}

/** The colours of the rim in up to three groups, the most common first; rare ones are left out. */
function backdropClusters(lab: Float32Array, ring: number[]): Cluster[] {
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
  const clusters: Cluster[] = centers.map((c) => ({ lab: c, count: 0, spread: 0 }))
  const sq = clusters.map(() => 0)
  for (const i of ring) {
    let best = 0, bestD = Infinity
    clusters.forEach((c, k) => { const d = dist(c.lab, lab[i * 3]!, lab[i * 3 + 1]!, lab[i * 3 + 2]!); if (d < bestD) { bestD = d; best = k } })
    clusters[best]!.count++; sq[best]! += bestD * bestD
  }
  clusters.forEach((c, k) => { if (c.count) c.spread = Math.sqrt(sq[k]! / c.count) })
  clusters.sort((a, b) => b.count - a.count)
  const main = clusters[0]!
  return clusters.filter((c) => c.count >= main.count * 0.35)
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

/** Let a mask grow by `radius` pixels, but only into `within`: the corners an opening rounded off come back, what it removed stays away. */
function regrow(mask: Uint8Array, within: Uint8Array, width: number, height: number, radius: number): Uint8Array {
  let current = mask
  for (let pass = 0; pass < radius; pass++) {
    const next = new Uint8Array(current.length)
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
      const i = y * width + x
      next[i] = current[i] || (within[i] && ((x > 0 && current[i - 1]) || (x < width - 1 && current[i + 1]) || (y > 0 && current[i - width]) || (y < height - 1 && current[i + width]))) ? 1 : 0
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

/**
 * What the finished division looks like, for grading it: `rim` is how much of the photo's edge the garment lies against, `weak` how much of its
 * outline runs where both sides look the same, `alike` how much of it has the colour of the backdrop.
 */
function measure(foreground: Uint8Array, lab: Float32Array, clusters: Cluster[], width: number, height: number): { rim: number, weak: number, alike: number } {
  const t = Math.max(2, Math.round(Math.min(width, height) * 0.015))
  let line = 0, touching = 0
  const look = (x: number, y: number) => { line++; if (foreground[y * width + x]) touching++ }
  for (let x = t; x < width - t; x++) { look(x, t); look(x, height - 1 - t) }
  for (let y = t; y < height - t; y++) { look(t, y); look(width - 1 - t, y) }
  let outline = 0, faint = 0, inside = 0, same = 0
  const pair = (a: number, b: number, step: number) => {
    if (!foreground[a] === !foreground[b]) return
    const p = a - 2 * step, q = b + 2 * step // A few pixels to either side of the line.
    outline++
    if (Math.hypot(lab[p * 3]! - lab[q * 3]!, lab[p * 3 + 1]! - lab[q * 3 + 1]!, lab[p * 3 + 2]! - lab[q * 3 + 2]!) < 7) faint++
  }
  for (let y = t; y < height - t; y++) for (let x = t; x < width - t; x++) {
    const i = y * width + x
    pair(i, i + 1, 1); pair(i, i + width, width)
    if (foreground[i]) { inside++; if (clusters.some((c) => dist(c.lab, lab[i * 3]!, lab[i * 3 + 1]!, lab[i * 3 + 2]!) <= 6 + c.spread)) same++ }
  }
  return { rim: line ? touching / line : 1, weak: outline ? faint / outline : 1, alike: inside ? same / inside : 1 }
}

/** A tap stands for the spot under the finger and for what has the same colour close by; the best outline from there on is found by the division. */
const NEAR = 0.008, FAR = 0.05

function tapped(smooth: Float32Array, width: number, height: number, marks: readonly CutoutMark[]): Tap[] {
  const size = Math.max(width, height)
  return marks.map((mark) => {
    const cx = Math.min(width - 1, Math.max(0, Math.floor(mark.x * width))), cy = Math.min(height - 1, Math.max(0, Math.floor(mark.y * height)))
    const start = cy * width + cx, colour: Rgb = [smooth[start * 3]!, smooth[start * 3 + 1]!, smooth[start * 3 + 2]!]
    const done = new Uint8Array(width * height), pixels = [start]
    done[start] = 1
    for (let n = 0; n < pixels.length; n++) {
      const i = pixels[n]!, x = i % width, y = (i - x) / width
      for (const [xx, yy] of [[x + 1, y], [x - 1, y], [x, y + 1], [x, y - 1]] as const) {
        const j = yy * width + xx
        if (xx < 0 || xx >= width || yy < 0 || yy >= height || done[j]) continue
        done[j] = 1
        const away = Math.hypot(xx - cx, yy - cy)
        if (away <= size * NEAR || (away <= size * FAR && dist(colour, smooth[j * 3]!, smooth[j * 3 + 1]!, smooth[j * 3 + 2]!) <= 7)) pixels.push(j)
      }
    }
    return { keep: mark.keep, pixels }
  })
}

/**
 * How sure it has to be that a tap means a narrow gap. The more of the cloth the division would take instead, the less it has to be; but when a
 * gap went already for a tap this close to it (a share of the photo's longer side), it has to be a good deal surer.
 */
const SURE = 0.6, CLOTH = 2, MORE = 0.6, AGAIN = 0.05

/** What only depends on the photo, which is most of the work, and what came out for the taps so far: with every further tap all is made again. */
interface Seen { lab: Float32Array, smooth: Float32Array, ring: number[], studied: Studied, known: Map<string, unknown> }
function once<T>({ known }: Seen, key: string, make: () => T): T {
  if (known.has(key)) return known.get(key) as T
  if (known.size > 100) known.clear()
  const value = make()
  known.set(key, value)
  return value
}
let last: { image: RgbaImage, seen: Seen } | null = null

/** Somebody who taps on a photo or moves the slider has the same one cut again and again, so the latest is remembered. */
function look({ data, width, height }: RgbaImage): Seen {
  if (last?.image.width === width && last.image.height === height && last.image.data.every((v, i) => v === data[i])) return last.seen
  const total = width * height, lab = new Float32Array(total * 3), rim = new Uint8Array(total), ring = ringIndices(width, height)
  for (let i = 0; i < total; i++) { const [l, a, b] = toLab(data[i * 4]!, data[i * 4 + 1]!, data[i * 4 + 2]!); lab[i * 3] = l; lab[i * 3 + 1] = a; lab[i * 3 + 2] = b }
  for (const i of ring) rim[i] = 1
  const seen = { lab, smooth: blurLab(lab, width, height, 2), ring, studied: study(data, width, height, rim), known: new Map() }
  last = { image: { data: data.slice(), width, height }, seen }
  return seen
}

export function cutout(image: RgbaImage, options: CutoutOptions = {}): CutoutResult {
  const { width, height, data } = image, total = width * height, seen = look(image), { lab, smooth, ring, studied } = seen
  const taps = tapped(smooth, width, height, options.marks ?? []), push = Math.min(100, Math.max(0, options.tolerance ?? 50)) / 50 - 1
  const name = (of: readonly Tap[], by = push) => [by, ...of.flatMap((tap) => [tap.keep, tap.pixels[0]])].join()
  const divided = (of: readonly Tap[], by = push) => once(seen, `side ${name(of, by)}`, () => separate(studied, by, of))
  const without = (list: number[][], tap: Tap) => { const back = new Set(tap.pixels); return list.filter((cells) => !cells.some((i) => back.has(i))) }
  const reach = AGAIN * Math.max(width, height), near = (i: number, j: number) => Math.hypot(i % width - j % width, Math.floor(i / width) - Math.floor(j / width)) <= reach

  // The taps one after the other, each on the picture that the ones before it have left. Backdrop in a narrow gap, as between a sleeve and the
  // body, is too small for the division: a tap on it means that gap alone, and not the cloth under the rest of the finger. What only looks a
  // little like a gap goes when nobody has tapped there before. Whoever taps there again wants more to go, and that takes the division.
  const rest: Tap[] = []
  let pointed: Array<Pointed & { at: number }> = []
  const gapsNow = () => {
    // The gaps that nobody pointed at stay the same, unless the taps have changed the picture a lot. They are always looked for in what the
    // middle strength leaves: the strength only tells how sure it has to be, so that more of it does not bring a gap back.
    const { side } = divided(rest), { side: before } = divided([]), moved = side.reduce((n, v, i) => n + (v === before[i] ? 0 : 1), 0), from = moved > total * 0.05 ? rest : []
    const found = once(seen, `gaps ${name(from)}`, () => findGaps(studied, divided(from, 0).side, push)), marks = new Uint8Array(total)
    for (const cells of rest.filter((tap) => tap.keep).reduce(without, found).concat(pointed.map((gap) => gap.cells))) for (const i of cells) marks[i] = 1
    return marks
  }
  for (const [n, tap] of taps.entries()) {
    if (tap.keep) { const left = new Set(without(pointed.map((gap) => gap.cells), tap)); pointed = pointed.filter((gap) => left.has(gap.cells)) }
    else {
      const gaps = gapsNow(), { side } = divided(rest), at = tap.pixels[0]!, here = pointed.find((gap) => gap.cells.includes(at)), again = pointed.filter((gap) => gap === here || near(gap.at, at)).length
      if (gaps[at]) { if (!here || here.sure >= MORE * again || here.cells.length > reach * reach) continue } // Gone already, and not just a speck of something that is still there.
      else {
        const usual = () => { const { side: next } = divided([...rest, tap]); return [...side.keys()].filter((i) => side[i] && !next[i] && !gaps[i]) }
        const gap = once(seen, `gap ${name(taps.slice(0, n + 1))}`, () => gapAt(studied, side, gaps, at, usual))
        if (gap.cells.length && (again ? gap.sure >= MORE * again : gap.sure + CLOTH * gap.cloth >= SURE)) { pointed.push({ ...gap, at }); continue }
      }
    }
    rest.push(tap)
  }
  const { side, doubtful } = divided(rest), gaps = gapsNow(), foreground = side.map((v, i) => gaps[i] ? 0 : v)

  // The colours of the backdrop, from the part of the rim that turned out to be backdrop: the garment may lie against the edge of the photo.
  const around = ring.filter((i) => !foreground[i]), clusters = backdropClusters(lab, around.length ? around : ring)
  /** The parts somebody tapped, by their label. */
  const chosen = (keep: boolean, of: Int32Array) => new Set(taps.flatMap((tap) => tap.keep === keep ? tap.pixels.map((i) => of[i]!) : []))

  // Keep the main object(s); drop specks (dust, label corners) but keep a second part such as the other shoe.
  let { labels, areas } = components(foreground, 1, width, height)
  const largest = Math.max(0, ...areas), wanted = chosen(true, labels)
  const minArea = Math.max(largest * 0.04, total * 0.002)
  for (let i = 0; i < total; i++) if (foreground[i] && areas[labels[i]!]! < minArea && !wanted.has(labels[i]!)) foreground[i] = 0
  const fgArea = foreground.reduce((n, v) => n + v, 0)

  // Backdrop that the garment encloses is a hole when it is thick and really shows the backdrop's colour (bag handle, scarf loop). Judged on
  // the smoothed colour, so a pale collar or light print stays. Thin ones are the light stripes of a pattern; a big one is a pale garment on
  // a pale backdrop, of which only the outline was found. Those are filled. A thick one keeps its corners (where a handle meets the bag).
  ;({ labels } = components(foreground, 0, width, height))
  const enclosed = new Uint8Array(total), reached = chosen(false, labels)
  for (const i of ring) if (!foreground[i]) reached.add(labels[i]!)
  for (let i = 0; i < total; i++) if (gaps[i]) reached.add(labels[i]!)
  for (let i = 0; i < total; i++) {
    if (foreground[i] || reached.has(labels[i]!)) continue
    foreground[i] = 1
    if (clusters.some((c) => dist(c.lab, smooth[i * 3]!, smooth[i * 3 + 1]!, smooth[i * 3 + 2]!) <= 6 + 1.5 * c.spread)) enclosed[i] = 1
  }
  const thick = Math.max(2, Math.round(Math.min(width, height) * 0.02)), holes = regrow(open(enclosed, width, height, thick), enclosed, width, height, thick)
  ;({ labels, areas } = components(holes, 1, width, height))
  for (let i = 0; i < total; i++) if (holes[i] && enclosed[i] && areas[labels[i]!]! >= total * 0.004 && areas[labels[i]!]! <= fgArea * 0.25) foreground[i] = 0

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
  const ratio = kept / total, fill = kept / (kept ? (maxX - minX + 1) * (maxY - minY + 1) : total)
  const facts = measure(foreground, lab, clusters, width, height)
  let quality: CutoutQuality = 'good', reason = ''
  const grade = (value: CutoutQuality, why: string) => { quality = value; reason = why }
  if (doubtful) grade('poor', '衣服和背景很难分开，不一定抠对了。')
  else if (kept === 0 || ratio < 0.03) grade('poor', '几乎没有抠出衣服，可能背景和衣服的颜色太接近。')
  else if (ratio > 0.9) grade('poor', '背景没有被去掉，衣服可能占满了整张照片。')
  else if (facts.rim > 0.35) grade('poor', '衣服贴着照片边缘，抠不准。')
  else if (fill < 0.2) grade('poor', '只抠出了衣服的一小部分，衣服和背景的颜色可能太接近。')
  else if (facts.alike > 0.36 || facts.weak + facts.alike / 2 > 0.33) grade('fair', '衣服和背景的颜色接近，边缘可能不准。')
  else if (facts.rim > 0.12) grade('fair', '衣服有一部分贴着照片边缘，那里可能不完整。')
  else if (ratio > 0.8 || fill < 0.32) grade('fair', '背景可能没有去干净，或者少了一部分。')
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
  return { rgba, width: outW, height: outH, x: x0, y: y0, quality, reason, foreground: ratio }
}

/** Scale (width, height) down so the longer side is at most `max`; never up. */
export function fitWithin(width: number, height: number, max: number): { width: number, height: number } {
  const scale = Math.min(1, max / Math.max(width, height))
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) }
}
