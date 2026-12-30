import { launchBrowser } from './browser'
import { spawn, type ChildProcess } from 'node:child_process'
import { existsSync, readFileSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { type Browser, type BrowserContext, type Locator, type Page } from 'playwright-core'
import { addPhotos, button as buttonOn, closeSheet, field as fieldOn, nav, reload, settings, sheet, started } from './app'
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
  page.setDefaultTimeout(12_000)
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

const button = (text: string): Locator => buttonOn(page, text)
const field = (label: string): Locator => fieldOn(page, label)
const tab = (name: string): Promise<void> => page.locator('.tabs .tab', { hasText: name }).click()
const confirm = async (): Promise<void> => { await page.locator('.uni-modal__btn_primary').click() }
const cards = (): Locator => page.locator('.garment-card')
const toast = async (text: string) => { await page.getByText(text).first().waitFor({ state: 'visible', timeout: 8000 }) }
const cardCount = (count: number) => page.waitForFunction((wanted) => document.querySelectorAll('.garment-card').length === wanted, count)
/** What a number of the statistics says, for example “近 30 天穿着记录”. */
const figure = (label: string) => page.locator('.stat-numbers > uni-view', { hasText: label }).locator('.stat-value').innerText()

describe('主流程：导入 → 编辑 → 搭配 → 计划 → 穿着 → 统计 → 批量 → 备份恢复', () => {
  it('打开后是空衣橱，没有示例数据', async () => {
    await page.goto(BASE)
    await started(page)
    await nav(page, '衣橱')
    await page.getByText('衣橱还是空的').waitFor()
    expect(await cards().count()).toBe(0)
  })

  it('通过真实文件选择器导入三件衣服并编辑名称', async () => {
    await addPhotos(page, [
      { name: 'shirt.png', mimeType: 'image/png', buffer: solidPng(120, 160, [200, 210, 240]) },
      { name: 'trousers.png', mimeType: 'image/png', buffer: solidPng(120, 160, [60, 70, 90]) },
      { name: 'coat.png', mimeType: 'image/png', buffer: solidPng(120, 160, [200, 180, 140]) },
    ])
    await field('名称').fill('白衬衫')
    await button('保存').click()
    await toast('已保存')
    await sheet(page, '编辑衣服').waitFor({ state: 'hidden' })
    expect(await cards().count()).toBe(3)
    await page.locator('uni-image.asset-image').first().waitFor()
    expect(await page.locator('uni-image.asset-image').count()).toBe(3)
    await page.getByText('白衬衫').first().waitFor()
  })

  it('选了一张读不出来的图片：用中文说明白，什么也不加', async () => {
    await page.locator('uni-button[aria-label="添加衣服"]').click()
    const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.locator('.pop-item', { hasText: '从相册选' }).click()])
    await chooser.setFiles([{ name: 'broken.jpg', mimeType: 'image/jpeg', buffer: Buffer.from('this is not a picture') }])
    await toast('这张图片读取不了，请换一张') // A message of one sentence is shown without its full stop.
    expect(await cards().count()).toBe(3)
    expect(await sheet(page, '编辑衣服').count()).toBe(0)
  })

  it('选两件存为搭配，并安排到今天', async () => {
    await page.locator('.finder uni-button', { hasText: '选择' }).click()
    await cards().nth(0).locator('.card-open').click()
    await cards().nth(1).locator('.card-open').click()
    await page.getByText('已选 2 件').waitFor()
    await button('存为搭配').click()
    await sheet(page, '保存搭配').waitFor()
    await field('搭配名称').fill('周一通勤')
    await button('保存并安排').click()
    await toast('搭配已保存')
    await sheet(page, '哪天穿').waitFor()
    await button('安排在').click()
    await toast('已安排在')
    await page.locator('.plan-name', { hasText: '周一通勤' }).waitFor() // It leads to that day in the calendar.
  })

  it('安排不算穿过；点“今天穿了”才记录，点错了可以撤销', async () => {
    expect(await page.locator('.worn').count()).toBe(0)
    await button('今天穿了').click()
    await page.locator('.worn', { hasText: '已穿' }).waitFor()
    await page.locator('.undo-button').click()
    await page.locator('.worn').waitFor({ state: 'detached' })
    await button('今天穿了').click()
    await page.locator('.worn', { hasText: '已穿' }).waitFor()
  })

  it('统计反映实际穿着：近 30 天 1 次', async () => {
    await nav(page, '衣橱')
    await tab('统计')
    expect(await figure('近 30 天穿着记录')).toBe('1')
    expect(await figure('件衣服')).toBe('3')
    expect(await page.locator('.usage-row').first().innerText()).toContain('穿过 1 次')
  })

  it('全选后批量设为喜欢，三件都有红心', async () => {
    await tab('已有')
    await page.locator('.finder uni-button', { hasText: '选择' }).click()
    await button('全选').click()
    await page.getByText('已选 3 件').waitFor()
    await button('批量修改').click()
    await sheet(page, '批量修改 3 件').waitFor()
    await page.locator('.modal .chip', { hasText: /^喜欢$/ }).click()
    await button('修改 3 件').click()
    await toast('已修改 3 件')
    await expect.poll(() => page.locator('.card-heart.liked').count()).toBe(3)
  })

  it('刷新后数据与照片仍在', async () => {
    await reload(page)
    await nav(page, '衣橱')
    await cards().first().waitFor()
    expect(await cards().count()).toBe(3)
    await page.locator('uni-image.asset-image').first().waitFor()
    expect(await page.locator('uni-image.asset-image').count()).toBe(3)
  })

  let backupFile = ''
  it('导出加密备份：文件里没有明文', async () => {
    await settings(page, '备份与导出')
    await field('备份密码').fill('correct-horse-battery')
    const [download] = await Promise.all([page.waitForEvent('download'), button('导出备份').click()])
    backupFile = join(mkdtempSync(join(tmpdir(), 'yixu-e2e-')), 'backup.yixu')
    await download.saveAs(backupFile)
    const raw = readFileSync(backupFile, 'utf8')
    expect(raw.length).toBeGreaterThan(1000)
    for (const secret of ['周一通勤', '白衬衫', 'correct-horse-battery']) expect(raw).not.toContain(secret)
    await toast('备份已生成')
  })

  it('导出时界面显示进度条；点“取消”会停下，没有下载，也没有改动', async () => {
    await field('备份密码').fill('correct-horse-battery')
    let downloads = 0
    const count = () => { downloads += 1 }
    page.on('download', count)
    // The cancel button is pressed the instant it appears (a tiny wardrobe finishes too quickly to chase it from outside the page).
    await page.evaluate(() => { new MutationObserver((_records, observer) => { const cancel = document.querySelector('[aria-label="取消备份或恢复"]') as HTMLElement | null; if (cancel) { cancel.click(); observer.disconnect() } }).observe(document.body, { childList: true, subtree: true }) })
    await button('导出备份').click()
    await toast('已取消')
    await page.locator('[aria-label="备份进度"]').waitFor({ state: 'detached', timeout: 5000 })
    page.off('download', count)
    expect(downloads).toBe(0)
  })

  it('在搭配里的衣服不能删除；别的可以删除，删错了可以撤销', async () => {
    const remove = async (at: number) => {
      await cards().nth(at).locator('.card-open').click()
      await page.locator('.tool', { hasText: '更多' }).click()
      await page.locator('.pop-item', { hasText: '删除' }).click()
    }
    await nav(page, '衣橱')
    await remove(0)
    await toast('它在搭配或穿着记录里，不能删除')
    await closeSheet(page)
    expect(await cards().count()).toBe(3)
    await remove(2)
    await cardCount(2)
    await page.locator('.undo-bar', { hasText: '已删除' }).locator('.undo-button').click()
    await cardCount(3)
    await expect.poll(() => page.locator('uni-image.asset-image').count()).toBe(3) // With its photo.
    await remove(2)
    await cardCount(2)
  })

  const restoreWith = async (password: string) => {
    await settings(page, '备份与导出')
    await field('备份密码').fill(password)
    const [chooser] = await Promise.all([page.waitForEvent('filechooser'), button('从备份恢复').click()])
    await chooser.setFiles(backupFile)
    await confirm()
  }
  it('用错误密码恢复会失败且不改动现有衣橱', async () => {
    await restoreWith('definitely-the-wrong-one')
    await toast('密码不正确')
    await nav(page, '衣橱')
    await cards().first().waitFor()
    expect(await cards().count()).toBe(2)
  })

  it('用正确密码恢复，衣服回到 3 件', async () => {
    await restoreWith('correct-horse-battery')
    await toast('衣橱已恢复')
    await nav(page, '衣橱')
    await cardCount(3)
    await page.locator('uni-image.asset-image').first().waitFor()
    expect(await page.locator('uni-image.asset-image').count()).toBe(3)
  })

  it('恢复后留下的旧照片能被找到并清理', async () => {
    await settings(page, '存储空间')
    const unused = page.locator('.profile-page .cell', { hasText: '没用到的照片' })
    await expect.poll(() => unused.innerText()).toMatch(/[1-9]\d* 份/)
    await button('清理没用到的照片').click()
    await confirm()
    await toast('已清理')
    await expect.poll(() => unused.innerText()).toContain('0 份')
    await nav(page, '衣橱')
    await cards().first().waitFor()
    await page.locator('uni-image.asset-image').first().waitFor()
    expect(await page.locator('uni-image.asset-image').count()).toBe(3) // Cleaning leftovers never touches live photos.
  })

  it('整个流程没有页面错误、控制台错误或失败请求', () => {
    expect(problems).toEqual([])
  })
})
