import { launchBrowser } from './browser'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { type Browser, type BrowserContextOptions, type CDPSession, type Locator, type Page } from 'playwright-core'
import { button, closeSheet, field, nav, sheet, started, still, worn } from './app'
import { solidPng } from './png'
import { startServer, type Server } from './server'
import { openWardrobe, savedWardrobe } from './wardrobe'

/** What fingers do on a phone, each with the button that does the same; the back button; taking back; and less motion for those who ask for it. */
const PORT = 8050
let server: Server, browser: Browser
const problems: string[] = [], fingers = new WeakMap<Page, CDPSession>()
const PHONE: BrowserContextOptions = { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, serviceWorkers: 'block' }

async function open(options: BrowserContextOptions = PHONE, fill?: (page: Page) => Promise<void>): Promise<Page> {
  const context = await browser.newContext(options), page = await context.newPage()
  page.setDefaultTimeout(8000)
  page.on('pageerror', (e) => problems.push(`pageerror: ${e.message}`))
  page.on('console', (m) => { if (m.type() === 'error') problems.push(`console: ${m.text()}`) })
  fingers.set(page, await context.newCDPSession(page))
  if (fill) await fill(page)
  else { await page.goto(server.base); await started(page); await button(page, '看看示例').click() }
  return page
}
/** One finger, as the browser gets it from a touch screen. `hold`: how long it rests before it moves or lifts; `slow`: too slow to be a flick. */
async function touch(page: Page, on: Locator, by: { x?: number, y?: number } = {}, more: { hold?: number, slow?: boolean, at?: [number, number] } = {}): Promise<void> {
  await still(page)
  const box = (await on.boundingBox())!, finger = fingers.get(page)!, [left, top] = more.at ?? [.5, .5]
  const x = box.x + box.width * left, y = box.y + box.height * top, steps = by.x || by.y ? 10 : 0
  const send = (type: string, step: number) => finger.send('Input.dispatchTouchEvent', { type: type as 'touchMove', touchPoints: type === 'touchEnd' ? [] : [{ x: x + (by.x ?? 0) * step / 10, y: y + (by.y ?? 0) * step / 10 }] })
  await send('touchStart', 0)
  if (more.hold) await page.waitForTimeout(more.hold)
  for (let step = 1; step <= steps; step++) { await send('touchMove', step); await page.waitForTimeout(more.slow ? 40 : 12) }
  await send('touchEnd', steps)
  await page.waitForTimeout(60) // Whoever swipes may tap at once.
}
const look = (page: Page) => page.locator('.look-name').allInnerTexts()
const card = (page: Page, at: number) => page.locator('.garment-card .card-open').nth(at)
const names = (page: Page) => page.locator('.garment-card .garment-name').allInnerTexts()
/** Nothing of the app is left in the history: the next step back would leave it, as it should. */
const nothingHeld = (page: Page) => page.waitForFunction(() => !(history.state as { over?: boolean } | null)?.over)
const back = async (page: Page) => { await page.waitForFunction(() => !!(history.state as { over?: boolean } | null)?.over); await page.evaluate(() => history.back()) }

beforeAll(async () => { server = await startServer(PORT); browser = await launchBrowser() })
afterAll(async () => { await browser?.close(); server?.stop() })

describe('手指', () => {
  it('今天：左滑换下一套，右滑回到上一套；上下滑是翻页，不会换', async () => {
    const page = await open(), deck = page.locator('.deck'), first = await look(page)
    await touch(page, deck, { x: -160 })
    await expect.poll(() => look(page)).not.toEqual(first)
    await touch(page, deck, { x: 160 })
    await expect.poll(() => look(page)).toEqual(first)
    await touch(page, deck, { x: 160 }) // There is none before the first.
    expect(await look(page)).toEqual(first)
    await touch(page, deck, { x: 12, y: -200 })
    expect(await look(page)).toEqual(first)
    expect(await page.evaluate(() => window.scrollY)).toBeGreaterThan(50)
    await page.evaluate(() => window.scrollTo(0, 0))
    await button(page, '换一套').click() // The same without a gesture.
    await expect.poll(() => look(page)).not.toEqual(first)
    await page.context().close()
  })

  it('衣橱：长按一件开始选择，不会同时把它打开；接着点选别的；返回键结束选择', async () => {
    const page = await open(); await nav(page, '衣橱')
    await touch(page, card(page, 1), {}, { hold: 650 })
    await page.getByText('已选 1 件').waitFor()
    expect(await page.locator('.modal').count()).toBe(0)
    await card(page, 3).tap()
    await page.getByText('已选 2 件').waitFor()
    await back(page)
    await page.locator('.finder uni-button', { hasText: '选择' }).waitFor()
    expect(await card(page, 0).getAttribute('aria-pressed')).toBeNull()
    await nothingHeld(page)
    await page.context().close()
  })

  it('一件衣服：左右滑看前后的，第一件之前没有别的；双击照片是喜欢', async () => {
    const page = await open(); await nav(page, '衣橱')
    const list = await names(page), photo = page.locator('.modal .photo'), shown = () => page.locator('.view-name').innerText(), like = page.locator('.like')
    await card(page, 0).tap()
    await touch(page, photo, { x: 150 })
    expect(await shown()).toBe(list[0])
    await touch(page, photo, { x: -150 })
    await expect.poll(shown).toBe(list[1])
    await touch(page, photo, { x: -30 }, { slow: true }) // Not far enough: it goes back to its place.
    expect(await shown()).toBe(list[1])
    expect(await like.getAttribute('aria-pressed')).toBe('false')
    await touch(page, photo); await touch(page, photo)
    await expect.poll(() => like.getAttribute('aria-pressed')).toBe('true')
    await touch(page, photo); await touch(page, photo) // Twice more does not take it away.
    expect(await like.getAttribute('aria-pressed')).toBe('true')
    await like.tap()
    await expect.poll(() => like.getAttribute('aria-pressed')).toBe('false')
    await page.context().close()
  })

  it('一件衣服：两指张开放大照片，页面本身不变大；放大时一指是拖着看，不换下一件；放大镜按钮放大和复原', async () => {
    const page = await open(); await nav(page, '衣橱')
    const list = await names(page), photo = page.locator('.modal .photo'), zoom = page.locator('.modal .zoom'), shown = () => page.locator('.view-name').innerText()
    const size = () => page.locator('.modal .photo-piece').evaluate((el) => new DOMMatrix(getComputedStyle(el).transform).a)
    await card(page, 0).tap(); await still(page)
    const box = (await photo.boundingBox())!, x = box.x + box.width / 2, y = box.y + box.height / 2, finger = fingers.get(page)!
    const two = (type: string, apart: number) => finger.send('Input.dispatchTouchEvent', { type: type as 'touchMove', touchPoints: [{ x: x - apart, y, id: 0 }, { x: x + apart, y, id: 1 }] })
    await two('touchStart', 30)
    for (const apart of [45, 60, 75, 90]) { await two('touchMove', apart); await page.waitForTimeout(12) }
    await finger.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
    await expect.poll(size).toBeCloseTo(3, 1)
    expect(await zoom.getAttribute('aria-label')).toBe('缩小')
    expect(await page.evaluate(() => window.visualViewport!.scale)).toBe(1)
    await touch(page, photo, { x: -150 })
    expect(await shown()).toBe(list[0]); expect(await size()).toBeCloseTo(3, 1)
    await zoom.tap(); await expect.poll(size).toBe(1)
    expect(await zoom.getAttribute('aria-label')).toBe('放大')
    await touch(page, photo, { x: -150 }); await expect.poll(shown).toBe(list[1]) // Whole again, a swipe goes to the next piece.
    await zoom.tap(); await expect.poll(size).toBe(2.5)
    await page.context().close()
  })
  it('打开时先是灰色的占位块，就在页面要出现的地方；衣橱读好以后换成页面', async () => {
    const context = await browser.newContext(PHONE), page = await context.newPage()
    page.on('pageerror', (e) => problems.push(`pageerror: ${e.message}`))
    // The wardrobe is read too quickly to see anything; here its first step takes a second and a half.
    await page.addInitScript(() => { const real = navigator.locks.request.bind(navigator.locks) as (...args: unknown[]) => Promise<unknown>; (navigator.locks as { request: unknown }).request = (...args: unknown[]) => new Promise((resolve) => setTimeout(resolve, 1500)).then(() => real(...args)) })
    await page.goto(server.base)
    const opening = page.locator('.opening'); await opening.waitFor()
    expect(await opening.getAttribute('aria-label')).toBe('正在打开衣橱'); expect(await opening.locator('.bone').count()).toBeGreaterThan(3)
    const block = (await opening.locator('.opening-look').boundingBox())!
    await started(page); expect(await opening.count()).toBe(0)
    const board = (await page.locator('.today-look .outfit-board').first().boundingBox())!
    for (const side of ['x', 'y', 'width', 'height'] as const) expect(Math.abs(board[side] - block[side]), side).toBeLessThan(3)
    await context.close()
  })
  it('小按钮看着小，按起来有一指宽（44 像素）', async () => {
    const page = await open()
    /** How high and how wide the part of the screen is that presses it, measured through its middle. */
    const pressed = (on: Locator) => on.evaluate((el) => {
      const box = el.getBoundingClientRect(), x = box.left + box.width / 2, y = box.top + box.height / 2, hit = (dx: number, dy: number) => { const at = document.elementFromPoint(x + dx, y + dy); return !!at && (at === el || el.contains(at)) }
      let up = 0, down = 0, left = 0, right = 0; while (up < 40 && hit(0, -(up + 1))) up++; while (down < 40 && hit(0, down + 1)) down++; while (left < 40 && hit(-(left + 1), 0)) left++; while (right < 40 && hit(right + 1, 0)) right++
      return { looks: Math.round(box.height), pressed: up + down + 1, wide: left + right + 1 }
    })
    const finger = async (on: Locator) => { const box = (await on.boundingBox())!; expect(Math.round(box.width)).toBeGreaterThanOrEqual(44); expect(Math.round(box.height)).toBeGreaterThanOrEqual(44) }
    const exit = await pressed(button(page, '退出示例')); expect(exit.looks).toBe(28); expect(exit.pressed).toBeGreaterThanOrEqual(44)
    expect((await pressed(page.locator('.context-chip').first())).pressed).toBeGreaterThanOrEqual(44)
    await page.locator('.to-plan').tap(); await page.locator('.day').first().waitFor(); await still(page)
    for (const small of [page.locator('.views .chip').first(), page.locator('.plan-actions uni-button').first(), page.locator('.saved-caption .secondary').first(), page.locator('.saved-caption .icon-button').first()]) {
      await small.scrollIntoViewIfNeeded(); const now = await pressed(small); expect(now.looks).toBeLessThan(44); expect(now.pressed).toBeGreaterThanOrEqual(44)
    }
    // 周 and 月 lie side by side: what presses the one must not take from the other.
    for (const view of await page.locator('.views .chip').all()) expect((await pressed(view)).wide).toBeGreaterThanOrEqual(44)
    for (const arrow of await page.locator('.calendar-bar .icon-button').all()) await finger(arrow)
    await nav(page, '衣橱'); await card(page, 0).waitFor()
    const heart = page.locator('.card-heart.liked').first(), size = (await heart.boundingBox())!
    expect(Math.round(size.width)).toBe(44); expect(Math.round(size.height)).toBe(44)
    // The kinds in a row that moves sideways: a finger high and wide, the first one too, and the row still moves sideways only.
    const kinds = page.locator('.kinds').first()
    for (const word of [kinds.locator('.chip').first(), kinds.locator('.chip').nth(1)]) { await finger(word); const now = await pressed(word); expect(now.pressed).toBeGreaterThanOrEqual(44); expect(now.wide).toBeGreaterThanOrEqual(44) }
    expect(await kinds.evaluate((row) => row.scrollHeight - row.clientHeight)).toBe(0)
    await nav(page, '试衣间'); await page.locator('.rack-item').first().tap(); await page.locator('.piece-bar').waitFor(); await still(page)
    for (const step of await page.locator('.piece-bar .piece-step').all()) await finger(step)
    await finger(page.locator('.rack .kinds .chip').first())
    await page.context().close()
  })
  it('弹出的一页：从顶上往下拉就关上，拉一点会弹回去；写过东西会先问', async () => {
    const page = await open(PHONE, (one) => openWardrobe(one, server.base, [{ name: '针织衫' }, { name: '牛仔裤', category: 'bottoms' }]))
    await nav(page, '衣橱')
    const top = page.locator('.modal-heading'), filter = page.locator('.finder-button', { hasText: '筛选' })
    await filter.tap()
    await touch(page, top, { y: 60 }, { slow: true })
    await expect.poll(() => page.locator('.modal').evaluate((el) => (el as HTMLElement).style.transform)).toBe('')
    expect(await sheet(page, '筛选').count()).toBe(1)
    await touch(page, top, { y: 200 })
    await page.locator('.modal').waitFor({ state: 'detached' })
    await nothingHeld(page)

    await card(page, 0).tap(); await page.locator('.tool', { hasText: '编辑' }).tap(); await sheet(page, '编辑衣服').waitFor()
    await field(page, '名称').fill('新的名称')
    await touch(page, top, { y: 200 })
    await page.locator('.uni-modal', { hasText: '放弃修改' }).waitFor()
    await page.locator('.uni-modal__btn_default').tap()
    expect(await field(page, '名称').inputValue()).toBe('新的名称')
    await button(page, '保存').tap()
    await page.locator('.modal').waitFor({ state: 'detached' })
    expect((await savedWardrobe(page)).garments.map((g) => g.name)).toContain('新的名称')
    await page.context().close()
  })

  it('试衣间：在身上左右滑，换成同类的另一件；点一下出现名字和取下；撤销一步步退', async () => {
    const page = await open(); await nav(page, '试衣间')
    const rack = (name: string) => page.locator('.rack-item', { hasText: name }).tap()
    await rack('蓝色条纹衬衫'); await rack('炭灰色垂感长裤')
    const start = await worn(page), trousers = page.locator('.stage .slot-bottom')
    expect(start).toEqual(['上装：蓝色条纹衬衫', '下装：炭灰色垂感长裤'])
    await touch(page, trousers, { x: -90 })
    await expect.poll(() => worn(page)).toEqual(['上装：蓝色条纹衬衫', '下装：靛蓝直筒牛仔裤'])
    await page.locator('.stage-tool', { hasText: '撤销' }).tap()
    expect(await worn(page)).toEqual(start)
    await page.locator('uni-button[aria-label="取下炭灰色垂感长裤"]').tap() // What was changed last stays chosen.
    expect(await worn(page)).toEqual(['上装：蓝色条纹衬衫'])
    await page.context().close()
  })

  it('计划：左滑是下一周，右滑回来；箭头也一样；“今天”回到今天', async () => {
    const page = await open(); await page.locator('.to-plan').tap()
    const title = () => page.locator('.section-heading .section-title').first().innerText(), calendar = page.locator('.calendar-window')
    const now = await title()
    await touch(page, calendar, { x: -140 })
    await expect.poll(title).not.toBe(now)
    const next = await title()
    await touch(page, calendar, { x: 140 })
    await expect.poll(title).toBe(now)
    await page.locator('uni-button[aria-label="下一周"]').tap()
    await expect.poll(title).toBe(next)
    await page.locator('.page-bar uni-button', { hasText: '今天' }).tap()
    await expect.poll(title).toBe(now)
    await page.context().close()
  })
})

describe('手机的返回键', () => {
  it('一次只退一层：菜单、编辑、问题、衣服，都关上以后才离开应用', async () => {
    const page = await open(PHONE, (one) => openWardrobe(one, server.base, [{ name: '针织衫', photo: solidPng(90, 120, [120, 90, 60]) }]))
    await nav(page, '衣橱')
    await card(page, 0).tap(); await page.locator('.modal').waitFor()
    await page.locator('.tool', { hasText: '更多' }).tap(); await page.locator('.pop-item').first().waitFor()
    await back(page); await page.locator('.pop-item').first().waitFor({ state: 'detached' })
    expect(await page.locator('.modal').count()).toBe(1)
    await page.locator('.tool', { hasText: '编辑' }).tap(); await sheet(page, '编辑衣服').waitFor()
    await page.locator('.color-choice[aria-label="黑色"]').tap()
    await back(page); await page.locator('.uni-modal', { hasText: '放弃修改' }).waitFor()
    await back(page); await page.locator('.uni-modal').waitFor({ state: 'hidden' }) // No to the question,
    expect(await sheet(page, '编辑衣服').count()).toBe(1) // so the form is still there.
    await back(page); await page.locator('.uni-modal__btn_primary', { hasText: '放弃' }).tap()
    await page.locator('.modal').waitFor({ state: 'detached' })
    await nothingHeld(page)
    expect((await savedWardrobe(page)).garments[0]).toMatchObject({ name: '针织衫' })
    await page.context().close()
  })

  it('选日期的滚轮先关上，弹出的一页还在；计划退回今天；“我的”里的一项退回列表', async () => {
    const page = await open()
    await button(page, '安排穿这套').tap(); await sheet(page, '哪天穿').waitFor(); await still(page)
    await button(page, '选其他日期').tap(); await page.locator('.uni-picker-toggle').waitFor(); await page.waitForTimeout(400)
    await back(page); await page.locator('.uni-picker-toggle').waitFor({ state: 'detached' }); await page.waitForTimeout(400) // uni-app puts the wheel away on a timer.
    expect(await sheet(page, '哪天穿').count()).toBe(1)
    await back(page); await page.locator('.modal').waitFor({ state: 'detached' })
    await page.locator('.to-plan').tap(); await page.locator('.calendar').waitFor()
    await back(page); await started(page)
    await nav(page, '我的'); await page.locator('.profile-list .cell', { hasText: '关于衣序' }).tap(); await page.locator('.profile-page .title').waitFor()
    await back(page); await page.locator('.person').waitFor()
    expect(await page.locator('.profile-page').isVisible()).toBe(false)
    await nothingHeld(page)
    await page.context().close()
  })
})

describe('撤销', () => {
  it('删掉几件衣服、移除安排、删除搭配，都能马上撤销', async () => {
    const page = await open(); await nav(page, '衣橱')
    const undo = async (text: string) => { await page.locator('.undo-bar', { hasText: text }).locator('.undo-button').tap() }
    const all = await names(page)
    await page.locator('.finder uni-button', { hasText: '选择' }).tap()
    for (const name of ['白色基础 T 恤', '蓝灰格纹围巾']) await page.locator('.garment-card', { hasText: name }).locator('.card-open').tap()
    await page.locator('.select-tool', { hasText: '删除' }).tap()
    await expect.poll(() => names(page).then((list) => list.length)).toBe(all.length - 2)
    await undo('已删除 2 件')
    await expect.poll(() => names(page)).toEqual(all) // Each one where it was.

    await nav(page, '今天'); await page.locator('.to-plan').tap()
    const plans = page.locator('.plan'), looks = page.locator('.saved-look')
    await button(page, '移除').first().tap()
    await expect.poll(() => plans.count()).toBe(0)
    await undo('已移除安排')
    await expect.poll(() => plans.count()).toBe(1)
    const remove = async () => { await looks.last().locator('.icon-button').tap(); await page.locator('.pop-item', { hasText: '删除' }).tap() }
    await remove()
    await page.getByText('先移除那天的安排').waitFor() // It says what stands in the way, and nothing is gone.
    expect(await looks.count()).toBe(2)
    // The sample plans this one for the day after tomorrow: on a Saturday or a Sunday that day is in the next week.
    const itsDay = page.locator('.day[aria-label*="周末出门"]')
    if (!await itsDay.count()) await page.locator('uni-button[aria-label="下一周"]').tap()
    await itsDay.tap(); await page.locator('.plan', { hasText: '周末出门' }).locator('uni-button', { hasText: '移除' }).tap()
    await remove()
    await expect.poll(() => looks.count()).toBe(1)
    await undo('已删除「周末出门」')
    await expect.poll(() => looks.count()).toBe(2)
    await page.context().close()
  })

  it('几秒后提示自己消失，不挡住页面', async () => {
    const page = await open(); await nav(page, '衣橱')
    await card(page, 2).tap(); await page.locator('.tool', { hasText: '更多' }).tap(); await page.locator('.pop-item', { hasText: '删除' }).tap()
    await page.locator('.undo-bar').waitFor()
    await page.locator('.undo-bar').waitFor({ state: 'detached', timeout: 9000 })
    await page.context().close()
  })
})

describe('电脑上', () => {
  it('没有手指也能做同样的事：箭头换一套，方向键看前后的衣服，鼠标移上去才出现喜欢', async () => {
    const page = await open({ viewport: { width: 1280, height: 900 }, serviceWorkers: 'block' }), first = await look(page)
    await page.locator('uni-button[aria-label="下一套"]').click()
    await expect.poll(() => look(page)).not.toEqual(first)
    await page.locator('uni-button[aria-label="上一套"]').click()
    await expect.poll(() => look(page)).toEqual(first)
    await nav(page, '衣橱')
    const list = await names(page), heart = page.locator('.garment-card').nth(2).locator('.card-heart')
    const seen = () => heart.evaluate((el) => getComputedStyle(el).opacity)
    await page.mouse.move(2, 2)
    await expect.poll(seen).toBe('0')
    await page.locator('.garment-card').nth(2).hover()
    await expect.poll(seen).toBe('1')
    await heart.click(); await page.mouse.move(2, 2)
    await expect.poll(seen).toBe('1') // Liked: it stays.
    await card(page, 0).click(); await page.locator('.modal').waitFor()
    await page.keyboard.press('ArrowRight')
    await expect.poll(() => page.locator('.view-name').innerText()).toBe(list[1])
    await page.keyboard.press('ArrowLeft')
    await expect.poll(() => page.locator('.view-name').innerText()).toBe(list[0])
    await closeSheet(page)
    await page.context().close()
  })

  it('Ctrl+Z 也能撤销；鼠标或键盘停在提示上时，它不会消失', async () => {
    const page = await open({ viewport: { width: 1280, height: 900 }, serviceWorkers: 'block' }, async (page) => { await page.clock.install(); await page.goto(server.base); await started(page); await button(page, '看看示例').click() })
    await nav(page, '衣橱')
    const all = await names(page), bar = page.locator('.undo-bar')
    const remove = async () => { await card(page, 2).click(); await page.locator('.tool', { hasText: '更多' }).click(); await page.locator('.pop-item', { hasText: '删除' }).click(); await bar.waitFor() }
    await remove(); expect(await names(page)).not.toContain(all[2])
    await page.keyboard.press('Control+z')
    await expect.poll(() => names(page)).toEqual(all)
    await bar.waitFor({ state: 'detached' })
    await page.keyboard.press('Control+z') // Nothing left to take back.
    expect(await names(page)).toEqual(all)

    await remove()
    await page.locator('.search-field input').fill('裤'); await page.keyboard.press('Control+z') // In a text field it means the text.
    await expect.poll(() => page.locator('.search-field input').inputValue()).not.toBe('裤')
    expect(await bar.count()).toBe(1)
    await bar.hover(); await page.clock.fastForward(30_000)
    expect(await bar.count()).toBe(1)
    await page.locator('.undo-button').focus(); await page.mouse.move(2, 2); await page.clock.fastForward(30_000)
    expect(await bar.count()).toBe(1)
    await page.locator('.search-field input').focus(); await page.clock.fastForward(7_000)
    await bar.waitFor({ state: 'detached' })
    await page.context().close()
  })
})

describe('减少动态效果', () => {
  it('系统里打开以后，页面和弹出的一页直接出现，功能照常', async () => {
    const moving = (page: Page) => page.evaluate(() => document.getAnimations().length)
    const lively = await open(); await nav(lively, '衣橱'); await card(lively, 0).tap(); await lively.locator('.modal').waitFor()
    expect(await moving(lively)).toBeGreaterThan(0)
    await lively.context().close()
    const page = await open({ ...PHONE, reducedMotion: 'reduce' }), first = await look(page)
    await touch(page, page.locator('.deck'), { x: -160 })
    await expect.poll(() => look(page)).not.toEqual(first)
    await nav(page, '衣橱'); await card(page, 0).tap(); await page.locator('.modal').waitFor()
    expect(await moving(page)).toBe(0)
    await back(page); await page.locator('.modal').waitFor({ state: 'detached' })
    await page.context().close()
  })

  it('整个过程没有页面错误或控制台错误', () => { expect(problems).toEqual([]) })
})
