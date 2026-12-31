import { launchBrowser } from './browser'
import { spawn, type ChildProcess } from 'node:child_process'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { type Browser, type BrowserContext, type Locator, type Page } from 'playwright-core'
import { addPhotos, button as buttonOn, closeSheet, field as fieldOn, nav, reload, reopen, sheet, started, still, worn } from './app'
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

const button = (text: string): Locator => buttonOn(page, text)
const field = (label: string): Locator => fieldOn(page, label)
const rack = (name: string): Locator => page.locator('.rack-item', { hasText: name })
const pieces = async () => page.locator('.stage .piece').count()
/** Which places on the figure have something on, from head to toe. */
const places = async () => (await worn(page)).map((label) => label.split('：')[0])
const hint = (text: string) => page.locator('.stage-hint', { hasText: text }).waitFor()
const toast = async (text: string) => { await page.getByText(text).first().waitFor({ state: 'visible', timeout: 8000 }) }

describe('搭配（示例衣橱）', () => {
  it('试衣间打开就是搭配，下面列出全部衣服', async () => {
    await page.goto(BASE)
    await started(page)
    await button('看看示例').click()
    await nav(page, '试衣间')
    await page.locator('.mode-tabs').waitFor()
    expect(await page.locator('.mode-tabs .tab').allInnerTexts()).toEqual(['搭配', 'AI 试穿'])
    await hint('点衣服穿上')
    expect(await page.locator('.rack-item').count()).toBe(11)
    expect(await pieces()).toBe(0)
  })

  it('点一下穿上：帽子、围巾、上装、下装、鞋各就各位，并有颜色提示', async () => {
    for (const name of ['姜黄毛线帽', '蓝灰格纹围巾', '蓝色条纹衬衫', '炭灰色垂感长裤', '奶白色休闲鞋']) await rack(name).click()
    expect(await pieces()).toBe(5)
    expect(await places()).toEqual(['帽子', '围巾', '上装', '下装', '鞋履'])
    await hint('颜色协调')
    expect(await page.locator('.rack-item.on').count()).toBe(5)
  })

  it('连衣裙换掉上装和下装，并说明换下了什么；再点一下取下；撤销一步步退回去', async () => {
    await rack('海军蓝碎花连衣裙').click()
    expect(await places()).toEqual(['帽子', '围巾', '连衣裙', '鞋履'])
    await page.locator('.undo-bar', { hasText: '已换下上装和下装' }).waitFor()
    await rack('海军蓝碎花连衣裙').click()
    expect(await places()).toEqual(['帽子', '围巾', '鞋履'])
    await hint('没选上装')
    const back = page.locator('.stage-tool', { hasText: '撤销' })
    await back.click()
    expect(await places()).toEqual(['帽子', '围巾', '连衣裙', '鞋履'])
    await back.click()
    expect(await places()).toEqual(['帽子', '围巾', '上装', '下装', '鞋履'])
    await rack('蓝色条纹衬衫').click(); await rack('炭灰色垂感长裤').click()
    expect(await places()).toEqual(['帽子', '围巾', '鞋履'])
  })

  it('点身上的衣服，可以取下，也可以换成同一个位置的上一件、下一件', async () => {
    await page.locator('.stage .piece[aria-label^="围巾"]').click()
    await page.locator('uni-button[aria-label="取下蓝灰格纹围巾"]').click()
    expect(await places()).toEqual(['帽子', '鞋履'])
    await page.locator('.rack .chip', { hasText: '全部' }).click() // The rack had moved on to the scarves.
    await rack('白色基础 T 恤').click() // In the laundry, but free mixing still allows it, with a warning.
    await hint('上装在洗护中')
    await page.locator('uni-button[aria-label="下一件上装"]').click() // What was just put on is the one that is chosen.
    expect((await worn(page))[1]).toMatch(/^上装：(?!白色基础 T 恤)/)
    await page.locator('.stage-tool', { hasText: '撤销' }).click()
    expect((await worn(page))[1]).toBe('上装：白色基础 T 恤')
  })

  it('保存以后，在计划页能看到，并能打开继续改', async () => {
    const editing = page.locator('.stage-name', { hasText: '周五晚餐' })
    await page.locator('.save-look').click()
    await field('搭配名称').fill('周五晚餐')
    await sheet(page, '保存搭配').locator('.chip', { hasText: '约会' }).click()
    await sheet(page, '保存搭配').locator('.primary').click()
    await toast('搭配已保存')
    await editing.waitFor()
    await nav(page, '计划')
    await page.locator('uni-button[aria-label="打开周五晚餐"]').click()
    await editing.waitFor()
    const before = await pieces()
    await page.locator('.stage .piece').first().click()
    await page.locator('.piece-off').click()
    await page.locator('.save-look').click()
    await button('保存修改').click()
    await toast('已保存修改')
    expect(await pieces()).toBe(before - 1)
  })

  it('今天页的“去搭配”把推荐的一整套穿好', async () => {
    await nav(page, '今天')
    const names = await page.locator('.look-name').allInnerTexts()
    await button('去搭配').click()
    await page.locator('.mode-tabs').waitFor()
    expect((await worn(page)).map((label) => label.split('：')[1]).sort()).toEqual([...names].sort())
    expect(names.length).toBeGreaterThanOrEqual(3)
  })
})

/** Whether two things on the screen lie on each other. */
const touching = async (screen: Page, one: string, other: string): Promise<boolean> => {
  const [a, b] = await Promise.all([one, other].map(async (which) => (await screen.locator(which).boundingBox())!))
  return a!.x < b!.x + b!.width && b!.x < a!.x + a!.width && a!.y < b!.y + b!.height && b!.y < a!.y + a!.height
}

describe('穿不到一起的衣服', () => {
  for (const [name, viewport] of Object.entries({ 手机: { width: 375, height: 812 }, 平板: { width: 800, height: 1000 }, 电脑: { width: 1280, height: 860 } })) {
    it(`${name}：穿着上装、下装和外套时选连衣裙，旧的换下并说明；外套盖住新选的那件也说，一点就取下`, async () => {
      const own = await browser.newContext({ viewport }), screen = await own.newPage()
      const choose = async (...names: string[]) => { for (const one of names) await screen.locator('.rack-item', { hasText: one }).click() }
      const bar = screen.locator('.undo-bar'), on = async () => (await worn(screen)).map((label) => label.split('：')[0])
      const says = async (text: string) => { await bar.filter({ hasText: text }).waitFor(); await still(screen); expect(await touching(screen, '.undo-bar', '.piece-bar'), text).toBe(false) }
      await screen.goto(BASE); await started(screen); await nav(screen, '试衣间')
      await choose('白色圆领 T 恤', '卡其休闲裤', '米色双排扣风衣', '棕色切尔西靴')
      expect(await bar.count()).toBe(0)
      await choose('红色无袖连衣裙')
      await says('已换下外套、上装和下装')
      expect(await on()).toEqual(['连衣裙', '鞋履'])
      await bar.locator('.undo-button').click()
      expect(await on()).toEqual(['外套', '上装', '下装', '鞋履']); expect(await bar.count()).toBe(0)
      // Under the coat nothing is seen of another top, whether it is chosen from the list or with the arrows.
      await choose('蓝白条纹衬衫'); await says('外套盖住了上装')
      await screen.locator('.piece-bar uni-button[aria-label="下一件上装"]').click(); await says('外套盖住了上装')
      const tops = await worn(screen); expect(tops[1]).toMatch(/^上装：/); expect(tops[1]).not.toBe('上装：蓝白条纹衬衫')
      for (let i = 0; i < 2; i++) await screen.locator('.stage-tool', { hasText: '撤销' }).click()
      expect((await worn(screen))[1]).toBe('上装：白色圆领 T 恤'); expect(await bar.count()).toBe(0)
      // The coat goes on again over the dress, and stays there when another dress is tried under it.
      await choose('红色无袖连衣裙', '米色双排扣风衣')
      expect(await on()).toEqual(['外套', '连衣裙', '鞋履']); expect(await bar.count()).toBe(0)
      await choose('黑色吊带裙')
      await says('外套盖住了连衣裙')
      expect(await worn(screen)).toEqual(['外套：米色双排扣风衣', '连衣裙：黑色吊带裙', '鞋履：棕色切尔西靴'])
      await bar.locator('.undo-button', { hasText: '取下外套' }).click()
      expect(await on()).toEqual(['连衣裙', '鞋履'])
      // Back to trousers: now the dress is the old one.
      await choose('卡其休闲裤')
      await says('已换下连衣裙')
      expect(await on()).toEqual(['下装', '鞋履'])
      await nav(screen, '今天') // Nobody could tell there what it is about.
      await bar.waitFor({ state: 'detached', timeout: 2000 })
      await own.close()
    })
  }

  it('在衣橱里选了几件同一个部位的去搭配，说明有几件没穿上；原来没保存的那一套能撤销回来', async () => {
    const own = await browser.newContext({ viewport: { width: 1280, height: 900 } }), screen = await own.newPage()
    await screen.goto(BASE); await started(screen); await buttonOn(screen, '看看示例').click(); await nav(screen, '试衣间')
    await screen.locator('.rack-item', { hasText: '奶白色休闲鞋' }).click()
    await nav(screen, '衣橱')
    await screen.locator('.finder uni-button', { hasText: '选择' }).click()
    for (const name of ['蓝色条纹衬衫', '白色基础 T 恤', '炭灰色垂感长裤', '海军蓝碎花连衣裙']) await screen.locator('.garment-card', { hasText: name }).locator('.card-open').click()
    await buttonOn(screen, '去搭配').click()
    await screen.getByText('同一个部位只能穿一件，有 3 件没穿上').first().waitFor()
    expect(await worn(screen)).toEqual(['连衣裙：海军蓝碎花连衣裙'])
    await screen.locator('.stage-tool', { hasText: '撤销' }).click()
    expect(await worn(screen)).toEqual(['鞋履：奶白色休闲鞋'])
    // Another wardrobe: nothing of the old one stays on the figure, not even unseen, so the next look can be saved at once.
    await buttonOn(screen, '退出示例').click(); await nav(screen, '今天'); await nav(screen, '试衣间')
    await screen.locator('.stage-hint', { hasText: '点衣服穿上' }).waitFor()
    expect.soft(await screen.locator('.stage-tool', { hasText: '撤销' }).getAttribute('disabled')).not.toBeNull()
    for (const name of ['白色圆领 T 恤', '卡其休闲裤']) await screen.locator('.rack-item', { hasText: name }).click()
    await screen.locator('.save-look').click(); await sheet(screen, '保存搭配').locator('.primary').click()
    await screen.locator('.stage-name').waitFor({ timeout: 5000 })
    await own.close()
  })

  it('AI 试穿：没有连服务时上装和下装也能一起选；选连衣裙时说明换下了什么，不压在底部的按钮上', async () => {
    const own = await browser.newContext({ viewport: { width: 375, height: 812 } }), screen = await own.newPage()
    await screen.goto(BASE); await started(screen); await nav(screen, '试衣间')
    await screen.locator('.mode-tabs .tab', { hasText: 'AI 试穿' }).click()
    await screen.locator('.more-garments').click()
    const pick = (name: string) => screen.locator('.fitting-item', { hasText: name }).click(), picked = () => screen.locator('.try-on-piece .picked-name').allInnerTexts(), bar = screen.locator('.undo-bar')
    await pick('卡其休闲裤'); await pick('白色圆领 T 恤')
    expect(await picked()).toEqual(['白色圆领 T 恤', '卡其休闲裤']); expect(await bar.count()).toBe(0)
    await pick('红色无袖连衣裙')
    await bar.filter({ hasText: '已换下上装和下装' }).waitFor(); await still(screen)
    expect(await picked()).toEqual(['红色无袖连衣裙'])
    expect(await touching(screen, '.undo-bar', '.generate-button')).toBe(false)
    await bar.locator('.undo-button').click()
    expect(await picked()).toEqual(['白色圆领 T 恤', '卡其休闲裤'])
    await pick('红色无袖连衣裙'); await pick('蓝白条纹衬衫')
    await bar.filter({ hasText: '已换下连衣裙' }).waitFor()
    await screen.locator('.mode-tabs .tab', { hasText: '搭配' }).click() // Out of sight, the bar has nothing to say any more.
    await bar.waitFor({ state: 'detached', timeout: 2000 })
    await own.close()
  })
})

describe('人台上的东西在别处被删掉', () => {
  it('打开着的搭配在计划里被删，还能存成新的一套；身上的一件被删就不在这一套里了，撤销删除又回来', async () => {
    const own = await browser.newContext({ viewport: { width: 1280, height: 900 } }), screen = await own.newPage()
    const save = async (name = '') => {
      await screen.locator('.save-look').click()
      if (name) await fieldOn(screen, '搭配名称').fill(name)
      await sheet(screen, '保存搭配').locator('.primary').click()
      await screen.locator('.stage-name', { hasText: '散步' }).waitFor({ timeout: 5000 })
    }
    await screen.goto(BASE); await started(screen); await buttonOn(screen, '看看示例').click(); await nav(screen, '试衣间')
    for (const one of ['姜黄毛线帽', '燕麦色针织衫', '靛蓝直筒牛仔裤']) await screen.locator('.rack-item', { hasText: one }).click()
    await save('散步')
    await nav(screen, '计划')
    await screen.locator('.saved-look', { hasText: '散步' }).locator('.icon-button').click(); await screen.locator('.pop-item', { hasText: '删除' }).click()
    await screen.locator('.undo-bar', { hasText: '已删除「散步」' }).waitFor()
    await nav(screen, '衣橱')
    await screen.locator('.finder uni-button', { hasText: '选择' }).click()
    await screen.locator('.garment-card', { hasText: '姜黄毛线帽' }).locator('.card-open').click()
    await screen.locator('.select-tool', { hasText: '删除' }).click()
    await screen.locator('.undo-bar', { hasText: '已删除' }).waitFor()
    await nav(screen, '试衣间')
    expect(await worn(screen)).toEqual(['上装：燕麦色针织衫', '下装：靛蓝直筒牛仔裤'])
    expect(await screen.locator('.stage-name').count()).toBe(0)
    await screen.locator('.undo-bar .undo-button').click() // What was said about another page still stands here.
    expect(await worn(screen)).toEqual(['帽子：姜黄毛线帽', '上装：燕麦色针织衫', '下装：靛蓝直筒牛仔裤'])
    await save()
    await nav(screen, '计划')
    expect(await screen.locator('.saved-look', { hasText: '散步' }).count()).toBe(1)
    await own.close()
  })
})

describe('搭配（用自己的照片）', () => {
  it('导入两张照片，把其中一件批量改成下装，两件都能穿上', async () => {
    await reopen(page, BASE)
    await page.evaluate(() => { localStorage.clear(); indexedDB.deleteDatabase('yixu-media-v1') })
    await reload(page)
    await started(page)
    await addPhotos(page, [
      { name: 'shirt.png', mimeType: 'image/png', buffer: solidPng(120, 160, [200, 210, 240]) },
      { name: 'trousers.png', mimeType: 'image/png', buffer: solidPng(120, 160, [60, 70, 90]) },
    ])
    await closeSheet(page)
    const select = page.locator('.finder uni-button', { hasText: '选择' })
    await select.click()
    await page.locator('.garment-card .card-open').nth(1).click()
    await button('批量修改').click()
    await page.locator('.modal .chip', { hasText: '下装' }).click()
    await button('修改 1 件').click()
    await toast('已修改 1 件')
    await select.click()
    await button('全选').click()
    await button('去搭配').click()
    await page.locator('.mode-tabs').waitFor()
    expect(await places()).toEqual(['上装', '下装'])
    expect(await pieces()).toBe(2)
    // Each piece shows its photo (a whole-frame colour block has nothing to cut out, so the original is used).
    await expect.poll(async () => page.locator('.stage .piece-img').evaluateAll((els) => els.filter((el) => getComputedStyle(el).backgroundImage.includes('blob:')).length), { timeout: 10_000 }).toBe(2)
  })
})

/**
 * The words on the stage, line by line, and which of them lie on the clothes: their place is photographed with the clothes and without
 * them, and wherever a letter stands the two pictures have to be the same.
 */
async function words(screen: Page): Promise<{ lines: number, onClothes: string[] }> {
  await still(screen)
  const hide = await screen.addStyleTag({ content: '.stage-words { visibility: hidden !important; } .piece { filter: none !important; }' })
  const { room, lines } = await screen.evaluate(() => {
    const box = document.querySelector('.stage-words')!.getBoundingClientRect()
    return {
      room: { x: box.x, y: box.y, width: box.width, height: box.height },
      lines: [...document.querySelectorAll('.stage-name, .stage-hint')].flatMap((one) => {
        const text = document.createRange(); text.selectNodeContents(one)
        return [...text.getClientRects()].filter((line) => line.width && line.top < box.bottom - 1).map((line) => ({ text: one.textContent ?? '', left: line.left - box.x, top: line.top - box.y, right: line.right - box.x, bottom: Math.min(line.bottom, box.bottom) - box.y }))
      }),
    }
  })
  const dressed = (await screen.screenshot({ clip: room })).toString('base64')
  const undress = await screen.addStyleTag({ content: '.piece { visibility: hidden !important; }' })
  const bare = (await screen.screenshot({ clip: room })).toString('base64')
  for (const style of [hide, undress]) await style.evaluate((one) => (one as unknown as HTMLElement).remove())
  const onClothes = await screen.evaluate(async ([one, other, places]) => {
    const dots = async (picture: string) => {
      const image = await createImageBitmap(new Blob([Uint8Array.from(atob(picture), (c) => c.charCodeAt(0))])), canvas = new OffscreenCanvas(image.width, image.height), pen = canvas.getContext('2d')!
      pen.drawImage(image, 0, 0)
      return pen.getImageData(0, 0, image.width, image.height)
    }
    const a = await dots(one), b = await dots(other)
    return places.filter(({ left, top, right, bottom }) => {
      for (let y = Math.max(0, Math.floor(top)); y < Math.min(a.height, bottom); y++) for (let x = Math.max(0, Math.floor(left)); x < Math.min(a.width, right); x++) {
        const at = (y * a.width + x) * 4
        if ([0, 1, 2].some((c) => Math.abs(a.data[at + c]! - b.data[at + c]!) > 12)) return true
      }
      return false
    }).map((place) => place.text)
  }, [dressed, bare, lines] as const)
  return { lines: new Set(lines.map((line) => Math.round(line.top))).size, onClothes }
}

describe('人台旁边的提示', () => {
  it('整套都没买、又不合季节时也只有几行，手机、平板和电脑上都不压在衣服上；后果在保存时说', async () => {
    const own = await browser.newContext({ viewport: { width: 375, height: 812 } }), screen = await own.newPage()
    await screen.goto(BASE); await started(screen); await nav(screen, '试衣间')
    for (const name of ['姜黄毛线帽', '蓝灰格纹围巾', '奶白短款羽绒服', '墨绿连帽卫衣', '卡其休闲裤', '棕色切尔西靴', '焦糖色手提包']) await screen.locator('.rack-item', { hasText: name }).click()
    await screen.locator('.save-look').click()
    expect(await sheet(screen, '保存搭配').locator('.problem').allInnerTexts()).toEqual(['有 7 件内置款式，保存时会加入想买'])
    await sheet(screen, '保存搭配').locator('.primary').click()
    await screen.locator('.stage-hint', { hasText: '有 7 件还没买' }).waitFor()
    // Out of season, a warm day, two colours that clash, one piece in the laundry and one put away: everything there is to say, at once.
    await screen.evaluate(() => {
      const key = 'yixu.wardrobe.v1', state = JSON.parse(localStorage.getItem(key)!), day = new Date(), named = (name: string) => state.garments.find((one: { name: string }) => one.name === name)
      for (const one of state.garments) one.seasons = ['夏']
      named('卡其休闲裤').color = '红色'; Object.assign(named('焦糖色手提包'), { collection: 'owned', availability: 'laundry' }); Object.assign(named('姜黄毛线帽'), { collection: 'owned', availability: 'stored' })
      Object.assign(state.settings, { season: '冬', temperature: 30, temperatureSetOn: [day.getFullYear(), day.getMonth() + 1, day.getDate()].map((part) => String(part).padStart(2, '0')).join('-') })
      state.settings.seasonSetOn = state.settings.temperatureSetOn
      localStorage.setItem(key, JSON.stringify(state))
    })
    await reload(screen); await started(screen); await nav(screen, '试衣间')
    await screen.locator('.my-looks').click(); await screen.locator('.look-card').click()
    await screen.locator('.stage-hint', { hasText: '有 5 件还没买' }).waitFor()
    expect((await screen.locator('.stage-hint').allInnerTexts()).slice(0, 5)).toEqual(['有 5 件还没买', '包袋在洗护中', '帽子已收起', '有 7 件不是冬季的', '上装和下装撞色'])
    await expect.poll(async () => screen.locator('.stage .piece-img').evaluateAll((all) => all.filter((one) => getComputedStyle(one).backgroundImage.includes('blob:')).length), { timeout: 10_000 }).toBe(7)
    for (const [width, height] of [[320, 568], [360, 800], [412, 915], [768, 1024], [1280, 900], [1280, 620], [1024, 700], [800, 600]] as const) {
      await screen.setViewportSize({ width, height })
      const { lines, onClothes } = await words(screen)
      expect(onClothes, `${width} x ${height}`).toEqual([])
      expect(lines, `${width} x ${height}`).toBeLessThanOrEqual(4)
      expect(lines, `${width} x ${height}`).toBeGreaterThanOrEqual(3) // The name of the look and what matters most are there.
      if (width <= 760) continue
      // On a wide screen the clothes scroll past the figure: at the very end of the page the words are still below the bar at the top.
      await screen.evaluate(() => { window.scrollTo(0, 99_999) }); await still(screen)
      expect(await screen.evaluate(() => Math.round(document.querySelector('.stage')!.getBoundingClientRect().top - document.querySelector('.page-bar')!.getBoundingClientRect().bottom)), `${width} x ${height}, at the end`).toBeGreaterThanOrEqual(0)
      await screen.evaluate(() => { window.scrollTo(0, 0) })
    }
    await own.close()
  })
})

describe('整体', () => {
  it('没有页面错误、控制台错误、失败请求或外部请求', () => {
    expect(problems).toEqual([])
  })
})
