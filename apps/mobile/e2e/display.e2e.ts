import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { type Browser, type BrowserContextOptions, type Locator, type Page } from 'playwright-core'
import { COLORS } from '../src/domain/schema'
import { button, closeSheet, connect, edit, nav, settings, sheet, started, still } from './app'
import { launchBrowser } from './browser'
import { misfits } from './fits'
import { photoOnFloor, solidPng } from './png'
import { startServer, type Server } from './server'
import { openWardrobe } from './wardrobe'

/**
 * What people set on their device, and what the app makes of it: letters up to twice as large, which the Android App gets from the phone, and the contrast
 * themes of Windows. A web view enlarges the letters by itself. A browser does the same with text-size-adjust, which it only heeds on a phone.
 */
const PORT = 8053
let server: Server, browser: Browser
const problems: string[] = []

async function open(size: { width: number, height: number }, more: BrowserContextOptions = {}): Promise<Page> {
  // uni-app's date wheel puts the months first where the language is English, and the years where it is Chinese.
  const page = await (await browser.newContext({ viewport: size, locale: 'zh-CN', reducedMotion: 'reduce', serviceWorkers: 'block', ...more })).newPage()
  page.setDefaultTimeout(10_000)
  page.on('pageerror', (e) => problems.push(`pageerror: ${e.message}`))
  page.on('console', (m) => { if (m.type() === 'error') problems.push(`console: ${m.text()}`) })
  page.on('request', (r) => { if (!r.url().startsWith(server.base) && !/^(data|blob):/.test(r.url())) problems.push(`external request: ${r.url()}`) })
  return page
}
const PHONE: BrowserContextOptions = { isMobile: true, hasTouch: true }
/** A phone that is set to letters so many times as large. */
async function phone(width: number, grown: number, height = 760): Promise<Page> {
  const page = await open({ width, height }, PHONE)
  await page.addInitScript((size) => {
    const add = () => { const style = document.createElement('style'); style.id = 'letters'; style.textContent = size; document.head.append(style) }
    if (document.head) add(); else document.addEventListener('DOMContentLoaded', add)
  }, rule(grown))
  return page
}
const rule = (grown: number) => `html, body, body * { -webkit-text-size-adjust: ${grown * 100}% !important; text-size-adjust: ${grown * 100}% !important }`
/** The letters are set to another size while the app is open. */
const resize = (page: Page, grown: number) => page.evaluate((size) => { document.getElementById('letters')!.textContent = size }, rule(grown))
/** To the end of what scrolls: the sheet on top, or else the page. */
const toEnd = (page: Page) => page.evaluate(() => { const top = [...document.querySelectorAll('.modal-content')].at(-1); if (top) top.scrollTop = 99_999; else scrollTo(0, 99_999) })
const toTop = (page: Page) => page.evaluate(() => scrollTo(0, 0))

beforeAll(async () => { server = await startServer(PORT); browser = await launchBrowser() })
afterAll(async () => { await browser?.close(); server?.stop() })

describe('手机的字体调大', () => {
  /** Looks at every page and every sheet there is without photos of one's own, and says what did not fit, and where. */
  it.concurrent.each([[320, 2], [360, 1.6], [412, 1.3]])('%s 宽的手机，字是平常的 %s 倍：每一页都没有切掉、叠在一起、断开或伸出去的字', async (width, grown) => {
    const page = await phone(width, grown), faults: string[] = []
    let looked = 0
    const look = async (place: string) => { await still(page); looked++; for (const fault of await misfits(page)) faults.push(`${place}：${fault}`) }
    const menu = async (opener: Locator, place: string) => { await opener.click(); await page.locator('.pop-item').first().waitFor(); await look(place); await page.keyboard.press('Escape'); await page.locator('.pop-item').first().waitFor({ state: 'detached' }) }
    await page.goto(server.base); await started(page); await look('今天，还没有衣服')
    await nav(page, '衣橱'); await look('衣橱，还没有衣服')
    await button(page, '看看示例').first().click()

    await nav(page, '今天'); await started(page); await look('今天')
    await menu(page.locator('uni-button[aria-label^="季节："]'), '季节')
    await toEnd(page); await look('今天，往下'); await toTop(page)

    await nav(page, '衣橱'); await page.locator('.garment-card').first().waitFor(); await look('衣橱')
    await menu(page.locator('uni-button[aria-label="添加衣服"]'), '添加衣服')
    await page.locator('.finder-button', { hasText: '筛选' }).click(); await sheet(page, '筛选').waitFor(); await look('筛选')
    await button(page, '管理标签').click(); await sheet(page, '管理标签').waitFor(); await look('管理标签'); await page.keyboard.press('Escape'); await sheet(page, '管理标签').waitFor({ state: 'detached' }); await closeSheet(page)
    await page.locator('.finder uni-button', { hasText: '选择' }).click()
    for (const at of [0, 3]) await page.locator('.garment-card .card-open').nth(at).click()
    await look('选了两件')
    await button(page, '批量修改').click(); await page.locator('.modal').waitFor(); await look('批量修改'); await toEnd(page); await look('批量修改，往下'); await closeSheet(page)
    await button(page, '存为搭配').click(); await sheet(page, '保存搭配').waitFor(); await look('保存搭配'); await closeSheet(page)
    await button(page, '取消').first().click()
    await page.locator('.tabs .tab', { hasText: '统计' }).click(); await page.locator('.stat-numbers').waitFor(); await look('统计'); await toEnd(page); await look('统计，往下'); await toTop(page)
    await page.locator('.tabs .tab', { hasText: '已有' }).click()

    await page.locator('.garment-card .card-open').first().click(); await page.locator('.tool').first().waitFor(); await look('一件衣服')
    await toEnd(page); await look('一件衣服，往下'); await menu(page.locator('.tool', { hasText: '更多' }), '一件衣服，更多')
    await page.locator('.tool', { hasText: '编辑' }).click(); await sheet(page, '编辑衣服').waitFor(); await look('编辑衣服'); await toEnd(page); await look('编辑衣服，往下'); await closeSheet(page)

    await nav(page, '试衣间'); await page.locator('.rack-item').first().waitFor(); await look('搭配，还没穿')
    await page.locator('.stage-tool', { hasText: '随机' }).click(); await page.locator('.stage .piece').first().click(); await page.locator('.piece-bar').waitFor(); await look('搭配')
    await page.locator('.my-looks').click(); await sheet(page, '我的搭配').waitFor(); await look('我的搭配')
    await page.locator('.look-card').first().click(); await page.locator('.stage-name').waitFor(); await look('搭配，打开一套存好的')
    await page.locator('.stage-tool', { hasText: '分享' }).click(); await sheet(page, '分享搭配').locator('.look-image').waitFor(); await look('分享搭配'); await closeSheet(page)
    await page.locator('.save-look').click(); await sheet(page, '保存搭配').waitFor(); await look('保存修改'); await closeSheet(page)

    await page.locator('.mode-tabs .tab', { hasText: 'AI 试穿' }).click(); await page.locator('.fitting-item').first().waitFor(); await look('AI 试穿')
    await page.locator('.fitting-item').first().click(); await toEnd(page); await look('AI 试穿，往下')

    await nav(page, '挑衣服'); await page.locator('.piece-card').first().waitFor(); await look('挑衣服')
    await page.locator('.piece-card').first().click(); await page.locator('.modal').waitFor(); await look('一件内置款式'); await toEnd(page); await look('一件内置款式，往下'); await closeSheet(page)
    await page.locator('.search-field input').fill('风衣'); await page.locator('.in-shops').waitFor(); await look('挑衣服，搜索')

    await nav(page, '今天'); await page.locator('.to-plan').click(); await page.locator('.day').first().waitFor(); await look('计划')
    await button(page, '月').click(); await look('计划，一个月'); await toEnd(page); await look('计划，往下')
    await page.locator('uni-button[aria-label^="安排"]').first().click(); await sheet(page, '哪天穿').waitFor(); await look('哪天穿')
    await page.locator('.other-day').click(); await page.locator('.uni-picker-action-confirm').waitFor(); await page.waitForTimeout(400); await look('选其他日期')
    await page.locator('.uni-picker-action-cancel').click(); await page.waitForTimeout(400); await closeSheet(page)

    await nav(page, '我的'); await page.locator('.person').waitFor(); await look('我的')
    await page.locator('.person').click(); await page.locator('.profile-page .title').waitFor(); await look('个人资料')
    for (const name of ['试穿服务', '本人照片', '备份与导出', '存储空间', '添加到主屏幕', '关于衣序']) { await settings(page, name); await page.locator('.profile-page .title', { hasText: name }).waitFor(); await look(name); await toEnd(page); await look(`${name}，往下`) }

    for (const name of ['导入表格', '粘贴商品链接']) {
      await nav(page, '衣橱'); await page.locator('uni-button[aria-label="添加衣服"]').click(); await page.locator('.pop-item', { hasText: name }).click()
      await sheet(page, name).waitFor(); await look(name); await closeSheet(page)
    }
    expect(faults).toEqual([])
    expect(looked).toBe(53)
    await page.context().close()
  })

  it('自己的照片、抠图和试穿记录这几页也一样；确认的话太长时窗口变高', async () => {
    const page = await phone(320, 2), faults: string[] = []
    const look = async (place: string) => { await still(page); for (const fault of await misfits(page)) faults.push(`${place}：${fault}`) }
    const job = (id: string, status: string, more = {}) => ({ id, provider_id: 'mock', mode: 'photo_tryon', status, created_at: '2026-11-20T08:00:00Z', updated_at: '2026-11-20T08:00:00Z', input: { provider_id: 'mock', mode: 'photo_tryon', bottoms_media_id: 'b', duration_seconds: 5 }, output_media_ids: [], error: null, cancel_requested: false, estimated_cost: null, ...more })
    await page.route('**/api/jobs', (route) => route.fulfill({ json: { jobs: [job('1', 'succeeded'), job('2', 'submission_unknown'), job('3', 'failed', { error: { code: 'x', message: '电脑上的任务程序中途停了，这一次没有生成。' } }), job('4', 'canceled')] } }))
    await openWardrobe(page, server.base, [{ name: '浅灰蓝色厚针织圆领毛衣', photo: photoOnFloor(240, 320, [38, 120, 74]) }, { name: '还没拍的裤子', category: 'bottoms' }], { person: solidPng(90, 120, [225, 200, 180]) })
    await connect(page, server.token); await look('试穿服务，已连接'); await toEnd(page); await look('试穿服务，能做什么')
    await settings(page, '本人照片'); await page.locator('.people .one').waitFor(); await look('本人照片')
    await settings(page, '存储空间'); await page.locator('.profile-page .cells').waitFor(); await look('存储空间')

    await nav(page, '衣橱'); await edit(page, page.locator('.garment-card', { hasText: '毛衣' })); await look('编辑衣服，有照片')
    await button(page, '调整抠图').click(); await page.locator('.checker .photo-fill').waitFor(); await look('调整抠图')
    // The button that takes a tap back has its place from the start: if it only came with the first tap, the photos would move away under the finger.
    const undo = page.locator('.tools uni-button[aria-label="撤销"]'), before = (await page.locator('.photo-frame.original').boundingBox())!
    expect(await undo.isVisible()).toBe(false)
    await page.mouse.click(before.x + before.width / 2, before.y + before.height / 2); await undo.waitFor()
    expect(await page.locator('.photo-frame.original').boundingBox()).toEqual(before)
    await page.keyboard.press('Escape'); await sheet(page, '调整抠图').waitFor({ state: 'detached' }); await closeSheet(page)

    await nav(page, '试衣间'); await page.locator('.mode-tabs .tab', { hasText: 'AI 试穿' }).click(); await page.locator('.job-row').nth(3).waitFor()
    await page.locator('.fitting-item', { hasText: '毛衣' }).click(); await page.locator('.try-on-piece').waitFor(); await look('选好了一件')
    await page.locator('.job-row').first().scrollIntoViewIfNeeded(); await look('试穿记录'); await toEnd(page); await look('试穿记录，往下')
    expect(await page.locator('.job-row .pill').allInnerTexts()).toEqual(['已完成', '等待确认', '未完成', '已取消'])

    await page.locator('.job-row', { hasText: '已取消' }).locator('uni-button[aria-label="删除这条记录"]').click()
    const question = page.locator('uni-modal .uni-modal__bd'); await question.waitFor(); await look('确认删除')
    expect(await question.evaluate((el) => el.scrollHeight - el.clientHeight)).toBe(0)
    expect(faults).toEqual([])
    await page.context().close()
  })

  it('试衣间还是刚好一屏，顶上的提示有多高就让出多高；日期滚轮的字和行对齐', async () => {
    for (const width of [320, 390]) {
      const page = await phone(width, 2)
      await page.goto(server.base); await started(page); await button(page, '看看示例').click(); await nav(page, '试衣间'); await page.locator('.rack-item').first().waitFor()
      const room = await page.evaluate(() => ({ counted: getComputedStyle(document.querySelector('.app-shell')!).getPropertyValue('--banner').trim(), real: `${document.querySelector<HTMLElement>('.demo-banner')!.offsetHeight}px`, beyond: document.documentElement.scrollHeight - innerHeight }))
      expect(room.counted).toBe(room.real); expect(room.beyond).toBe(0)
      await nav(page, '今天'); await page.locator('.to-plan').click(); await page.locator('uni-button[aria-label^="安排"]').first().click(); await page.locator('.other-day').click(); await page.locator('.uni-picker-action-confirm').waitFor()
      // uni-app counts on rows of 34 px. With higher ones the day between the two lines would not be the day that is taken.
      expect(new Set(await page.locator('.uni-picker-item').evaluateAll((rows) => rows.map((row) => (row as HTMLElement).offsetHeight).filter(Boolean)))).toEqual(new Set([34]))
      await page.context().close()
    }
  })

  it('开着的时候在手机里改字号，页面跟着变；平常大小时什么都不动', async () => {
    const page = await phone(390, 1); await page.goto(server.base); await started(page)
    const numbers = () => page.evaluate(() => ['--text', '--bar-text'].map((name) => document.documentElement.style.getPropertyValue(name)))
    expect(await numbers()).toEqual(['1', '1'])
    await resize(page, 1.6); await expect.poll(numbers).toEqual(['1.6', '0.8125'])
    await resize(page, 2); await expect.poll(numbers).toEqual(['2', '0.65'])
    await resize(page, 1); await expect.poll(numbers).toEqual(['1', '1'])
    await page.context().close()
  })
})

describe('手机上的衣服详情', () => {
  it('“去搭配”“AI 试穿”那一排总在屏幕最底下：内容少、屏幕长的时候也是，往下滚的时候也是', async () => {
    for (const height of [640, 844, 932]) {
      const page = await phone(390, 1, height)
      await openWardrobe(page, server.base, [{ name: '还没填的裤子', category: 'bottoms' }, { name: '填得很全的毛衣', photo: solidPng(90, 120, [90, 120, 90]), brand: '自家', size: 'M', price: 239, location: '衣柜左侧', note: '手洗，平铺晾干。'.repeat(20), tags: ['打底', '通勤'], seasons: ['秋', '冬'], occasions: ['日常'] }])
      const bar = page.locator('.modal-footer'), end = async () => { const box = (await bar.boundingBox())!; return Math.round(box.y + box.height) }
      await nav(page, '衣橱')
      for (const name of ['还没填的裤子', '填得很全的毛衣']) {
        await page.locator('.garment-card', { hasText: name }).locator('.card-open').click(); await bar.waitFor(); await still(page)
        expect(await end(), `${name}，屏幕高 ${height}`).toBe(height)
        await toEnd(page); expect(await end()).toBe(height)
        // The words that scroll past go under the bar, not through it, and the arrow back stands on a ground of its own over them.
        const edges = await page.evaluate(() => ({ words: document.querySelector('.modal-content')!.getBoundingClientRect().bottom, bar: document.querySelector('.modal-footer')!.getBoundingClientRect().top }))
        expect(Math.round(edges.words)).toBe(Math.round(edges.bar))
        expect(await page.locator('.close-phone').evaluate((el) => getComputedStyle(el).backgroundColor)).toBe('rgba(255, 255, 255, 0.9)')
        await closeSheet(page)
      }
      await nav(page, '挑衣服'); await page.locator('.piece-card').first().click(); await bar.waitFor(); await still(page)
      expect(await end()).toBe(height)
      await page.context().close()
    }
  })
})

type Colour = [number, number, number]
const light = ([r, g, b]: Colour) => [r, g, b].map((value) => { const c = value / 255; return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4 }).reduce((sum, c, at) => sum + c * [0.2126, 0.7152, 0.0722][at]!, 0)
const contrast = (a: Colour, b: Colour) => { const [more, less] = [light(a), light(b)].sort((x, y) => y - x) as [number, number]; return (more + 0.05) / (less + 0.05) }
/** The colours on the screen: for every strip, its dots from left to right. */
async function strips(page: Page, places: { x: number, y: number, width: number }[]): Promise<Colour[][]> {
  await still(page)
  const picture = (await page.screenshot()).toString('base64')
  return page.evaluate(async ([data, rows]) => {
    const image = await createImageBitmap(new Blob([Uint8Array.from(atob(data), (c) => c.charCodeAt(0))])), canvas = new OffscreenCanvas(image.width, image.height), pen = canvas.getContext('2d')!
    pen.drawImage(image, 0, 0)
    return rows.map(({ x, y, width }) => { const dots = pen.getImageData(Math.round(x), Math.round(y), width, 1).data; return Array.from({ length: width }, (_, at) => [dots[at * 4]!, dots[at * 4 + 1]!, dots[at * 4 + 2]!] as [number, number, number]) })
  }, [picture, places] as const)
}
/** Those of the boxes on the screen whose left edge cannot be told from what is around them. WCAG asks for a contrast of 3. */
async function edgeless(page: Page, boxes: string): Promise<string[]> {
  const found = await page.locator(boxes).evaluateAll((all) => all.map((el) => ({ el, name: (el.textContent || el.getAttribute('aria-label') || el.className).trim().slice(0, 12), box: el.getBoundingClientRect() }))
    .filter(({ el, box }) => box.width && box.left > 6 && el.contains(document.elementFromPoint(box.left + 3, box.top + box.height / 2)))
    .map(({ name, box }) => ({ name, x: box.left - 5, y: box.top + box.height / 2, width: 9 })))
  expect(found.length, boxes).toBeGreaterThan(0)
  const dots = await strips(page, found)
  return found.filter((_, at) => Math.max(...dots[at]!.slice(3).map((dot) => contrast(dot, dots[at]![0]!))) < 3).map((one) => one.name)
}

describe('电脑的高对比度主题', () => {
  const THEMES = [['浅色', 'light', [0, 0, 0], [255, 255, 255]], ['深色', 'dark', [255, 255, 255], [0, 0, 0]]] as [string, 'light' | 'dark', Colour, Colour][]
  it.each(THEMES)('%s主题：颜色圆点还是它的颜色，选中的一眼看得出，按钮和输入框都有边', async (_, colorScheme, ink, ground) => {
    const page = await open({ width: 390, height: 844 }, { ...PHONE, colorScheme, forcedColors: 'active' }), rgb = (colour: Colour) => `rgb(${colour.join(', ')})`
    await page.goto(server.base); await started(page); await button(page, '看看示例').click()
    expect(await page.evaluate(() => { const style = getComputedStyle(document.body); return [style.color, style.backgroundColor] })).toEqual([rgb(ink), rgb(ground)])
    await nav(page, '衣橱'); await page.locator('.garment-card').first().waitFor()
    expect(await edgeless(page, '.search-field')).toEqual([])
    await page.locator('.garment-card .card-open').first().click(); await page.locator('.two-pictures').waitFor(); expect(await edgeless(page, '.two-pictures, .modal-footer .secondary, .modal-footer .primary')).toEqual([])
    await page.locator('.tool', { hasText: '编辑' }).click(); await sheet(page, '编辑衣服').waitFor()

    const swatches = await page.locator('.color-choice').evaluateAll((all) => all.map((el) => { const box = el.getBoundingClientRect(); return { x: box.left + box.width / 2, y: box.top + box.height / 2, width: 1 } }))
    const shown = (await strips(page, swatches)).map(([dot]) => '#' + dot!.map((value) => value.toString(16).padStart(2, '0')).join('').toUpperCase())
    expect(shown).toEqual(COLORS.map((colour) => colour.hex))
    expect(await edgeless(page, '.color-choice')).toEqual([])

    const chips = await page.locator('.modal .chip').evaluateAll((all) => all.map((el) => ({ chosen: el.classList.contains('selected'), ink: getComputedStyle(el).color, ground: getComputedStyle(el).backgroundColor })))
    expect(chips.some((chip) => chip.chosen)).toBe(true)
    for (const chip of chips) expect(chip).toEqual({ chosen: chip.chosen, ink: rgb(chip.chosen ? ground : ink), ground: rgb(chip.chosen ? ink : ground) })
    expect(await edgeless(page, '.modal .chip, .modal .secondary, .modal .field-input, .modal .field-textarea')).toEqual([])
    await toEnd(page); expect(await edgeless(page, '.modal .chip, .modal .field-input, .modal .field-textarea')).toEqual([])
    await closeSheet(page)

    await nav(page, '试衣间'); await page.locator('.stage-tool', { hasText: '随机' }).click(); await page.locator('.stage .piece').first().click(); await page.locator('.piece-bar').waitFor()
    expect(await edgeless(page, '.piece-bar')).toEqual([])
    await nav(page, '今天'); await page.locator('.to-plan').click(); await page.locator('uni-button[aria-label^="安排"]').first().click(); await sheet(page, '哪天穿').waitFor()
    expect(await edgeless(page, '.day-choice')).toEqual([])
    await page.context().close()
  })

  it('电脑上，菜单里在哪一页看得出来；照片也没有变成一片黑或一片白', async () => {
    const page = await open({ width: 1280, height: 900 }, { forcedColors: 'active' })
    await page.goto(server.base); await started(page); await button(page, '看看示例').click(); await nav(page, '衣橱'); await page.locator('.garment-card img').first().waitFor()
    expect(await edgeless(page, '.main-nav .active')).toEqual([])
    const picture = (await page.locator('.garment-card', { hasText: '蓝色条纹衬衫' }).locator('.garment-image').boundingBox())!
    const [shirt] = await strips(page, [{ x: picture.x + picture.width * 0.3, y: picture.y + picture.height / 2, width: Math.round(picture.width * 0.4) }])
    expect(shirt!.filter(([r, , b]) => b > r + 8).length).toBeGreaterThan(shirt!.length / 2)
    await page.context().close()
  })
})

describe('深色模式的日期滚轮', () => {
  it.each([['平常的深色', undefined], ['高对比度', 'active']] as const)('%s：行和行之间是窗口的深色，不是一块白；没选中的几行也读得出来', async (_, forcedColors) => {
    const page = await open({ width: 390, height: 844 }, { ...PHONE, colorScheme: 'dark', forcedColors })
    await page.goto(server.base); await started(page); await button(page, '看看示例').click(); await page.locator('.to-plan').click()
    await page.locator('uni-button[aria-label^="安排"]').first().click(); await page.locator('.other-day').click(); await page.locator('.uni-picker-action-confirm').waitFor(); await page.waitForTimeout(400)
    const wheel = (await page.locator('uni-picker-view-column').first().boundingBox())!
    // Down the middle of the years: the two rows next to the chosen one, and the gap at the left where nothing is written.
    const rows = [-2, -1, 0, 1, 2].map((row) => ({ x: wheel.x + 2, y: wheel.y + wheel.height / 2 + row * 34, width: Math.round(wheel.width) - 4 })), dots = await strips(page, rows)
    for (const row of dots) expect(light(row[0]!)).toBeLessThan(0.03)
    for (const row of dots.slice(1, 4)) expect(Math.max(...row.map((dot) => contrast(dot, row[0]!)))).toBeGreaterThan(3)
    await page.context().close()
  })
})

it('整个过程没有页面错误、控制台错误或外部请求', () => { expect(problems).toEqual([]) })
