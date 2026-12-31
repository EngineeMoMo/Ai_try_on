import { divide, group, linkStrength, Palette, type Studied } from './graphcut'

/**
 * Finds the backdrop that shows in narrow gaps of a garment: between a sleeve and the body, between two trouser legs.
 *
 * graphcut.ts looks for the garment on a small copy of the photo and afterwards only follows the outline it found there. On that copy such a
 * gap is two or three pixels wide and passes for cloth, and nobody looks at it again. So here every patch inside the garment that has the
 * colours of the backdrop is looked at once more in the photo itself. Colours alone cannot decide: a label, a zip, the cord of a hood or the
 * white stripes of a sleeve often look just like the sheet they lie on. A patch counts as a gap when it is
 *   - unlike the cloth around it and like the backdrop next to it, which may lie in the shade of the garment here but is hardly ever lighter
 *     there, and which has no letters, threads or seams;
 *   - between two parts of the garment that are both wide, not along its edge, not next to other lines of the same kind, and not as wide at both
 *     ends as in between, which is what stripes, pipings and the rims of soles are;
 *   - open to the outside. If it is closed all around, or something else runs across the opening, it has to be long, close to the outline and
 *     like the backdrop beyond doubt, and a narrow one has to be as light as the backdrop is out in the open.
 * When in doubt the patch stays: a little backdrop in a gap is a smaller harm than a hole in the garment. The rest is left to a tap (gapAt).
 *
 * The numbers were set on photos of clothes that people had laid on their beds and floors or held up, and checked on others; docs/verification.md
 * tells how often it is right. Whoever changes one of them should compare the cut-outs of many photos before and after, not just the tests.
 */

/**
 * What may be part of a patch, one way after the other: how much more a pixel has to look like backdrop than like garment, and whether that
 * matters at all for a colour that hardly any of the garment has. Such a colour often comes from a gap that still counts as cloth. The first
 * way only finds the clear ones, each of the others is taken until it finds nothing more, but there are no more than so many rounds in all.
 */
const WAYS = [{ limit: 5, little: false }, { limit: 1, little: false }, { limit: 1, little: true }], ROUNDS = 6
/** So little of the garment, and so much of the backdrop outside, has such a colour. */
const LITTLE = 0.12, MUCH = 0.2
/** Patches with fewer pixels are not worth a look. */
const SMALL = 14
/** Colours that are this close count as the same, and the shade makes a colour darker by up to this much. */
const SAME = 14, SHADE = 0.5, GLARE = 1.05
/** Up to here a pixel is certainly garment. */
const CLOTH = -1
/** How many pixels a colour is compared with, and the most that the palettes of the surroundings may say for or against a pixel. */
const SOME = 120, FIT = 6
/** How far a gap may grow in one go. */
const REACH = 4

/** The colours of the garment and of the backdrop, learned from the photo itself and not from its small copy, where neighbours are mixed. */
function palettes(rgb: Float32Array, w: number, h: number, side: Uint8Array): { garment: Palette, backdrop: Palette } {
  const step = w * h > 60_000 ? 2 : 1, W = Math.ceil(w / step), H = Math.ceil(h / step), part = new Float32Array(W * H * 3), sides = new Uint8Array(W * H), spot = new Uint8Array(W * H)
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const from = y * step * w + x * step, to = y * W + x
    part[to * 3] = rgb[from * 3]!; part[to * 3 + 1] = rgb[from * 3 + 1]!; part[to * 3 + 2] = rgb[from * 3 + 2]!; sides[to] = side[from]!
  }
  const garment = new Palette(), backdrop = new Palette()
  group(part, sides, 1, spot); group(part, sides, 0, spot)
  for (let round = 0; ; round++) {
    garment.learn(part, sides, 1, spot); backdrop.learn(part, sides, 0, spot)
    if (round === 2) return { garment, backdrop }
    for (let i = 0; i < sides.length; i++) spot[i] = (sides[i] ? garment : backdrop).closest(part[i * 3]!, part[i * 3 + 1]!, part[i * 3 + 2]!)
  }
}

/** The backdrop that hangs together with the edge of the photo. */
function outsideOf(side: Uint8Array, w: number, h: number): Uint8Array {
  const outside = new Uint8Array(w * h), todo: number[] = []
  const reach = (i: number) => { if (!side[i] && !outside[i]) { outside[i] = 1; todo.push(i) } }
  for (let x = 0; x < w; x++) { reach(x); reach((h - 1) * w + x) }
  for (let y = 0; y < h; y++) { reach(y * w); reach(y * w + w - 1) }
  while (todo.length) {
    const i = todo.pop()!, x = i % w
    if (x > 0) reach(i - 1)
    if (x < w - 1) reach(i + 1)
    if (i >= w) reach(i - w)
    if (i < w * (h - 1)) reach(i + w)
  }
  return outside
}

/** The way to the nearest of the pixels that start with 0, step by step over the grid; a slanting step counts as longer. */
function spread(far: Float32Array, w: number, h: number): Float32Array {
  const near = (i: number, j: number, step: number) => { if (far[j]! + step < far[i]!) far[i] = far[j]! + step }
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = y * w + x
    if (x > 0) near(i, i - 1, 1)
    if (y > 0) { near(i, i - w, 1); if (x > 0) near(i, i - w - 1, Math.SQRT2); if (x < w - 1) near(i, i - w + 1, Math.SQRT2) }
  }
  for (let y = h - 1; y >= 0; y--) for (let x = w - 1; x >= 0; x--) {
    const i = y * w + x
    if (x < w - 1) near(i, i + 1, 1)
    if (y < h - 1) { near(i, i + w, 1); if (x < w - 1) near(i, i + w + 1, Math.SQRT2); if (x > 0) near(i, i + w - 1, Math.SQRT2) }
  }
  return far
}
/** How deep a pixel lies between two parts of the garment: how far a disc that comes from outside stays away from it. */
function depths(cloth: (i: number) => boolean, w: number, h: number, radius: number): Float32Array {
  const room = new Float32Array(w * h)
  for (let i = 0; i < room.length; i++) room[i] = cloth(i) ? 0 : w + h
  spread(room, w, h)
  // There is room for the disc beyond the edge of the photo, too.
  const disc = room.map((far, i) => { const x = i % w; return far > radius ? 0 : far && (x === 0 || x === w - 1 || i < w || i >= w * (h - 1)) ? radius - far : w + h })
  return spread(disc, w, h).map((far, i) => room[i] ? Math.max(0, far - radius) : 0)
}

/** One look at the whole photo with the division as it is: the backdrop outside, the way to it, and how much every other pixel looks like backdrop. */
interface View { outside: Uint8Array, far: Float32Array, value: Float32Array, little: Uint8Array }
function viewOf(rgb: Float32Array, w: number, h: number, side: Uint8Array): View {
  const { garment, backdrop } = palettes(rgb, w, h, side), outside = outsideOf(side, w, h), far = new Float32Array(w * h), value = new Float32Array(w * h), little = new Uint8Array(w * h)
  for (let i = 0; i < far.length; i++) far[i] = outside[i] ? 0 : w + h
  spread(far, w, h)
  const empty = some([...outside.keys()].filter((i) => outside[i]), SOME), strange = [...garment.part].map((part, k) => part > 0 && part < LITTLE && shareOf(garment.mean, k, empty, rgb) >= MUCH)
  for (let i = 0; i < value.length; i++) {
    if (outside[i]) continue
    const r = rgb[i * 3]!, g = rgb[i * 3 + 1]!, b = rgb[i * 3 + 2]!
    value[i] = side[i] ? garment.misfit(r, g, b) - backdrop.misfit(r, g, b) : 20 // Closed in, but backdrop already.
    if (side[i] && strange[garment.closest(r, g, b)]) little[i] = 1
  }
  return { outside, far, value, little }
}

/** Pixels of `like` that hang together, as lists; `mark` gets the number of the list, counted from 1. */
function lists(like: Uint8Array, w: number, h: number, mark: Int32Array): number[][] {
  const found: number[][] = []
  for (let start = 0; start < like.length; start++) {
    if (!like[start] || mark[start]) continue
    const cells = [start], id = found.length + 1
    const reach = (i: number) => { if (like[i] && !mark[i]) { mark[i] = id; cells.push(i) } }
    mark[start] = id
    for (let n = 0; n < cells.length; n++) {
      const i = cells[n]!, x = i % w
      if (x > 0) reach(i - 1)
      if (x < w - 1) reach(i + 1)
      if (i >= w) reach(i - w)
      if (i < w * (h - 1)) reach(i + w)
    }
    found.push(cells)
  }
  return found
}

/** Where the pixels of a patch, or others, lie along its direction. */
function along(cells: readonly number[], w: number, of = cells): number[] {
  let mx = 0, my = 0, xx = 0, xy = 0, yy = 0
  for (const i of cells) { mx += i % w; my += Math.floor(i / w) }
  mx /= cells.length; my /= cells.length
  for (const i of cells) { const x = i % w - mx, y = Math.floor(i / w) - my; xx += x * x; xy += x * y; yy += y * y }
  const angle = Math.atan2(2 * xy, xx - yy) / 2, ax = Math.cos(angle), ay = Math.sin(angle)
  return of.map((i) => (i % w - mx) * ax + (Math.floor(i / w) - my) * ay)
}
/** How long a patch is, or how far others reach along its direction. */
function lengthOf(cells: readonly number[], w: number, of = cells): number {
  let least = Infinity, most = -Infinity
  for (const at of along(cells, w, of)) { if (at < least) least = at; if (at > most) most = at }
  return most - least + 1
}
/** Whether a patch is as wide at both ends as in between, like a stripe, a piping or the rim of a sole. A gap gets narrower towards one end. */
function even(cells: readonly number[], w: number): boolean {
  const places = along(cells, w), length = lengthOf(cells, w), start = places.reduce((a, b) => Math.min(a, b)), widths = new Array<number>(Math.min(20, Math.ceil(length / 2))).fill(0)
  for (const at of places) widths[Math.floor((at - start) / length * widths.length)]! += widths.length / places.length // 1 is the usual width.
  const mean = (list: number[]) => list.reduce((sum, v) => sum + v, 0) / list.length, end = Math.ceil(widths.length / 5)
  return Math.min(mean(widths.slice(0, end)), mean(widths.slice(-end))) > 0.8 && mean(widths.map((v) => (v - 1) ** 2)) < 0.21 ** 2
}
function boxOf(cells: readonly number[], w: number): { x0: number, x1: number, y0: number, y1: number } {
  let x0 = w, x1 = 0, y0 = Infinity, y1 = 0
  for (const i of cells) { const x = i % w, y = (i - x) / w; if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y }
  return { x0, x1, y0, y1 }
}

const some = (list: number[], most: number): number[] => { const every = Math.ceil(list.length / most); return every > 1 ? list.filter((_, n) => n % every === 0) : list }

/** How large a part of the listed pixels, which are those of the photo or `of` another list of colours, a pixel could belong to: they have its colour, or it has theirs in the shade. */
function shareOf(rgb: ArrayLike<number>, i: number, list: readonly number[], of: ArrayLike<number> = rgb): number {
  const r = rgb[i * 3]!, g = rgb[i * 3 + 1]!, b = rgb[i * 3 + 2]!
  let n = 0
  for (const j of list) {
    const R = of[j * 3]!, G = of[j * 3 + 1]!, B = of[j * 3 + 2]!, k = Math.min(GLARE, Math.max(SHADE, (r * R + g * G + b * B) / (R * R + G * G + B * B + 1)))
    if ((r - k * R) ** 2 + (g - k * G) ** 2 + (b - k * B) ** 2 < SAME * SAME * k) n++
  }
  return list.length ? n / list.length : 0
}
/** How much more of the backdrop close by has the colour of a pixel than of the cloth close by: 0 is the same share, 3 is twenty times as much. */
const lean = (rgb: Float32Array, i: number, back: readonly number[], cloth: readonly number[]): number => Math.log((shareOf(rgb, i, back) + 0.01) / (shareOf(rgb, i, cloth) + 0.01))
/** The same for a patch as a whole. */
const leanOf = (rgb: Float32Array, cells: number[], back: number[], cloth: number[]): number => some(cells, SOME).reduce((sum, i, _, { length }) => sum + lean(rgb, i, back, cloth) / length, 0)

/** Backdrop and cloth close to a patch, to compare it with. */
function around(w: number, h: number, outside: Uint8Array, mark: Int32Array, id: number, cells: number[]): { back: number[], cloth: number[] } {
  const { x0, x1, y0, y1 } = boxOf(cells, w)
  let back: number[] = [], cloth: number[] = []
  for (let round = 0, reach = Math.max(w, h) * 0.05; round < 5 && back.length < SOME; round++, reach *= 1.6) {
    const left = Math.max(1, Math.round(x0 - reach)), right = Math.min(w - 2, Math.round(x1 + reach)), top = Math.max(1, Math.round(y0 - reach)), bottom = Math.min(h - 2, Math.round(y1 + reach))
    const step = Math.max(1, Math.floor(Math.sqrt((right - left) * (bottom - top) / 2500)))
    back = []; cloth = []
    for (let y = top; y <= bottom; y += step) for (let x = left; x <= right; x += step) {
      const i = y * w + x
      if (outside[i]) back.push(i); else if (mark[i] !== id && mark[i - 1] !== id && mark[i + 1] !== id && mark[i - w] !== id && mark[i + w] !== id) cloth.push(i)
    }
  }
  return { back, cloth }
}

/**
 * Tells how much a pixel close to a gap looks like backdrop (positive) or like garment, by the colours of the surroundings. The backdrop there
 * may lie in the shade, and a part of the gap may still count as cloth: what has the colour of backdrop in the shade is left out of the cloth.
 */
function judge(rgb: Float32Array, value: Float32Array, back: number[], cloth: number[], gap: number[]): { look: (i: number) => number, odd: (i: number, limit: number) => boolean } {
  const empty = some(back, SOME).concat(some(gap, SOME / 2)), near = some(cloth.filter((i) => value[i]! <= CLOTH), SOME * 8), first = some(near, SOME), sure = near.filter((i) => lean(rgb, i, empty, first) < 0.5), full = some(sure, SOME)
  const all = sure.concat(some(back, SOME * 8), some(gap, SOME * 4)), part = new Float32Array(all.length * 3), side = new Uint8Array(all.length).fill(1, 0, sure.length), spot = new Uint8Array(all.length)
  all.forEach((i, n) => { part[n * 3] = rgb[i * 3]!; part[n * 3 + 1] = rgb[i * 3 + 1]!; part[n * 3 + 2] = rgb[i * 3 + 2]! })
  const garment = new Palette(), backdrop = new Palette()
  group(part, side, 1, spot); group(part, side, 0, spot)
  garment.learn(part, side, 1, spot); backdrop.learn(part, side, 0, spot)
  return {
    look: (i) => {
      const r = rgb[i * 3]!, g = rgb[i * 3 + 1]!, b = rgb[i * 3 + 2]!
      return lean(rgb, i, empty, full) + Math.max(-FIT, Math.min(FIT, garment.misfit(r, g, b) - backdrop.misfit(r, g, b)))
    },
    odd: (i, limit) => shareOf(rgb, i, full) < limit
  }
}

/** The whole gap, from a patch that was found in it: its surroundings are divided again and again, each time a few pixels further. */
function trace(rgb: Float32Array, w: number, h: number, side: Uint8Array, value: Float32Array, cells: number[], back: number[], cloth: number[]): number[] {
  const margin = Math.max(16, Math.round(Math.max(w, h) * 0.05)), box = boxOf(cells, w), x0 = Math.max(0, box.x0 - margin), y0 = Math.max(0, box.y0 - margin)
  const W = Math.min(w - 1, box.x1 + margin) - x0 + 1, H = Math.min(h - 1, box.y1 + margin) - y0 + 1, part = new Float32Array(W * H * 3), before = new Uint8Array(W * H)
  const from = (at: number) => { const x = at % W; return ((at - x) / W + y0) * w + x + x0 }, to = (i: number) => { const x = i % w; return ((i - x) / w - y0) * W + x - x0 }
  for (let at = 0; at < before.length; at++) { const i = from(at); part[at * 3] = rgb[i * 3]!; part[at * 3 + 1] = rgb[i * 3 + 1]!; part[at * 3 + 2] = rgb[i * 3 + 2]!; before[at] = side[i]! }
  const strength = linkStrength(part, W, H), looks = new Float32Array(W * H), seeds = cells.map(to)
  let gap = seeds, learned = 0, look = (_: number) => 0
  const lookAt = (at: number) => Number.isNaN(looks[at]!) ? looks[at] = look(from(at)) : looks[at]!
  // The light threads of a fine pattern look like backdrop, too, but not together with those next to them.
  const cost = (at: number) => {
    const own = lookAt(at), x = at % W
    if (own <= 0) return own
    let sum = 0, n = 0, against = 0
    for (let dy = -W; dy <= W; dy += W) for (let dx = -1; dx <= 1; dx++) if (x + dx >= 0 && x + dx < W && at + dy >= 0 && at + dy < looks.length) { const near = lookAt(at + dy + dx); sum += near; n++; if (near < 0) against++ }
    return against > 3 ? sum / n : own
  }
  for (let round = 0; round < 24; round++) {
    if (!round || gap.length > learned * 1.4) { ({ look } = judge(rgb, value, back, cloth, gap.map(from))); looks.fill(NaN); learned = gap.length }
    // Open to change: the gap, and the cloth within reach of it. The patch itself stays.
    const now = before.slice(), open = new Uint8Array(W * H)
    let line = gap
    for (const at of gap) { now[at] = 0; open[at] = before[at]! }
    for (let step = 0; step < REACH; step++) {
      const next: number[] = []
      for (const at of line) {
        const x = at % W
        for (const j of [x > 0 ? at - 1 : -1, x < W - 1 ? at + 1 : -1, at - W, at + W]) if (j >= 0 && j < open.length && !open[j] && now[j]) { open[j] = 1; next.push(j) }
      }
      line = next
    }
    for (const at of seeds) open[at] = 0
    const next = divide(W, H, now, open, cost, strength)
    // What is backdrop now and hangs together with the patch, without the threads that run along the stripes of a pattern.
    const empty = (at: number, x: number) => x >= 0 && x < W && at >= 0 && at < next.length && !next[at]
    const fresh = next.map((v, at) => {
      if (v || !before[at]) return 0
      const x = at % W, l = empty(at - 1, x - 1), r = empty(at + 1, x + 1), t = empty(at - W, x), b = empty(at + W, x)
      return (l && t && empty(at - W - 1, x - 1)) || (r && t && empty(at - W + 1, x + 1)) || (l && b && empty(at + W - 1, x - 1)) || (r && b && empty(at + W + 1, x + 1)) ? 1 : 0
    })
    for (const at of seeds) fresh[at] = 1
    const mark = new Int32Array(W * H), all = lists(fresh, W, H, mark), wanted = new Set(seeds.map((at) => mark[at]!)), grown = all.filter((_, n) => wanted.has(n + 1)).flat(), done = grown.length === gap.length
    gap = grown
    if (done) break
  }
  return gap.map(from)
}

/** A thread is one or two pixels wide and at least this long. */
const THREAD = 5
/**
 * A gap without the threads that leave it sideways: where a stripe of the cloth meets the next one, the colours are mixed and look like backdrop in
 * the shade, and that would be a slit in the garment. A thread in line with the gap is its thin end and stays. `open` is what is backdrop already.
 */
function trim(cells: number[], w: number, open: (i: number) => boolean): number[] {
  const own = new Set(cells), empty = (i: number) => own.has(i) || open(i), block = [0, 1, 2, w, w + 1, w + 2, 2 * w, 2 * w + 1, 2 * w + 2]
  const body = cells.filter((i) => block.some((from) => block.every((to) => empty(i - from + to))))
  if (body.length < SMALL) return cells
  // The step from pixel to pixel that comes closest to the direction of the gap. In a thread across it there are no three of them in a row.
  const [from, ...ways] = along(body, w, [w + 1, w + 2, 2 * w + 2, 2 * w + 1, 2 * w]), far = ways.map((at, n) => Math.abs(at - from!) / (n % 2 ? Math.SQRT2 : 1)), step = [1, w + 1, w, w - 1][far.indexOf(Math.max(...far))]!
  const across = new Set(cells.filter((i) => ![-2, -1, 0].some((n) => [0, 1, 2].every((m) => empty(i + (n + m) * step))))), off = new Set<number>()
  for (const start of across) {
    const thread = [start]
    across.delete(start)
    for (const i of thread) for (const to of block) { const j = i - w - 1 + to; if (across.delete(j)) thread.push(j) }
    const length = lengthOf(thread, w)
    if (length >= THREAD && lengthOf(body, w, thread) < length * 0.7) for (const i of thread) off.add(i)
  }
  return cells.filter((i) => !off.has(i))
}

/** How light a list of pixels is: half of them, or another share, are darker than this. */
function lightOf(rgb: Float32Array, cells: number[], share = 0.5): number {
  const lights = some(cells, SOME * 4).map((i) => rgb[i * 3]! + rgb[i * 3 + 1]! + rgb[i * 3 + 2]!).sort((a, b) => a - b)
  return lights[Math.floor(lights.length * share)] ?? 0
}

/** How much the colour changes from one pixel to the next, inside of what `own` says belongs together: half of all steps are smaller than this. */
function grainOf(rgb: Float32Array, w: number, cells: readonly number[], own: (i: number) => boolean): number {
  const inner = cells.filter((i) => own(i) && own(i - 1) && own(i + 1) && own(i - w) && own(i + w))
  const steps = inner.flatMap((i) => [i + 1, i + w].map((j) => Math.hypot(rgb[i * 3]! - rgb[j * 3]!, rgb[i * 3 + 1]! - rgb[j * 3 + 1]!, rgb[i * 3 + 2]! - rgb[j * 3 + 2]!))).sort((a, b) => a - b)
  return steps[steps.length >> 1] ?? 0
}

/** A gap as a whole: how much of its border is open to the outside, how wide it is, and whether something else runs across the opening. */
function shapeOf(rgb: Float32Array, w: number, outside: Uint8Array, gap: number[]): { mouth: number, width: number, barred: boolean } {
  const left = new Set(gap), beside = (i: number) => [i % w ? i - 1 : -1, i % w < w - 1 ? i + 1 : -1, i - w, i + w].filter((j) => j >= 0 && j < outside.length)
  const border = gap.flatMap((i) => beside(i).filter((j) => !left.has(j)).map((j) => [i, j] as const)), open = border.filter(([, j]) => outside[j]), door = new Set(open.map(([i]) => i)), deep: number[] = []
  let line = [...door]
  for (let step = 0; step <= 8 && line.length; step++) { // From the opening into the gap.
    for (const i of line) left.delete(i)
    if (step >= 4) deep.push(...line)
    line = [...new Set(line.flatMap(beside).filter((j) => left.has(j)))]
  }
  const shape = { mouth: open.length / border.length, width: 2 * gap.length / border.length, barred: false }
  if (!deep.length) return shape
  // Backdrop gets darker or lighter from the opening on. A rim, a hem or a seam in the opening has a colour of its own.
  const colour = (cells: number[]) => [0, 1, 2].map((k) => cells.reduce((sum, i) => sum + rgb[i * 3 + k]!, 0) / cells.length)
  const from = colour(deep), to = colour(open.map(([, j]) => j)), way = to.map((v, k) => v - from[k]!), here = colour([...door]).map((v, k) => v - from[k]!)
  const along = Math.max(0, Math.min(1, way.reduce((sum, v, k) => sum + v * here[k]!, 0) / (way.reduce((sum, v) => sum + v * v, 0) + 1)))
  return { ...shape, barred: Math.hypot(...here.map((v, k) => v - along * way[k]!)) > 45 }
}

/** The border of a patch, the pixels of which are `own`: how much of it is `open`, and how much of the rest has only a narrow strip of `cloth` beside it. */
function borderOf(w: number, h: number, cells: readonly number[], own: (i: number) => boolean, open: (i: number) => boolean, cloth: (i: number) => boolean): { mouth: number, thin: number } {
  const total = w * h, wide = Math.max(6, Math.max(w, h) * 0.02)
  let mouth = 0, flank = 0, narrow = 0
  for (const i of cells) for (const step of [-1, 1, -w, w]) {
    const j = i + step
    if (j < 0 || j >= total || own(j) || (step === -1 && i % w === 0) || (step === 1 && i % w === w - 1)) continue
    if (open(j)) { mouth++; continue }
    flank++
    let k = j, n = 0
    while (n < wide && k >= 0 && k < total && cloth(k)) { n++; k += step }
    if (n < wide) narrow++
  }
  return { mouth: mouth / (mouth + flank), thin: flank ? narrow / flank : 1 }
}

/** The narrow gaps, each as a list of its pixels. `side` is the division found so far. */
export function findGaps({ width: w, height: h, rgb }: Studied, side: Uint8Array, push = 0): number[][] {
  const total = w * h, size = Math.max(w, h), found: number[][] = [], gaps = new Uint8Array(total), now = side.slice()
  if (!side.includes(1) || !side.includes(0)) return found
  let view: View | null = null
  for (let round = 0, way = 0; round < ROUNDS && way < WAYS.length; round++) {
    const { limit, little } = WAYS[way]!, seen: View = view ?? viewOf(rgb, w, h, now), { outside, far, value } = seen, mark = new Int32Array(total), like = new Uint8Array(total)
    const looks = (i: number) => little && seen.little[i] ? Math.max(limit * 2, value[i]!) : value[i]!
    let any = false
    for (let i = 0; i < total; i++) if (looks(i) > limit && !gaps[i] && far[i]! > 1) like[i] = 1 // Along the outline cloth and backdrop are mixed.
    const all = lists(like, w, h, mark), cloth = (i: number) => !outside[i] && !gaps[i] && !(mark[i] && all[mark[i]! - 1]!.length >= SMALL)
    let deep: Float32Array | null = null
    for (const [index, cells] of all.entries()) {
      if (cells.length < SMALL) continue
      const id = index + 1, sum = cells.reduce((sum, i) => sum + Math.min(20, looks(i)), 0) / cells.length, near = cells.reduce((least, i) => Math.min(least, far[i]!), Infinity)
      // Where it lies, and how deep between the parts of the garment.
      const { mouth, thin } = borderOf(w, h, cells, (j) => mark[j] === id, (j) => far[j]! <= 1, cloth), open = near <= 3
      if (open ? mouth > 0.6 || thin > (little ? 0.15 : 0.5) : little || thin > 0.3 || near > size * 0.1 || sum <= (near > size * 0.04 ? 6 : 3)) continue
      const length = lengthOf(cells, w)
      if (!open && (length < size * 0.03 || length ** 2 < cells.length * 6)) continue
      deep ??= depths(cloth, w, h, size * 0.05)
      const depth = cells.reduce((sum, i) => sum + deep![i]!, 0) / cells.length, within = depth >= size * 0.07, inner = within && mouth > 0
      if (depth < size * (little ? 0.035 : 0.02) || (open && ((depth < size * 0.04 && mouth > 0.45) || (!inner && thin > 0.4)))) continue
      // What it looks like, next to the backdrop and the cloth close by.
      const { back, cloth: beside } = around(w, h, outside, mark, id, cells), backs = some(back, SOME), score = leanOf(rgb, cells, backs, some(beside, SOME))
      if (score <= 1 || (open ? score + sum / 4 <= (inner ? 1.8 : 2.5) - push : score <= 3.2 - push)) continue
      const gap = trace(rgb, w, h, now, value, cells, back, beside), parts = new Set(gap)
      // A small patch that grew a lot and does not look so much like backdrop any more has run into the cloth, one that opened up along the way has run along the outline.
      if (gap.length > cells.length * 6 && depth < size * 0.04 && leanOf(rgb, gap, backs, some(beside.filter((i) => !parts.has(i)), SOME)) < 2.3) continue
      const shape = shapeOf(rgb, w, outside, gap), shut = !shape.mouth || shape.barred
      if (shape.width < 2 || (shape.mouth > 0.3 && shape.mouth > mouth + 0.25)) continue
      // A gap lies in the shade. Only cloth that is lighter still can make it lighter than the backdrop anywhere near, and when it is lighter than both of them usually are, more has to speak for it.
      const light = lightOf(rgb, gap), usual = lightOf(rgb, back), clear = lightOf(rgb, back, 0.9), cloths = lightOf(rgb, beside)
      if (light > clear * 1.04 + Math.max(0, cloths - clear) * 0.12 || (light > Math.max(usual, cloths) * 1.05 && score <= 2.5 - push)) continue
      // Letters, threads or a seam: lines of its own, which the backdrop next to it does not have.
      const narrow = little && mouth < 0.1
      if (grainOf(rgb, w, gap, (i) => parts.has(i)) > 2 * grainOf(rgb, w, back, (i) => outside[i] === 1) + (narrow ? 3 : 8)) continue
      if (narrow && score <= 3.2 - push) continue
      // Shallow, with hardly an opening and only a narrow strip of cloth beside it: more often a light spot at the edge of the garment, like a flower or a print.
      if (!shut && depth < size * 0.045 && shape.mouth < 0.22 && thin > 0.15 && score <= 3.4 - push) continue
      // A stripe, a piping or a rim that runs from one edge to the other.
      if (!shut && shape.mouth < 0.2 && sum <= 5 && lengthOf(gap, w) > size * 0.15 && even(gap, w)) continue
      if (shut && (thin > (within ? 0.4 : 0.3) || sum <= 3 || score <= 3.2 - push || (shape.width < 4.5 && light < usual * 0.93))) continue
      any = true
      found.push(gap)
      for (const i of gap) { gaps[i] = 1; now[i] = 0 }
    }
    view = any ? null : seen // Something has changed, so the colours are learned again.
    if (!any || !way) way++
  }
  return found
}

/** How far beside a gap a finger may land, and how wide a gap may be: anything wider is seen without this. Both as a share of the photo's longer side. */
const FINGER = 0.035, NARROW = 0.05
/** This close to a patch, in pixels, a tap means just that one. */
const ON = 2
/** A colour that so few of the pixels of the cloth close by have does not belong to it. When nothing else is found, one that is a little less rare will do. */
const RARE = 0.05, SELDOM = 0.2
/** So little of what the division takes may look like cloth. */
const BITE = 0.01
/**
 * The end of a gap can be as small as TIP pixels. It has to look like backdrop as clearly as CLEAR, and at least PART of what the division takes
 * for the tap has to be cloth. It lies right under the finger, so it is meant (`sure` is at least MEANT) even if a tap close by went before.
 */
const TIP = 3, CLEAR = 4, PART = 0.1, MEANT = 0.6
/** How far around the tap counts as under the finger, a share of the photo's longer side, and how much it speaks against a gap beside the finger when that is unlike the cloth. */
const UNDER = 0.015, STRANGE = 0.4

/**
 * A gap that somebody pointed at. `sure` tells how much it looks like one: below 0 it is more often a speck in something larger. `cloth` is the
 * share of what the division would take away for the tap that looks like the cloth which stays.
 */
export interface Pointed { cells: number[], sure: number, cloth: number }

/**
 * The narrow gap somebody points at, without any pixels when there is none. `side` is the division, `gaps` marks what was taken out of it
 * already. Now that a person says there is a gap, being unlike the cloth close by is enough. A finger is wider than such a gap: when there is
 * cloth under the tap, what looks most like a gap around it counts. `usual` tells what the division would take away for the tap: when hardly
 * any of that is cloth, as with a hanger or a large piece of floor, it does better than a search for gaps.
 */
export function gapAt({ width: w, height: h, rgb }: Studied, side: Uint8Array, gaps: Uint8Array, point: number, usual: () => number[]): Pointed {
  const none: Pointed = { cells: [], sure: 0, cloth: 0 }, total = w * h, size = Math.max(w, h), now = side.map((v, i) => gaps[i] ? 0 : v)
  if (!now.includes(1) || !now.includes(0)) return none
  const { outside, value } = viewOf(rgb, w, h, now), edge = new Uint8Array(total)
  if (outside[point]) return none
  for (let i = 0; i < total; i++) if (gaps[i]) outside[i] = 1
  // Next to the backdrop its colour and that of the cloth are mixed.
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const i = y * w + x; if (outside[i] || (x > 0 && outside[i - 1]) || (x < w - 1 && outside[i + 1]) || (y > 0 && outside[i - w]) || (y < h - 1 && outside[i + w])) edge[i] = 1 }
  /** What the finger may mean, with the way to it. */
  const way = new Map<number, number>(), px = point % w, py = (point - px) / w, reach = Math.ceil(size * FINGER)
  for (let y = Math.max(0, py - reach); y <= Math.min(h - 1, py + reach); y++) for (let x = Math.max(0, px - reach); x <= Math.min(w - 1, px + reach); x++) {
    const i = y * w + x, away = Math.hypot(x - px, y - py)
    if (away <= reach && !outside[i]) way.set(i, away)
  }
  const near = [...way.keys()].sort((a, b) => way.get(a)! - way.get(b)!)

  type Test = (i: number) => boolean
  interface Patch { cells: number[], away: number, like: Test }
  /** The patches of pixels that pass the test, each with one of the pixels in `from`, and in the same order as these. */
  const patches = (from: readonly number[], like: Test): Patch[] => {
    const seen = new Uint8Array(total), found: Patch[] = []
    for (const start of from) {
      if (seen[start] || !like(start)) continue
      const cells = [start]
      seen[start] = 1
      for (const i of cells) for (const j of [i % w ? i - 1 : -1, i % w < w - 1 ? i + 1 : -1, i - w, i + w]) if (j >= 0 && j < total && !seen[j] && like(j)) { seen[j] = 1; cells.push(j) }
      found.push({ cells, away: way.get(start) ?? 0, like })
    }
    return found
  }
  const widthOf = (cells: number[]) => shapeOf(rgb, w, outside, cells).width
  const beside = (cells: number[]) => { const own = new Int32Array(total); for (const i of cells) own[i] = 1; return around(w, h, outside, own, 1, cells) }
  const borders = ({ cells, like }: Patch) => { const own = new Set(cells); return borderOf(w, h, cells, (j) => own.has(j), (j) => edge[j] === 1, (j) => !outside[j] && !like(j)) }
  /** By the colours of the whole photo: the larger patches first, and where these have run into a pattern, the clear ones. */
  const byPhoto = (from: readonly number[]) => [0, 1, 5].flatMap((limit) => patches(from, (i) => value[i]! > limit && !edge[i]))
    .filter((patch) => patch.cells.length >= SMALL / 2 && (patch.away > ON || widthOf(patch.cells) <= size * NARROW) && borders(patch).thin <= 0.5)
  /** By the colours close to the finger. */
  const byPlace = (like: Test) => patches(near, (i) => way.has(i) && like(i)).filter((patch) => patch.cells.length >= SMALL && widthOf(patch.cells) >= 1.5 && borders(patch).thin <= 0.5)
  /** How much a patch looks like a gap: like the backdrop, long, open to the outside, between wide parts of the garment, and close to the finger. */
  const worth = (patch: Patch) => {
    const { mouth, thin } = borders(patch), { back, cloth } = beside(patch.cells)
    return leanOf(rgb, patch.cells, some(back, SOME), some(cloth, SOME)) / 3 + Math.min(0.12, lengthOf(patch.cells, w) / size) * 6 + (mouth ? 0.3 : 0) - thin / 2 - patch.away / reach / 2
  }
  const best = (list: Patch[]) => { const worths = list.map(worth); return list[worths.indexOf(Math.max(...worths))] }
  /** The whole gap, from a part of it. One search only gets so far. */
  const follow = (cells: number[]) => {
    for (let round = 0; round < 8; round++) {
      const { back, cloth } = beside(cells), gap = trace(rgb, w, h, now, value, cells, back, cloth), done = gap.length < cells.length * 1.05
      cells = gap
      if (done) break
    }
    return cells
  }
  /** What the division would take, the cloth beside that, which stays, and how much of what it takes is cloth. The mixed colours along an edge do not count, and where nothing stays it is all of it. */
  let answer: { taken: number[], stays: number[], bite: number } | undefined
  const division = () => {
    if (answer) return answer
    const taken = usual(), stays = beside(taken).cloth, rest = some(stays, SOME), like = new Set(taken.filter((i) => shareOf(rgb, i, rest) >= RARE))
    return answer = { taken, stays, bite: rest.length ? taken.filter((i) => [i, i - 1, i + 1, i - w, i + w].every((j) => like.has(j))).length / Math.max(1, taken.length) : 1 }
  }

  // Like the backdrop there, or at least unlike the cloth.
  const { back, cloth } = around(w, h, outside, new Int32Array(total), 1, [point]), { look, odd } = judge(rgb, value, back, cloth, [])
  const known = byPhoto(near), alike = byPlace((i) => look(i) > 1), hit = [known[0], alike[0]].filter((patch) => patch && patch.away <= ON)
  const joined = new Set(hit.flatMap((patch) => patch!.cells))
  /** The very end of a gap, a few pixels in mixed colours that stayed when the rest went. The division would make a hole there as wide as the finger. */
  const tip = () => patches(near.filter((i) => way.get(i)! <= ON), (i) => way.has(i) && look(i) > 1)
    .find((patch) => patch.cells.length >= TIP && patch.cells.reduce((sum, i) => sum + look(i), 0) > CLEAR * patch.cells.length && borders(patch).thin <= 0.5 && division().bite >= PART)
  let start: Patch | undefined = hit.length > 1 ? { cells: [...joined], away: 0, like: (i) => joined.has(i) } : hit[0]
  const end = start ? undefined : tip()
  start ??= end
  if (!start) {
    const other = byPlace((i) => odd(i, RARE)), all = [...known, ...alike, ...other]
    start = other[0] && other[0].away <= ON ? other[0] : best(all.length ? all : byPlace((i) => odd(i, SELDOM)))
    if (!start || division().bite < BITE) return none
  }
  let gap = follow(start.cells)
  // Only a part of the gap may have been found. Is there more of it?
  if (start !== known[0]) { const more = byPhoto(gap)[0]; if (more) gap = follow([...new Set(start.cells.concat(more.cells))]) }
  // Too wide: either it is no gap at all, or the search has run into the cloth, and then only what can be seen of the gap goes.
  if (widthOf(gap) > size * NARROW) { if (start.away <= ON && division().bite < BITE) return none; gap = start.cells }
  gap = trim(gap, w, (i) => outside[i] === 1)
  // On a carpet or a hanger some speck or other always looks a little like a gap, but there are more of them, or only a strip lies beside it, or
  // the finger lies next to it on something that the cloth does not look like.
  const own = new Set(gap), seen = new Set(start.cells), others = known.filter((patch) => !patch.cells.some((i) => seen.has(i))).length, { taken, stays, bite } = division()
  const under = start.away > ON ? taken.filter((i) => Math.hypot(i % w - px, Math.floor(i / w) - py) <= size * UNDER) : []
  const strange = under.length && stays.length ? Math.max(0, leanOf(rgb, under, some(taken, SOME * 2), some(stays, SOME * 2))) : 0
  const sure = worth(start) - borders({ cells: gap, away: 0, like: (i) => own.has(i) }).thin * 5 - Math.min(3, others) / 4 - strange * STRANGE
  return { cells: gap, sure: end ? Math.max(MEANT, sure) : sure, cloth: bite }
}
