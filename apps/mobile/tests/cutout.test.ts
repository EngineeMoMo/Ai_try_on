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
    expect(result.background.map((v) => Math.round(v / 10))).toEqual([21, 20, 16])
    expect(alphaAt(result, 1, 1)).toBe(0)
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

  it('手动指定背景色（点一下背景）：两种底色的照片里，指定的颜色被去掉', () => {
    const image = make(200, 240, (x, y) => shirt(x, y) ? [40, 60, 120] : x > 150 ? [120, 200, 120] : null, () => [250, 250, 250])
    const strict = cutout(image, { background: [120, 200, 120], tolerance: 40 })
    expect(strict.background).toEqual([120, 200, 120])
  })
})

describe('抠图：诚实地判断质量', () => {
  it('背景很杂时判为“差”并说明原因', () => {
    const rand = noise(3)
    const image = make(200, 240, (x, y) => shirt(x, y) ? [40, 60, 120] : null, () => [rand() * 255, rand() * 255, rand() * 255])
    const result = cutout(image)
    expect(result.quality).toBe('poor')
    expect(result.reason).toContain('背景')
  })
  it('衣服占满整张照片时判为“差”', () => {
    const result = cutout(make(120, 120, () => [60, 80, 140], () => [60, 80, 140]))
    expect(result.quality).toBe('poor')
  })
  it('衣服和背景颜色几乎一样时判为“差”，不会假装成功', () => {
    const result = cutout(make(200, 240, (x, y) => shirt(x, y) ? [236, 236, 236] : null, () => [240, 240, 240]))
    expect(result.quality).toBe('poor')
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
