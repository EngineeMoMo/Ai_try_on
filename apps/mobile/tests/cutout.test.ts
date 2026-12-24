import { describe, expect, it } from 'vitest'
import { cutout, fitWithin, toLab, type Rgb, type RgbaImage } from '../src/domain/cutout'

const make = (width: number, height: number, paint: (x: number, y: number) => Rgb | null, backdrop: (x: number, y: number) => Rgb): RgbaImage => {
  const data = new Uint8ClampedArray(width * height * 4)
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const [r, g, b] = paint(x, y) ?? backdrop(x, y)
    const i = (y * width + x) * 4
    data[i] = r; data[i + 1] = g; data[i + 2] = b; data[i + 3] = 255
  }
  return { data, width, height }
}
const white = (): Rgb => [250, 250, 250]
const alphaAt = (r: ReturnType<typeof cutout>, x: number, y: number) => r.rgba[(y * r.width + x) * 4 + 3]!
/** How well the result agrees with the true shape: 1 is exact, 0 has nothing in common (shared area divided by the area of both together). */
const agreement = (r: ReturnType<typeof cutout>, width: number, height: number, shape: (x: number, y: number) => boolean): number => {
  let shared = 0, either = 0
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const inside = x >= r.x && y >= r.y && x < r.x + r.width && y < r.y + r.height && alphaAt(r, x - r.x, y - r.y) > 127
    if (inside && shape(x, y)) shared++
    if (inside || shape(x, y)) either++
  }
  return either ? shared / either : 0
}
/** Seeded noise so tests are repeatable. */
const noise = (seed: number) => () => { seed = (seed * 1664525 + 1013904223) % 4294967296; return seed / 4294967296 }

// A T-shirt-ish shape: body plus two sleeves, centred in a 200 x 240 frame.
const shirt = (x: number, y: number): boolean => (x > 60 && x < 140 && y > 50 && y < 200) || (x > 30 && x < 170 && y > 50 && y < 90)

describe('抠图：背景估计与去除', () => {
  it('白底上的深色衣服：衣服保留，四角透明，裁剪到衣服范围，质量良好', () => {
    const image = make(200, 240, (x, y) => shirt(x, y) ? [40, 60, 120] : null, white)
    const result = cutout(image)
    expect(result.quality).toBe('good')
    expect(result.reason).toBe('')
    expect(alphaAt(result, Math.floor(result.width / 2), Math.floor(result.height / 2))).toBe(255)
    expect([alphaAt(result, 0, 0), alphaAt(result, result.width - 1, 0), alphaAt(result, 0, result.height - 1), alphaAt(result, result.width - 1, result.height - 1)]).toEqual([0, 0, 0, 0])
    expect(result.width).toBeLessThan(160); expect(result.height).toBeLessThan(180) // 140 x 150 garment plus margin.
    expect(result.foreground).toBeGreaterThan(0.2); expect(result.foreground).toBeLessThan(0.45)
  })

  it('有渐变和噪点的浅灰背景（像床单、墙面）也能去掉', () => {
    const rand = noise(7)
    const image = make(240, 280, (x, y) => shirt(x * 0.85, y * 0.85) ? [150, 40, 50] : null, (x, y) => { const v = 215 + (y / 280) * 20 + (rand() - 0.5) * 8; return [v, v - 2, v - 4] })
    const result = cutout(image)
    expect(result.quality).not.toBe('poor')
    expect(alphaAt(result, Math.floor(result.width / 2), Math.floor(result.height / 2))).toBe(255)
    expect(alphaAt(result, 1, 1)).toBe(0)
  })

  it('彩色背景（米色桌面）上的深色衣服', () => {
    const image = make(200, 240, (x, y) => shirt(x, y) ? [30, 70, 60] : null, () => [214, 196, 160])
    const result = cutout(image)
    expect(result.quality).toBe('good')
    expect(alphaAt(result, 1, 1)).toBe(0)
    expect(agreement(result, 200, 240, shirt)).toBeGreaterThan(0.94)
  })

  it('浅色衣服放在白底上，轮廓是灰线：衣服里面不会被挖空', () => {
    const outline = (x: number, y: number) => {
      if (!shirt(x, y)) return null
      const edge = !shirt(x - 2, y) || !shirt(x + 2, y) || !shirt(x, y - 2) || !shirt(x, y + 2)
      return edge ? [170, 170, 175] as Rgb : [252, 252, 252] as Rgb
    }
    const result = cutout(make(200, 240, outline, white))
    expect(alphaAt(result, Math.floor(result.width / 2), Math.floor(result.height / 2))).toBe(255)
    expect(result.foreground).toBeGreaterThan(0.25)
  })

  it('包带这样的封闭小空洞会被挖掉，主体保留', () => {
    // A bag body with a handle: a ring whose centre shows the backdrop.
    const bag = (x: number, y: number): Rgb | null => {
      if (x > 50 && x < 150 && y > 110 && y < 210) return [120, 80, 50]
      const d = Math.hypot(x - 100, y - 100)
      return d < 42 && d > 28 && y < 112 ? [120, 80, 50] : null
    }
    const result = cutout(make(200, 240, bag, white))
    // The hole sits between the handle and the bag body, in the middle of the cropped image.
    const cx = Math.round(result.width / 2), top = Math.round(result.height * 0.2)
    expect(alphaAt(result, cx, top)).toBe(0)
    expect(alphaAt(result, cx, result.height - 5)).toBe(255)
  })

  it('一双鞋（两个分开的部分）都保留，灰尘小点被去掉', () => {
    const shoes = (x: number, y: number): Rgb | null => ((x > 30 && x < 90 && y > 110 && y < 150) || (x > 110 && x < 170 && y > 110 && y < 150)) ? [230, 230, 235] : (x > 10 && x < 13 && y > 10 && y < 13) ? [0, 0, 0] : null
    const result = cutout(make(200, 240, (x, y) => { const c = shoes(x, y); return c }, () => [60, 60, 70]))
    expect(result.width).toBeGreaterThan(130) // Both shoes kept: the crop spans both.
    expect(result.width).toBeLessThan(150)    // The dust speck in the corner is not part of it.
  })
})

describe('抠图：真实房间里的背景', () => {
  /** A floor of boards: each with its own brown, a dark gap between two, and some grain. */
  const boards = (seed: number) => {
    const rand = noise(seed), shade = Array.from({ length: 40 }, () => rand() * 34 - 17)
    return (x: number, y: number): Rgb => {
      const row = Math.floor(y / 17), v = y % 17 === 0 ? -48 : shade[(row * 3 + Math.floor((x + row * 41) / 90)) % 40]! + (rand() - 0.5) * 12
      return [186 + v, 146 + v, 102 + v]
    }
  }
  it('木地板：深浅不一的木板和缝都去掉，衣服完整', () => {
    const result = cutout(make(200, 240, (x, y) => shirt(x, y) ? [52, 74, 128] : null, boards(4)))
    expect(agreement(result, 200, 240, shirt)).toBeGreaterThan(0.93)
    expect(result.quality).toBe('good')
  })
  it('两条裤腿之间的地板也去掉', () => {
    const trousers = (x: number, y: number) => y > 30 && y < 215 && ((x > 55 && x < 92 + (y < 70 ? 30 : 0)) || (x > 108 && x < 146))
    const result = cutout(make(200, 240, (x, y) => trousers(x, y) ? [40, 42, 50] : null, boards(9)))
    expect(agreement(result, 200, 240, trousers)).toBeGreaterThan(0.92)
  })
  it('袖子伸到照片边上：袖子保留，直到照片边缘', () => {
    const wide = (x: number, y: number) => (x > 60 && x < 140 && y > 50 && y < 200) || (y > 60 && y < 95)
    const result = cutout(make(200, 240, (x, y) => wide(x, y) ? [150, 40, 60] : null, boards(2)))
    expect(agreement(result, 200, 240, wide)).toBeGreaterThan(0.92)
    expect(result.width).toBeGreaterThan(196)
  })
  /** So close up that both sleeves and the hem run off the photo, and most of its edge shows the garment. */
  const large = (x: number, y: number) => (x > 38 && x < 162 && y > 22) || (y > 34 && y < 112)
  const closeUp = (colour: (x: number, y: number) => Rgb) => {
    const rand = noise(54)
    return make(200, 240, (x, y) => { if (!large(x, y)) return null; const v = (rand() - 0.5) * 10, [r, g, b] = colour(x, y); return [r + v, g + v, b + v] }, boards(4))
  }
  it('拍得很近，两只袖子和下摆都伸出画面：整件衣服都在，并提醒边上可能不完整', () => {
    const result = cutout(closeUp(() => [92, 104, 120]))
    expect(agreement(result, 200, 240, large)).toBeGreaterThan(0.95)
    expect(result.quality).toBe('fair')
    expect(result.reason).toContain('照片边缘')
  })
  it('有两种差别很大的分法都说得通：判为“差”，不拿猜的结果当真；点过之后听你的', () => {
    const striped = () => closeUp((_, y) => Math.floor(y / 9) % 2 ? [238, 236, 230] : [44, 52, 84])
    const result = cutout(striped())
    expect(agreement(result, 200, 240, large)).toBeLessThan(0.9) // Only some of the stripes…
    expect(result.quality).toBe('poor') // …and it says so.
    expect(result.reason).toContain('很难分开')
    expect(cutout(striped(), { marks: [{ x: 0.5, y: 0.5, keep: true }] }).reason).not.toContain('很难分开')
  })
})

describe('抠图：点一下照片来纠正', () => {
  // A dark tile that touches the garment and does not go on to the edge of the photo: nothing tells it from a part of the garment.
  const tile = (x: number, y: number) => x > 90 && x < 122 && y > 22 && y <= 50
  const withTile = () => make(200, 240, (x, y) => shirt(x, y) ? [225, 228, 232] : tile(x, y) ? [38, 24, 20] : null, () => [150, 112, 84])
  it('点一下残留的背景，它就去掉，衣服不受影响', () => {
    const before = cutout(withTile()), after = cutout(withTile(), { marks: [{ x: 106 / 200, y: 34 / 240, keep: false }] })
    expect(agreement(before, 200, 240, (x, y) => shirt(x, y) || tile(x, y))).toBeGreaterThan(0.93) // The tile stayed…
    expect(agreement(after, 200, 240, shirt)).toBeGreaterThan(0.94) // …until somebody pointed at it.
  })
  it('点一下被误删的部分，它就回来', () => {
    // The left sleeve lies in full light and has the colour of the wall; only a faint line shows where it ends.
    const sleeve = (x: number, y: number) => x > 30 && x <= 60 && y > 50 && y < 90
    const paint = (x: number, y: number): Rgb | null => {
      if (sleeve(x, y)) return x < 32 || y < 52 || y > 88 ? [212, 209, 203] : [225, 222, 216]
      return shirt(x, y) ? [120, 92, 70] : null
    }
    const image = () => { const rand = noise(8); return make(200, 240, paint, () => { const v = (rand() - 0.5) * 5; return [226 + v, 223 + v, 217 + v] }) }
    const before = cutout(image()), after = cutout(image(), { marks: [{ x: 46 / 200, y: 70 / 240, keep: true }] })
    const visible = (r: ReturnType<typeof cutout>) => { let n = 0; for (let y = 56; y < 85; y++) for (let x = 36; x < 58; x++) if (x >= r.x && y >= r.y && x < r.x + r.width && y < r.y + r.height && alphaAt(r, x - r.x, y - r.y) > 127) n++; return n / (29 * 22) }
    expect(visible(before)).toBeLessThan(0.2)
    expect(visible(after)).toBeGreaterThan(0.95)
    expect(agreement(after, 200, 240, shirt)).toBeGreaterThan(0.9)
  })
  it('同一张照片反复调整，每次都从原照片算起；照片换了就重新看', () => {
    const image = withTile(), marks = [{ x: 106 / 200, y: 34 / 240, keep: false }], first = cutout(image)
    const marked = cutout(image, { marks }), pushed = cutout(image, { tolerance: 100 }), again = cutout(image)
    expect(marked.foreground).toBeLessThan(first.foreground - 0.01)
    expect(pushed.quality).not.toBe('poor')
    expect(again).toEqual(first)
    for (let i = 0; i < image.data.length; i += 4) image.data.set([250, 250, 250], i) // The same array, another picture.
    expect(cutout(image).quality).toBe('poor')
  })
  it('点在一个封闭的小洞里，洞被挖掉；点在一个分开的小零件上，它留下', () => {
    const hole = (x: number, y: number) => Math.hypot(x - 100, y - 120) < 6, button = (x: number, y: number) => x > 170 && x < 178 && y > 200 && y < 208
    const image = () => make(200, 240, (x, y) => hole(x, y) ? null : shirt(x, y) || button(x, y) ? [40, 60, 120] : null, white)
    const at = (r: ReturnType<typeof cutout>, x: number, y: number) => x < r.x || y < r.y || x >= r.x + r.width || y >= r.y + r.height ? 0 : alphaAt(r, x - r.x, y - r.y)
    const plain = cutout(image()), marked = cutout(image(), { marks: [{ x: 100 / 200, y: 120 / 240, keep: false }, { x: 174 / 200, y: 204 / 240, keep: true }] })
    expect([at(plain, 100, 120), at(plain, 174, 204)]).toEqual([255, 0])
    expect([at(marked, 100, 120), at(marked, 174, 204)]).toEqual([0, 255])
  })
})

describe('抠图：诚实地判断质量', () => {
  it('背景和衣服都很杂、颜色一样时：要么真的抠对了，要么不判“良好”并说明原因', () => {
    const rand = noise(3)
    const result = cutout(make(200, 240, () => null, () => [rand() * 255, rand() * 255, rand() * 255]))
    expect(result.quality).not.toBe('good')
    expect(result.reason).toContain('背景')
  })
  it('衣服占满整张照片时判为“差”', () => {
    const result = cutout(make(120, 120, () => [60, 80, 140], () => [60, 80, 140]))
    expect(result.quality).toBe('poor')
  })
  it('衣服和背景颜色几乎一样时不判“良好”，提醒对照原照片，即使这次抠对了', () => {
    const rand = noise(6)
    const result = cutout(make(200, 240, (x, y) => shirt(x, y) ? [232, 232, 231] : null, () => { const v = (rand() - 0.5) * 6; return [240 + v, 240 + v, 239 + v] }))
    expect(result.quality).not.toBe('good')
    expect(result.reason).toContain('颜色')
  })
  it('衣服贴着照片边缘（被裁掉了）判为“差”或“一般”，不判良好', () => {
    const cropped = (x: number, y: number): Rgb | null => y > 20 && x > 10 ? [40, 60, 120] : null
    expect(cutout(make(200, 240, cropped, white)).quality).not.toBe('good')
  })
})

describe('抠图：边缘与效率', () => {
  it('半透明的边缘去掉了白色底色：深色衣服的边缘不会留一圈白边', () => {
    const result = cutout(make(200, 240, (x, y) => shirt(x, y) ? [20, 30, 90] : null, white))
    let brightest = 0
    for (let i = 0; i < result.width * result.height; i++) {
      const a = result.rgba[i * 4 + 3]!
      if (a > 20) brightest = Math.max(brightest, result.rgba[i * 4]! + result.rgba[i * 4 + 1]! + result.rgba[i * 4 + 2]!)
    }
    expect(brightest).toBeLessThan(3 * 120) // Edge pixels stay close to the garment colour.
  })
  it('640 x 640 的照片在预算内完成', () => {
    const image = make(640, 640, (x, y) => (x > 140 && x < 500 && y > 100 && y < 560) ? [50, 80, 130] : null, white)
    const t = performance.now()
    const result = cutout(image)
    expect(performance.now() - t).toBeLessThan(3000)
    expect(result.quality).toBe('good')
  })
  it('力度调到头也不会把整件衣服去掉：和背景颜色接近的衣服只损失边缘', () => {
    const rand = noise(12)
    const image = make(200, 240, (x, y) => { if (!shirt(x, y)) return null; const v = (rand() - 0.5) * 26; return [196 + v, 184 + v, 168 + v] }, (_, y) => { const v = (rand() - 0.5) * 8 + y / 12; return [206 + v, 199 + v, 188 + v] })
    const kept = [0, 50, 100].map((tolerance) => cutout(image, { tolerance }).foreground)
    expect(kept[2]).toBeGreaterThan(kept[1]! * 0.6)
    expect(kept[0]).toBeLessThan(kept[1]! * 1.6)
    expect(kept[0]).toBeGreaterThanOrEqual(kept[1]!); expect(kept[1]).toBeGreaterThanOrEqual(kept[2]!)
  })
  it('容差越大去掉的越多：渐变的柔和阴影在高容差下被去掉，低容差下保留', () => {
    // A soft shadow fading from the backdrop colour down to mid grey, as under a garment lying on a sheet.
    const soft = (x: number, y: number): Rgb | null => shirt(x, y) ? [40, 60, 120] : (x > 135 && x < 195 && y > 90 && y < 210) ? (() => { const v = 250 - (x - 135) * 1.1; return [v, v, v] as Rgb })() : null
    const image = make(200, 240, soft, white)
    const strict = cutout(image, { tolerance: 5 }), loose = cutout(image, { tolerance: 90 })
    expect(strict.foreground).toBeGreaterThan(loose.foreground)
  })
})

describe('颜色工具', () => {
  it('Lab：白色约 L=100，黑色约 0，相近的颜色距离小', () => {
    expect(toLab(255, 255, 255)[0]).toBeCloseTo(100, 0)
    expect(toLab(0, 0, 0)[0]).toBeCloseTo(0, 0)
    const [l1, a1, b1] = toLab(250, 250, 250), [l2, a2, b2] = toLab(240, 240, 240)
    expect(Math.hypot(l1 - l2, a1 - a2, b1 - b2)).toBeLessThan(6)
  })
  it('缩放只缩小不放大，保持比例', () => {
    expect(fitWithin(4000, 3000, 640)).toEqual({ width: 640, height: 480 })
    expect(fitWithin(300, 200, 640)).toEqual({ width: 300, height: 200 })
  })
})

describe('抠图：浅色条纹衣服放在浅色背景上（真实照片里最容易出错的情况）', () => {
  // Pale blue and near-white stripes, a mid-blue outline, on a light grey sheet with noise: the case a plain colour match gets wrong.
  const striped = (x: number, y: number): Rgb | null => {
    if (!shirt(x, y)) return null
    const edge = !shirt(x - 3, y) || !shirt(x + 3, y) || !shirt(x, y - 3) || !shirt(x, y + 3)
    if (edge) return [140, 165, 195]
    return Math.floor(x / 5) % 2 === 0 ? [146, 171, 200] : [236, 241, 248]
  }
  it('整件衣服保留（包括浅色条纹），不会只剩深色条纹', () => {
    const rand = noise(11)
    const image = make(200, 240, striped, (x, y) => { const v = 224 + (y / 240) * 8 + (rand() - 0.5) * 6; return [v, v - 2, v - 7] })
    const result = cutout(image)
    let shirtPixels = 0
    for (let y = 0; y < 240; y++) for (let x = 0; x < 200; x++) if (shirt(x, y)) shirtPixels++
    const keptPixels = result.foreground * 200 * 240
    expect(keptPixels / shirtPixels).toBeGreaterThan(0.88)
    expect(keptPixels / shirtPixels).toBeLessThan(1.15)
    expect(result.quality).not.toBe('poor')
  })
  it('只抠出一小部分时，质量判为“差”，而不是“良好”', () => {
    // A garment whose pixels are almost exactly the backdrop colour with a few dark threads: nothing solid to keep.
    const ghost = (x: number, y: number): Rgb | null => shirt(x, y) && (x + y) % 23 === 0 ? [60, 70, 100] : null
    expect(cutout(make(200, 240, ghost, white)).quality).toBe('poor')
  })
})

describe('抠图：衣服里面的浅色部分（领口、浅色印花）不会被当成洞', () => {
  it('领口是接近背景的浅蓝色，但和背景不是同一种颜色：保留', () => {
    const collar = (x: number, y: number): Rgb | null => {
      if (!shirt(x, y)) return null
      return x > 85 && x < 115 && y > 52 && y < 80 ? [210, 222, 236] : [90, 110, 160]
    }
    const rand = noise(5)
    const result = cutout(make(200, 240, collar, () => { const v = 226 + (rand() - 0.5) * 6; return [v, v - 2, v - 8] }))
    // Find the collar in the cropped image and make sure it is opaque.
    const cx = Math.round(100 - (result.width < 200 ? (200 - result.width) / 2 : 0)), cy = 12
    let opaque = 0, count = 0
    for (let y = cy; y < cy + 12; y++) for (let x = cx - 8; x < cx + 8; x++) { count++; if (alphaAt(result, Math.max(0, Math.min(result.width - 1, x)), Math.min(result.height - 1, y)) > 200) opaque++ }
    expect(opaque / count).toBeGreaterThan(0.9)
  })
})
