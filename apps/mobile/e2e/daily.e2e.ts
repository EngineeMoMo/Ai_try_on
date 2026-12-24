import { launchBrowser } from './browser'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { type Browser, type Locator, type Page } from 'playwright-core'
import { solidPng } from './png'
import { startServer, type Server } from './server'
import { openWardrobe, savedWardrobe, type Piece } from './wardrobe'

/** Everyday use in the real app: planning today's look, seasons and temperature that move on with the calendar, and a wardrobe of a few hundred pieces. */
const PORT = 8046
let server: Server, browser: Browser
const problems: string[] = []

async function open(pieces: Piece[], more: Parameters<typeof openWardrobe>[3] & { day?: string, phone?: boolean } = {}): Promise<Page> {
  const context = await browser.newContext({ viewport: more.phone ? { width: 390, height: 844 } : { width: 1280, height: 1000 }, serviceWorkers: 'block' })
  const page = await context.newPage()
  page.setDefaultTimeout(10_000)
  page.on('pageerror', (e) => problems.push(`pageerror: ${e.message}`))
  page.on('console', (m) => { if (m.type() === 'error') problems.push(`console: ${m.text()}`) })
  page.on('request', (r) => { if (!r.url().startsWith(server.base) && !/^(data|blob):/.test(r.url())) problems.push(`external request: ${r.url()}`) })
  if (more.day) await page.clock.install({ time: new Date(`${more.day}T08:00:00`) })
  await openWardrobe(page, server.base, pieces, more)
  return page
}
const button = (page: Page, text: string): Locator => page.locator('uni-button', { hasText: text })
const nav = (page: Page, name: string): Locator => page.locator('.main-nav .nav-item', { hasText: name })
const chip = (page: Page): Locator => page.locator('.today-controls .context-chip').first()
async function pickSeason(page: Page, name: string) {
  await chip(page).click()
  await page.locator('.uni-picker-select .uni-picker-item', { hasText: name }).first().click()
  await page.waitForTimeout(600) // uni-app finishes closing the list on a timer and ignores taps until then.
}

beforeAll(async () => { server = await startServer(PORT); browser = await launchBrowser() })
afterAll(async () => { await browser?.close(); server?.stop() })

const BASICS: Piece[] = [
  { name: '针织衫', category: 'tops' }, { name: '牛仔裤', category: 'bottoms' }, { name: '大衣', category: 'outerwear' }, { name: '短靴', category: 'shoes' },
]

describe('安排今天的一套', () => {
  it('同一套点几次“安排穿这套”都只保存一份搭配，安排进日历的也是这一份', async () => {
    const page = await open(BASICS)
    for (let time = 0; time < 3; time++) {
      await button(page, '安排穿这套').click()
      await page.getByText('安排哪天穿？').waitFor()
      await button(page, '稍后安排').click()
      await page.getByText('安排哪天穿？').waitFor({ state: 'hidden' })
    }
    await button(page, '安排穿这套').click(); await button(page, '加入穿搭计划').click()
    await page.getByText('已加入穿搭计划').waitFor()
    const { outfits, plans } = await savedWardrobe(page)
    expect(outfits).toHaveLength(1)
    expect(plans.map((plan) => plan.outfitId)).toEqual([outfits[0]!.id])
    await page.context().close()
  })
})

describe('季节和气温跟着日历走', () => {
  it('以前存下的季节不再一直用下去；手动选的只用到换季，也可以改回自动', async () => {
    const page = await open(BASICS, { day: '2026-12-20', settings: { season: '秋' } })
    expect((await chip(page).innerText()).trim()).toBe('冬季')
    await pickSeason(page, '春季')
    await page.locator('.context-chip', { hasText: '春季（手动）' }).waitFor()
    await page.reload(); await page.locator('.context-chip', { hasText: '春季（手动）' }).waitFor()
    await pickSeason(page, '自动')
    await page.locator('.context-chip', { hasText: '冬季' }).waitFor()
    await pickSeason(page, '秋季')
    await page.locator('.context-chip', { hasText: '秋季（手动）' }).waitFor()
    // The page simply stays open until spring; coming back to it is enough.
    await page.clock.setSystemTime(new Date('2027-03-02T08:00:00'))
    await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))
    await page.locator('.context-chip', { hasText: '春季' }).waitFor()
    expect(await chip(page).innerText()).not.toContain('手动')
    expect(await page.locator('.subtitle').first().innerText()).toContain('3月2日')
    await page.context().close()
  })

  it('气温只影响当天的推荐，第二天就不再算数；不合理的数字不会保存', async () => {
    const page = await open(BASICS, { day: '2026-12-20' })
    const board = () => page.locator('.look-pieces').first().innerText()
    expect(await board()).toContain('大衣')
    await nav(page, '我的').click()
    const temperature = page.locator('uni-input[aria-label="今天的气温"] input')
    expect(await temperature.inputValue()).toBe('')
    await temperature.fill('99'); await button(page, '保存偏好').click()
    await page.getByText('气温请填 -30 到 50 之间的数字').waitFor()
    await page.waitForTimeout(300) // uni-app ignores a second tap on the same button that follows at once.
    await temperature.fill('27'); await button(page, '保存偏好').click()
    await page.getByText('偏好已保存').waitFor()
    await nav(page, '今天').click()
    expect(await board()).not.toContain('大衣')
    await page.clock.setSystemTime(new Date('2026-12-21T08:00:00')); await page.reload()
    await page.getByText('今天，穿喜欢的。').waitFor()
    expect(await board()).toContain('大衣')
    await nav(page, '我的').click()
    expect(await temperature.inputValue()).toBe('')
    await page.context().close()
  })
})

describe('几百件衣服的衣橱', () => {
  const many: Piece[] = Array.from({ length: 90 }, (_, index) => ({ name: `衣物${String(index + 1).padStart(2, '0')}`, category: index < 60 ? 'tops' : 'bottoms', photo: solidPng(60, 80, [index * 2, 90, 200 - index]) }))
  const cards = (page: Page) => page.locator('.garment-card').count()

  it('先显示一部分，往下滚会接着显示到最后一件；换分类重新开始', async () => {
    const page = await open(many, { phone: true })
    await page.locator('.bottom-nav uni-button[aria-label="衣橱"]').click()
    await page.locator('.garment-card').first().waitFor()
    await page.waitForTimeout(500)
    expect(await cards(page)).toBe(24)
    expect(await page.locator('.section-heading').first().innerText()).toContain('90 件衣物')
    for (let step = 0; step < 60 && await page.locator('.show-more').count(); step++) { await page.mouse.wheel(0, 900); await page.waitForTimeout(80) }
    expect(await cards(page)).toBe(90)
    expect(await page.locator('.garment-card').last().innerText()).toContain('衣物90')
    await page.locator('.chips .chip', { hasText: '上装' }).click()
    await page.waitForFunction(() => document.querySelectorAll('.garment-card').length < 60)
    expect(await page.locator('.section-heading').first().innerText()).toContain('60 件衣物')
    await page.context().close()
  })

  it('不滚动也能用按钮继续；“全选”包括还没显示出来的；点喜欢时照片不会消失重来', async () => {
    const page = await open(many, { phone: true })
    await page.locator('.bottom-nav uni-button[aria-label="衣橱"]').click()
    await page.locator('.garment-card img').nth(23).waitFor({ state: 'attached' })
    await page.evaluate(() => {
      const seen = window as unknown as { gone: number }; seen.gone = 0
      new MutationObserver((list) => { for (const change of list) for (const node of change.removedNodes) if (node instanceof Element) seen.gone += node.querySelectorAll('.asset-image').length + (node.matches('.asset-image') ? 1 : 0) }).observe(document.querySelector('.garment-grid')!, { childList: true, subtree: true })
    })
    await page.locator('uni-button[aria-label="喜欢这件"]').first().click()
    await page.locator('uni-button[aria-label="取消喜欢"]').first().waitFor()
    await page.waitForTimeout(300)
    expect(await page.evaluate(() => (window as unknown as { gone: number }).gone)).toBe(0)
    await button(page, '继续显示（还有 66 件）').click()
    await page.waitForFunction(() => document.querySelectorAll('.garment-card').length >= 48)
    await button(page, '多选 / 批量').click()
    await button(page, '全选当前90件').click()
    await page.getByText('已选择 90 件').waitFor()
    await page.context().close()
  })

  it('整个过程没有页面错误、控制台错误或外部请求', () => { expect(problems).toEqual([]) })
})
