import { describe, expect, it } from 'vitest'
import { minCut, separate, study } from '../src/domain/graphcut'

const noise = (seed: number) => () => { seed = (seed * 1664525 + 1013904223) % 4294967296; return seed / 4294967296 }

describe('最小割', () => {
  it('随机的小网格：结果和逐一试遍所有分法的最小代价一样', () => {
    const random = noise(17), W = 4, H = 3, stride = W + 2, count = stride * (H + 2)
    const ways = [[1, 0, 0], [0, 1, 2], [1, 1, 4], [-1, 1, 6]] as const
    for (let round = 0; round < 60; round++) {
      const net = new Int32Array(count), link = new Int32Array(count * 8), pairs: Array<[number, number, number]> = []
      const at = (x: number, y: number) => (y + 1) * stride + x + 1
      for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
        net[at(x, y)] = Math.round((random() - 0.5) * 40)
        for (const [dx, dy, d] of ways) {
          if (x + dx < 0 || x + dx >= W || y + dy >= H) continue
          const a = at(x, y), b = at(x + dx, y + dy), force = Math.round(random() * 14)
          link[a * 8 + d] = force; link[b * 8 + (d ^ 1)] = force; pairs.push([a, b, force])
        }
      }
      const cost = (garment: (i: number) => boolean) => {
        let sum = 0
        for (let i = 0; i < count; i++) if (net[i]) sum += garment(i) ? Math.max(0, -net[i]!) : Math.max(0, net[i]!)
        for (const [a, b, force] of pairs) if (garment(a) !== garment(b)) sum += force
        return sum
      }
      let least = Infinity
      for (let mask = 0; mask < 2 ** (W * H); mask++) least = Math.min(least, cost((i) => !!(mask >> ((Math.floor(i / stride) - 1) * W + (i % stride) - 1) & 1)))
      const cut = minCut(stride, net.slice(), link.slice())
      expect(cost((i) => cut[i] === 1)).toBe(least)
    }
  })
})

describe('分开衣服和背景', () => {
  const W = 90, H = 120, inPatch = (x: number, y: number) => x >= 38 && x < 52 && y >= 50 && y < 70
  /** A red shape on two-coloured boards, with a grey patch in the middle that could be either, and a smaller one of the same grey below. */
  const scene = () => {
    const random = noise(5), data = new Uint8ClampedArray(W * H * 4), rim = new Uint8Array(W * H)
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      const shape = x >= 25 && x < 65 && y >= 25 && y < 95, patch = inPatch(x, y) || (x >= 40 && x < 50 && y >= 80 && y < 88)
      const colour = patch ? [120, 120, 120] : shape ? [190, 40, 50] : y % 24 < 12 ? [205, 170, 130] : [170, 130, 90]
      const shade = (random() - 0.5) * 8
      data.set([colour[0]! + shade, colour[1]! + shade, colour[2]! + shade, 255], (y * W + x) * 4)
      rim[y * W + x] = x < 3 || y < 3 || x >= W - 3 || y >= H - 3 ? 1 : 0
    }
    return { data, rim }
  }
  /** The middle of the larger patch, as somebody would tap it. */
  const spot = Array.from({ length: 48 }, (_, n) => (56 + Math.floor(n / 6)) * W + 42 + n % 6)
  const look = (side: Uint8Array, ...places: Array<[number, number]>) => places.map(([x, y]) => side[y * W + x])

  it('只知道四周是背景，也能沿着衣服的轮廓分开', () => {
    const { data, rim } = scene(), { side, doubtful } = separate(study(data, W, H, rim))
    let wrong = 0
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) if (side[y * W + x] !== (x >= 25 && x < 65 && y >= 25 && y < 95 ? 1 : 0)) wrong++
    expect(wrong).toBeLessThan(W * H * 0.01)
    expect(doubtful).toBe(false)
  })

  it('点到的地方一定听你的，和它一样颜色的邻居也跟着走，别处不动', () => {
    const { data, rim } = scene(), { side } = separate(study(data, W, H, rim), 0, [{ keep: false, pixels: spot }])
    expect(look(side, [45, 60], [40, 53], [50, 67])).toEqual([0, 0, 0])
    expect(look(side, [30, 60], [60, 60], [45, 30], [45, 84])).toEqual([1, 1, 1, 1])
  })

  it('同一个地方点两次，后一次算数', () => {
    const { data, rim } = scene(), photo = study(data, W, H, rim), places: Array<[number, number]> = [[45, 60], [40, 53], [50, 67], [30, 60]]
    expect(look(separate(photo, 0, [{ keep: false, pixels: spot }, { keep: true, pixels: spot }]).side, ...places)).toEqual([1, 1, 1, 1])
    expect(look(separate(photo, 0, [{ keep: true, pixels: spot }, { keep: false, pixels: spot }]).side, ...places)).toEqual([0, 0, 0, 1])
  })
})
