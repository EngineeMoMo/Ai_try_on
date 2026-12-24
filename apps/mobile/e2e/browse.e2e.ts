import { launchBrowser } from './browser'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { type Browser, type BrowserContext, type Locator, type Page } from 'playwright-core'
import { startServer, type Server } from './server'
import { solidPng } from './png'
import { savedWardrobe } from './wardrobe'

/** Choosing clothes: the built-in pieces, the way to the shops, and products brought in by their link. No shop is ever contacted here: the test answers for them. */
const PORT = 8049
let server: Server, browser: Browser, context: BrowserContext, page: Page
const problems: string[] = [], visits: Array<{ url: string, referer: string | undefined }> = []
const button = (text: string): Locator => page.locator('uni-button', { hasText: text })
const nav = (name: string) => page.locator('.main-nav .nav-item', { hasText: name }).click()
const card = (name: string): Locator => page.locator('.piece-card', { hasText: name })
const field = (label: string): Locator => page.locator(`uni-input[aria-label="${label}"] input`)
const toast = (text: string) => page.getByText(text).first().waitFor()
/** Follows a link to a shop and says what the new window was told. */
async function shopWindow(tap: Locator) {
  const before = visits.length
  const [shop] = await Promise.all([context.waitForEvent('page'), tap.click()])
  await shop.waitForLoadState()
  const opener = await shop.evaluate(() => window.opener)
  await shop.close()
  expect(visits.length).toBe(before + 1)
  return { ...visits.at(-1)!, opener }
}

beforeAll(async () => {
  server = await startServer(PORT)
  browser = await launchBrowser()
  context = await browser.newContext({ viewport: { width: 1280, height: 1000 }, acceptDownloads: true })
  await context.route((url) => url.origin !== server.base && url.protocol.startsWith('http'), async (route) => {
    const request = route.request()
    if (request.resourceType() === 'document') visits.push({ url: request.url(), referer: (await request.allHeaders()).referer })
    else problems.push(`outside request: ${request.url()}`)
    await route.fulfill({ contentType: 'text/html', body: '<title>shop</title>' })
  })
  page = await context.newPage()
  page.setDefaultTimeout(12_000)
  page.on('pageerror', (e) => problems.push(`pageerror: ${e.message}`))
  page.on('console', (m) => { if (m.type() === 'error') problems.push(`console: ${m.text()}`) })
  await page.goto(server.base)
  await page.getByText('今天，穿喜欢的。').waitFor()
})
afterAll(async () => { await browser?.close(); server?.stop() })

describe('还没有自己的衣服时', () => {
  it('今天页用内置款式配好一套，可以换，也可以直接看上身', async () => {
    const pieces = () => page.locator('.look-pieces').first().innerText()
    const first = await pieces()
    expect(first.length).toBeGreaterThan(5)
    await button('换一套').click()
    await expect.poll(pieces).not.toBe(first)
    expect((await savedWardrobe(page).catch(() => null))?.garments ?? []).toEqual([])
  })
  it('AI 试穿默认列出内置款式，图片都能显示', async () => {
    await nav('试衣间')
    await page.locator('.mode-tabs uni-button', { hasText: 'AI 试穿' }).click()
    await page.locator('.chip.selected', { hasText: '内置款式' }).waitFor()
    expect(await page.locator('.fitting-item').count()).toBe(10)
    await button('再看 9 件').click()
    expect(await page.locator('.fitting-item').count()).toBe(19)
    const broken = () => page.evaluate(async () => { const shown = [...document.querySelectorAll<HTMLImageElement>('.fitting-item img')]; return shown.length === 19 ? shown.filter((img) => img.complete && !img.naturalWidth).length : -1 })
    await expect.poll(broken).toBe(0)
  })
})

describe('挑衣服', () => {
  it('28 件内置款式，按类别看', async () => {
    await nav('挑衣服')
    await page.locator('.piece-card').first().waitFor()
    expect(await page.locator('.piece-card').count()).toBe(28)
    await page.locator('.chip', { hasText: '外套 3' }).click()
    expect((await page.locator('.piece-card').allInnerTexts()).map((t) => t.split('\n')[0])).toEqual(['藏青西装外套', '米色双排扣风衣', '奶白短款羽绒服'])
    await page.locator('.chip', { hasText: '全部 28' }).click()
  })

  it('找同款：点了才打开商店，只带上要搜的词；对方不知道从哪里来，也碰不到本页', async () => {
    await card('墨绿连帽卫衣').click()
    await page.getByText('试试这件').waitFor()
    await page.waitForTimeout(300)
    expect(visits).toEqual([]) // looking at a piece tells nobody anything
    const jd = await shopWindow(page.locator('.shop-link', { hasText: '京东' }))
    expect(jd).toEqual({ url: `https://search.jd.com/Search?keyword=${encodeURIComponent('墨绿 连帽 卫衣')}&enc=utf-8`, referer: undefined, opener: null })
    const tmall = await shopWindow(page.locator('.shop-link', { hasText: '天猫' }))
    expect(tmall).toEqual({ url: `https://s.taobao.com/search?q=${encodeURIComponent('墨绿 连帽 卫衣')}&tab=mall`, referer: undefined, opener: null })
    const amazon = await shopWindow(page.locator('.shop-link', { hasText: '亚马逊' }))
    expect(amazon).toEqual({ url: 'https://www.amazon.com/s?k=dark%20green%20pullover%20hoodie', referer: undefined, opener: null })
  })

  it('加入想买清单：连点也只加一件，自带照片和抠图；卡片上标出来', async () => {
    const add = button('加入想买清单')
    await add.evaluate((el: HTMLElement) => { el.click(); el.click(); el.click() })
    await button('已在想买清单，去看看').waitFor()
    const { garments, media } = await savedWardrobe(page)
    expect(garments).toHaveLength(1)
    expect(garments[0]).toMatchObject({ name: '墨绿连帽卫衣', collection: 'wishlist', catalogId: 'catalog-green-hoodie', cutout: { enabled: true } })
    expect(media.map((m) => m.storage)).toEqual(['indexeddb', 'indexeddb'])
    await page.keyboard.press('Escape')
    await card('墨绿连帽卫衣').getByText('想买').waitFor()
    await button('想买清单 1').waitFor()
  })

  it('外套不能 AI 试穿，说明原因，可以放到搭配台', async () => {
    await card('藏青西装外套').click()
    await page.getByText('AI 试穿目前只做上装、下装和连衣裙').waitFor()
    expect(await page.locator('.piece-actions uni-button', { hasText: 'AI 试穿' }).count()).toBe(0)
    await button('放到搭配台').click()
    await page.locator('.stage .piece').first().waitFor()
    expect(await page.locator('.slot-name').allInnerTexts()).toEqual(['藏青西装外套'])
  })
})

describe('搭配台用内置款式', () => {
  it('保存搭配时，用到的内置款式进想买清单；再存一次不会重复', async () => {
    for (const name of ['蓝白条纹衬衫', '卡其休闲裤', '墨绿连帽卫衣']) await page.locator('.hanging', { hasText: name }).first().click()
    expect(await page.locator('.slot-name').allInnerTexts()).toEqual(['藏青西装外套', '墨绿连帽卫衣', '卡其休闲裤'])
    await field('搭配名称').fill('周末出门')
    await button('保存搭配').click()
    await toast('搭配已保存，内置款式已放进想买清单')
    const saved = await savedWardrobe(page), names = new Map(saved.garments.map((g) => [g.id, g.name]))
    expect([...names.values()].sort()).toEqual(['卡其休闲裤', '墨绿连帽卫衣', '藏青西装外套'].sort())
    expect(saved.outfits[0]!.garmentIds.map((id) => names.get(id))).toEqual(['藏青西装外套', '墨绿连帽卫衣', '卡其休闲裤'])
    await button('保存修改').waitFor()
    await button('保存修改').click()
    await expect.poll(async () => (await savedWardrobe(page)).garments.length).toBe(3)
    await page.reload()
    await nav('试衣间')
    await button('我的搭配 1').click(); await button('在搭配台打开').click()
    await expect.poll(() => page.locator('.slot-name').allInnerTexts()).toEqual(['藏青西装外套', '墨绿连帽卫衣', '卡其休闲裤'])
  })
})

describe('留在想买清单里的款式', () => {
  it('编辑窗口只对能试穿的类别提供 AI 试穿', async () => {
    await nav('衣橱')
    await page.locator('.tabs .tab', { hasText: '想买清单' }).click()
    for (const [name, offered] of [['藏青西装外套', 0], ['卡其休闲裤', 1]] as const) {
      await page.locator('.garment-card', { hasText: name }).locator('uni-button').first().click()
      await button('放到搭配台').waitFor()
      expect(await button('去AI试穿').count(), name).toBe(offered)
      await page.keyboard.press('Escape'); await page.getByText('这件衣服').waitFor({ state: 'hidden' })
    }
  })
})

describe('从商店里带回来的商品', () => {
  it('粘贴整段分享文字：进想买清单，打开编辑，配上商品图', async () => {
    await nav('挑衣服')
    await field('商品链接或分享文字').fill('【淘宝】https://m.tb.cn/h.5abcDEF?tk=XyZ1 CZ0001 「纯棉白色圆领短袖T恤女」 点击链接直接打开')
    await button('放进想买清单').click()
    await page.getByText('这件衣服').waitFor()
    expect(await field('衣物名称').inputValue()).toBe('纯棉白色圆领短袖T恤女')
    const [chooser] = await Promise.all([page.waitForEvent('filechooser'), button('添加照片').click()])
    await chooser.setFiles({ name: 'tee.png', mimeType: 'image/png', buffer: solidPng(120, 160, [250, 250, 250]) })
    await button('换一张照片').waitFor()
    await button('保存修改').click()
    const made = (await savedWardrobe(page)).garments.find((g) => g.name === '纯棉白色圆领短袖T恤女')!
    expect(made).toMatchObject({ collection: 'wishlist', productUrl: 'https://m.tb.cn/h.5abcDEF?tk=XyZ1', price: null })
    expect(made.mediaId).toBeTruthy()
  })
  it('没有链接的文字：说清楚，什么都不加', async () => {
    const before = (await savedWardrobe(page)).garments.length
    await nav('挑衣服')
    await field('商品链接或分享文字').fill('这件真好看')
    await button('放进想买清单').click()
    await toast('这段文字里没有找到商品链接')
    expect((await savedWardrobe(page)).garments).toHaveLength(before)
    await field('商品链接或分享文字').fill('')
  })
  it('编辑里能直接去那件商品，买下后放进衣橱', async () => {
    await button('想买清单').first().click()
    await page.locator('.garment-card', { hasText: '纯棉白色圆领短袖T恤女' }).locator('uni-button').first().click()
    const shop = await shopWindow(button('去淘宝看看'))
    expect(shop).toEqual({ url: 'https://m.tb.cn/h.5abcDEF?tk=XyZ1', referer: undefined, opener: null })
    await button('买下了').click()
    await toast('已放入已有衣橱')
    expect((await savedWardrobe(page)).garments.find((g) => g.name === '纯棉白色圆领短袖T恤女')).toMatchObject({ collection: 'owned', shoppingStatus: 'purchased' })
  })
})

describe('之后', () => {
  it('加密备份带得上留下的内置款式', async () => {
    await nav('我的')
    await button('加密备份 / 恢复').click()
    await field('备份密码').fill('correct-horse-battery')
    const [download] = await Promise.all([page.waitForEvent('download'), button('导出加密备份').click()])
    expect(await download.failure()).toBeNull()
    await toast('加密备份已生成')
  })
  it('整个过程没有页面错误，也没有点击之外的外部请求', () => { expect(problems).toEqual([]); expect(visits).toHaveLength(4) })
})
