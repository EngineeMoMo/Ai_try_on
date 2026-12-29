import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Category, MediaAsset } from '../src/domain/schema'
import { layFlat } from '../src/domain/flatlay'
import { PICTURE, fitInside, pictureFileName, placePieces } from '../src/domain/lookPicture'
import { canSharePicture, drawLook, savePicture, sharePicture, type LookPiece } from '../src/platform/lookPicture'
import { PALETTE } from '../src/styles/palette'

const source = (file: string) => readFileSync(fileURLToPath(new URL(`../src/${file}`, import.meta.url)), 'utf8')
const asset = (id: string, over: Partial<MediaAsset> = {}): MediaAsset => ({ id, kind: 'garment', storage: 'bundled', path: `/static/catalog/${id}.webp`, mime: 'image/webp', size: 1, name: id, createdAt: '2026-12-29T00:00:00.000Z', ...over })

describe('搭配图：每件衣服放在哪', () => {
  it('图片和页面上那块板一个形状', () => {
    expect(PICTURE.width / PICTURE.height).toBeCloseTo(1.12, 2)
    expect(source('components/OutfitBoard.vue')).toContain('aspect-ratio: 1.12;')
    // The place the sheet keeps free for the picture has its shape too.
    expect(source('components/ShareLookSheet.vue')).toContain(`aspect-ratio: ${PICTURE.width} / ${PICTURE.height};`)
  })
  it('位置就是板上的位置，换算成像素；都在图片里面，互相不压着', () => {
    const categories: Category[] = ['outerwear', 'tops', 'bottoms', 'shoes', 'bags', 'accessories']
    const places = placePieces(categories), boxes = layFlat(categories)
    expect(places).toHaveLength(6)
    places.forEach((place, index) => {
      expect(place.x).toBeCloseTo(boxes[index]!.left * 14.4, 6); expect(place.y).toBeCloseTo(boxes[index]!.top * 12.86, 6)
      expect(place.width).toBeCloseTo(boxes[index]!.width * 14.4, 6); expect(place.height).toBeCloseTo(boxes[index]!.height * 12.86, 6)
      expect(place.x).toBeGreaterThanOrEqual(0); expect(place.y).toBeGreaterThanOrEqual(0)
      expect(place.x + place.width).toBeLessThanOrEqual(PICTURE.width); expect(place.y + place.height).toBeLessThanOrEqual(PICTURE.height)
    })
    for (const [i, a] of places.entries()) for (const b of places.slice(i + 1)) {
      const apart = a.x + a.width <= b.x + 1e-6 || b.x + b.width <= a.x + 1e-6 || a.y + a.height <= b.y + 1e-6 || b.y + b.height <= a.y + 1e-6
      expect(apart).toBe(true)
    }
    expect(placePieces([])).toEqual([])
  })
  it('照片整张放进格子里，居中，不变形', () => {
    const box = { x: 100, y: 50, width: 400, height: 600 }
    expect(fitInside(box, 800, 400)).toEqual({ x: 100, y: 250, width: 400, height: 200 })
    expect(fitInside(box, 300, 900)).toEqual({ x: 200, y: 50, width: 200, height: 600 })
    expect(fitInside(box, 40, 60)).toEqual({ x: 100, y: 50, width: 400, height: 600 }) // A small picture is made larger, as on the board.
    expect(fitInside(box, 0, 10)).toEqual({ x: 300, y: 350, width: 0, height: 0 })
  })
})

describe('搭配图：文件名', () => {
  it('用搭配的名字；还没起名字的用日期', () => {
    expect(pictureFileName('周一上班', '2026-12-29')).toBe('周一上班.jpg')
    expect(pictureFileName('', '2026-12-29')).toBe('搭配-2026-12-29.jpg')
    expect(pictureFileName('   ', '2026-12-29')).toBe('搭配-2026-12-29.jpg')
  })
  it('文件名里不能有的符号换成空格，两头的点和空格去掉', () => {
    expect(pictureFileName('上班/见客户: "正式"?', '2026-12-29')).toBe('上班 见客户 正式.jpg')
    expect(pictureFileName('a\\b*c<d>e|f', '2026-12-29')).toBe('a b c d e f.jpg')
    expect(pictureFileName('第一行\n第二行\t完', '2026-12-29')).toBe('第一行 第二行 完.jpg')
    expect(pictureFileName('..周末. .', '2026-12-29')).toBe('周末.jpg')
    expect(pictureFileName('...', '2026-12-29')).toBe('搭配-2026-12-29.jpg')
    expect(pictureFileName('///', '2026-12-29')).toBe('搭配-2026-12-29.jpg')
  })
  it('太长的截到 40 个字，表情符号不会被截成半个，截完结尾不留点和空格', () => {
    expect(pictureFileName('衣'.repeat(60), '2026-12-29')).toBe(`${'衣'.repeat(40)}.jpg`)
    expect(pictureFileName(`${'衣'.repeat(39)}👗👗`, '2026-12-29')).toBe(`${'衣'.repeat(39)}👗.jpg`)
    expect(pictureFileName(`${'衣'.repeat(39)}. 后面还有`, '2026-12-29')).toBe(`${'衣'.repeat(39)}.jpg`)
  })
})

/** A canvas that writes down what is drawn on it, in order. */
function sheet(unpacked: Record<string, { width: number, height: number } | 'broken'>) {
  const drawn: string[] = [], closed: string[] = []
  const state = { fillStyle: '', font: '', textAlign: '', textBaseline: '', globalCompositeOperation: 'source-over', imageSmoothingQuality: 'low' }
  const context = {
    ...state,
    fillRect(x: number, y: number, w: number, h: number) { drawn.push(`fill ${this.fillStyle} ${x},${y} ${w}x${h}`) },
    drawImage(image: { id: string }, x: number, y: number, w: number, h: number) { drawn.push(`image ${image.id} ${this.globalCompositeOperation} ${Math.round(x)},${Math.round(y)} ${Math.round(w)}x${Math.round(h)}`) },
    measureText: (text: string) => ({ width: Array.from(text).length * 30 }),
    fillText(text: string, x: number, y: number) { drawn.push(`text ${text} ${this.fillStyle} ${this.textAlign} ${Math.round(x)},${Math.round(y)}`) },
  }
  const made = new Blob(['picture'], { type: 'image/jpeg' })
  const canvas = { width: 0, height: 0, getContext: (kind: string) => kind === '2d' ? context : null, toBlob: (done: (blob: Blob | null) => void, type: string, quality: number) => { drawn.push(`write ${type} ${quality} ${canvas.width}x${canvas.height}`); done(made) } }
  vi.stubGlobal('document', { createElement: (tag: string) => { if (tag !== 'canvas') throw new Error(`unexpected <${tag}>`); return canvas } })
  // A picture that ships with the app is fetched from its address; the last part of the address says here which one it is.
  vi.stubGlobal('fetch', async (path: string) => ({ ok: !path.includes('gone'), blob: async () => new Blob([path.split('/').pop()!.replace('.webp', '')]) }))
  vi.stubGlobal('createImageBitmap', async (blob: Blob) => {
    const id = await blob.text(), size = unpacked[id]
    if (!size || size === 'broken') throw new Error('cannot decode')
    return { id, ...size, close: () => { closed.push(id) } }
  })
  return { drawn, closed, context, made }
}

describe('搭配图：画出来', () => {
  afterEach(() => { vi.unstubAllGlobals() })

  it('先铺浅色的底，再按顺序把每件衣服画在它的位置上；有背景的照片叠上去，抠好的直接放', async () => {
    const page = sheet({ coat: { width: 600, height: 900 }, jeans: { width: 900, height: 600 }, shoes: { width: 500, height: 500 } })
    const pieces: LookPiece[] = [
      { category: 'outerwear', name: '风衣', picture: asset('coat'), photo: true },
      { category: 'bottoms', name: '牛仔裤', picture: asset('jeans'), photo: false },
      { category: 'shoes', name: '小白鞋', picture: asset('shoes'), photo: true },
    ]
    const picture = await drawLook(pieces)
    expect(picture).toBe(page.made)
    const places = placePieces(['outerwear', 'bottoms', 'shoes'])
    const where = (at: number, width: number, height: number) => { const r = fitInside(places[at]!, width, height); return `${Math.round(r.x)},${Math.round(r.y)} ${Math.round(r.width)}x${Math.round(r.height)}` }
    expect(page.drawn).toEqual([
      `fill ${PALETTE.tile} 0,0 1440x1286`,
      `image coat multiply ${where(0, 600, 900)}`,
      `image jeans source-over ${where(1, 900, 600)}`,
      `image shoes multiply ${where(2, 500, 500)}`,
      'write image/jpeg 0.92 1440x1286',
    ])
    expect(page.context.imageSmoothingQuality).toBe('high')
    expect(page.context.globalCompositeOperation).toBe('source-over') // What is drawn next is not multiplied by accident.
    expect(page.closed).toEqual(['coat', 'jeans', 'shoes']) // Every unpacked photo is let go of again.
  })

  it('没有照片、照片丢了或打不开的衣服，在它的位置上写名字，其余的照常画', async () => {
    const page = sheet({ tee: { width: 400, height: 400 }, torn: 'broken' })
    const picture = await drawLook([
      { category: 'tops', name: '白T恤', picture: asset('tee'), photo: false },
      { category: 'bottoms', name: '没拍照的裤子', photo: true },
      { category: 'shoes', name: '照片丢了的鞋', picture: asset('gone'), photo: true },
      { category: 'bags', name: '打不开的包', picture: asset('torn'), photo: true },
    ])
    expect(picture).toBe(page.made)
    const places = placePieces(['tops', 'bottoms', 'shoes', 'bags']), middle = (at: number) => `${Math.round(places[at]!.x + places[at]!.width / 2)},${Math.round(places[at]!.y + places[at]!.height / 2)}`
    expect(page.drawn[1]).toMatch(/^image tee source-over /)
    expect(page.drawn.slice(2, 5)).toEqual([
      `text 没拍照的裤子 ${PALETTE.muted} center ${middle(1)}`,
      `text 照片丢了的鞋 ${PALETTE.muted} center ${middle(2)}`,
      `text 打不开的包 ${PALETTE.muted} center ${middle(3)}`,
    ])
    expect(page.closed).toEqual(['tee'])
  })

  it('名字比格子宽就截短，后面加省略号', async () => {
    const page = sheet({})
    await drawLook([{ category: 'accessories', name: '一条名字特别特别特别特别特别长的围巾', photo: true }])
    const width = placePieces(['accessories'])[0]!.width, text = page.drawn[1]!.split(' ')[1]!
    expect(text.endsWith('…')).toBe(true)
    expect(Array.from(text).length * 30).toBeLessThanOrEqual(width)
    expect(Array.from(text).length * 30 + 30).toBeGreaterThan(width) // Not shorter than it has to be.
    expect('一条名字特别特别特别特别特别长的围巾'.startsWith(text.slice(0, -1))).toBe(true)
  })

  it('一件衣服都没有：一张空的底', async () => {
    const page = sheet({})
    await drawLook([])
    expect(page.drawn).toEqual([`fill ${PALETTE.tile} 0,0 1440x1286`, 'write image/jpeg 0.92 1440x1286'])
  })

  it('浏览器画不了：说清楚，不给一张坏图', async () => {
    vi.stubGlobal('document', { createElement: () => ({ width: 0, height: 0, getContext: () => null }) })
    await expect(drawLook([])).rejects.toThrow('此浏览器无法处理图片。')
    vi.stubGlobal('document', { createElement: () => ({ width: 0, height: 0, getContext: () => ({ fillRect: () => undefined }), toBlob: (done: (blob: Blob | null) => void) => done(null) }) })
    await expect(drawLook([])).rejects.toThrow('图片处理失败。')
  })
})

describe('搭配图：交给系统分享，或者保存', () => {
  afterEach(() => { vi.unstubAllGlobals() })

  it('浏览器能把图片文件交给别的应用，才显示“分享”', () => {
    vi.stubGlobal('navigator', {})
    expect(canSharePicture()).toBe(false)
    vi.stubGlobal('navigator', { share: async () => undefined }) // Shares links only (an older browser).
    expect(canSharePicture()).toBe(false)
    const asked: { files?: File[] }[] = []
    vi.stubGlobal('navigator', { share: async () => undefined, canShare: (data: { files?: File[] }) => { asked.push(data); return true } })
    expect(canSharePicture()).toBe(true)
    expect(asked[0]!.files![0]!.type).toBe('image/jpeg')
    vi.stubGlobal('navigator', { share: async () => undefined, canShare: () => false }) // Text and links, but no files.
    expect(canSharePicture()).toBe(false)
    vi.stubGlobal('navigator', { share: async () => undefined, canShare: () => { throw new TypeError('no') } })
    expect(canSharePicture()).toBe(false)
  })

  it('分享：把图片作为文件交出去，带上名字；关掉不选不算出错，别的失败说清楚', async () => {
    const shared: { files: File[], title: string }[] = []
    vi.stubGlobal('navigator', { share: async (data: { files: File[], title: string }) => { shared.push(data) } })
    const picture = new Blob(['picture'], { type: 'image/jpeg' })
    expect(await sharePicture(picture, '周一上班.jpg', '周一上班')).toBe(true)
    expect(shared).toHaveLength(1)
    expect(shared[0]!.title).toBe('周一上班')
    expect(shared[0]!.files).toHaveLength(1)
    expect([shared[0]!.files[0]!.name, shared[0]!.files[0]!.type, await shared[0]!.files[0]!.text()]).toEqual(['周一上班.jpg', 'image/jpeg', 'picture'])
    vi.stubGlobal('navigator', { share: async () => { throw Object.assign(new Error('Share canceled'), { name: 'AbortError' }) } })
    expect(await sharePicture(picture, 'a.jpg', 'a')).toBe(false)
    vi.stubGlobal('navigator', { share: async () => { throw Object.assign(new Error('Permission denied'), { name: 'NotAllowedError' }) } })
    await expect(sharePicture(picture, 'a.jpg', 'a')).rejects.toThrow('没有分享出去，请再试一次。')
  })

  it('保存：走浏览器的下载，文件名是搭配的名字', () => {
    const link = { href: '', download: '', clicked: 0, removed: 0, click() { this.clicked++ }, remove() { this.removed++ } }
    const kept: Blob[] = []
    vi.stubGlobal('document', { createElement: (tag: string) => { if (tag !== 'a') throw new Error(`unexpected <${tag}>`); return link }, body: { appendChild: () => undefined } })
    vi.stubGlobal('URL', { createObjectURL: (blob: Blob) => { kept.push(blob); return 'blob:picture' }, revokeObjectURL: () => undefined })
    vi.useFakeTimers()
    try {
      const picture = new Blob(['picture'], { type: 'image/jpeg' })
      savePicture(picture, '周一上班.jpg')
      expect([link.href, link.download, link.clicked, link.removed]).toEqual(['blob:picture', '周一上班.jpg', 1, 1])
      expect(kept).toEqual([picture])
    } finally { vi.useRealTimers() }
  })
})
