import { launchBrowser } from './browser'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { type Browser, type Locator, type Page } from 'playwright-core'
import { button, closeSheet, field, nav, reload, settings, sheet, started } from './app'
import { solidPng } from './png'
import { startServer, type Server } from './server'
import { openWardrobe, type Piece } from './wardrobe'

/** What keeps the app quick with a full wardrobe: small photos in lists, long lists in parts, and pages that are where one left them. */
const PORT = 8039
let server: Server, browser: Browser
const problems: string[] = []

async function open(pieces: Piece[], more: Parameters<typeof openWardrobe>[3] & { outfits?: number } = {}): Promise<Page> {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, serviceWorkers: 'block' })
  const page = await context.newPage()
  page.setDefaultTimeout(10_000)
  page.on('pageerror', (e) => problems.push(`pageerror: ${e.message}`))
  page.on('console', (m) => { if (m.type() === 'error') problems.push(`console: ${m.text()}`) })
  await openWardrobe(page, server.base, pieces, more)
  if (more.outfits) {
    await page.evaluate((count) => {
      const state = JSON.parse(localStorage.getItem('yixu.wardrobe.v1')!)
      state.outfits = Array.from({ length: count }, (_, index) => ({ id: `outfit-${index}`, name: `搭配${String(index + 1).padStart(2, '0')}`, garmentIds: ['garment-0', 'garment-1'], occasion: '日常', note: '', createdAt: '2026-11-20T00:00:00.000Z' }))
      localStorage.setItem('yixu.wardrobe.v1', JSON.stringify(state))
    }, more.outfits)
    await reload(page); await started(page)
  }
  return page
}
/** The picture as the browser got it: how many pixels it really has. */
const pixels = async (image: Locator): Promise<[number, number]> => {
  await expect.poll(() => image.evaluate((el: HTMLImageElement) => el.complete && el.naturalWidth > 0)).toBe(true)
  return image.evaluate((el: HTMLImageElement) => [el.naturalWidth, el.naturalHeight] as [number, number])
}
/** Which photos have a small copy on this device. Only asked once the app has made the first one. */
const smallCopies = (page: Page) => page.evaluate(() => new Promise<string[]>((resolve, reject) => {
  const request = indexedDB.open('yixu-thumbs-v1', 1)
  request.onerror = () => reject(request.error)
  request.onsuccess = () => {
    const keys = request.result.transaction('small').objectStore('small').getAllKeys()
    keys.onsuccess = () => { request.result.close(); resolve(keys.result.map(String).sort()) }
    keys.onerror = () => reject(keys.error)
  }
}))
const scrolled = (page: Page) => page.evaluate(() => Math.round(window.scrollY))
const cards = (page: Page) => page.locator('.garment-card').count()

beforeAll(async () => {
  server = await startServer(PORT)
  browser = await launchBrowser()
})
afterAll(async () => { await browser?.close(); server?.stop() })

describe('列表里的照片用小一号的', () => {
  it('卡片上的照片最长边 480，点开看到的是原图；刷新后用存下来的小图；删掉照片，小图一起删掉', async () => {
    const page = await open([{ name: '大照片上衣', photo: solidPng(1200, 1600, [40, 90, 200]) }], { person: solidPng(900, 1200, [225, 200, 180]) })
    await nav(page, '衣橱')
    expect(await pixels(page.locator('.garment-card img').first())).toEqual([360, 480])
    await page.locator('.garment-card .card-open').first().click()
    expect(await pixels(page.locator('.photo-piece img').first())).toEqual([1200, 1600])
    await expect.poll(() => smallCopies(page)).toEqual(['photo-0'])

    await reload(page); await started(page)
    await nav(page, '衣橱')
    expect(await pixels(page.locator('.garment-card img').first())).toEqual([360, 480])

    await settings(page, '本人照片')
    expect(await pixels(page.locator('.people .one-photo img').first())).toEqual([360, 480])
    await expect.poll(() => smallCopies(page)).toEqual(['person-photo', 'photo-0'])
    await page.locator('.people uni-button', { hasText: '删除' }).click()
    await page.locator('uni-modal .uni-modal__btn_primary').click()
    await expect.poll(() => smallCopies(page)).toEqual(['photo-0'])
    await page.context().close()
  })
})

describe('搭配很多时分批显示', () => {
  const two: Piece[] = [{ name: '白衬衫', photo: solidPng(60, 80, [235, 235, 235]) }, { name: '牛仔裤', category: 'bottoms', photo: solidPng(60, 80, [60, 80, 140]) }]

  it('计划页先显示一部分，往下滚接着显示，直到全部', async () => {
    const page = await open(two, { outfits: 30 })
    await page.locator('uni-button[aria-label="计划"]').click()
    await page.locator('.saved-look').first().waitFor()
    await page.waitForTimeout(400)
    // Twelve at a time; the next twelve come shortly before the end of the list scrolls into view.
    const first = await page.locator('.saved-look').count()
    expect(first % 12).toBe(0); expect(first).toBeLessThan(30)
    expect(await page.locator('.show-more').innerText()).toContain(`再显示 ${30 - first} 套`)
    for (let step = 0; step < 30 && await page.locator('.show-more').count(); step++) { await page.mouse.wheel(0, 900); await page.waitForTimeout(80) }
    expect(await page.locator('.saved-look').count()).toBe(30)
    await page.context().close()
  })

  it('搭配台的“我的搭配”也一样', async () => {
    const page = await open(two, { outfits: 30 })
    await nav(page, '试衣间')
    await button(page, '我的搭配').click()
    const list = sheet(page, '我的搭配')
    await list.locator('.look-card').first().waitFor()
    expect(await list.locator('.look-card').count()).toBeLessThan(30)
    await list.locator('uni-button', { hasText: '再显示' }).click()
    await expect.poll(() => list.locator('.look-card').count()).toBeGreaterThanOrEqual(24)
    await page.context().close()
  })
})

describe('切换标签回来还在原来的地方', () => {
  const many: Piece[] = Array.from({ length: 90 }, (_, index) => ({ name: `衣服${String(index + 1).padStart(2, '0')}`, category: index < 60 ? 'tops' : 'bottoms', photo: solidPng(60, 80, [index * 2, 90, 200 - index]) }))

  it('衣橱：滚到哪里、显示了多少件、搜索词和分类都还在；应用里的链接进去则从头开始', async () => {
    const page = await open(many)
    await nav(page, '衣橱')
    await page.locator('.garment-card').first().waitFor()
    // The list grows while one scrolls down.
    for (let step = 0; step < 4; step++) { await page.mouse.wheel(0, 700); await page.waitForTimeout(150) }
    await expect.poll(() => cards(page)).toBeGreaterThanOrEqual(48)
    await page.waitForTimeout(400)
    const shown = await cards(page), place = await scrolled(page)
    expect(place).toBeGreaterThan(2000)
    await nav(page, '挑衣服')
    expect(await scrolled(page)).toBe(0)
    await nav(page, '衣橱')
    await page.locator('.garment-card').first().waitFor()
    expect(await scrolled(page)).toBe(place)
    expect(await cards(page)).toBe(shown)

    await field(page, '搜索衣橱').fill('衣服7')
    await page.locator('.chips .chip', { hasText: '下装' }).click()
    await expect.poll(() => cards(page)).toBe(10)
    await nav(page, '今天'); await nav(page, '衣橱')
    expect(await field(page, '搜索衣橱').inputValue()).toBe('衣服7')
    expect(await page.locator('.chips .chip[aria-pressed="true"]').innerText()).toContain('下装')
    expect(await cards(page)).toBe(10)

    // “想买” on another page is a link, not a tab: the other list, with nothing left over from the search.
    await nav(page, '挑衣服')
    await page.locator('uni-button[aria-label^="想买"]').click()
    await page.locator('.tabs .tab[aria-pressed="true"]', { hasText: '想买' }).waitFor()
    expect(await field(page, '搜索衣橱').inputValue()).toBe('')
    // The tab then brings one back to that list.
    await nav(page, '今天'); await nav(page, '衣橱')
    await page.locator('.tabs .tab[aria-pressed="true"]', { hasText: '想买' }).waitFor()
    await page.context().close()
  })

  it('挑衣服的类别和搜索词、AI 试穿里选好的衣服也还在', async () => {
    const page = await open(many.slice(55, 65), { person: solidPng(90, 120, [225, 200, 180]) })
    await nav(page, '挑衣服')
    await page.locator('.kinds .chip').nth(2).click()
    const kind = (await page.locator('.kinds .chip[aria-pressed="true"]').innerText()).trim()
    await field(page, '搜款式，或粘贴商品链接').fill('白')
    const pieces = await page.locator('.pieces > *').count()
    await nav(page, '衣橱'); await nav(page, '挑衣服')
    expect((await page.locator('.kinds .chip[aria-pressed="true"]').innerText()).trim()).toBe(kind)
    expect(await field(page, '搜款式，或粘贴商品链接').inputValue()).toBe('白')
    expect(await page.locator('.pieces > *').count()).toBe(pieces)

    await nav(page, '试衣间')
    await page.locator('.mode-tabs .tab', { hasText: 'AI 试穿' }).click()
    await page.locator('.fitting-item', { hasText: '衣服56' }).click()
    const chosen = () => page.locator('.fitting-item[aria-pressed="true"]').allInnerTexts()
    expect((await chosen()).join()).toContain('衣服56')
    await nav(page, '今天'); await nav(page, '试衣间')
    await page.locator('.fitting-item').first().waitFor()
    expect((await chosen()).join()).toContain('衣服56')
    await page.context().close()
  })

  it('选几件的时候往下滑，取消以后还在那里；重新打开以后开关一个窗口，页面不会自己滚走；从一项设置退回来，列表还在原处', async () => {
    const page = await open(many)
    // The wheel runs on for a moment, even where the page has already ended, and would move the next page a little too.
    const down = async (far: number) => { await page.mouse.move(150, 300); await page.mouse.wheel(0, far); await page.waitForTimeout(500) }
    await nav(page, '衣橱')
    await page.locator('.finder uni-button', { hasText: '选择' }).click()
    await down(900)
    // Which card is at a given height: the bar for choosing goes away, so the number in the browser may change, what one looks at may not.
    const lookedAt = () => page.evaluate(() => (document.elementFromPoint(80, 420)?.closest('.garment-card') as HTMLElement | null)?.innerText.trim())
    const card = await lookedAt()
    expect(card).toBeTruthy()
    await button(page, '取消').click()
    await page.waitForTimeout(400)
    expect(await scrolled(page)).toBeGreaterThan(800)
    expect(await lookedAt()).toBe(card)

    // Loaded again far down in the page, it begins at the top, and stays there when a sheet closes.
    await page.reload(); await started(page)
    expect(await scrolled(page)).toBe(0)
    await nav(page, '衣橱')
    await page.locator('.garment-card .card-open').first().click(); await page.locator('.modal').waitFor()
    await closeSheet(page)
    await page.waitForTimeout(300)
    expect(await scrolled(page)).toBe(0)

    // A low window, where the list of settings and the setting are both longer than the screen.
    await page.setViewportSize({ width: 320, height: 420 })
    await nav(page, '我的')
    await down(40)
    const list = await scrolled(page)
    expect(list).toBeGreaterThan(30)
    for (const back of [() => page.goBack(), () => page.locator('.profile-page .page-bar uni-button').first().click()]) {
      const cell = (await page.locator('.profile-list .cell', { hasText: '试穿服务' }).boundingBox())!
      await page.mouse.click(cell.x + cell.width / 2, cell.y + cell.height / 2) // A click on the element would first move the page a little.
      await page.locator('.profile-page .title').waitFor()
      expect(await scrolled(page)).toBe(0)
      await down(600)
      expect(await scrolled(page)).toBeGreaterThan(list + 30)
      await back()
      await page.locator('.person').waitFor()
      await page.waitForTimeout(300)
      expect(await scrolled(page)).toBe(list)
    }
    await page.context().close()
  })

  it('没有出过错', () => { expect(problems).toEqual([]) })
})
