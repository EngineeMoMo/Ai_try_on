import { launchBrowser } from './browser'
import { spawn, type ChildProcess } from 'node:child_process'
import { existsSync, readFileSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { type Browser, type BrowserContext, type Locator, type Page } from 'playwright-core'
import { solidPng } from './png'

const ROOT = fileURLToPath(new URL('../../../', import.meta.url))
const WEB = join(ROOT, 'apps', 'mobile', 'dist', 'build', 'h5')
const PORT = 8031
// Set YIXU_E2E_BASE (e.g. http://127.0.0.1:8000) to test an already running server, such as the Docker deployment.
const EXTERNAL = (process.env.YIXU_E2E_BASE ?? '').replace(/\/+$/, '')
const BASE = EXTERNAL || `http://127.0.0.1:${PORT}`
const PYTHON = [join(ROOT, 'services/api/.venv/Scripts/python.exe'), join(ROOT, 'services/api/.venv/bin/python')].find(existsSync)

let server: ChildProcess, browser: Browser, context: BrowserContext, page: Page
const problems: string[] = []

async function waitForServer(): Promise<void> {
  for (let i = 0; i < 60; i++) {
    try { if ((await fetch(`${BASE}/api/health`)).ok) return } catch { /* still starting */ }
    await new Promise((r) => setTimeout(r, 500))
  }
  throw new Error('The test API did not start.')
}

beforeAll(async () => {
  if (!EXTERNAL) {
    if (!existsSync(join(WEB, 'index.html'))) throw new Error('Build the app first: npm run build (npm run test:e2e does this for you).')
    if (!PYTHON) throw new Error('Backend environment missing: create services/api/.venv (docs/quickstart.md).')
    // Smoke mode = disposable data directory, loopback only, no model providers, no paid calls.
    server = spawn(PYTHON, [join(ROOT, 'tools/run-api.py'), '--smoke-test', '--web-root', WEB, '--port', String(PORT)], { cwd: ROOT, stdio: 'ignore' })
  }
  await waitForServer()
  browser = await launchBrowser()
  if (!browser) throw new Error('No Edge or Chrome found for end-to-end tests.')
  context = await browser.newContext({ viewport: { width: 1280, height: 900 }, acceptDownloads: true })
  page = await context.newPage()
  page.on('pageerror', (error) => problems.push(`pageerror: ${error.message}`))
  page.on('console', (message) => { if (message.type() === 'error') problems.push(`console: ${message.text()}`) })
  // A blob: image that the page itself replaced or removed mid-load is aborted by the browser; that is not a failure.
  page.on('requestfailed', (request) => { const reason = request.failure()?.errorText ?? ''; if (request.url().startsWith('blob:') && reason === 'net::ERR_ABORTED') return; problems.push(`requestfailed: ${request.url()} ${reason}`) })
  // A private app must only ever talk to its own origin: any other host is a leak.
  page.on('request', (request) => { if (!request.url().startsWith(BASE) && !/^(data|blob):/.test(request.url())) problems.push(`external request: ${request.url()}`) })
  page.on('response', (response) => { if (response.status() >= 400) problems.push(`http ${response.status()}: ${response.url()}`) })
})

afterAll(async () => {
  await browser?.close()
  server?.kill()
})

const button = (text: string): Locator => page.locator('uni-button', { hasText: text })
const nav = (name: string): Locator => page.locator('.main-nav .nav-item', { hasText: name })
const field = (label: string): Locator => page.locator(`uni-input[aria-label="${label}"] input`)
const confirm = async (): Promise<void> => { await page.locator('.uni-modal__btn_primary').click() }
const cards = (): Locator => page.locator('.garment-card')
const toast = async (text: string) => { await page.getByText(text).first().waitFor({ state: 'visible', timeout: 8000 }) }

describe('主流程：导入 → 编辑 → 搭配 → 计划 → 穿着 → 统计 → 批量 → 备份恢复', () => {
  it('打开后是空衣橱，没有示例数据', async () => {
    await page.goto(BASE)
    await page.getByText('今天，穿喜欢的。').waitFor()
    await nav('衣橱').click()
    await page.getByText('先从常穿的那几件开始').waitFor()
    expect(await cards().count()).toBe(0)
  })

  it('通过真实文件选择器导入三件衣物并编辑名称', async () => {
    const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.locator('uni-button.primary', { hasText: '添加衣物' }).click()])
    await chooser.setFiles([
      { name: 'shirt.png', mimeType: 'image/png', buffer: solidPng(120, 160, [200, 210, 240]) },
      { name: 'trousers.png', mimeType: 'image/png', buffer: solidPng(120, 160, [60, 70, 90]) },
      { name: 'coat.png', mimeType: 'image/png', buffer: solidPng(120, 160, [200, 180, 140]) },
    ])
    await page.getByText('这件衣服').waitFor()
    await field('衣物名称').fill('白衬衫')
    await button('保存修改').click()
    await toast('衣物已保存')
    await page.getByText('这件衣服').waitFor({ state: 'hidden' })
    expect(await cards().count()).toBe(3)
    await page.locator('uni-image.asset-image').first().waitFor()
    expect(await page.locator('uni-image.asset-image').count()).toBe(3)
    await page.getByText('白衬衫').first().waitFor()
  })

  it('选两件保存为搭配，并安排到今天', async () => {
    await button('多选 / 批量').click()
    await cards().nth(0).locator('button, uni-button').first().click()
    await cards().nth(1).locator('button, uni-button').first().click()
    await page.getByText('已选择 2 件').waitFor()
    await button('保存为搭配').click()
    await page.getByText('给这套搭配起个名字').waitFor()
    await field('搭配名称').fill('周一通勤')
    await button('收藏搭配').click()
    await toast('搭配已收藏')
    await page.getByText('安排哪天穿？').waitFor()
    await button('加入穿搭计划').click()
    await toast('已加入穿搭计划')
    await page.getByText('周一通勤').first().waitFor()
  })

  it('计划不计穿着；点“今天穿过了”后才记录', async () => {
    await page.getByText('已记录穿着').waitFor({ state: 'hidden', timeout: 1000 }).catch(() => undefined)
    expect(await page.getByText('已记录穿着').count()).toBe(0)
    await button('今天穿过了').click()
    await page.getByText('已记录穿着').waitFor()
  })

  it('统计页反映实际穿着：近30天 1 次', async () => {
    await nav('衣橱').click()
    await button('衣橱统计').click()
    const tile = page.locator('.stat-tile', { hasText: '近30天穿着' })
    await tile.waitFor()
    expect(await tile.innerText()).toContain('1 次')
    expect(await page.locator('.stat-tile', { hasText: '已有衣物' }).innerText()).toContain('3 件')
    expect(await page.locator('.panel', { hasText: '穿得最多' }).first().innerText()).toContain('穿过 1 次')
  })

  it('全选后批量设为喜欢，统计更新', async () => {
    await button('已有衣服').click()
    await button('多选 / 批量').click()
    await button('全选当前3件').click()
    await page.getByText('已选择 3 件').waitFor()
    await button('批量修改').click()
    await page.getByText('批量修改 3 件').waitFor()
    await button('设为喜欢').click()
    await button('应用到 3 件').click()
    await toast('已修改3件')
    await button('衣橱统计').click()
    expect(await page.locator('.stat-tile', { hasText: '已有衣物' }).innerText()).toContain('3 件是心头好')
  })

  it('刷新后数据与照片仍在', async () => {
    await page.reload()
    await nav('衣橱').click()
    await cards().first().waitFor()
    expect(await cards().count()).toBe(3)
    await page.locator('uni-image.asset-image').first().waitFor()
    expect(await page.locator('uni-image.asset-image').count()).toBe(3)
  })

  let backupFile = ''
  it('导出加密备份：文件里没有明文', async () => {
    await nav('我的').click()
    await button('加密备份 / 恢复').click()
    await field('备份密码').fill('correct-horse-battery')
    const [download] = await Promise.all([page.waitForEvent('download'), button('导出加密备份').click()])
    backupFile = join(mkdtempSync(join(tmpdir(), 'yixu-e2e-')), 'backup.yixu')
    await download.saveAs(backupFile)
    const raw = readFileSync(backupFile, 'utf8')
    expect(raw.length).toBeGreaterThan(1000)
    for (const secret of ['周一通勤', '白衬衫', 'correct-horse-battery']) expect(raw).not.toContain(secret)
    await toast('加密备份已生成')
    await page.keyboard.press('Escape')
  })

  it('导出时界面显示进度条；点“取消”会停下，没有下载，也没有改动', async () => {
    await nav('我的').click()
    await button('加密备份 / 恢复').click()
    await field('备份密码').fill('correct-horse-battery')
    let downloads = 0
    const count = () => { downloads += 1 }
    page.on('download', count)
    // The cancel button is pressed the instant it appears (a tiny wardrobe finishes too quickly to chase it from outside the page).
    await page.evaluate(() => { new MutationObserver((_records, observer) => { const cancel = document.querySelector('[aria-label="取消备份或恢复"]') as HTMLElement | null; if (cancel) { cancel.click(); observer.disconnect() } }).observe(document.body, { childList: true, subtree: true }) })
    await button('导出加密备份').click()
    await toast('已取消')
    await page.locator('[aria-label="备份进度"]').waitFor({ state: 'detached', timeout: 5000 })
    page.off('download', count)
    expect(downloads).toBe(0)
    await page.keyboard.press('Escape')
  })

  it('没有搭配引用的衣物可删除；被引用的受保护', async () => {
    await nav('衣橱').click()
    await cards().nth(0).locator('button, uni-button').first().click()
    await button('删除衣物').click()
    await confirm()
    await toast('这件衣物仍在搭配')
    await page.keyboard.press('Escape')
    await cards().nth(2).locator('button, uni-button').first().click()
    await button('删除衣物').click()
    await confirm()
    await toast('衣物已删除')
    await page.waitForFunction(() => document.querySelectorAll('.garment-card').length === 2)
  })

  it('用错误密码恢复会失败且不改动现有衣橱', async () => {
    await nav('我的').click()
    await button('加密备份 / 恢复').click()
    await field('备份密码').fill('definitely-the-wrong-one')
    const [chooser] = await Promise.all([page.waitForEvent('filechooser'), button('选择文件恢复').click()])
    await chooser.setFiles(backupFile)
    await confirm()
    await toast('密码不正确')
    await page.keyboard.press('Escape')
    await nav('衣橱').click()
    await cards().first().waitFor()
    expect(await cards().count()).toBe(2)
  })

  it('用正确密码恢复，衣物回到 3 件', async () => {
    await nav('我的').click()
    await button('加密备份 / 恢复').click()
    await field('备份密码').fill('correct-horse-battery')
    const [chooser] = await Promise.all([page.waitForEvent('filechooser'), button('选择文件恢复').click()])
    await chooser.setFiles(backupFile)
    await confirm()
    await toast('衣橱已恢复')
    await page.keyboard.press('Escape')
    await nav('衣橱').click()
    await page.waitForFunction(() => document.querySelectorAll('.garment-card').length === 3)
    await page.locator('uni-image.asset-image').first().waitFor()
    expect(await page.locator('uni-image.asset-image').count()).toBe(3)
  })

  it('恢复后遗留的旧照片能被识别并清理', async () => {
    await nav('我的').click()
    await page.getByText('未登记的残留文件').waitFor()
    await button('清理未使用照片').click()
    await confirm()
    await page.getByText('没有可清理的照片').waitFor()
    await nav('衣橱').click()
    await cards().first().waitFor()
    await page.locator('uni-image.asset-image').first().waitFor()
    expect(await page.locator('uni-image.asset-image').count()).toBe(3) // Cleaning leftovers never touches live photos.
  })

  it('整个流程没有页面错误、控制台错误或失败请求', () => {
    expect(problems).toEqual([])
  })
})
