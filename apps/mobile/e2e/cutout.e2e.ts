import { launchBrowser } from './browser'
import { spawn, type ChildProcess } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { type Browser, type BrowserContext, type Locator, type Page } from 'playwright-core'
import { addPhotos, button as buttonOn, closeSheet, cutoutShown, edit, field, nav, reload, settings, sheet, started, tapCutout } from './app'
import { onFloor } from './floor'

const ROOT = fileURLToPath(new URL('../../../', import.meta.url))
const WEB = join(ROOT, 'apps', 'mobile', 'dist', 'build', 'h5')
const PORT = 8033
// Set YIXU_E2E_BASE (e.g. http://127.0.0.1:8000) to test an already running server, such as the Docker deployment.
const EXTERNAL = (process.env.YIXU_E2E_BASE ?? '').replace(/\/+$/, '')
const BASE = EXTERNAL || `http://127.0.0.1:${PORT}`
const PYTHON = [join(ROOT, 'services/api/.venv/Scripts/python.exe'), join(ROOT, 'services/api/.venv/bin/python')].find(existsSync)
const SHOTS = process.env.YIXU_E2E_SHOTS || ''

let server: ChildProcess, browser: Browser, context: BrowserContext, page: Page
const problems: string[] = []

beforeAll(async () => {
  if (!EXTERNAL) {
    if (!existsSync(join(WEB, 'index.html'))) throw new Error('Build the app first: npm run build.')
    if (!PYTHON) throw new Error('Backend environment missing: create services/api/.venv.')
    server = spawn(PYTHON, [join(ROOT, 'tools/run-api.py'), '--smoke-test', '--web-root', WEB, '--port', String(PORT)], { cwd: ROOT, stdio: 'ignore' })
  }
  for (let i = 0; i < 60; i++) { try { if ((await fetch(`${BASE}/api/health`)).ok) break } catch { /* starting */ } await new Promise((r) => setTimeout(r, 500)) }
  browser = await launchBrowser()
  if (!browser) throw new Error('No Edge or Chrome found for end-to-end tests.')
  context = await browser.newContext({ viewport: { width: 1280, height: 1100 }, acceptDownloads: true })
  page = await context.newPage()
  page.on('pageerror', (error) => problems.push(`pageerror: ${error.message}`))
  page.on('console', (message) => { if (message.type() === 'error') problems.push(`console: ${message.text()}`) })
  page.on('request', (request) => { if (!request.url().startsWith(BASE) && !/^(data|blob):/.test(request.url())) problems.push(`external request: ${request.url()}`) })
  // A blob: image that the page itself replaced or removed mid-load is aborted by the browser; that is not a failure.
  page.on('requestfailed', (request) => { const reason = request.failure()?.errorText ?? ''; if (request.url().startsWith('blob:') && reason === 'net::ERR_ABORTED') return; problems.push(`requestfailed: ${request.url()} ${reason}`) })
  if (SHOTS) mkdirSync(SHOTS, { recursive: true })
})
afterAll(async () => { await browser?.close(); server?.kill() })

const button = (text: string): Locator => buttonOn(page, text)
const rack = (name: string): Locator => page.locator('.rack-item', { hasText: name })
const shot = async (name: string) => { if (SHOTS) await page.screenshot({ path: join(SHOTS, `${name}.png`) }) }
interface Saved { name: string, category: string, mediaId: string, cutout: null | { mediaId: string, quality: string, enabled: boolean, checked: boolean, method: number, marks: Array<{ x: number, y: number, keep: boolean }> } }
const garments = async (): Promise<Saved[]> =>
  JSON.parse(await page.evaluate(() => localStorage.getItem('yixu.wardrobe.v1') || '{"garments":[]}')).garments

/** Draw one of the simple garments (fixtures/garments) onto a shaded, noisy backdrop with a soft shadow and JPEG compression, like a phone photo on a bed or table. */
const photo = (svg: string, top: string, bottom: string): Promise<string> => page.evaluate(([url, a, b]) => new Promise<string>((resolve) => {
  const img = new Image()
  img.onload = () => {
    const c = document.createElement('canvas'); c.width = 720; c.height = 900
    const x = c.getContext('2d')!
    const g = x.createLinearGradient(0, 0, 0, 900); g.addColorStop(0, a!); g.addColorStop(1, b!)
    x.fillStyle = g; x.fillRect(0, 0, 720, 900)
    const d = x.getImageData(0, 0, 720, 900)
    for (let i = 0; i < d.data.length; i += 4) { const n = (Math.random() - 0.5) * 9; d.data[i]! += n; d.data[i + 1]! += n; d.data[i + 2]! += n }
    x.putImageData(d, 0, 0)
    x.shadowColor = 'rgba(0,0,0,.22)'; x.shadowBlur = 26; x.shadowOffsetY = 12
    x.drawImage(img, 70, 110, 580, 740)
    resolve(c.toDataURL('image/jpeg', 0.88).split(',')[1]!)
  }
  img.src = url!
}), [`data:image/svg+xml;base64,${readFileSync(join(ROOT, 'apps/mobile/e2e/fixtures/garments', `${svg}.svg`)).toString('base64')}`, top, bottom] as [string, string, string])

const shown = () => cutoutShown(page)
/** Open the sheet from the garment that is open, and wait for its first result. */
async function openSheet(): Promise<void> {
  await button('调整抠图').click()
  await sheet(page, '调整抠图').waitFor()
  await expect.poll(shown, { timeout: 10_000 }).toContain('blob:')
}

/** Keeps what the sheet shows; the form behind it stays open. */
const save = async () => { await sheet(page, '调整抠图').locator('.primary').click(); await sheet(page, '调整抠图').waitFor({ state: 'detached' }) }

describe('自动抠图：像手机拍的照片', () => {
  it('导入三张在不同背景上的衣服照片（床单、桌面、白墙）', async () => {
    await page.goto(BASE)
    await started(page)
    await addPhotos(page, [
      { name: 'shirt.jpg', mimeType: 'image/jpeg', buffer: Buffer.from(await photo('shirt', '#e3e0da', '#d2cfc8'), 'base64') },
      { name: 'trousers.jpg', mimeType: 'image/jpeg', buffer: Buffer.from(await photo('trousers', '#d9c7a3', '#c9b48c'), 'base64') },
      { name: 'shoes.jpg', mimeType: 'image/jpeg', buffer: Buffer.from(await photo('shoes', '#f6f6f4', '#ececea'), 'base64') },
    ])
    await closeSheet(page)
    expect((await garments()).length).toBe(3)
    // Give the second and third their real categories (the import defaults to 上装).
    await page.evaluate(() => {
      const state = JSON.parse(localStorage.getItem('yixu.wardrobe.v1')!)
      const kinds = ['tops', 'bottoms', 'shoes']
      state.garments.forEach((g: { category: string }, i: number) => { g.category = kinds[i]! })
      localStorage.setItem('yixu.wardrobe.v1', JSON.stringify(state))
    })
    await reload(page)
    await started(page)
    expect((await garments()).map((g) => g.category)).toEqual(['tops', 'bottoms', 'shoes'])
  })

  it('在试衣间穿上后自动抠图：三件都抠出来，质量不是“差”，并启用', async () => {
    await nav(page, '试衣间')
    for (const name of ['shirt', 'trousers', 'shoes']) await rack(name).click()
    await expect.poll(async () => (await garments()).filter((g) => g.cutout).length, { timeout: 20_000 }).toBe(3)
    const cuts = (await garments()).map((g) => g.cutout!)
    expect(cuts.map((c) => c.quality)).not.toContain('poor')
    expect(cuts.every((c) => c.enabled)).toBe(true)
    await expect.poll(async () => page.locator('.stage .piece.cut').count(), { timeout: 10_000 }).toBe(3)
    await page.evaluate(() => window.scrollTo(0, 0))
    await page.waitForTimeout(600)
    await shot('studio-cutout')
  })

  it('抠好的图和原照片一样清晰：衣服的轮廓外透明，里面不透明', async () => {
    const picture = await page.evaluate(async (id) => {
      const database = await new Promise<IDBDatabase>((resolve, reject) => { const request = indexedDB.open('yixu-media-v1', 1); request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error) })
      const blob = await new Promise<Blob>((resolve, reject) => { const request = database.transaction('assets').objectStore('assets').get(id); request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error) })
      database.close()
      const image = await createImageBitmap(blob), canvas = document.createElement('canvas'); canvas.width = image.width; canvas.height = image.height
      const context = canvas.getContext('2d')!; context.drawImage(image, 0, 0)
      const opacity = (x: number, y: number) => context.getImageData(Math.floor(x * (image.width - 1)), Math.floor(y * (image.height - 1)), 1, 1).data[3]
      return { width: image.width, corners: [opacity(0, 0), opacity(1, 0), opacity(0, 1), opacity(1, 1)], middle: opacity(0.5, 0.5) }
    }, (await garments())[0]!.cutout!.mediaId)
    expect(picture.width).toBeGreaterThan(450) // The shirt is about 480 pixels wide in the photo, but only 340 in the small copy it is looked for in.
    expect(picture.corners).toEqual([0, 0, 0, 0]); expect(picture.middle).toBe(255)
  })

  it('抠图只做一次：刷新后直接使用保存好的抠图，不再重做', async () => {
    const before = (await garments()).map((g) => g.cutout!.mediaId)
    await reload(page)
    await nav(page, '试衣间')
    await rack('shirt').waitFor()
    await page.waitForTimeout(1500)
    expect((await garments()).map((g) => g.cutout!.mediaId)).toEqual(before)
  })

  it('旧版本自动抠的图，用到时会用新的方法重抠一次', async () => {
    const before = (await garments())[0]!.cutout!.mediaId
    await page.evaluate(() => {
      const state = JSON.parse(localStorage.getItem('yixu.wardrobe.v1')!)
      for (const field of ['method', 'checked', 'tryOn', 'marks']) delete state.garments[0].cutout[field] // The record as the last version wrote it.
      localStorage.setItem('yixu.wardrobe.v1', JSON.stringify(state))
    })
    await reload(page)
    await nav(page, '试衣间')
    await rack('shirt').click()
    await expect.poll(async () => (await garments())[0]!.cutout!.mediaId, { timeout: 10_000 }).not.toBe(before)
    expect((await garments())[0]!.cutout).toMatchObject({ method: 3, enabled: true, checked: false })
  })

  it('“调整抠图”能打开，并排显示原照片和抠好的样子，并能保存', async () => {
    await nav(page, '衣橱')
    await edit(page, page.locator('.garment-card').first())
    await page.locator('.cutout-note', { hasText: '已抠图' }).waitFor()
    await openSheet()
    await shot('cutout-sheet')
    const before = (await garments())[0]!.cutout!.mediaId
    await save()
    await expect.poll(async () => (await garments())[0]!.cutout!.mediaId, { timeout: 10_000 }).not.toBe(before)
    expect((await garments())[0]!.cutout).toMatchObject({ marks: [], checked: true })
  })

  it('在两张图上点一下，都会记在照片上点到的地方，并马上重新抠；可以撤销', async () => {
    await openSheet()
    await tapCutout(page, 'original', 0.5, 0.6, 720, 900) // Says that the middle of the shirt is backdrop.
    await button('点到的是衣服').click()
    await tapCutout(page, 'original', 0.05, 0.95, 720, 900) // And that the lower left corner of the photo is garment, so the result now reaches there.
    await shot('cutout-marks')
    await tapCutout(page, 'checker', 0.5, 0.2, 580, 740)
    await sheet(page, '调整抠图').locator('uni-button[aria-label="撤销"]').click()
    await save()
    await expect.poll(async () => (await garments())[0]!.cutout!.marks.length, { timeout: 10_000 }).toBe(2)
    const [hole, corner] = (await garments())[0]!.cutout!.marks
    expect(hole!.keep).toBe(false); expect(hole!.x).toBeCloseTo(0.5, 1); expect(hole!.y).toBeCloseTo(0.6, 1)
    expect(corner!.keep).toBe(true); expect(corner!.x).toBeCloseTo(0.05, 1); expect(corner!.y).toBeCloseTo(0.95, 1)
  })

  it('“用原照片”会记住：试衣间显示原照片，刷新后也不会自己抠回来；重新来再保存就又用上', async () => {
    await openSheet()
    await button('用原照片').click()
    await page.locator('.cutout-note', { hasText: '用原照片，没有抠图' }).waitFor()
    expect((await garments())[0]!.cutout).toMatchObject({ enabled: false, checked: true })
    await reload(page)
    await nav(page, '试衣间')
    await rack('shirt').click()
    await page.locator('.stage .piece').first().waitFor()
    await page.waitForTimeout(1200)
    expect(await page.locator('.stage .piece.cut').count()).toBe(0)
    expect((await garments())[0]!.cutout!.enabled).toBe(false)
    await nav(page, '衣橱')
    await edit(page, page.locator('.garment-card').first())
    await openSheet()
    await button('重新来').click()
    await expect.poll(async () => page.locator('.checker .working').count(), { timeout: 10_000 }).toBe(0)
    await save()
    await expect.poll(async () => (await garments())[0]!.cutout, { timeout: 10_000 }).toMatchObject({ enabled: true, marks: [] })
    await reload(page) // Clears the stage for the next test.
  })

  it('加密备份再恢复后，抠图仍然对应得上，试衣间还在用抠图', async () => {
    await settings(page, '备份与导出')
    await field(page, '备份密码').fill('correct-horse-battery')
    const [download] = await Promise.all([page.waitForEvent('download'), button('导出备份').click()])
    const file = join(mkdtempSync(join(tmpdir(), 'yixu-cut-')), 'backup.yixu')
    await download.saveAs(file)
    expect(readFileSync(file, 'utf8').length).toBeGreaterThan(1000)
    await page.getByText('备份已生成').first().waitFor()
    await field(page, '备份密码').fill('correct-horse-battery')
    const [chooser] = await Promise.all([page.waitForEvent('filechooser'), button('从备份恢复').click()])
    await chooser.setFiles(file)
    await page.locator('.uni-modal__btn_primary').click()
    await page.getByText('衣橱已恢复').first().waitFor()
    const restored = await garments()
    expect(restored.every((g) => g.cutout && g.cutout.enabled)).toBe(true)
    await nav(page, '试衣间')
    for (const name of ['shirt', 'trousers', 'shoes']) await rack(name).click()
    await expect.poll(async () => page.locator('.stage .piece.cut').count(), { timeout: 10_000 }).toBe(3)
  })

  /** A photo of a built-in piece on a floor, added as a garment of one's own, with its cut-out on the screen. */
  async function floorPhoto(piece: string): Promise<void> {
    await reload(page)
    await started(page)
    await addPhotos(page, [{ name: `${piece}.png`, mimeType: 'image/png', buffer: await onFloor(page, piece) }])
    await closeSheet(page)
    await edit(page, page.locator('.garment-card', { hasText: piece }))
    await openSheet()
  }
  /**
   * The cut-out on the screen next to the piece as it lies on the floor, in pixels of the copy that is cut, 480 x 640: how much of the floor in the gaps between
   * the sleeves and the body is still there, how much of the cloth is gone, and where in the photo the largest gap and the largest rest of floor in one are.
   */
  const compare = async (piece: string) => page.evaluate(async ([cut, bare]) => {
    const width = 480, height = 640, total = width * height
    const pixels = async (url: string, whole: boolean) => {
      const image = new Image(), canvas = document.createElement('canvas'); image.src = url; await image.decode()
      canvas.width = whole ? width : image.naturalWidth; canvas.height = whole ? height : image.naturalHeight
      const context = canvas.getContext('2d')!; context.imageSmoothingQuality = 'high'; context.drawImage(image, 0, 0, canvas.width, canvas.height)
      const { data } = context.getImageData(0, 0, canvas.width, canvas.height)
      return { width: canvas.width, height: canvas.height, there: Uint8Array.from({ length: canvas.width * canvas.height }, (_, i) => data[i * 4 + 3]!) }
    }
    const truth = (await pixels(`data:image/png;base64,${bare}`, true)).there, part = await pixels(cut, false)
    // The cut-out only has the part of the photo with the garment. It lies where most of it falls on cloth: about where every 97th pixel says so, and
    // exactly where all of them do. A single pixel beside it, the whole outline would count as cloth that is gone.
    let left = 0, top = 0
    const place = (step: number, fromX: number, toX: number, fromY: number, toY: number) => {
      let best = -1
      for (let y = Math.max(0, fromY); y <= Math.min(height - part.height, toY); y++) for (let x = Math.max(0, fromX); x <= Math.min(width - part.width, toX); x++) {
        let same = 0
        for (let i = 0; i < part.there.length; i += step) if ((part.there[i]! > 127) === (truth[(y + Math.floor(i / part.width)) * width + x + i % part.width]! > 127)) same++
        if (same > best) { best = same; left = x; top = y }
      }
    }
    place(97, 0, width, 0, height)
    place(1, left - 3, left + 3, top - 3, top + 3)
    const kept = new Uint8Array(total)
    part.there.forEach((v, i) => { if (v > 127) kept[(top + Math.floor(i / part.width)) * width + left + i % part.width] = 1 })
    /** The largest patch of the marked pixels, as the one of them that lies deepest. */
    const largest = (marked: Uint8Array) => {
      const seen = new Uint8Array(total), beside = (i: number) => [i - 1, i + 1, i - width, i + width]
      let most: number[] = []
      for (let start = 0; start < total; start++) {
        if (!marked[start] || seen[start]) continue
        const cells = [start]; seen[start] = 1
        for (const i of cells) for (const j of beside(i)) if (marked[j] && !seen[j]) { seen[j] = 1; cells.push(j) }
        if (cells.length > most.length) most = cells
      }
      let at = most[most.length >> 1] ?? 0
      for (let inner = most; inner.length;) { at = inner[inner.length >> 1]!; const all = new Set(inner); inner = inner.filter((i) => beside(i).every((j) => all.has(j))) }
      return { size: most.length, x: (at % width + 0.5) / width, y: (Math.floor(at / width) + 0.5) / height }
    }
    const gap = truth.map((v, i) => {
      const beside = (step: number) => { for (let n = 1; n < 40; n++) if (truth[i + step * n]! > 229) return true; return false }
      return v < 26 && beside(-1) && beside(1) ? 1 : 0
    })
    const floor = gap.map((v, i) => v && kept[i] ? 1 : 0), cloth = truth.reduce((n, v) => n + (v > 229 ? 1 : 0), 0), lost = truth.reduce((n, v, i) => n + (v > 229 && !kept[i] ? 1 : 0), 0)
    return { floor: floor.reduce((n, v) => n + v, 0), lost: lost / cloth, rest: largest(floor), gap: largest(gap) }
  }, [(await shown()).slice(5, -2), (await onFloor(page, piece, true)).toString('base64')] as const)

  it('长袖平铺在地板上拍：袖子和衣身之间窄缝里的地板自动去掉，袖子一点没少；点“衣服”能要回来，也能撤销', async () => {
    await floorPhoto('oat-knit')
    await shot('cutout-sleeves')
    const found = await compare('oat-knit')
    expect(found.gap.size).toBeGreaterThan(200) // There is such a gap in this photo.
    expect(found.floor).toBeLessThan(30) // Before the gaps were looked for on their own, 569 pixels of floor stayed in and along them.
    expect(found.lost).toBeLessThan(0.002)
    await button('点到的是衣服').click()
    await tapCutout(page, 'original', found.gap.x, found.gap.y, 900, 1200)
    expect((await compare('oat-knit')).floor).toBeGreaterThan(100)
    const before = await shown()
    await sheet(page, '调整抠图').locator('uni-button[aria-label="撤销"]').click()
    await expect.poll(shown, { timeout: 10_000 }).not.toBe(before)
    expect((await compare('oat-knit')).floor).toBe(found.floor)
    await save()
    await closeSheet(page)
  })

  it('窄缝里还剩一段时，在上面点一下只去掉那一段，不会连着挖掉袖子', async () => {
    await floorPhoto('beige-trench') // The boards end in the gaps beside the belt, and their dark joints keep a piece of floor apart on either side.
    let now = await compare('beige-trench')
    expect(now.rest.size).toBeGreaterThan(60)
    for (let tap = 0; tap < 2; tap++) {
      const before = now
      await tapCutout(page, 'original', before.rest.x, before.rest.y, 900, 1200)
      now = await compare('beige-trench')
      expect(before.floor - now.floor).toBeGreaterThan(60)
    }
    await shot('cutout-sleeves-tapped')
    expect(now.floor).toBeLessThan(30)
    expect(now.lost).toBeLessThan(0.003) // The same two taps used to take 0.47 % of the coat with them, and 97 pixels of floor were still there.
    await save()
    await closeSheet(page)
  })

  it('整个流程没有页面错误、控制台错误、失败请求或外部请求', () => {
    expect(problems).toEqual([])
  })
})
