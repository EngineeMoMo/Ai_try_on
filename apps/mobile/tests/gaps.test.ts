import { createHash } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { cutout, type CutoutMark, type CutoutOptions, type CutoutResult, type Rgb, type RgbaImage } from '../src/domain/cutout'

const W = 360, H = 480
const noise = (seed: number) => () => { seed = (seed * 1664525 + 1013904223) % 4294967296; return seed / 4294967296 }
type Shape = (x: number, y: number) => boolean

// A long-sleeved top laid out flat. The sleeves hang down close to the body: joined to it down to y = 150, and from there on a gap opens that is
// `wide` pixels across at the cuffs. That is two or three pixels in the small copy of the photo in which the garment is looked for.
const TOP = 150, CUFF = 392
const between = (y: number, wide: number) => y <= TOP ? 0 : wide * (y - TOP) / (CUFF - TOP)
const top = (wide: number, closed = false): Shape => (x, y) => {
  if (y > 60 && y < 400 && x > 110 && x < 250) return true
  if (y <= 60 || y >= CUFF) return false
  if (closed && y > CUFF - 26 && x > 68 && x < 180) return true // The left cuff lies on the hem.
  const gap = between(y, wide)
  return (x <= 110 - gap && x > 68 - gap) || (x >= 250 + gap && x < 292 + gap)
}
const onLeft = (wide: number, closed = false): Shape => (x, y) => y > TOP && y < CUFF - (closed ? 26 : 0) && x <= 110 && x > 110 - between(y, wide)
const onRight = (wide: number): Shape => (x, y) => y > TOP && y < CUFF && x >= 250 && x < 250 + between(y, wide)
const gapOf = (wide: number, closed = false): Shape => (x, y) => onLeft(wide, closed)(x, y) || onRight(wide)(x, y)

interface Scene { garment: Shape, cloth: (x: number, y: number) => Rgb, ground: (x: number, y: number) => Rgb, shade?: (x: number, y: number) => number, seed?: number }
/** A photo of it, with noise and with the soft folds of a sheet. `shade` says how much of the light reaches the ground. */
const photo = ({ garment, cloth, ground, shade = () => 1, seed = 3 }: Scene): RgbaImage => {
  const random = noise(seed), data = new Uint8ClampedArray(W * H * 4)
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const inside = garment(x, y), light = inside ? 1 : shade(x, y) * (1 + 0.035 * Math.sin((x + y * 0.6) / 37)), grain = (random() - 0.5) * 9
    const [r, g, b] = inside ? cloth(x, y) : ground(x, y)
    data.set([r * light + grain, g * light + grain, b * light + grain, 255], (y * W + x) * 4)
  }
  return { data, width: W, height: H }
}
const SHEET: Rgb = [228, 223, 212], NAVY: Rgb = [64, 78, 104], WHITE: Rgb = [229, 225, 215]
/** Backdrop in a gap gets less light, the less the narrower it is. */
const dim = (wide: number): Scene['shade'] => (x, y) => gapOf(wide)(x, y) ? 0.72 + 0.2 * (y - TOP) / (CUFF - TOP) : 1

const visible = (r: CutoutResult): Shape => (x, y) => x >= r.x && y >= r.y && x < r.x + r.width && y < r.y + r.height && r.rgba[((y - r.y) * r.width + x - r.x) * 4 + 3]! > 127
/** Which share of a place can still be seen. */
const left = (r: CutoutResult, place: Shape): number => {
  const seen = visible(r)
  let n = 0, all = 0
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) if (place(x, y)) { all++; if (seen(x, y)) n++ }
  return n / all
}
/** Without the outermost pixels, which are half cloth and half backdrop. */
const inner = (shape: Shape, by = 2): Shape => (x, y) => [[0, 0], [by, 0], [-by, 0], [0, by], [0, -by]].every(([dx, dy]) => shape(x + dx!, y + dy!))
const cut = (scene: Scene, options?: CutoutOptions) => cutout(photo(scene), options)
const mark = (x: number, y: number, keep = false): CutoutMark => ({ x: (x + 0.5) / W, y: (y + 0.5) / H, keep })
/** Two results with the same value are the same picture. */
const looks = (r: CutoutResult) => ({ ...r, rgba: createHash('sha256').update(r.rgba).digest('hex') })

describe('抠图：袖子和衣身之间的窄缝', { timeout: 30_000 }, () => {
  it('深色长袖放在浅色床单上，缝里的床单有阴影：缝去掉，袖子和衣身都完整', () => {
    const result = cut({ garment: top(8), cloth: () => NAVY, ground: () => SHEET, shade: dim(8) })
    expect(left(result, gapOf(8))).toBeLessThan(0.15)
    expect(left(result, inner(top(8)))).toBeGreaterThan(0.99)
    expect(result.quality).toBe('good')
  })
  it('浅色长袖放在深色床单上也一样', () => {
    const result = cut({ garment: top(8), cloth: () => [222, 214, 198], ground: () => [104, 34, 48], shade: dim(8) })
    expect(left(result, gapOf(8))).toBeLessThan(0.15)
    expect(left(result, inner(top(8)))).toBeGreaterThan(0.99)
  })
  it('木地板：缝里是两三种深浅的木板', () => {
    const boards = (x: number, y: number): Rgb => { const v = [0, -22, 12, -9][Math.floor(y / 26) % 4]! + (y % 26 === 0 ? -40 : 0) + (x % 7 === 0 ? -5 : 0); return [188 + v, 148 + v, 104 + v] }
    const result = cut({ garment: top(9), cloth: () => [92, 104, 92], ground: boards, shade: dim(9) })
    expect(left(result, gapOf(9))).toBeLessThan(0.2)
    expect(left(result, inner(top(9)))).toBeGreaterThan(0.99)
  })
  it('一只袖口搭在衣摆上，缝四面都封住：一样去掉', () => {
    const result = cut({ garment: top(10, true), cloth: () => NAVY, ground: () => SHEET, shade: (x, y) => gapOf(10, true)(x, y) ? 0.94 : 1 })
    expect(left(result, onLeft(10, true))).toBeLessThan(0.15)
    expect(left(result, onRight(10))).toBeLessThan(0.15)
    expect(left(result, inner(top(10, true)))).toBeGreaterThan(0.99)
  })
  it('去背景的力度调到两头，缝还是去掉，衣服还是完整', () => {
    for (const tolerance of [0, 100]) {
      const result = cut({ garment: top(8), cloth: () => NAVY, ground: () => SHEET, shade: dim(8) }, { tolerance })
      expect(left(result, gapOf(8))).toBeLessThan(0.2)
      expect(left(result, inner(top(8)))).toBeGreaterThan(0.99)
    }
  })
})

// Three stripes along the left sleeve and more across the body, all in the colour of the sheet.
const striped: Shape = (x, y) => top(9)(x, y) && ((x > 72 - between(y, 9) && x < 92 - between(y, 9) && (x + Math.round(between(y, 9)) - 72) % 9 < 4 && y > 80 && y < 380) || (x > 112 && x < 248 && y > 230 && y < 330 && y % 12 < 4))
const sporty: Scene = { garment: top(9), cloth: (x, y) => striped(x, y) ? WHITE : NAVY, ground: () => SHEET, shade: dim(9) }

describe('抠图：看着像背景、其实是衣服的地方不会被挖掉', { timeout: 30_000 }, () => {
  const stays = (cloth: Scene['cloth'], place: Shape) => {
    const result = cut({ garment: top(8), cloth, ground: () => SHEET, shade: dim(8) })
    expect(left(result, place)).toBe(1)
    expect(left(result, inner(top(8)))).toBeGreaterThan(0.99)
    expect(left(result, gapOf(8))).toBeLessThan(0.15) // And the gaps still go.
  }
  it('拉链：从领口到衣摆的一条浅色，有链牙', () => {
    const zip: Shape = (x, y) => x > 176 && x < 184 && y > 64 && y < 394
    stays((x, y) => zip(x, y) ? (y % 4 < 2 && x > 178 && x < 182 ? [120, 118, 116] : [226, 222, 212]) : NAVY, zip)
  })
  it('领标、胸前的字', () => {
    const label: Shape = (x, y) => x > 164 && x < 196 && y > 68 && y < 84
    const letters: Shape = (x, y) => y > 170 && y < 204 && x > 140 && x < 220 && ((x - 140) % 16 < 5 || (y > 184 && y < 189 && Math.floor((x - 140) / 16) % 2 === 0))
    stays((x, y) => label(x, y) ? (y % 5 === 0 && x > 170 && x < 190 ? [70, 70, 74] : [232, 229, 222]) : letters(x, y) ? [230, 226, 216] : NAVY, (x, y) => label(x, y) || letters(x, y))
  })
  it('一条横杠、一道滚边，从这一边通到那一边：没有当成缝', () => {
    // As wide at one end as at the other, in the colour that the sheet has in the shade.
    const tee: Shape = (x, y) => (y > 60 && y < 400 && x > 100 && x < 260) || (y > 60 && y < 190 && x > 50 && x < 310)
    const details: Shape[] = [(_, y) => y > 250 && y < 259, (x) => x > 118 && x < 128, (x, y) => Math.abs(Math.hypot(x - 60, y - 60) - 110) < 4]
    for (const detail of details) {
      const result = cut({ garment: tee, cloth: (x, y) => detail(x, y) ? [206, 202, 193] : NAVY, ground: () => SHEET })
      expect(left(result, inner((x, y) => tee(x, y) && detail(x, y), 1))).toBe(1)
      expect(left(result, inner(tee))).toBeGreaterThan(0.99)
    }
  })
  it('袖子上的三道杠、衣身的横条纹和床单一个颜色：一道都不少，拿不准的缝留着', () => {
    const result = cut(sporty)
    expect(left(result, inner(striped, 1))).toBe(1)
    expect(left(result, inner(top(9)))).toBeGreaterThan(0.99)
    expect(left(result, gapOf(9))).toBeGreaterThan(0.9) // By its colour the sheet could be one more stripe. One tap settles it, see below.
  })
})

describe('抠图：在窄缝上点一下', { timeout: 30_000 }, () => {
  const whole = inner(top(9)), only = (result: CutoutResult, gone: Shape, stay: Shape) => {
    expect(left(result, gone)).toBeLessThan(0.1)
    expect(left(result, stay)).toBeGreaterThan(0.9)
    expect(left(result, whole)).toBeGreaterThan(0.99)
    expect(left(result, inner(striped, 1))).toBeGreaterThan(0.99)
  }
  it('点在缝里：整条缝去掉，另一条缝、两边的袖子和条纹都在', () => {
    for (const [x, y] of [[107, 330], [105, 350], [109, 300]]) only(cut(sporty, { marks: [mark(x!, y!)] }), onLeft(9), onRight(9))
    only(cut(sporty, { marks: [mark(253, 330)] }), onRight(9), onLeft(9))
  })
  it('手指偏了，点在缝边的袖子或衣身上：去掉的还是缝，不是袖子', () => {
    for (const [x, y] of [[96, 330], [98, 350], [100, 220], [122, 350]]) only(cut(sporty, { marks: [mark(x!, y!)] }), onLeft(9), onRight(9))
    for (const [x, y] of [[264, 330], [268, 350]]) only(cut(sporty, { marks: [mark(x!, y!)] }), onRight(9), onLeft(9))
  })
  it('缝里露出来的是别处看不到的颜色，点在缝边上也认得出', () => {
    const strange: Scene = { garment: top(9), cloth: () => NAVY, ground: (x, y) => gapOf(9)(x, y) ? [150, 122, 84] : SHEET }
    for (const x of [96, 100, 114, 118]) {
      const result = cut(strange, { marks: [mark(x, 330)] })
      expect(left(result, onLeft(9))).toBeLessThan(0.1)
      expect(left(result, onRight(9))).toBeGreaterThan(0.9)
      expect(left(result, whole)).toBeGreaterThan(0.99)
    }
  })
  it('两条缝各点一下，都去掉；再点已经去掉的地方，什么也不变', () => {
    const both = cut(sporty, { marks: [mark(107, 330), mark(253, 330)] }), again = cut(sporty, { marks: [mark(107, 330), mark(253, 330), mark(106, 340)] })
    expect(left(both, gapOf(9))).toBeLessThan(0.1)
    expect(left(both, whole)).toBeGreaterThan(0.99)
    expect(looks(again)).toEqual(looks(both))
  })
  it('自动去掉的缝，点“衣服”就回来；再点“背景”又去掉：听最后一下的', () => {
    const plain: Scene = { garment: top(8), cloth: () => NAVY, ground: () => SHEET, shade: dim(8) }, here: Shape = (x, y) => gapOf(8)(x, y) && x < 180 && y > 220
    const kept = cut(plain, { marks: [mark(107, 330, true)] }), gone = cut(plain, { marks: [mark(107, 330, true), mark(107, 330)] })
    expect(left(cut(plain), here)).toBeLessThan(0.1)
    expect(left(kept, here)).toBeGreaterThan(0.9)
    expect(left(kept, (x, y) => gapOf(8)(x, y) && x > 180 && y > 220)).toBeLessThan(0.1) // The other one is not touched.
    expect(left(gone, here)).toBeLessThan(0.1)
    expect(left(gone, inner(top(8)))).toBeGreaterThan(0.99)
  })
  it('粗横条的长袖，缝里的阴影和条纹交界处一个颜色：只去掉缝，不会顺着条纹割出一道道口子', () => {
    // Where two stripes meet, the camera mixes them to a row of grey, one pixel high, and the sheet looks just like that deep in the gap.
    const row = (x: number, y: number) => (y + (x <= 110 ? 5 : 0)) % 22, mixed: Shape = (x, y) => row(x, y) === 0 || row(x, y) === 8
    const breton: Scene = { garment: top(9), cloth: (x, y) => mixed(x, y) ? [96, 99, 108] : row(x, y) < 8 ? [36, 42, 62] : [208, 204, 194], ground: () => [168, 182, 190], shade: (x, y) => gapOf(9)(x, y) ? 0.6 : 1 }
    const near: Shape = (x, y) => mixed(x, y) && x > 74 && x < 146 && y > 180 && y < 370 && inner(top(9), 3)(x, y)
    for (const [x, y] of [[106, 330], [108, 280], [109, 230]]) {
      const after = cut(breton, { marks: [mark(x!, y!)] })
      expect(left(after, onLeft(9))).toBeLessThan(0.15)
      expect(left(after, near)).toBeGreaterThan(0.99)
      expect(left(after, inner(top(9), 3))).toBeGreaterThan(0.999)
    }
  })
  // Two spots in the seam between sleeve and body, one pixel wide and five and four long. The second is faint, less than two thirds sheet and the rest cloth.
  const peep: Shape = (x, y) => x === 110 && y >= 120 && y < 125, faint: Shape = (x, y) => x === 110 && y >= 134 && y < 138
  const seam: Scene = { garment: (x, y) => top(8)(x, y) && !peep(x, y), cloth: (x, y) => faint(x, y) ? [137, 140, 145] : NAVY, ground: () => SHEET, shade: (x, y) => peep(x, y) ? 0.8 : dim(8)!(x, y), seed: 8 }
  const beside: Shape = (x, y) => y > 116 && y < 142 && Math.abs(x - 110) >= 3 && Math.abs(x - 110) < 7
  it('缝尽头只剩几个像素的小白点：点它只去掉它自己，不会挖出手指大小的洞', () => {
    expect(left(cut(seam), (x, y) => peep(x, y) || faint(x, y))).toBe(1)
    for (const [x, y] of [[110, 122], [112, 122], [108, 121]]) {
      const after = cut(seam, { marks: [mark(x!, y!)] })
      expect(left(after, peep)).toBe(0)
      expect(left(after, faint)).toBe(1)
      expect(left(after, beside)).toBe(1)
    }
  })
  it('紧挨着的第二个白点，很淡：再点它，也只去掉它自己', () => {
    const after = cut(seam, { marks: [mark(110, 122), mark(110, 136)] })
    expect(left(after, (x, y) => peep(x, y) || faint(x, y))).toBe(0)
    expect(left(after, beside)).toBe(1)
  })
  it('点在衣架上，去掉的是整个衣架', () => {
    // It lies against the top and looks like nothing else in the photo.
    const hanger: Shape = (x, y) => (y > 38 && y <= 60 && x > 130 && x < 230) || (x > 174 && x < 186 && y > 14 && y <= 40)
    const hung: Scene = { garment: (x, y) => top(8)(x, y) || hanger(x, y), cloth: (x, y) => hanger(x, y) ? [116, 66, 30] : NAVY, ground: () => SHEET, shade: dim(8) }
    expect(left(cut(hung), hanger)).toBeGreaterThan(0.8)
    const after = cut(hung, { marks: [mark(150, 50)] })
    expect(left(after, hanger)).toBeLessThan(0.05)
    expect(left(after, inner(top(8), 3))).toBeGreaterThan(0.99)
  })
  // A piece of a rug under the hem, which looks like nothing else in the photo and stays at first. `spots` gives its colour from a pattern of soft spots, 0 to 1.
  const rug: Shape = (x, y) => y >= 400 && y < 452 && x > 118 && x < 244, grid = Array.from({ length: 1600 }, noise(77))
  const spot = (x: number, y: number) => { const at = (dx: number, dy: number) => grid[(Math.floor(y) + dy) % 40 * 40 + (Math.floor(x) + dx) % 40]!, fx = x % 1, fy = y % 1; return (at(0, 0) * (1 - fx) + at(1, 0) * fx) * (1 - fy) + (at(0, 1) * (1 - fx) + at(1, 1) * fx) * fy }
  const lying = (spots: (x: number, y: number) => Rgb): Scene => ({ garment: (x, y) => top(8)(x, y) || rug(x, y), cloth: (x, y) => rug(x, y) ? spots(x, y) : NAVY, ground: () => SHEET, shade: dim(8) })
  it('点在一块花地毯上：整块去掉，不是只去掉花纹里的一个斑点', () => {
    const scene = lying((x, y) => { const v = spot(x / 6, y / 6); return v > 0.78 ? [214, 206, 190] : v < 0.2 ? [58, 66, 88] : [128, 78, 44] })
    expect(left(cut(scene), rug)).toBeGreaterThan(0.9)
    for (const [x, y] of [[180, 425], [150, 445], [200, 440]]) {
      const after = cut(scene, { marks: [mark(x!, y!)] })
      expect(left(after, rug)).toBeLessThan(0.05)
      expect(left(after, inner(top(8), 3))).toBeGreaterThan(0.99)
    }
  })
  it('第一下只去掉了一小块，在旁边再点一下：剩下的一起去掉', () => {
    const scene = lying((x, y) => { const v = spot(x / 9, y / 5); return v > 0.6 ? [196, 178, 140] : v > 0.45 ? [120, 40, 34] : [92, 30, 30] }) // Light leaves, long and narrow like a gap.
    const once = cut(scene, { marks: [mark(180, 425)] }), twice = cut(scene, { marks: [mark(180, 425), mark(174, 430)] })
    expect(left(once, rug)).toBeGreaterThan(0.5)
    expect(left(twice, rug)).toBeLessThan(0.05)
    expect(left(twice, inner(top(8), 3))).toBeGreaterThan(0.99)
  })
  it('一下一下地点、撤销、再点，和一次全给的结果一样', () => {
    const image = photo(sporty), marks = [mark(107, 330), mark(180, 200, true), mark(256, 300), mark(107, 300, true), mark(105, 350)], other = photo({ ...sporty, seed: 8 })
    const steps = marks.map((_, n) => looks(cutout(image, { marks: marks.slice(0, n + 1) })))
    for (const n of [4, 2, 3, 1]) expect(looks(cutout(image, { marks: marks.slice(0, n) }))).toEqual(steps[n - 1]) // From what is remembered…
    for (const n of [5, 3]) { cutout(other); expect(looks(cutout(image, { marks: marks.slice(0, n) }))).toEqual(steps[n - 1]) } // …and worked out afresh.
  })
})
