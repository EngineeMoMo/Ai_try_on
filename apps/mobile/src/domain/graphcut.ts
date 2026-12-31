/**
 * Tells the garment and the backdrop of a photo apart, given little more than the rim of the photo.
 *
 * Both sides get a small model of their colours, and the photo is divided where that costs least: pixels go to the side whose colours they
 * match, and the dividing line prefers to run along edges. The models are then learned again from the division, a few times over. This is
 * the GrabCut method (Rother, Kolmogorov, Blake 2004) with the minimum cut of Boykov and Kolmogorov (2004); own code, without a library, a
 * model file or the network.
 */

/** Most colours a side is described with. Wood, tiles or a print need several. One more is kept for a place that somebody tapped. */
const COLOURS = 5, SPOTS = COLOURS + 1
/** How much a tapped place counts among the colours of its side, however small it is. */
const TAPPED = 0.1
const ROUNDS = 6
/** Working size of the division itself; the outline is then drawn again at full size. */
const COARSE = 256
/** How much a jagged or needless dividing line costs, compared with a pixel on the wrong side. */
const EDGE = 50
const MOST = 60, CERTAIN = 4000, UNITS = 64
/** The furthest a push towards one side may go, and how much it may use up of what speaks for the other side. */
const PUSH = 8, YIELD = 0.6

/** A place somebody tapped, as the pixels that certainly belong there together: a part of the garment (`keep`), or backdrop. */
export interface Tap { keep: boolean, pixels: readonly number[] }

/**
 * `side` is 1 for every pixel of the garment. `doubtful` means that a quite different division would have cost hardly more: the photo alone does
 * not tell which of them is right.
 */
export interface Separation { side: Uint8Array, doubtful: boolean }

const ROOT = 8, LOST = 9, FREE = 10
/** The eight neighbours of a pixel in a grid that is `stride` wide. Direction d ^ 1 leads back. */
const neighbours = (stride: number): Int32Array => Int32Array.of(1, -1, stride, -stride, stride + 1, -stride - 1, stride - 1, 1 - stride)

/**
 * Minimum cut of a grid. `net` says how strongly each pixel is drawn to the garment (positive) or the backdrop (negative), `link` how strongly
 * it holds on to each of its eight neighbours (eight numbers per pixel; used up during the work). The outermost pixels of the grid must have
 * neither. Returns 1 for every pixel on the garment's side.
 */
export function minCut(stride: number, net: Int32Array, link: Int32Array): Uint8Array {
  const count = net.length, step = neighbours(stride)
  // Two trees grow from the two sides until they meet. A pixel knows the direction of its parent, and how far the root was when it last looked.
  const parent = new Uint8Array(count).fill(FREE), backdrop = new Uint8Array(count), seen = new Int32Array(count), depth = new Int32Array(count)
  const queue = new Int32Array(count + 1), queued = new Uint8Array(count), orphans: number[] = []
  let head = 0, tail = 0, time = 0
  const activate = (i: number) => { if (!queued[i]) { queued[i] = 1; queue[tail++] = i; if (tail === queue.length) tail = 0 } }
  for (let i = 0; i < count; i++) if (net[i]) { backdrop[i] = net[i]! < 0 ? 1 : 0; parent[i] = ROOT; depth[i] = 1; activate(i) }

  /** Steps from a pixel to the root of its tree, or -1 when the way there has just been cut. The answer is remembered along the way. */
  const distance = (start: number): number => {
    let total = 0
    for (let k = start; ;) {
      if (seen[k] === time) { total += depth[k]!; break }
      const up = parent[k]!
      total++
      if (up === ROOT) { seen[k] = time; depth[k] = 1; break }
      if (up === LOST) return -1
      k += step[up]!
    }
    for (let k = start, left = total; seen[k] !== time; k += step[parent[k]!]!) { seen[k] = time; depth[k] = left-- }
    return total
  }
  /** Find a new parent for a pixel that lost its own; without one it leaves the tree, and so may its children. */
  const adopt = (i: number) => {
    const side = backdrop[i]!
    let best = -1, shortest = Infinity
    for (let d = 0; d < 8; d++) {
      const j = i + step[d]!
      if (backdrop[j] !== side || parent[j] === FREE || (side ? link[i * 8 + d]! : link[j * 8 + (d ^ 1)]!) <= 0) continue
      const away = distance(j)
      if (away >= 0 && away < shortest) { shortest = away; best = d }
    }
    if (best >= 0) { parent[i] = best; seen[i] = time; depth[i] = shortest + 1; return }
    parent[i] = FREE
    for (let d = 0; d < 8; d++) {
      const j = i + step[d]!, up = parent[j]!
      if (backdrop[j] !== side || up === FREE) continue
      if ((side ? link[i * 8 + d]! : link[j * 8 + (d ^ 1)]!) > 0) activate(j)
      if (up < 8 && j + step[up]! === i) { parent[j] = LOST; orphans.push(j) }
    }
  }

  for (let current = -1; ;) {
    let i = current
    if (i >= 0) { queued[i] = 0; if (parent[i] === FREE) i = -1 }
    while (i < 0 && head !== tail) {
      const next = queue[head++]!
      if (head === queue.length) head = 0
      queued[next] = 0
      if (parent[next] !== FREE) i = next
    }
    if (i < 0) break
    // Grow: reach out to the neighbours until one belongs to the other tree. (from, way) is then the link between the trees, garment side first.
    let from = -1, way = 0
    const side = backdrop[i]!
    for (let d = 0; d < 8; d++) {
      const j = i + step[d]!
      if ((side ? link[j * 8 + (d ^ 1)]! : link[i * 8 + d]!) <= 0) continue
      if (parent[j] === FREE) { backdrop[j] = side; parent[j] = d ^ 1; seen[j] = seen[i]!; depth[j] = depth[i]! + 1; activate(j) }
      else if (backdrop[j] !== side) { if (side) { from = j; way = d ^ 1 } else { from = i; way = d } break }
      else if (seen[j]! <= seen[i]! && depth[j]! > depth[i]!) { parent[j] = d ^ 1; seen[j] = seen[i]!; depth[j] = depth[i]! + 1 }
    }
    time++
    if (from < 0) { current = -1; continue }
    current = i; queued[i] = 1
    // Push as much as the weakest link between the two roots allows; links that are used up cut off everything behind them.
    const to = from + step[way]!
    let amount = link[from * 8 + way]!, k = from
    for (let up = parent[k]!; up !== ROOT; up = parent[k]!) { const next = k + step[up]!; amount = Math.min(amount, link[next * 8 + (up ^ 1)]!); k = next }
    amount = Math.min(amount, net[k]!); k = to
    for (let up = parent[k]!; up !== ROOT; up = parent[k]!) { amount = Math.min(amount, link[k * 8 + up]!); k += step[up]! }
    amount = Math.min(amount, -net[k]!)
    link[from * 8 + way]! -= amount; link[to * 8 + (way ^ 1)]! += amount
    k = from
    for (let up = parent[k]!; up !== ROOT; up = parent[k]!) {
      const next = k + step[up]!
      link[k * 8 + up]! += amount
      if (!(link[next * 8 + (up ^ 1)]! -= amount)) { parent[k] = LOST; orphans.push(k) }
      k = next
    }
    if (!(net[k]! -= amount)) { parent[k] = LOST; orphans.push(k) }
    k = to
    for (let up = parent[k]!; up !== ROOT; up = parent[k]!) {
      const next = k + step[up]!
      link[next * 8 + (up ^ 1)]! += amount
      if (!(link[k * 8 + up]! -= amount)) { parent[k] = LOST; orphans.push(k) }
      k = next
    }
    if (!(net[k]! += amount)) { parent[k] = LOST; orphans.push(k) }
    for (let n = 0; n < orphans.length; n++) adopt(orphans[n]!)
    orphans.length = 0
  }
  const garment = new Uint8Array(count)
  for (let i = 0; i < count; i++) if (parent[i] !== FREE && !backdrop[i]) garment[i] = 1
  return garment
}

/** The colours of one side: a few blurred spots in colour space, each with its own shape and share. */
export class Palette {
  readonly mean = new Float64Array(SPOTS * 3)
  readonly part = new Float64Array(SPOTS)
  private readonly shape = new Float64Array(SPOTS * 6)
  private readonly height = new Float64Array(SPOTS)

  /**
   * Learn from the pixels with `side[i] === which`; `spot` says which colour each of them counts towards. The pixels in `tapped` make up a
   * colour of their own besides.
   */
  learn(rgb: Float32Array, side: Uint8Array, which: number, spot: Uint8Array, tapped: readonly number[] = []): void {
    const sum = new Float64Array(SPOTS * 10)
    const add = (i: number, s: number) => {
      const r = rgb[i * 3]!, g = rgb[i * 3 + 1]!, b = rgb[i * 3 + 2]!
      sum[s]! += r; sum[s + 1]! += g; sum[s + 2]! += b
      sum[s + 3]! += r * r; sum[s + 4]! += r * g; sum[s + 5]! += r * b; sum[s + 6]! += g * g; sum[s + 7]! += g * b; sum[s + 8]! += b * b
      sum[s + 9]!++
    }
    let total = 0
    for (let i = 0; i < side.length; i++) if (side[i] === which) { add(i, spot[i]! * 10); total++ }
    for (const i of tapped) add(i, COLOURS * 10)
    const own = tapped.length ? TAPPED : 0
    for (let k = 0; k < SPOTS; k++) {
      const s = k * 10, n = sum[s + 9]!
      this.part[k] = total ? n / total : 0
      if (!n) { this.height[k] = 0; continue }
      const r = sum[s]! / n, g = sum[s + 1]! / n, b = sum[s + 2]! / n
      // Even a perfectly flat colour is given a little spread, so that a photo's noise does not count as another colour.
      const rr = sum[s + 3]! / n - r * r + 6, rg = sum[s + 4]! / n - r * g, rb = sum[s + 5]! / n - r * b
      const gg = sum[s + 6]! / n - g * g + 6, gb = sum[s + 7]! / n - g * b, bb = sum[s + 8]! / n - b * b + 6
      const size = rr * (gg * bb - gb * gb) - rg * (rg * bb - gb * rb) + rb * (rg * gb - gg * rb)
      this.mean.set([r, g, b], k * 3)
      this.shape.set([(gg * bb - gb * gb) / size, (rb * gb - rg * bb) / size, (rg * gb - rb * gg) / size, (rr * bb - rb * rb) / size, (rg * rb - rr * gb) / size, (rr * gg - rg * rg) / size], k * 6)
      this.height[k] = (k === COLOURS ? own : n / total * (1 - own)) / Math.sqrt(size)
    }
  }
  /** How strongly spot `k` stands for a colour. What is further away than `limit` counts as nothing at all, which saves working it out. */
  private spotValue(k: number, r: number, g: number, b: number, limit = Infinity): number {
    if (!this.height[k]) return 0
    const x = r - this.mean[k * 3]!, y = g - this.mean[k * 3 + 1]!, z = b - this.mean[k * 3 + 2]!, s = k * 6
    const away = x * (this.shape[s]! * x + 2 * (this.shape[s + 1]! * y + this.shape[s + 2]! * z)) + y * (this.shape[s + 3]! * y + 2 * this.shape[s + 4]! * z) + this.shape[s + 5]! * z * z
    return away > limit ? 0 : this.height[k]! * Math.exp(-0.5 * away)
  }
  /** How badly a colour fits this side: 0 is perfect, MOST is "never seen here". */
  misfit(r: number, g: number, b: number): number {
    let value = 0
    for (let k = 0; k < SPOTS; k++) value += this.spotValue(k, r, g, b, 150)
    return Math.min(MOST, -Math.log(value + 1e-30))
  }
  closest(r: number, g: number, b: number): number {
    let best = 0, most = -1
    for (let k = 0; k < COLOURS; k++) { const value = this.spotValue(k, r, g, b); if (value > most) { most = value; best = k } }
    return best
  }
}

/** Sort a side's pixels into a few groups of similar colour, to start its palette with. Always the same for the same picture. */
export function group(rgb: Float32Array, side: Uint8Array, which: number, spot: Uint8Array): void {
  const all: number[] = []
  for (let i = 0; i < side.length; i++) if (side[i] === which) all.push(i)
  if (!all.length) return
  const every = Math.max(1, Math.floor(all.length / 2400)), sample = all.filter((_, n) => n % every === 0)
  let seed = 20260704
  const random = () => { seed = (seed * 1664525 + 1013904223) % 4294967296; return seed / 4294967296 }
  const centres: number[][] = [], colour = (i: number) => [rgb[i * 3]!, rgb[i * 3 + 1]!, rgb[i * 3 + 2]!]
  const apart = (c: number[], i: number) => (c[0]! - rgb[i * 3]!) ** 2 + (c[1]! - rgb[i * 3 + 1]!) ** 2 + (c[2]! - rgb[i * 3 + 2]!) ** 2
  const nearest = (i: number) => { let best = 0, least = Infinity; centres.forEach((c, k) => { const d = apart(c, i); if (d < least) { least = d; best = k } }); return { best, least } }
  centres.push(colour(sample[Math.floor(random() * sample.length)]!))
  while (centres.length < COLOURS) { // Far-off colours are more likely to start a group of their own.
    const away = sample.map((i) => nearest(i).least), sum = away.reduce((a, b) => a + b, 0)
    if (!sum) break
    let mark = random() * sum
    centres.push(colour(sample[Math.max(0, away.findIndex((d) => (mark -= d) <= 0))]!))
  }
  for (let round = 0; round < 8; round++) {
    const sums = centres.map(() => [0, 0, 0, 0])
    for (const i of sample) { const s = sums[nearest(i).best]!; s[0]! += rgb[i * 3]!; s[1]! += rgb[i * 3 + 1]!; s[2]! += rgb[i * 3 + 2]!; s[3]!++ }
    sums.forEach((s, k) => { if (s[3]) centres[k] = [s[0]! / s[3]!, s[1]! / s[3]!, s[2]! / s[3]!] })
  }
  for (const i of all) spot[i] = nearest(i).best
}

/** The picture made smaller by a whole number, each new pixel the mean of the ones it stands for. */
function shrink(data: Uint8ClampedArray | Uint8Array, width: number, height: number, by: number): { rgb: Float32Array, w: number, h: number } {
  const w = Math.ceil(width / by), h = Math.ceil(height / by), rgb = new Float32Array(w * h * 3), n = new Uint16Array(w * h)
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const from = (y * width + x) * 4, to = Math.floor(y / by) * w + Math.floor(x / by)
    rgb[to * 3]! += data[from]!; rgb[to * 3 + 1]! += data[from + 1]!; rgb[to * 3 + 2]! += data[from + 2]!; n[to]!++
  }
  for (let i = 0; i < w * h; i++) { rgb[i * 3]! /= n[i]!; rgb[i * 3 + 1]! /= n[i]!; rgb[i * 3 + 2]! /= n[i]! }
  return { rgb, w, h }
}

/** What it costs to separate each pixel from its right, lower, lower-right and lower-left neighbour: much between similar pixels, little across an edge. */
export function linkStrength(rgb: Float32Array, w: number, h: number): (i: number, j: number, diagonal: boolean) => number {
  const difference = (i: number, j: number) => (rgb[i * 3]! - rgb[j * 3]!) ** 2 + (rgb[i * 3 + 1]! - rgb[j * 3 + 1]!) ** 2 + (rgb[i * 3 + 2]! - rgb[j * 3 + 2]!) ** 2
  let sum = 0, n = 0
  for (let y = 0; y < h - 1; y++) for (let x = 0; x < w - 1; x++) { const i = y * w + x; sum += difference(i, i + 1) + difference(i, i + w); n += 2 }
  const scale = sum ? n / (2 * sum) : 0
  return (i, j, diagonal) => EDGE * Math.exp(-scale * difference(i, j)) * (diagonal ? Math.SQRT1_2 : 1)
}

/** Divide the pixels with `open[i]`; all others keep their side. `cost` says how much more it costs to call a pixel garment than to call it backdrop. */
export function divide(w: number, h: number, side: Uint8Array, open: Uint8Array, cost: (i: number) => number, strength: ReturnType<typeof linkStrength>): Uint8Array {
  const stride = w + 2, net = new Int32Array(stride * (h + 2)), link = new Int32Array(net.length * 8)
  const connect = (i: number, x: number, y: number, dx: number, dy: number, d: number) => {
    if (x + dx < 0 || x + dx >= w || y + dy >= h) return
    const j = i + dy * w + dx
    if (!open[i] && !open[j]) return
    const force = Math.round(strength(i, j, dx !== 0 && dy !== 0) * UNITS), a = (y + 1) * stride + x + 1, b = a + dy * stride + dx
    link[a * 8 + d] = force; link[b * 8 + (d ^ 1)] = force
    for (const [k, p] of [[i, a], [j, b]] as const) if (!open[k]) net[p] = (side[k] ? CERTAIN : -CERTAIN) * UNITS
  }
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = y * w + x
    if (open[i]) net[(y + 1) * stride + x + 1] = Math.round(-cost(i) * UNITS)
    connect(i, x, y, 1, 0, 0); connect(i, x, y, 0, 1, 2); connect(i, x, y, 1, 1, 4); connect(i, x, y, -1, 1, 6)
  }
  const cut = minCut(stride, net, link), next = new Uint8Array(w * h)
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const i = y * w + x; next[i] = open[i] ? cut[(y + 1) * stride + x + 1]! : side[i]! }
  return next
}

/** How much worse the colour of a pixel fits the garment than the backdrop. `lean` is added to it. */
const costOf = (rgb: Float32Array, garment: Palette, backdrop: Palette, lean = 0) => (i: number): number => {
  const r = rgb[i * 3]!, g = rgb[i * 3 + 1]!, b = rgb[i * 3 + 2]!
  return garment.misfit(r, g, b) - backdrop.misfit(r, g, b) + lean
}

/** Marks every pixel that has pixels of both sides within `reach`. */
function nearLine(side: Uint8Array, w: number, h: number, reach: number): Uint8Array {
  const sums = new Int32Array((w + 1) * (h + 1)), out = new Uint8Array(w * h)
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) sums[(y + 1) * (w + 1) + x + 1] = side[y * w + x]! + sums[y * (w + 1) + x + 1]! + sums[(y + 1) * (w + 1) + x]! - sums[y * (w + 1) + x]!
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const x0 = Math.max(0, x - reach), x1 = Math.min(w, x + reach + 1), y0 = Math.max(0, y - reach), y1 = Math.min(h, y + reach + 1)
    const inside = sums[y1 * (w + 1) + x1]! - sums[y0 * (w + 1) + x1]! - sums[y1 * (w + 1) + x0]! + sums[y0 * (w + 1) + x0]!
    out[y * w + x] = inside && inside < (x1 - x0) * (y1 - y0) ? 1 : 0
  }
  return out
}

/** A finished division: `line` is what the dividing line costs, `cost` that and how badly all pixels fit their side. */
interface Division { side: Uint8Array, garment: Palette, backdrop: Palette, line: number, cost: number }

/** Learn the two palettes from a first guess and divide again, until hardly anything moves. */
function settle(rgb: Float32Array, w: number, h: number, start: Uint8Array, open: Uint8Array, strength: ReturnType<typeof linkStrength>): Division {
  const garment = new Palette(), backdrop = new Palette(), spot = new Uint8Array(w * h)
  let side = start
  group(rgb, side, 1, spot); group(rgb, side, 0, spot)
  garment.learn(rgb, side, 1, spot); backdrop.learn(rgb, side, 0, spot)
  for (let round = 0; round < ROUNDS; round++) {
    const next = divide(w, h, side, open, costOf(rgb, garment, backdrop), strength)
    let moved = 0
    for (let i = 0; i < side.length; i++) if (side[i] !== next[i]) moved++
    side = next
    if (round && moved < side.length * 0.0005) break
    for (let i = 0; i < side.length; i++) spot[i] = (side[i] ? garment : backdrop).closest(rgb[i * 3]!, rgb[i * 3 + 1]!, rgb[i * 3 + 2]!)
    garment.learn(rgb, side, 1, spot); backdrop.learn(rgb, side, 0, spot)
  }
  let line = 0, misfit = 0
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = y * w + x
    misfit += (side[i] ? garment : backdrop).misfit(rgb[i * 3]!, rgb[i * 3 + 1]!, rgb[i * 3 + 2]!)
    if (x + 1 < w && side[i] !== side[i + 1]) line += strength(i, i + 1, false)
    if (y + 1 < h && side[i] !== side[i + w]) line += strength(i, i + w, false)
    if (y + 1 < h && x + 1 < w && side[i] !== side[i + w + 1]) line += strength(i, i + w + 1, true)
    if (y + 1 < h && x > 0 && side[i] !== side[i + w - 1]) line += strength(i, i + w - 1, true)
  }
  return { side, garment, backdrop, line, cost: line + misfit }
}

/** The part of the picture that does not have the colours of the rim; null when that is hardly anything, or nearly everything. */
function unlikeRim(rgb: Float32Array, open: Uint8Array): Uint8Array | null {
  const rim = new Palette(), spot = new Uint8Array(open.length), own: number[] = []
  group(rgb, open, 0, spot); rim.learn(rgb, open, 0, spot)
  const misfit = new Float32Array(open.length)
  for (let i = 0; i < open.length; i++) { misfit[i] = rim.misfit(rgb[i * 3]!, rgb[i * 3 + 1]!, rgb[i * 3 + 2]!); if (!open[i]) own.push(misfit[i]!) }
  const limit = own.sort((a, b) => a - b)[Math.floor(own.length * 0.97)] ?? 0
  const side = open.map((v, i) => v && misfit[i]! > limit ? 1 : 0)
  return share(side) > 0.02 && share(side) < 0.95 ? side : null
}

/*
 * The garment may go on to the edge of the photo, where everything was taken for backdrop. There are two ways to find out. Both return `open`
 * with that part of the rim opened up, or null when there is nothing to open, or so much that it cannot be a garment.
 */

/** Follows the colour of the garment that was found outwards. */
function followOutwards(rgb: Float32Array, w: number, h: number, side: Uint8Array, open: Uint8Array): Uint8Array | null {
  const next = open.slice(), todo: number[] = []
  let rim = 0, opened = 0
  for (let i = 0; i < open.length; i++) if (!open[i]) rim++; else if (side[i]) todo.push(i)
  while (todo.length) {
    const i = todo.pop()!, x = i % w, y = (i - x) / w
    for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
      const j = i + dy * w + dx
      if (x + dx < 0 || x + dx >= w || y + dy < 0 || y + dy >= h || next[j]) continue
      if (Math.hypot(rgb[i * 3]! - rgb[j * 3]!, rgb[i * 3 + 1]! - rgb[j * 3 + 1]!, rgb[i * 3 + 2]! - rgb[j * 3 + 2]!) > 16) continue
      next[j] = 1; opened++; todo.push(j)
    }
  }
  return opened && opened < rim * 0.4 ? next : null
}

/**
 * Opens what has colours that are more common in the middle of the photo than along the rim. This helps where the garment takes up so much of
 * the rim that its own colours pass for backdrop.
 */
function openLikeMiddle(rgb: Float32Array, w: number, h: number, open: Uint8Array): Uint8Array | null {
  const next = open.slice(), inner = new Uint8Array(w * h), middle = new Palette(), rim = new Palette(), spot = new Uint8Array(w * h)
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (x > w / 4 && x < w * 3 / 4 && y > h / 4 && y < h * 3 / 4) inner[y * w + x] = 1
  group(rgb, inner, 1, spot); middle.learn(rgb, inner, 1, spot)
  let opened = 0
  for (let pass = 0; pass < 3; pass++) { // What was opened no longer counts as rim, so the next look is a clearer one.
    group(rgb, next, 0, spot); rim.learn(rgb, next, 0, spot)
    let more = 0
    for (let i = 0; i < next.length; i++) {
      const r = rgb[i * 3]!, g = rgb[i * 3 + 1]!, b = rgb[i * 3 + 2]!
      if (!next[i] && rim.misfit(r, g, b) > middle.misfit(r, g, b)) { next[i] = 1; more++ }
    }
    if (!more) break
    opened += more
  }
  const part = opened / (w * h * (1 - share(open)))
  return part > 0.05 && part < 0.7 ? next : null
}

/**
 * Turns a push of -1 (all doubtful pixels to the garment) to 1 (to the backdrop) into a cost per pixel. It stays below the point where giving
 * up the other side as a whole would pay, so that a pale garment on a pale sheet loses its doubtful edge but not everything.
 */
function costOfPush(rgb: Float32Array, { side, garment, backdrop, line }: Division, push: number): number {
  let sum = 0, n = 0
  for (let i = 0; i < side.length; i++) {
    if (side[i] !== (push > 0 ? 1 : 0)) continue
    const r = rgb[i * 3]!, g = rgb[i * 3 + 1]!, b = rgb[i * 3 + 2]!
    sum += backdrop.misfit(r, g, b) - garment.misfit(r, g, b); n++
  }
  return push * Math.min(PUSH, YIELD * Math.max(0, Math.abs(sum) - line) / Math.max(1, n))
}

/** Corrects a division by one tap after the other. `fixed` marks what was tapped. */
function amend(rgb: Float32Array, w: number, h: number, found: Uint8Array, taps: ReadonlyArray<{ keep: boolean, cells: number[] }>, strength: ReturnType<typeof linkStrength>): { side: Uint8Array, garment: Palette, backdrop: Palette, fixed: Uint8Array } {
  const garment = new Palette(), backdrop = new Palette(), spot = new Uint8Array(w * h), fixed = new Uint8Array(w * h), side = found.slice()
  for (const { keep, cells } of taps) {
    const want = keep ? 1 : 0
    for (const i of cells) { side[i] = want; fixed[i] = 1 }
    group(rgb, side, 1, spot); group(rgb, side, 0, spot)
    garment.learn(rgb, side, 1, spot, keep ? cells : []); backdrop.learn(rgb, side, 0, spot, keep ? [] : cells)
    // Everything on the other side may now change over, but only what hangs together with the tapped place does.
    const cut = divide(w, h, side, side.map((v, i) => v !== want && !fixed[i] ? 1 : 0), costOf(rgb, garment, backdrop), strength), todo = cells.slice()
    while (todo.length) {
      const i = todo.pop()!, x = i % w
      for (const j of [x > 0 ? i - 1 : -1, x < w - 1 ? i + 1 : -1, i - w, i + w]) if (j >= 0 && j < side.length && side[j] !== want && cut[j] === want) { side[j] = want; todo.push(j) }
    }
  }
  group(rgb, side, 1, spot); group(rgb, side, 0, spot)
  garment.learn(rgb, side, 1, spot); backdrop.learn(rgb, side, 0, spot)
  return { side, garment, backdrop, fixed }
}

/** How much of the picture belongs to the garment. */
const share = (side: Uint8Array): number => side.reduce((n, v) => n + v, 0) / side.length
/** How much two divisions agree about the garment: 1 is the same, 0 has nothing in common. */
function agreement(a: Uint8Array, b: Uint8Array): number {
  let both = 0, either = 0
  for (let i = 0; i < a.length; i++) { both += a[i]! & b[i]!; either += a[i]! | b[i]! }
  return either ? both / either : 1
}

/** A photo with the best division found for it: everything that depends neither on taps nor on the slider. */
export interface Studied {
  width: number, height: number, rgb: Float32Array, strength: ReturnType<typeof linkStrength>
  /** The copy that is `by` times smaller, on which the garment is found. */
  by: number, small: { rgb: Float32Array, w: number, h: number, strength: ReturnType<typeof linkStrength> }
  best: Division & { open: Uint8Array }, doubtful: boolean
}

/** Finds the garment. `rim` is 1 for the pixels along the edge of the photo; they are taken for backdrop unless the garment seems to go on there. */
export function study(data: Uint8ClampedArray | Uint8Array, width: number, height: number, rim: Uint8Array): Studied {
  const by = Math.max(1, Math.ceil(Math.max(width, height) / COARSE)), { rgb, w, h } = shrink(data, width, height, by), strength = linkStrength(rgb, w, h)
  const inside = new Uint8Array(w * h).fill(1)
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) if (rim[y * width + x]) inside[Math.floor(y / by) * w + Math.floor(x / by)] = 0

  // Where the division ends up depends on the first guess: "all of it is garment" can keep a patch of floor between two legs, "whatever differs
  // from the rim" can lose a sleeve in the colour of the wall. All are tried; the cheapest division is the best one.
  const tries: Studied['best'][] = []
  const attempt = (start: Uint8Array | null, open: Uint8Array) => { if (start) tries.push({ ...settle(rgb, w, h, start, open, strength), open }) }
  attempt(inside, inside)
  const wider = followOutwards(rgb, w, h, tries[0]!.side, inside), reaching = openLikeMiddle(rgb, w, h, inside)
  if (wider) attempt(tries.pop()!.side.map((v, i) => v || (wider[i] && !inside[i]) ? 1 : 0), wider)
  attempt(unlikeRim(rgb, wider ?? inside), wider ?? inside)
  if (reaching) { attempt(reaching, reaching); attempt(unlikeRim(rgb, reaching), reaching) }
  tries.sort((a, b) => a.cost - b.cost)
  let best = tries[0]!
  // People take a garment's picture from close by. If next to nothing was found, it is a button or a label, and a large piece that costs hardly
  // more is the garment.
  if (share(best.side) < 0.08) best = tries.find(({ side, cost }) => share(side) >= 0.15 && share(side) < 0.9 && cost < tries[0]!.cost * 1.1) ?? best
  const doubtful = tries.some(({ side, cost }) => cost < best.cost * 1.02 && agreement(side, best.side) < 0.75)
  const full = by === 1 ? { rgb, strength } : { rgb: shrink(data, width, height, 1).rgb, strength: null }
  return { width, height, rgb: full.rgb, strength: full.strength ?? linkStrength(full.rgb, width, height), by, small: { rgb, w, h, strength }, best, doubtful }
}

/**
 * The garment in a photo that was studied before. `push` above 0 gives doubtful pixels to the backdrop, below 0 to the garment; -1 and 1 are the
 * furthest. The taps are obeyed in their order.
 */
export function separate({ width, height, rgb: full, strength: fullStrength, by, small: { rgb, w, h, strength }, best, doubtful }: Studied, push = 0, taps: readonly Tap[] = []): Separation {
  const cell = (x: number, y: number) => Math.floor(y / by) * w + Math.floor(x / by), lean = push ? costOfPush(rgb, best, push) : 0
  let { side, open, garment, backdrop } = best
  if (lean) side = divide(w, h, side, open, costOf(rgb, garment, backdrop, lean), strength)
  if (taps.length) {
    doubtful = false // Somebody has pointed out what is what.
    const amended = amend(rgb, w, h, side, taps.map(({ keep, pixels }) => ({ keep, cells: [...new Set(pixels.map((i) => cell(i % width, Math.floor(i / width))))] })), strength)
    open = open.map((v, i) => !amended.fixed[i] && (v || amended.side[i] !== side[i]) ? 1 : 0)
    ;({ side, garment, backdrop } = amended)
  }
  if (by === 1) return { side: side.slice(), doubtful }
  // The same once more at full size, but only close to the outline that was found.
  const large = new Uint8Array(width * height)
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) large[y * width + x] = side[cell(x, y)]!
  const close = nearLine(large, width, height, by + 2)
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) if (!open[cell(x, y)]) close[y * width + x] = 0
  return { side: divide(width, height, large, close, costOf(full, garment, backdrop, lean), fullStrength), doubtful }
}
