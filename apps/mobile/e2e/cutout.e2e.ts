import { launchBrowser } from './browser'
import { spawn, type ChildProcess } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { type Browser, type BrowserContext, type Locator, type Page } from 'playwright-core'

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

const button = (text: string): Locator => page.locator('uni-button', { hasText: text })
const nav = (name: string): Locator => page.locator('.main-nav .nav-item', { hasText: name })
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

const shown = () => page.locator('.checker .photo-fill').evaluate((el) => getComputedStyle(el).backgroundImage)
/** Open the sheet from the garment that is open, and wait for its first result. */
async function openSheet(): Promise<void> {
  await button('调整抠图').click()
  await page.getByText('抠图效果').waitFor()
  await expect.poll(shown, { timeout: 10_000 }).toContain('blob:')
}

describe('自动抠图：像手机拍的照片', () => {
  it('导入三张在不同背景上的衣服照片（床单、桌面、白墙）', async () => {
    await page.goto(BASE)
    await page.getByText('今天，穿喜欢的。').waitFor()
    const files = [
      { name: 'shirt.jpg', mimeType: 'image/jpeg', buffer: Buffer.from(await photo('shirt', '#e3e0da', '#d2cfc8'), 'base64') },
      { name: 'trousers.jpg', mimeType: 'image/jpeg', buffer: Buffer.from(await photo('trousers', '#d9c7a3', '#c9b48c'), 'base64') },
      { name: 'shoes.jpg', mimeType: 'image/jpeg', buffer: Buffer.from(await photo('shoes', '#f6f6f4', '#ececea'), 'base64') },
    ]
    await nav('衣橱').click()
    const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.locator('uni-button.primary', { hasText: '添加衣物' }).click()])
    await chooser.setFiles(files)
    await page.getByText('这件衣服').waitFor()
    await page.keyboard.press('Escape')
    expect((await garments()).length).toBe(3)
    // Give the second and third their real categories (the import defaults to 上装).
    await page.evaluate(() => {
      const state = JSON.parse(localStorage.getItem('yixu.wardrobe.v1')!)
      const kinds = ['tops', 'bottoms', 'shoes']
      state.garments.forEach((g: { category: string }, i: number) => { g.category = kinds[i]! })
      localStorage.setItem('yixu.wardrobe.v1', JSON.stringify(state))
    })
    await page.reload()
    await page.getByText('今天，穿喜欢的。').waitFor()
    expect((await garments()).map((g) => g.category)).toEqual(['tops', 'bottoms', 'shoes'])
  })

  it('放进搭配台后自动抠图：三件都抠出来，质量不是“差”，并启用', async () => {
    await nav('试衣间').click()
    for (const name of ['shirt', 'trousers', 'shoes']) await page.locator('.hanging', { hasText: name }).click()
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
    await page.reload()
    await nav('试衣间').click()
    await page.locator('.hanging', { hasText: 'shirt' }).waitFor()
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
    await page.reload()
    await nav('试衣间').click()
    await page.locator('.hanging', { hasText: 'shirt' }).click()
    await expect.poll(async () => (await garments())[0]!.cutout!.mediaId, { timeout: 10_000 }).not.toBe(before)
    expect((await garments())[0]!.cutout).toMatchObject({ method: 2, enabled: true, checked: false })
  })

  it('“调整抠图”能打开，显示原照片和抠图效果，并能保存新的设置', async () => {
    await nav('衣橱').click()
    await page.locator('.garment-card').first().locator('button, uni-button').first().click()
    await page.getByText('这件衣服').waitFor()
    await page.getByText('搭配台和 AI 试穿都用抠好的样子', { exact: false }).first().waitFor()
    await openSheet()
    await shot('cutout-sheet')
    const before = (await garments())[0]!.cutout!.mediaId
    await button('保存并使用').click()
    await expect.poll(async () => (await garments())[0]!.cutout!.mediaId, { timeout: 10_000 }).not.toBe(before)
    expect((await garments())[0]!.cutout).toMatchObject({ marks: [], checked: true })
  })

  it('在两张图上点一下，都会记在照片上点到的地方，并马上重新抠；可以撤销', async () => {
    await openSheet()
    const tap = async (where: string, x: number, y: number, width: number, height: number) => {
      const frame = (await page.locator(where).boundingBox())!, scale = Math.min(frame.width / width, frame.height / height), before = await shown()
      await page.mouse.click(frame.x + frame.width / 2 + (x - 0.5) * width * scale, frame.y + frame.height / 2 + (y - 0.5) * height * scale)
      await expect.poll(shown, { timeout: 10_000 }).not.toBe(before)
    }
    await tap('.photo-frame.original', 0.5, 0.6, 720, 900) // Says that the middle of the shirt is backdrop.
    await page.locator('uni-button', { hasText: '这里是衣服' }).click()
    await tap('.photo-frame.original', 0.05, 0.95, 720, 900) // And that the lower left corner of the photo is garment, so the result now reaches there.
    await shot('cutout-marks')
    await tap('.photo-frame.checker', 0.5, 0.2, 580, 740)
    await button('撤销').click()
    await button('保存并使用').click()
    await expect.poll(async () => (await garments())[0]!.cutout!.marks.length, { timeout: 10_000 }).toBe(2)
    const [hole, corner] = (await garments())[0]!.cutout!.marks
    expect(hole!.keep).toBe(false); expect(hole!.x).toBeCloseTo(0.5, 1); expect(hole!.y).toBeCloseTo(0.6, 1)
    expect(corner!.keep).toBe(true); expect(corner!.x).toBeCloseTo(0.05, 1); expect(corner!.y).toBeCloseTo(0.95, 1)
  })

  it('“不使用抠图”会记住：搭配台显示原照片，刷新后也不会自己抠回来；恢复自动再保存就又用上', async () => {
    await openSheet()
    await button('不使用抠图').click()
    await page.getByText('没有使用抠图，搭配台和 AI 试穿都用原照片。').waitFor()
    expect((await garments())[0]!.cutout).toMatchObject({ enabled: false, checked: true })
    await page.reload()
    await nav('试衣间').click()
    await page.locator('.hanging', { hasText: 'shirt' }).click()
    await page.locator('.stage .piece').first().waitFor()
    await page.waitForTimeout(1200)
    expect(await page.locator('.stage .piece.cut').count()).toBe(0)
    expect((await garments())[0]!.cutout!.enabled).toBe(false)
    await nav('衣橱').click()
    await page.locator('.garment-card').first().locator('button, uni-button').first().click()
    await openSheet()
    await button('恢复自动').click()
    await expect.poll(async () => page.locator('.checker .working').count(), { timeout: 10_000 }).toBe(0)
    await button('保存并使用').click()
    await expect.poll(async () => (await garments())[0]!.cutout, { timeout: 10_000 }).toMatchObject({ enabled: true, marks: [] })
    await page.reload() // Clears the stage for the next test.
  })

  it('加密备份再恢复后，抠图仍然对应得上，搭配台还在用抠图', async () => {
    await page.keyboard.press('Escape').catch(() => undefined)
    await nav('我的').click()
    await button('加密备份 / 恢复').click()
    await page.locator('uni-input[aria-label="备份密码"] input').fill('correct-horse-battery')
    const [download] = await Promise.all([page.waitForEvent('download'), button('导出加密备份').click()])
    const file = join(mkdtempSync(join(tmpdir(), 'yixu-cut-')), 'backup.yixu')
    await download.saveAs(file)
    expect(readFileSync(file, 'utf8').length).toBeGreaterThan(1000)
    await page.getByText('加密备份已生成').first().waitFor()
    await page.keyboard.press('Escape')
    await button('加密备份 / 恢复').click()
    await page.locator('uni-input[aria-label="备份密码"] input').fill('correct-horse-battery')
    const [chooser] = await Promise.all([page.waitForEvent('filechooser'), button('选择文件恢复').click()])
    await chooser.setFiles(file)
    await page.locator('.uni-modal__btn_primary').click()
    await page.getByText('衣橱已恢复').first().waitFor()
    await page.keyboard.press('Escape')
    const restored = await garments()
    expect(restored.every((g) => g.cutout && g.cutout.enabled)).toBe(true)
    await nav('试衣间').click()
    for (const name of ['shirt', 'trousers', 'shoes']) await page.locator('.hanging', { hasText: name }).click()
    await expect.poll(async () => page.locator('.stage .piece.cut').count(), { timeout: 10_000 }).toBe(3)
  })

  it('整个流程没有页面错误、控制台错误、失败请求或外部请求', () => {
    expect(problems).toEqual([])
  })
})
