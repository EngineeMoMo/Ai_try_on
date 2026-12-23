import { launchBrowser } from './browser'
import { spawn, type ChildProcess } from 'node:child_process'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { type Browser, type BrowserContext, type Locator, type Page } from 'playwright-core'
import { solidPng } from './png'

const ROOT = fileURLToPath(new URL('../../../', import.meta.url))
const WEB = join(ROOT, 'apps', 'mobile', 'dist', 'build', 'h5')
const PORT = 8032
// Set YIXU_E2E_BASE (e.g. http://127.0.0.1:8000) to test an already running server, such as the Docker deployment.
const EXTERNAL = (process.env.YIXU_E2E_BASE ?? '').replace(/\/+$/, '')
const BASE = EXTERNAL || `http://127.0.0.1:${PORT}`
const PYTHON = [join(ROOT, 'services/api/.venv/Scripts/python.exe'), join(ROOT, 'services/api/.venv/bin/python')].find(existsSync)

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
  context = await browser.newContext({ viewport: { width: 1280, height: 900 }, acceptDownloads: true })
  page = await context.newPage()
  page.on('pageerror', (error) => problems.push(`pageerror: ${error.message}`))
  page.on('console', (message) => { if (message.type() === 'error') problems.push(`console: ${message.text()}`) })
  page.on('request', (request) => { if (!request.url().startsWith(BASE) && !/^(data|blob):/.test(request.url())) problems.push(`external request: ${request.url()}`) })
  // A blob: image that the page itself replaced or removed mid-load is aborted by the browser; that is not a failure.
  page.on('requestfailed', (request) => { const reason = request.failure()?.errorText ?? ''; if (request.url().startsWith('blob:') && reason === 'net::ERR_ABORTED') return; problems.push(`requestfailed: ${request.url()} ${reason}`) })
})
afterAll(async () => { await browser?.close(); server?.kill() })

const button = (text: string): Locator => page.locator('uni-button', { hasText: text })
const nav = (name: string): Locator => page.locator('.sidebar .nav-item', { hasText: name })
const field = (label: string): Locator => page.locator(`uni-input[aria-label="${label}"] input`)
const hanger = (name: string): Locator => page.locator('.hanging', { hasText: name })
const pieces = async () => page.locator('.stage .piece').count()
const slotLabels = async () => page.locator('.slot-row .slot-label').allInnerTexts()
const toast = async (text: string) => { await page.getByText(text).first().waitFor({ state: 'visible', timeout: 8000 }) }

describe('搭配台（示例衣橱）', () => {
  it('试衣间默认是搭配台，衣帽架上有全部衣物', async () => {
    await page.goto(BASE)
    await page.getByText('今天，穿喜欢的。').waitFor()
    await button('先看看示例').first().click()
    await nav('试衣间').click()
    await page.locator('.mode-tabs').waitFor()
    expect(await page.locator('.mode-tabs uni-button').allInnerTexts()).toEqual(['搭配台', 'AI 试穿'])
    await page.getByText('像在衣帽架上挑衣服').waitFor()
    expect(await page.locator('.hanging').count()).toBe(11)
    expect(await pieces()).toBe(0)
  })

  it('点一下穿上：帽子、围巾、上装、下装、鞋各就各位，并有颜色提示', async () => {
    for (const name of ['黑色渔夫帽', '玫瑰红羊毛围巾', '蓝色条纹衬衫', '炭灰色垂感长裤', '奶白色休闲鞋']) await hanger(name).click()
    expect(await pieces()).toBe(5)
    expect(await slotLabels()).toEqual(['帽子', '围巾', '上装', '下装', '鞋履'])
    await page.getByText('颜色比较协调。').waitFor()
    expect(await page.locator('.hanging.on').count()).toBe(5)
  })

  it('连衣裙换掉上装和下装；再点一下取下', async () => {
    await hanger('海军蓝连衣裙').click()
    expect(await slotLabels()).toEqual(['帽子', '围巾', '连衣裙', '鞋履'])
    await hanger('海军蓝连衣裙').click()
    expect(await slotLabels()).toEqual(['帽子', '围巾', '鞋履'])
    await page.getByText('还没选上装或连衣裙').waitFor()
  })

  it('点人台上的衣服也能取下；“上一件/下一件”在同一部位里换', async () => {
    await page.locator('.stage .piece[aria-label^="取下围巾"]').click()
    expect(await slotLabels()).toEqual(['帽子', '鞋履'])
    await hanger('白色基础 T 恤').click() // In the laundry, but free mixing still allows it, with a warning.
    await page.getByText('正在洗护').waitFor()
    await page.locator('.slot-row', { hasText: '上装' }).locator('uni-button', { hasText: '下一件' }).click()
    const top = await page.locator('.slot-row', { hasText: '上装' }).locator('.slot-name').innerText()
    expect(top).not.toBe('白色基础 T 恤')
  })

  it('保存搭配后进入编辑；在计划页的收藏里能看到，并能回到搭配台继续改', async () => {
    await field('搭配名称').fill('周五晚餐')
    await button('约会').click()
    await button('保存搭配').click()
    await toast('搭配已保存')
    await page.getByText('正在编辑：周五晚餐').waitFor()
    await nav('计划').click()
    await page.getByText('周五晚餐').first().waitFor()
    await page.locator('.saved-look', { hasText: '周五晚餐' }).locator('uni-button', { hasText: '在搭配台打开' }).click()
    await page.getByText('正在编辑：周五晚餐').waitFor()
    const before = await pieces()
    await page.locator('.stage .piece').first().click()
    await button('保存修改').click()
    await toast('搭配已更新')
    expect(await pieces()).toBe(before - 1)
  })

  it('今天页的“看上身”把推荐的一整套穿到人台上', async () => {
    await nav('今天').click()
    await button('看上身').click()
    await page.locator('.mode-tabs').waitFor()
    expect(await pieces()).toBeGreaterThanOrEqual(3)
    await page.getByText('搭配预览：把衣服摆在人台上看整体，不是 AI 试穿').waitFor()
  })
})

describe('搭配台（用自己的照片）', () => {
  it('导入两张照片，批量设为下装，搭配台里两件都显示出来', async () => {
    await page.goto(BASE)
    await page.evaluate(() => { localStorage.clear(); indexedDB.deleteDatabase('yixu-media-v1') })
    await page.reload()
    await page.getByText('今天，穿喜欢的。').waitFor()
    await nav('衣橱').click()
    const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.locator('uni-button.primary', { hasText: '添加衣物' }).click()])
    await chooser.setFiles([
      { name: 'shirt.png', mimeType: 'image/png', buffer: solidPng(120, 160, [200, 210, 240]) },
      { name: 'trousers.png', mimeType: 'image/png', buffer: solidPng(120, 160, [60, 70, 90]) },
    ])
    await page.getByText('这件衣服').waitFor()
    await page.keyboard.press('Escape')
    await button('多选 / 批量').click()
    await page.locator('.garment-card').nth(1).locator('button, uni-button').first().click()
    await button('批量修改').click()
    await button('下装').last().click()
    await button('应用到 1 件').click()
    await toast('已修改1件')
    await button('多选 / 批量').click().catch(() => undefined)
    await button('全选当前2件').click().catch(() => undefined)
    await button('去搭配台').click()
    await page.locator('.mode-tabs').waitFor()
    expect(await slotLabels()).toEqual(['上装', '下装'])
    expect(await pieces()).toBe(2)
    // Each piece shows its photo (a whole-frame colour block has nothing to cut out, so the original is used).
    await expect.poll(async () => page.locator('.stage .piece-img').evaluateAll((els) => els.filter((el) => getComputedStyle(el).backgroundImage.includes('blob:')).length), { timeout: 10_000 }).toBe(2)
  })
})

describe('整体', () => {
  it('没有页面错误、控制台错误、失败请求或外部请求', () => {
    expect(problems).toEqual([])
  })
})
