import { launchBrowser } from './browser'
import { spawn, type ChildProcess } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { type Browser, type BrowserContext, type Page } from 'playwright-core'
import { button, closeSheet, field, nav, sheet, started, still } from './app'
import { PICTURE, placePieces, type Rect } from '../src/domain/lookPicture'

const ROOT = fileURLToPath(new URL('../../../', import.meta.url))
const WEB = join(ROOT, 'apps', 'mobile', 'dist', 'build', 'h5')
const PORT = 8035
const BASE = `http://127.0.0.1:${PORT}`
const PYTHON = [join(ROOT, 'services/api/.venv/Scripts/python.exe'), join(ROOT, 'services/api/.venv/bin/python')].find(existsSync)

let server: ChildProcess, browser: Browser
const problems: string[] = []
function watch(page: Page): Page {
  page.on('pageerror', (error) => problems.push(`pageerror: ${error.message}`))
  page.on('console', (message) => { if (message.type() === 'error') problems.push(`console: ${message.text()}`) })
  page.on('request', (request) => { if (!request.url().startsWith(BASE) && !/^(data|blob):/.test(request.url())) problems.push(`external request: ${request.url()}`) })
  return page
}
/**
 * What the browser can do with a file is decided here, not by the machine the test runs on. `files`: it hands files to other apps, and
 * writes down what it was given; `answer` is how the system's sheet ends.
 */
type Sharing = { files: false } | { files: true, answer: 'done' | 'closed' | 'refused' }
async function open(sharing: Sharing, options: Parameters<Browser['newContext']>[0] = {}): Promise<{ context: BrowserContext, page: Page }> {
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, acceptDownloads: true, ...options })
  await context.addInitScript((how: Sharing) => {
    const given: { name: string, type: string, size: number, title: string }[] = []
    Object.assign(window, { sharedPictures: given })
    Object.defineProperty(Navigator.prototype, 'canShare', { configurable: true, value: how.files ? (data: { files?: File[] }) => !!data.files?.length : undefined })
    Object.defineProperty(Navigator.prototype, 'share', { configurable: true, value: how.files ? async (data: { files: File[], title: string }) => {
      if (how.answer === 'closed') throw new DOMException('Share canceled', 'AbortError')
      if (how.answer === 'refused') throw new DOMException('Permission denied', 'NotAllowedError')
      given.push(...data.files.map((file) => ({ name: file.name, type: file.type, size: file.size, title: data.title })))
    } : undefined })
  }, sharing)
  const page = watch(await context.newPage())
  await page.goto(BASE)
  await started(page)
  await button(page, '看看示例').click()
  return { context, page }
}
const shared = (page: Page) => page.evaluate(() => (window as unknown as { sharedPictures: { name: string, type: string, size: number, title: string }[] }).sharedPictures)

/** The clothes of the test, as the board lays them out: in the order of the figure, from the scarf down to the shoes. */
const CLOTHES = ['蓝灰格纹围巾', '米色风衣', '蓝色条纹衬衫', '炭灰色垂感长裤', '奶白色休闲鞋']
const PLACES = placePieces(['accessories', 'outerwear', 'tops', 'bottoms', 'shoes'])
async function dress(page: Page): Promise<void> {
  await nav(page, '试衣间')
  await page.locator('.mode-tabs').waitFor()
  for (const name of CLOTHES) await page.locator('.rack-item', { hasText: name }).click()
  await page.waitForFunction((count) => document.querySelectorAll('.stage .piece').length === count, CLOTHES.length)
}
const tool = (page: Page) => page.locator('.stage-tool', { hasText: '分享' })
async function openShare(page: Page): Promise<void> {
  await tool(page).click()
  await sheet(page, '分享搭配').waitFor()
  await page.locator('img.look-image').waitFor()
}
const footer = (page: Page) => sheet(page, '分享搭配').locator('.modal-footer uni-button')

/** The picture in the sheet, dot by dot: how large it is, its ground in the corners, and whether paint lies in the places given and nowhere else. */
async function examine(page: Page, places: Rect[]) {
  return page.locator('img.look-image').evaluate(async (img, boxes) => {
    const picture = img as HTMLImageElement
    await picture.decode()
    const canvas = document.createElement('canvas')
    canvas.width = picture.naturalWidth; canvas.height = picture.naturalHeight
    const context = canvas.getContext('2d')!
    context.drawImage(picture, 0, 0)
    const { data, width, height } = context.getImageData(0, 0, canvas.width, canvas.height)
    const at = (x: number, y: number) => [data[(y * width + x) * 4]!, data[(y * width + x) * 4 + 1]!, data[(y * width + x) * 4 + 2]!]
    const painted = (x: number, y: number) => at(x, y).some((value) => Math.abs(value - 246) > 24)
    // A JPEG smears a little around every edge, so a place counts with a few dots around it.
    const inside = boxes.map(() => 0)
    let outside = 0
    for (let y = 0; y < height; y += 3) for (let x = 0; x < width; x += 3) {
      if (!painted(x, y)) continue
      const box = boxes.findIndex((b) => x >= b.x - 8 && x <= b.x + b.width + 8 && y >= b.y - 8 && y <= b.y + b.height + 8)
      if (box >= 0) inside[box]!++; else outside++
    }
    return { width, height, inside, outside, corners: [at(4, 4), at(width - 5, 4), at(4, height - 5), at(width - 5, height - 5)], shownWidth: picture.clientWidth, shownHeight: picture.clientHeight, alt: picture.alt }
  }, places)
}
/**
 * How far a file is from the picture in the sheet: the largest difference in any dot. The page may not read the picture back from its own
 * address (the rules of the server allow connections to the server only), so both are unpacked and compared. The browser unpacks a picture
 * on the page and one in a script by two ways that may differ by one step of brightness; another picture differs by a hundred.
 */
async function apart(page: Page, file: Buffer): Promise<number> {
  return page.locator('img.look-image').evaluate(async (img, base64) => {
    const picture = img as HTMLImageElement
    await picture.decode()
    const saved = await createImageBitmap(new Blob([Uint8Array.from(atob(base64), (sign) => sign.charCodeAt(0))], { type: 'image/jpeg' }))
    if (saved.width !== picture.naturalWidth || saved.height !== picture.naturalHeight) return 255
    const dots = (source: CanvasImageSource) => { const canvas = document.createElement('canvas'); canvas.width = picture.naturalWidth; canvas.height = picture.naturalHeight; const context = canvas.getContext('2d')!; context.drawImage(source, 0, 0); return context.getImageData(0, 0, canvas.width, canvas.height).data }
    const a = dots(picture), b = dots(saved)
    let most = 0
    for (let i = 0; i < a.length; i++) most = Math.max(most, Math.abs(a[i]! - b[i]!))
    return most
  }, file.toString('base64'))
}
const SAME = 2
/** How wide and high a JPEG says it is. */
function jpegSize(file: Buffer): { width: number, height: number } {
  expect([file[0], file[1], file[2]]).toEqual([0xff, 0xd8, 0xff])
  for (let at = 2; at < file.length;) {
    const marker = file[at + 1]!, length = file.readUInt16BE(at + 2)
    if (marker >= 0xc0 && marker <= 0xc2) return { height: file.readUInt16BE(at + 5), width: file.readUInt16BE(at + 7) }
    at += 2 + length
  }
  throw new Error('No size found in the JPEG.')
}
const dayOf = (page: Page) => page.evaluate(() => { const now = new Date(); return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}` })

beforeAll(async () => {
  if (!existsSync(join(WEB, 'index.html'))) throw new Error('Build the app first: npm run build.')
  if (!PYTHON) throw new Error('Backend environment missing: create services/api/.venv.')
  server = spawn(PYTHON, [join(ROOT, 'tools/run-api.py'), '--smoke-test', '--web-root', WEB, '--port', String(PORT)], { cwd: ROOT, stdio: 'ignore' })
  for (let i = 0; i < 60; i++) { try { if ((await fetch(`${BASE}/api/health`)).ok) break } catch { /* starting */ } await new Promise((r) => setTimeout(r, 500)) }
  browser = await launchBrowser()
})
afterAll(async () => { await browser?.close(); server?.kill() })

describe('搭配图：保存（浏览器不能把文件交给别的应用）', () => {
  let context: BrowserContext, page: Page
  beforeAll(async () => { ({ context, page } = await open({ files: false })) })
  afterAll(async () => { await context?.close() })

  it('人台上没有衣服时“分享”点不了，穿上以后可以', async () => {
    await nav(page, '试衣间')
    await page.locator('.mode-tabs').waitFor()
    expect(await page.locator('.stage-tool').allInnerTexts()).toEqual(['撤销', '随机', '分享', '清空'])
    expect(await tool(page).getAttribute('disabled')).not.toBeNull()
    await dress(page)
    expect(await tool(page).getAttribute('disabled')).toBeNull()
  })

  it('点“分享”：窗口里是这一套的图，每件衣服都在板上的位置，别处是浅色的底', async () => {
    await openShare(page)
    const seen = await examine(page, PLACES)
    expect([seen.width, seen.height]).toEqual([PICTURE.width, PICTURE.height])
    for (const corner of seen.corners) for (const value of corner) expect(Math.abs(value - 246)).toBeLessThanOrEqual(3)
    // Every piece left paint in its own place: a few hundred of the dots looked at, at the very least.
    seen.inside.forEach((dots, index) => expect(dots, CLOTHES[index]).toBeGreaterThan(300))
    expect(seen.outside).toBe(0)
    expect(seen.alt).toBe(`搭配图：${CLOTHES.join('、')}`)
    // Shown in its own shape, as wide as the sheet allows.
    expect(seen.shownWidth).toBeGreaterThan(400)
    expect(seen.shownWidth / seen.shownHeight).toBeCloseTo(PICTURE.width / PICTURE.height, 1)
  })

  it('只有“保存图片”一个按钮，是黑色的；点了下载到的就是窗口里这张图，文件名是日期', async () => {
    expect(await footer(page).allInnerTexts()).toEqual(['保存图片'])
    expect(await footer(page).first().getAttribute('class')).toContain('primary')
    const [download] = await Promise.all([page.waitForEvent('download'), footer(page).first().click()])
    expect(download.suggestedFilename()).toBe(`搭配-${await dayOf(page)}.jpg`)
    const file = readFileSync(await download.path())
    expect(jpegSize(file)).toEqual({ width: PICTURE.width, height: PICTURE.height })
    expect(file.length).toBeGreaterThan(20_000)
    expect(await apart(page, file)).toBeLessThanOrEqual(SAME)
    await page.getByText('已保存图片').first().waitFor({ state: 'visible', timeout: 8000 })
    await closeSheet(page)
  })

  it('保存过的搭配：计划页的“更多”里有“分享”，文件名是搭配的名字，里面不能用的符号换掉', async () => {
    await page.locator('.save-look').click()
    await field(page, '搭配名称').fill('周五晚餐: 约会')
    await sheet(page, '保存搭配').locator('.primary').click()
    await page.getByText('搭配已保存').first().waitFor({ state: 'visible', timeout: 8000 })
    await nav(page, '计划')
    await page.locator('uni-button[aria-label="周五晚餐: 约会，更多"]').click()
    expect(await page.locator('.pop-item').allInnerTexts()).toEqual(['去搭配', '分享', '删除'])
    await page.locator('.pop-item', { hasText: '分享' }).click()
    await sheet(page, '分享搭配').waitFor()
    await page.locator('img.look-image').waitFor()
    const seen = await examine(page, PLACES)
    seen.inside.forEach((dots, index) => expect(dots, CLOTHES[index]).toBeGreaterThan(300))
    expect(seen.outside).toBe(0)
    const [download] = await Promise.all([page.waitForEvent('download'), footer(page).first().click()])
    expect(download.suggestedFilename()).toBe('周五晚餐 约会.jpg')
    expect(await apart(page, readFileSync(await download.path()))).toBeLessThanOrEqual(SAME)
    await closeSheet(page)
    // The look is still there: sharing takes nothing away.
    await page.locator('uni-button[aria-label="打开周五晚餐: 约会"]').waitFor()
  })

  it('试衣间里开着保存过的搭配：没改动时文件名是它的名字；取下一件还没保存，就不叫这个名字了；穿回去又是', async () => {
    const nameOfFile = async () => {
      await openShare(page)
      const [download] = await Promise.all([page.waitForEvent('download'), footer(page).first().click()])
      const pieces = (await page.locator('img.look-image').getAttribute('alt'))!.replace('搭配图：', '').split('、')
      await closeSheet(page)
      return { name: download.suggestedFilename(), pieces }
    }
    await nav(page, '试衣间')
    await page.locator('.stage-name', { hasText: '周五晚餐: 约会' }).waitFor()
    expect(await nameOfFile()).toEqual({ name: '周五晚餐 约会.jpg', pieces: CLOTHES })
    // One piece off: the stage still says which outfit is being changed, but the picture is of another look.
    await page.locator('.rack-item', { hasText: CLOTHES[0]! }).click()
    await page.waitForFunction((count) => document.querySelectorAll('.stage .piece').length === count, CLOTHES.length - 1)
    expect(await page.locator('.stage-name').innerText()).toBe('周五晚餐: 约会')
    expect(await nameOfFile()).toEqual({ name: `搭配-${await dayOf(page)}.jpg`, pieces: CLOTHES.slice(1) })
    await page.locator('.rack-item', { hasText: CLOTHES[0]! }).click()
    await page.waitForFunction((count) => document.querySelectorAll('.stage .piece').length === count, CLOTHES.length)
    expect(await nameOfFile()).toEqual({ name: '周五晚餐 约会.jpg', pieces: CLOTHES })
  })

  it('图片还没画好就把窗口关了：画好以后不再给它地址；平常开关一次，地址也收回', async () => {
    // The page counts the addresses of JPEG pictures that are out, and can be told to take its time with the next picture.
    await page.evaluate(() => {
      const out = new Set<string>(), make = URL.createObjectURL.bind(URL), giveBack = URL.revokeObjectURL.bind(URL), toBlob = HTMLCanvasElement.prototype.toBlob
      const state = { slow: 0 }
      URL.createObjectURL = (source: Blob | MediaSource) => { const url = make(source); if (source instanceof Blob && source.type === 'image/jpeg') out.add(url); return url }
      URL.revokeObjectURL = (url: string) => { out.delete(url); giveBack(url) }
      HTMLCanvasElement.prototype.toBlob = function (done: BlobCallback, ...rest: [string?, number?]) {
        const wait = state.slow
        toBlob.call(this, (blob) => { if (wait) setTimeout(() => done(blob), wait); else done(blob) }, ...rest)
      }
      Object.assign(window, { picturesOut: () => out.size, slowPictures: (ms: number) => { state.slow = ms } })
    })
    const out = () => page.evaluate(() => (window as unknown as { picturesOut: () => number }).picturesOut())
    const slow = (ms: number) => page.evaluate((wait) => (window as unknown as { slowPictures: (ms: number) => void }).slowPictures(wait), ms)
    expect(await out()).toBe(0)
    await slow(900)
    await tool(page).click()
    await sheet(page, '分享搭配').waitFor()
    expect(await page.locator('img.look-image').count()).toBe(0) // still being drawn
    await closeSheet(page)
    await page.waitForTimeout(1500) // by now the picture has arrived, with nobody left to show it
    expect(await out()).toBe(0)
    await slow(0)
    await openShare(page)
    expect(await out()).toBe(1)
    await closeSheet(page)
    expect(await out()).toBe(0)
  })
})

describe('搭配图：分享（浏览器能把文件交给别的应用）', () => {
  it('两个按钮，“分享”是黑色的那个；点了把图片交给系统，交出去以后窗口关上', async () => {
    const { context, page } = await open({ files: true, answer: 'done' })
    try {
      await dress(page)
      await openShare(page)
      expect(await footer(page).allInnerTexts()).toEqual(['保存图片', '分享'])
      expect(await footer(page).evaluateAll((all) => all.map((one) => one.classList.contains('primary')))).toEqual([false, true])
      expect(await sheet(page, '分享搭配').locator('.look-note').count()).toBe(0)
      // What is handed over is the file that 保存图片 gives: the same name, kind and size.
      const [download] = await Promise.all([page.waitForEvent('download'), footer(page).first().click()])
      const file = readFileSync(await download.path())
      expect(await apart(page, file)).toBeLessThanOrEqual(SAME)
      await footer(page).last().click()
      await page.locator('.modal-backdrop').waitFor({ state: 'detached' })
      const given = await shared(page)
      expect(given).toHaveLength(1)
      expect([given[0]!.name, given[0]!.type, given[0]!.title]).toEqual([`搭配-${await dayOf(page)}.jpg`, 'image/jpeg', '搭配'])
      expect(given[0]!.name).toBe(download.suggestedFilename())
      expect(given[0]!.size).toBe(file.length)
    } finally { await context.close() }
  })

  it('系统的窗口关掉不选：留在原处，什么也不说', async () => {
    const { context, page } = await open({ files: true, answer: 'closed' })
    try {
      await dress(page)
      await openShare(page)
      await footer(page).last().click()
      await page.waitForTimeout(600)
      expect(await sheet(page, '分享搭配').count()).toBe(1)
      expect(await page.locator('uni-toast').evaluateAll((all) => all.filter((one) => (one as HTMLElement).offsetParent !== null).length)).toBe(0)
      expect(await footer(page).last().getAttribute('disabled')).toBeNull() // It can be tried again.
    } finally { await context.close() }
  })

  it('系统没让分享：说一句，窗口还在，还可以保存', async () => {
    const { context, page } = await open({ files: true, answer: 'refused' })
    try {
      await dress(page)
      await openShare(page)
      await footer(page).last().click()
      await page.getByText('没有分享出去，请再试一次').first().waitFor({ state: 'visible', timeout: 8000 })
      expect(await sheet(page, '分享搭配').count()).toBe(1)
      const [download] = await Promise.all([page.waitForEvent('download'), footer(page).first().click()])
      expect(download.suggestedFilename()).toMatch(/^搭配-\d{4}-\d{2}-\d{2}\.jpg$/)
    } finally { await context.close() }
  })
})

describe('搭配图：手机和深色模式', () => {
  const IPHONE = { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, deviceScaleFactor: 3, userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Mobile/15E148 Safari/604.1' }

  it('iPhone：只有“分享”，下面一行说怎么存到相册；工具栏的四个按钮都在人台那一块里，够手指按', async () => {
    const { context, page } = await open({ files: true, answer: 'done' }, IPHONE)
    try {
      await dress(page)
      const stage = (await page.locator('.studio-stage').boundingBox())!
      const tools = await page.locator('.stage-tool').evaluateAll((all) => all.map((one) => { const box = one.getBoundingClientRect(); return { top: box.top, bottom: box.bottom, left: box.left, right: box.right } }))
      expect(tools).toHaveLength(4)
      for (const box of tools) {
        expect(box.bottom - box.top).toBeGreaterThanOrEqual(44); expect(box.right - box.left).toBeGreaterThanOrEqual(44)
        expect(box.top).toBeGreaterThanOrEqual(stage.y); expect(box.bottom).toBeLessThanOrEqual(stage.y + stage.height); expect(box.right).toBeLessThanOrEqual(stage.x + stage.width)
      }
      // The tools stand beside the figure, not on it.
      const figure = (await page.locator('.figure-box').boundingBox())!
      expect(Math.min(...tools.map((box) => box.left))).toBeGreaterThanOrEqual(figure.x + figure.width)
      // The bar of the piece in hand stands under the figure: over it, it covered the shoes. And the figure is still most of the stage.
      const bar = (await page.locator('.piece-bar').boundingBox())!
      expect(bar.y).toBeGreaterThanOrEqual(figure.y + figure.height)
      expect(bar.y + bar.height).toBeLessThanOrEqual(stage.y + stage.height)
      expect(figure.height).toBeGreaterThan(stage.height * 0.8)
      await tool(page).tap()
      await sheet(page, '分享搭配').waitFor()
      await page.locator('img.look-image').waitFor()
      expect(await footer(page).allInnerTexts()).toEqual(['分享'])
      expect(await footer(page).first().getAttribute('class')).toContain('primary')
      expect((await sheet(page, '分享搭配').locator('.look-note').innerText()).trim()).toBe('要存到相册，在分享里选“存储图像”')
      // The whole sheet is on the screen, the button too.
      await still(page)
      const button = (await footer(page).first().boundingBox())!
      expect(button.y + button.height).toBeLessThanOrEqual(844); expect(button.height).toBeGreaterThanOrEqual(44)
      await footer(page).first().tap()
      await page.locator('.modal-backdrop').waitFor({ state: 'detached' })
      expect((await shared(page)).map((one) => one.type)).toEqual(['image/jpeg'])
    } finally { await context.close() }
  })

  it('iPhone 上浏览器不能交文件时（没有走 HTTPS）：只有“保存图片”', async () => {
    const { context, page } = await open({ files: false }, IPHONE)
    try {
      await dress(page)
      await tool(page).tap()
      await sheet(page, '分享搭配').waitFor()
      await page.locator('img.look-image').waitFor()
      expect(await footer(page).allInnerTexts()).toEqual(['保存图片'])
      expect(await sheet(page, '分享搭配').locator('.look-note').count()).toBe(0)
    } finally { await context.close() }
  })

  it('深色模式：窗口是深色的，图片还是浅色的底，和板上一样', async () => {
    const { context, page } = await open({ files: false }, { colorScheme: 'dark' })
    try {
      await dress(page)
      await openShare(page)
      const seen = await examine(page, PLACES)
      for (const corner of seen.corners) for (const value of corner) expect(Math.abs(value - 246)).toBeLessThanOrEqual(3)
      seen.inside.forEach((dots, index) => expect(dots, CLOTHES[index]).toBeGreaterThan(300))
      const ground = await page.locator('.look-picture').evaluate((one) => getComputedStyle(one).backgroundColor)
      expect(ground).toBe('rgb(246, 246, 246)') // The place of the picture has its ground from the first moment.
      const modal = await sheet(page, '分享搭配').evaluate((one) => getComputedStyle(one).backgroundColor)
      expect(modal).not.toBe('rgb(255, 255, 255)')
    } finally { await context.close() }
  })

  it('页面没有报错，也没有向外面发请求', () => { expect(problems).toEqual([]) })
})
