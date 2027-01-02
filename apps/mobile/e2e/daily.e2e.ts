import { launchBrowser } from './browser'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { type Browser, type Locator, type Page } from 'playwright-core'
import { button, closeSheet, field, nav, reload, sheet, started } from './app'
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
const season = (page: Page, name: string): Locator => page.locator(`uni-button[aria-label="季节：${name}"]`)
/** Opens the list of seasons, says which one is ticked, and takes another one. */
async function pickSeason(page: Page, name: string): Promise<string> {
  await page.locator('uni-button[aria-label^="季节："]').click()
  const ticked = await page.locator('.pop-item[aria-checked="true"]').innerText()
  await page.locator('.pop-item', { hasText: new RegExp(`^${name}`) }).click()
  return ticked.trim()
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
      await sheet(page, '哪天穿').waitFor()
      await closeSheet(page)
    }
    await button(page, '安排穿这套').click(); await button(page, '安排在').click()
    await page.getByText('已安排在').first().waitFor()
    const { outfits, plans } = await savedWardrobe(page)
    expect(outfits).toHaveLength(1)
    expect(plans.map((plan) => plan.outfitId)).toEqual([outfits[0]!.id])
    await page.context().close()
  })
})

describe('季节和气温跟着日历走', () => {
  it('以前存下的季节不再一直用下去；手动选的只用到换季，也可以改回自动', async () => {
    const page = await open(BASICS, { day: '2026-12-20', settings: { season: '秋' } })
    await season(page, '冬季').waitFor()
    expect(await pickSeason(page, '春季')).toBe('自动（冬季）')
    await season(page, '春季').waitFor()
    await reload(page); await season(page, '春季').waitFor()
    expect(await pickSeason(page, '自动')).toBe('春季')
    await season(page, '冬季').waitFor()
    await pickSeason(page, '秋季')
    await season(page, '秋季').waitFor()
    // The page simply stays open until spring; coming back to it is enough.
    await page.clock.setSystemTime(new Date('2027-03-02T08:00:00'))
    await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))
    await season(page, '春季').waitFor()
    expect(await page.locator('.page-bar .title').innerText()).toBe('3月2日 周二')
    expect(await pickSeason(page, '自动')).toBe('自动（春季）')
    await page.context().close()
  })

  it('气温只影响当天的推荐，第二天就不再算数；不合理的数字不会保存', async () => {
    const page = await open(BASICS, { day: '2026-12-20' })
    const board = () => page.locator('.look-pieces').first().innerText()
    expect(await board()).toContain('大衣')
    await nav(page, '我的')
    const temperature = field(page, '今天的气温')
    expect(await temperature.inputValue()).toBe('')
    await temperature.fill('99'); await button(page, '保存').click()
    await page.getByText('气温请填 -30 到 50 之间的数字').waitFor()
    await page.waitForTimeout(300) // uni-app ignores a second tap on the same button that follows at once.
    await temperature.fill('27'); await button(page, '保存').click()
    await page.getByText('已保存').waitFor()
    await nav(page, '今天')
    expect(await board()).not.toContain('大衣')
    await page.clock.setSystemTime(new Date('2026-12-21T08:00:00')); await reload(page)
    await started(page)
    expect(await board()).toContain('大衣')
    await nav(page, '我的')
    expect(await temperature.inputValue()).toBe('')
    await page.context().close()
  })
})

describe('照片还在读取时', () => {
  it('有照片的衣服先空着，读出来就显示，不会写着“还没有照片”；没拍过照片的马上说明', async () => {
    const page = await open([{ name: '有照片的', photo: solidPng(60, 80, [200, 90, 90]) }, { name: '没拍过的' }])
    // From here on no photo is read before the test says so, as on a slow phone.
    await page.addInitScript(() => {
      const read = window.createImageBitmap, slow = window as unknown as { goOn: () => void }, wait = new Promise<void>((done) => { slow.goOn = done })
      window.createImageBitmap = (async (...given: Parameters<typeof read>) => { await wait; return read(...given) }) as typeof read
    })
    await reload(page)
    await nav(page, '衣橱')
    const tile = (name: string) => page.locator('.garment-card', { hasText: name }).locator('.garment-picture')
    await tile('没拍过的').getByText('还没有照片').waitFor()
    await page.waitForTimeout(300)
    expect(await tile('有照片的').innerText()).toBe('')
    expect(await tile('有照片的').locator('img').count()).toBe(0)
    await page.evaluate(() => (window as unknown as { goOn: () => void }).goOn())
    await tile('有照片的').locator('img').waitFor()
    expect(await tile('没拍过的').innerText()).toBe('还没有照片')
    await page.context().close()
  })
})

describe('几百件衣服的衣橱', () => {
  const many: Piece[] = Array.from({ length: 90 }, (_, index) => ({ name: `衣服${String(index + 1).padStart(2, '0')}`, category: index < 60 ? 'tops' : 'bottoms', photo: solidPng(60, 80, [index * 2, 90, 200 - index]) }))
  const cards = (page: Page) => page.locator('.garment-card').count()
  /** How many clothes the chosen conditions leave, which the filter says on its button. */
  const left = async (page: Page) => { await page.locator('uni-button[aria-label="筛选"]').click(); const said = await page.locator('.modal-footer .primary').innerText(); await closeSheet(page); return said.trim() }

  it('先显示一部分，往下滚会接着显示到最后一件；换分类重新开始', async () => {
    const page = await open(many, { phone: true })
    await nav(page, '衣橱')
    await page.locator('.garment-card').first().waitFor()
    await page.waitForTimeout(500)
    expect(await cards(page)).toBeLessThan(60)
    expect(await left(page)).toBe('看 90 件')
    for (let step = 0; step < 60 && await page.locator('.show-more').count(); step++) { await page.mouse.wheel(0, 900); await page.waitForTimeout(80) }
    expect(await cards(page)).toBe(90)
    expect(await page.locator('.garment-card').last().innerText()).toContain('衣服90')
    // Far down in the list: another category begins with its first piece, right below the row that was tapped, and the row does not move.
    const row = async () => (await page.locator('.finder').boundingBox())!, before = await row()
    expect(before.y).toBeLessThan(100)
    await page.locator('.chips .chip', { hasText: '上装' }).click()
    await page.waitForFunction(() => document.querySelectorAll('.garment-card').length < 60)
    await page.waitForTimeout(500)
    expect(await cards(page)).toBeLessThan(60)
    expect(await row()).toEqual(before)
    const first = page.locator('.garment-card').first(), at = (await first.boundingBox())!.y
    expect(await first.innerText()).toContain('衣服01')
    expect(at).toBeGreaterThanOrEqual(before.y + before.height); expect(at).toBeLessThan(before.y + before.height + 30)
    expect(await left(page)).toBe('看 60 件')
    await page.context().close()
  })

  it('不滚动也能用按钮继续；“全选”包括还没显示出来的；点喜欢时照片不会消失重来', async () => {
    const page = await open(many, { phone: true })
    await nav(page, '衣橱')
    await page.locator('.garment-card img').nth(23).waitFor({ state: 'attached' })
    await page.evaluate(() => {
      const seen = window as unknown as { gone: number }; seen.gone = 0
      new MutationObserver((list) => { for (const change of list) for (const node of change.removedNodes) if (node instanceof Element) seen.gone += node.querySelectorAll('.asset-image').length + (node.matches('.asset-image') ? 1 : 0) }).observe(document.querySelector('.garment-grid')!, { childList: true, subtree: true })
    })
    await page.locator('.garment-card .card-open').first().click()
    await page.locator('.like[aria-label="喜欢"]').click()
    await closeSheet(page)
    await page.locator('.card-heart.liked').waitFor()
    await page.waitForTimeout(300)
    expect(await page.evaluate(() => (window as unknown as { gone: number }).gone)).toBe(0)
    const before = await cards(page)
    await button(page, '再显示').click()
    await expect.poll(() => cards(page)).toBeGreaterThan(before)
    await page.locator('.finder uni-button', { hasText: '选择' }).click()
    await button(page, '全选').click()
    await page.getByText('已选 90 件').waitFor()
    await page.context().close()
  })

  it('整个过程没有页面错误、控制台错误或外部请求', () => { expect(problems).toEqual([]) })
})
