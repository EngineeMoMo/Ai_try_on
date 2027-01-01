import { launchBrowser } from './browser'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { type Browser, type BrowserContext, type Locator, type Page } from 'playwright-core'
import { button as buttonOn, closeSheet, field as fieldOn, nav as navOn, reload, settings, sheet, started, worn } from './app'
import { startServer, WEB, type Server } from './server'
import { solidPng } from './png'
import { openWardrobe, savedWardrobe } from './wardrobe'

/** Choosing clothes: the built-in pieces, the way to the shops, and products brought in by their link. No shop is ever contacted here: the test answers for them. */
const PORT = 8049
let server: Server, browser: Browser, context: BrowserContext, page: Page
const problems: string[] = [], visits: Array<{ url: string, referer: string | undefined }> = []
const button = (text: string): Locator => buttonOn(page, text)
const nav = (name: string) => navOn(page, name)
const tool = (name: string): Locator => page.locator('.tool', { hasText: name })
const card = (name: string): Locator => page.locator('.piece-card', { hasText: name })
const field = (label: string): Locator => fieldOn(page, label)
const SEARCH = '搜款式，或粘贴商品链接'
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
  await started(page)
})
afterAll(async () => { await browser?.close(); server?.stop() })

describe('还没有自己的衣服时', () => {
  it('今天页用内置款式配好一套，可以换一套', async () => {
    const pieces = () => page.locator('.look-pieces').first().innerText()
    const first = await pieces()
    expect(first.length).toBeGreaterThan(5)
    await button('换一套').click()
    await expect.poll(pieces).not.toBe(first)
    expect((await savedWardrobe(page).catch(() => null))?.garments ?? []).toEqual([])
  })
  it('AI 试穿默认列出内置款式，图片都能显示', async () => {
    await nav('试衣间')
    await page.locator('.mode-tabs .tab', { hasText: 'AI 试穿' }).click()
    await page.locator('.chip.selected', { hasText: '内置款式' }).waitFor()
    expect(await page.locator('.fitting-item').count()).toBe(11) // Ten pieces, and the button for the others.
    await button('还有 9 件').click()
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
    await page.locator('.kinds .chip', { hasText: '外套' }).click()
    expect((await page.locator('.piece-card').allInnerTexts()).map((t) => t.split('\n')[0])).toEqual(['藏青西装外套', '米色双排扣风衣', '奶白短款羽绒服'])
    await page.locator('.kinds .chip', { hasText: '全部' }).click()
  })
  it('搜得到就列出来；内置款式里没有的，给出去商店搜的入口，不会自己打开', async () => {
    await field(SEARCH).fill('卫衣')
    await expect.poll(() => page.locator('.piece-card').count()).toBe(1)
    await field(SEARCH).fill('蓑衣')
    await page.getByText('内置款式里没有').waitFor()
    expect(await page.locator('.in-shops .shop-name').allInnerTexts()).toEqual(['京东', '天猫', '亚马逊'])
    expect(visits).toEqual([])
    await page.locator('uni-button[aria-label="清空搜索"]').click()
    await expect.poll(() => page.locator('.piece-card').count()).toBe(28)
  })

  it('找同款：点了才打开商店，只带上要搜的词；对方不知道从哪里来，也碰不到本页', async () => {
    await card('墨绿连帽卫衣').click()
    await sheet(page, '墨绿连帽卫衣').waitFor()
    await page.waitForTimeout(300)
    expect(visits).toEqual([]) // looking at a piece tells nobody anything
    const jd = await shopWindow(page.locator('.shop-link', { hasText: '京东' }))
    expect(jd).toEqual({ url: `https://search.jd.com/Search?keyword=${encodeURIComponent('墨绿 连帽 卫衣')}&enc=utf-8`, referer: undefined, opener: null })
    const tmall = await shopWindow(page.locator('.shop-link', { hasText: '天猫' }))
    expect(tmall).toEqual({ url: `https://s.taobao.com/search?q=${encodeURIComponent('墨绿 连帽 卫衣')}&tab=mall`, referer: undefined, opener: null })
    const amazon = await shopWindow(page.locator('.shop-link', { hasText: '亚马逊' }))
    expect(amazon).toEqual({ url: 'https://www.amazon.com/s?k=dark%20green%20pullover%20hoodie', referer: undefined, opener: null })
  })

  it('每件有两张图：先看到抠图，点“原图”看带背景的那张，再点回来；手机上这两个按钮也在，手指按得准', async () => {
    const view = sheet(page, '墨绿连帽卫衣'), choice = (text: string) => view.locator('.picture-choice', { hasText: text })
    const shown = () => view.locator('.photo-piece img').getAttribute('src')
    const pressed = async () => [await choice('抠图').getAttribute('aria-pressed'), await choice('原图').getAttribute('aria-pressed')]
    expect(await shown()).toContain('/static/catalog/green-hoodie-cut.webp')
    expect(await pressed()).toEqual(['true', 'false'])
    await choice('原图').click()
    await expect.poll(shown).toContain('/static/catalog/green-hoodie-photo.webp')
    expect(await pressed()).toEqual(['false', 'true'])
    await page.setViewportSize({ width: 390, height: 844 })
    for (const text of ['抠图', '原图']) {
      expect(await choice(text).isVisible(), text).toBe(true)
      // The button looks smaller than a fingertip; the area that takes the tap does not.
      expect(await choice(text).evaluate((el) => parseFloat(getComputedStyle(el, '::before').height)), text).toBeGreaterThanOrEqual(44)
    }
    await page.setViewportSize({ width: 1280, height: 1000 })
    await choice('抠图').click()
    await expect.poll(shown).toContain('/static/catalog/green-hoodie-cut.webp')
  })

  it('加入想买：连点也只加一件，自带照片和抠图；卡片上标出来', async () => {
    await tool('想买').evaluate((el: HTMLElement) => { el.click(); el.click(); el.click() })
    await tool('已想买').waitFor()
    await tool('已想买').click()
    await expect.poll(async () => (await savedWardrobe(page)).garments.length).toBe(0)
    await page.locator('.undo-bar', { hasText: '已从想买移除' }).locator('.undo-button').click()
    await tool('已想买').waitFor()
    const { garments, media } = await savedWardrobe(page)
    expect(garments).toHaveLength(1)
    expect(garments[0]).toMatchObject({ name: '墨绿连帽卫衣', collection: 'wishlist', catalogId: 'catalog-green-hoodie', cutout: { enabled: true } })
    expect(media.map((m) => m.storage)).toEqual(['indexeddb', 'indexeddb'])
    await closeSheet(page)
    await card('墨绿连帽卫衣').getByText('想买').waitFor()
    await page.locator('uni-button[aria-label="想买，1 件"]').waitFor()
  })

  it('外套不能 AI 试穿，就没有这个按钮，可以拿去搭配', async () => {
    await card('藏青西装外套').click()
    await sheet(page, '藏青西装外套').waitFor()
    expect(await page.locator('.modal-footer uni-button', { hasText: 'AI 试穿' }).count()).toBe(0)
    await button('去搭配').click()
    await page.locator('.stage .piece').first().waitFor()
    expect(await worn(page)).toEqual(['外套：藏青西装外套'])
  })
})

describe('用内置款式搭配', () => {
  const LOOK = ['外套：藏青西装外套', '上装：墨绿连帽卫衣', '下装：卡其休闲裤']
  it('保存搭配时，用到的内置款式进想买；再存一次不会重复', async () => {
    for (const name of ['蓝白条纹衬衫', '卡其休闲裤', '墨绿连帽卫衣']) await page.locator('.rack-item', { hasText: name }).first().click()
    expect(await worn(page)).toEqual(LOOK)
    await page.locator('.save-look').click()
    await field('搭配名称').fill('周末出门')
    await sheet(page, '保存搭配').locator('.primary').click()
    await toast('搭配已保存，内置款式已加入想买')
    const saved = await savedWardrobe(page), names = new Map(saved.garments.map((g) => [g.id, g.name]))
    expect([...names.values()].sort()).toEqual(['卡其休闲裤', '墨绿连帽卫衣', '藏青西装外套'].sort())
    expect(saved.outfits[0]!.garmentIds.map((id) => names.get(id))).toEqual(['藏青西装外套', '墨绿连帽卫衣', '卡其休闲裤'])
    await page.locator('.stage-name', { hasText: '周末出门' }).waitFor()
    await page.locator('.save-look').click(); await button('保存修改').click()
    await toast('已保存修改')
    await expect.poll(async () => (await savedWardrobe(page)).garments.length).toBe(3)
    await reload(page)
    await nav('试衣间')
    await button('我的搭配').click(); await page.locator('uni-button[aria-label="打开周末出门"]').click()
    await expect.poll(() => worn(page)).toEqual(LOOK)
  })
})

describe('留在想买里的款式', () => {
  it('只有能试穿的类别才有 AI 试穿；还能接着找同款', async () => {
    await nav('衣橱')
    await page.locator('.tabs .tab', { hasText: '想买' }).click()
    for (const [name, offered] of [['藏青西装外套', 0], ['卡其休闲裤', 1]] as const) {
      await page.locator('.garment-card', { hasText: name }).locator('.card-open').click()
      await sheet(page, name).waitFor()
      expect(await page.locator('.modal-footer uni-button', { hasText: 'AI 试穿' }).count(), name).toBe(offered)
      expect(await page.locator('.modal .shop-link').count(), name).toBe(3)
      await closeSheet(page)
    }
  })
})

describe('以前的版本留下的款式', () => {
  it('打开时换成现在的两张图，旧的从本机删掉，别的都不变；自己换过照片的不动', async () => {
    // Without a service worker, as at a plain http address at home. What one changes about it: offline.e2e.ts.
    const own = await browser.newPage({ serviceWorkers: 'block' }), drawn = readFileSync(new URL('../tests/fixtures/former-cutouts/black-slip-dress.webp', import.meta.url))
    const shipped = (kind: string) => readFileSync(join(WEB, `static/catalog/black-slip-dress-${kind}.webp`)).toString('base64')
    await openWardrobe(own, server.base, [
      { name: '年会穿的', catalogId: 'catalog-black-slip-dress', category: 'one-pieces', colorHex: '#2B2C34', price: 399, note: '配银色的鞋', favorite: true, photo: solidPng(90, 120, [60, 60, 70]), cut: drawn },
      { name: '自己拍的裤子', catalogId: 'catalog-charcoal-slacks', category: 'bottoms', photo: solidPng(90, 120, [50, 50, 50]) },
    ])
    const photoOf = async (at: number) => (await savedWardrobe(own)).garments[at]!.mediaId
    await expect.poll(() => photoOf(0)).not.toBe('photo-0')
    const { garments: [dress, slacks], media } = await savedWardrobe(own)
    expect(dress).toMatchObject({ name: '年会穿的', price: 399, note: '配银色的鞋', favorite: true, updatedAt: dress!.createdAt, cutout: { enabled: true, tryOn: true } })
    expect(slacks).toMatchObject({ mediaId: 'photo-1', cutout: null })
    const files = () => own.evaluate(async () => {
      const database = await new Promise<IDBDatabase>((resolve, reject) => { const request = indexedDB.open('yixu-media-v1'); request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error) })
      const store = database.transaction('assets').objectStore('assets'), all = <T>(request: IDBRequest<T>) => new Promise<T>((resolve, reject) => { request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error) })
      const [names, blobs] = await Promise.all([all(store.getAllKeys()), all(store.getAll() as IDBRequest<Blob[]>)])
      database.close()
      return Promise.all(names.map(async (name, at) => [String(name), btoa(String.fromCharCode(...new Uint8Array(await blobs[at]!.arrayBuffer())))] as const))
    })
    await expect.poll(async () => (await files()).map(([name]) => name).sort()).toEqual(media.map((one) => one.id).sort())
    const stored = new Map(await files())
    expect(stored.get(dress!.mediaId!)).toBe(shipped('photo')); expect(stored.get(dress!.cutout!.mediaId)).toBe(shipped('cut'))
    await navOn(own, '衣橱')
    await own.waitForFunction(() => { const pictures = [...document.querySelectorAll<HTMLImageElement>('.garment-picture img')]; return pictures.length === 2 && pictures.every((one) => one.complete && one.naturalWidth > 0) })
    await own.close()
  })
})

describe('从商店里带回来的商品', () => {
  it('粘贴整段分享文字：进想买，打开编辑，配上商品图', async () => {
    await nav('挑衣服')
    await field(SEARCH).fill('【淘宝】https://m.tb.cn/h.5abcDEF?tk=XyZ1 CZ0001 「纯棉白色圆领短袖T恤女」 点击链接直接打开')
    await page.locator('.found', { hasText: '淘宝' }).locator('uni-button', { hasText: '加入想买' }).click()
    await sheet(page, '编辑衣服').waitFor()
    expect(await field('名称').inputValue()).toBe('纯棉白色圆领短袖T恤女')
    const [chooser] = await Promise.all([page.waitForEvent('filechooser'), button('添加照片').click()])
    await chooser.setFiles({ name: 'tee.png', mimeType: 'image/png', buffer: solidPng(120, 160, [250, 250, 250]) })
    await button('换照片').waitFor()
    await button('保存').click()
    await toast('已保存')
    const made = (await savedWardrobe(page)).garments.find((g) => g.name === '纯棉白色圆领短袖T恤女')!
    expect(made).toMatchObject({ collection: 'wishlist', productUrl: 'https://m.tb.cn/h.5abcDEF?tk=XyZ1', price: null })
    expect(made.mediaId).toBeTruthy()
  })
  it('没有链接的文字：说清楚，什么都不加', async () => {
    const before = (await savedWardrobe(page)).garments.length
    await nav('衣橱')
    await page.locator('uni-button[aria-label="添加衣服"]').click(); await page.locator('.pop-item', { hasText: '粘贴商品链接' }).click()
    await page.locator('uni-textarea[aria-label="商品链接或分享文字"] textarea').fill('这件真好看')
    await page.getByText('这段文字里还没有链接').waitFor()
    await button('加入想买').evaluate((el: HTMLElement) => el.click())
    await closeSheet(page)
    expect((await savedWardrobe(page)).garments).toHaveLength(before)
  })
  it('能直接去那件商品，买下后放进衣橱；点错了可以撤销', async () => {
    const tee = async () => (await savedWardrobe(page)).garments.find((g) => g.name === '纯棉白色圆领短袖T恤女')
    await page.locator('.tabs .tab', { hasText: '想买' }).click()
    await page.locator('.garment-card', { hasText: '纯棉白色圆领短袖T恤女' }).locator('.card-open').click()
    const shop = await shopWindow(button('去淘宝看看'))
    expect(shop).toEqual({ url: 'https://m.tb.cn/h.5abcDEF?tk=XyZ1', referer: undefined, opener: null })
    await tool('买下了').click()
    await page.locator('.undo-bar', { hasText: '已放进衣橱' }).waitFor()
    expect(await tee()).toMatchObject({ collection: 'owned', shoppingStatus: 'purchased' })
    await button('撤销').click()
    await expect.poll(async () => (await tee())?.collection).toBe('wishlist')
    await tool('买下了').click()
    await expect.poll(async () => (await tee())?.collection).toBe('owned')
    await closeSheet(page)
  })
})

describe('之后', () => {
  it('加密备份带得上留下的内置款式', async () => {
    await settings(page, '备份与导出')
    await field('备份密码').fill('correct-horse-battery')
    const [download] = await Promise.all([page.waitForEvent('download'), button('导出备份').click()])
    expect(await download.failure()).toBeNull()
    await toast('备份已生成')
  })
  it('整个过程没有页面错误，也没有点击之外的外部请求', () => { expect(problems).toEqual([]); expect(visits).toHaveLength(4) })
})
