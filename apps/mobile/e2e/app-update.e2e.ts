import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { type Browser, type BrowserContextOptions, type Page } from 'playwright-core'
import { nav, settings, started, still } from './app'
import { launchBrowser } from './browser'
import { enlarge, misfits } from './fits'
import { ROOT, startServer, type Server } from './server'

/**
 * A newer version of the Android app, as the page shows it. The shell of the app is played here and says what it is told to say. That the
 * real one finds a version on GitHub, fetches it, checks it and has the phone install it is e2e/android-update.e2e.ts, on a test phone.
 */
const PORT = 8058
const AXE = readFileSync(join(ROOT, 'node_modules', 'axe-core', 'axe.min.js'), 'utf8')
let server: Server, browser: Browser
const problems: string[] = [], outside: string[] = []

interface Said { at: string, why?: string, loaded?: number }
interface Played { said: Said, look: Said[], load: Said[], calls: string[] }
/** Tells the played shell how it stands, and what comes of a look and a load: one answer for every time the page asks, and the last one stays. It outlives a page that is opened anew, as the real one does. */
const play = (page: Page, more: Partial<Played>) => page.evaluate((next) => { Object.assign((window as unknown as { played: Played }).played, next); (window as unknown as { keep: () => void }).keep() }, more)
const calls = (page: Page) => page.evaluate(() => (window as unknown as { played: Played }).played.calls)
const FOUND: Said = { at: 'found' }

async function open(size: { width: number, height: number }, more: BrowserContextOptions = {}, grown = 1): Promise<Page> {
  const context = await browser.newContext({ viewport: size, locale: 'zh-CN', reducedMotion: 'reduce', serviceWorkers: 'block', ...more })
  // Nothing reaches GitHub from here. The page that “用浏览器下载” opens is answered on the spot.
  await context.route((url) => !url.href.startsWith(server.base), (route) => { outside.push(route.request().url()); return route.fulfill({ contentType: 'text/html', body: '<title>GitHub</title>' }) })
  const page = await context.newPage()
  page.setDefaultTimeout(10_000)
  page.on('pageerror', (e) => problems.push(`pageerror: ${e.message}`))
  page.on('console', (m) => { if (m.type() === 'error') problems.push(`console: ${m.text()}`) })
  if (grown !== 1) await enlarge(page, grown)
  await page.addInitScript(() => {
    const world = window as unknown as { played: Played, keep: () => void, YixuShell: unknown }
    world.played = JSON.parse(sessionStorage.getItem('played') ?? '{"said":{"at":""},"look":[{"at":"looking"},{"at":"found"}],"load":[],"calls":[]}')
    world.keep = () => sessionStorage.setItem('played', JSON.stringify(world.played))
    let coming: Said[] = [], known = false
    const version = { version: '0.3.0', size: 3_638_571, loaded: 0, notes: ['可以给一件衣服放几张照片，左右滑着看，第一张是封面。', '日历按周也能看。'] }
    const step = (name: 'look' | 'load') => { world.played.calls.push(name); coming = [...world.played[name]]; world.keep() }
    world.YixuShell = {
      begin: () => '', write: () => false, save: () => '', share: () => false, drop: () => undefined, copy: () => true,
      appVersion: () => '0.2.0', lookForUpdate: () => step('look'), loadUpdate: () => step('load'),
      installUpdate: () => { world.played.calls.push('install'); world.keep(); return true },
      updateState: () => {
        const next = coming.shift()
        if (next) { world.played.said = next; world.keep() }
        const { said } = world.played
        // What was found stays known while it is looked again and when something goes wrong.
        if (['found', 'loading', 'ready'].includes(said.at)) known = true
        if (said.at === 'current' || said.at === '') known = false
        return JSON.stringify(known ? { ...version, ...said } : said)
      },
    }
  })
  await page.goto(server.base); await started(page)
  return page
}
const PHONE: BrowserContextOptions = { isMobile: true, hasTouch: true }
const notice = (page: Page) => page.locator('.update-banner'), about = (page: Page) => page.locator('.app-update')
const button = (page: Page, text: string) => about(page).locator('uni-button').filter({ hasText: new RegExp(`^${text}$`) })
/** What the automatic rules for access find, colours that are hard to read among them. */
async function scan(page: Page): Promise<string[]> {
  await still(page)
  if (!(await page.evaluate(() => 'axe' in window))) await page.evaluate(AXE)
  return page.evaluate(async () => {
    const axe = (window as unknown as { axe: { run: (on: Document, how: object) => Promise<{ violations: Array<{ id: string, nodes: Array<{ target: string[] }> }> }> } }).axe
    return (await axe.run(document, { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice'] } })).violations.map((one) => `${one.id}: ${one.nodes.map((node) => node.target.join(' ')).join(', ')}`)
  })
}

beforeAll(async () => { server = await startServer(PORT); browser = await launchBrowser() })
afterAll(async () => { await browser?.close(); server?.stop() })

describe('安卓应用里的“有新版本”', () => {
  it('打开以后每一页顶上都提示，不盖住页面的标题；“稍后”收起来，重新打开也不再提示，“我的”里还看得到', async () => {
    const page = await open({ width: 390, height: 844 }, PHONE)
    await notice(page).getByText('有新版本 0.3.0').waitFor()
    expect(await calls(page)).toEqual(['look'])
    for (const name of ['衣橱', '试衣间', '挑衣服', '我的', '今天']) {
      await nav(page, name); await still(page)
      const [top, bar] = [await notice(page).boundingBox(), await page.locator('.page-bar').first().boundingBox()]
      expect(top!.y).toBe(0)
      if (bar) expect(bar.y, name).toBeGreaterThanOrEqual(top!.y + top!.height - 1)
    }
    for (const words of ['稍后', '更新']) {
      // What a finger can hit is larger than what is drawn.
      const box = (await notice(page).locator('uni-button', { hasText: words }).boundingBox())!
      expect(await page.evaluate(({ x, y }) => document.elementFromPoint(x, y)?.closest('uni-button')?.textContent, { x: box.x + box.width / 2, y: box.y + box.height / 2 - 19 })).toBe(words)
    }
    await notice(page).locator('uni-button', { hasText: '稍后' }).click()
    await notice(page).waitFor({ state: 'detached' })
    await page.reload(); await started(page); await page.waitForTimeout(3500)
    expect(await notice(page).count()).toBe(0)
    expect(await calls(page)).toEqual(['look'])
    await nav(page, '我的')
    await page.locator('.profile-list .cell', { hasText: '关于衣序' }).getByText('有新版本').waitFor()
    await settings(page, '关于衣序')
    await button(page, '更新').waitFor()
    await page.context().close()
  }, 60_000)

  it('“更新”打开“关于衣序”，看得到下了多少，好了交给手机安装；没有装的，再点“安装”不用重下', async () => {
    const page = await open({ width: 390, height: 844 }, PHONE)
    await notice(page).waitFor()
    await nav(page, '衣橱')
    await play(page, { load: [{ at: 'loading' }, { at: 'loading', loaded: 1_000_000 }] })
    await notice(page).locator('uni-button', { hasText: '更新' }).click()
    await page.locator('.page-bar', { hasText: '关于衣序' }).waitFor()
    await about(page).getByText('现在是 0.2.0，要下载 3.5 MB。').waitFor()
    await about(page).getByText('27%').waitFor()
    expect(await about(page).getByRole('progressbar', { name: '下载进度' }).getAttribute('aria-valuenow')).toBe('27')
    // One tells enough: where the version stands on the page there is no notice above it.
    expect(await notice(page).count()).toBe(0)
    expect(await button(page, '更新').count()).toBe(0)
    await play(page, { said: { at: 'ready', loaded: 3_638_571 } })
    await button(page, '安装').waitFor()
    await page.waitForFunction(() => (window as unknown as { played: Played }).played.calls.includes('install'))
    expect(await calls(page)).toEqual(['look', 'load', 'install'])
    await button(page, '安装').click()
    await page.waitForFunction(() => (window as unknown as { played: Played }).played.calls.length === 4)
    expect(await calls(page)).toEqual(['look', 'load', 'install', 'install'])
    await nav(page, '今天')
    await notice(page).getByText('有新版本 0.3.0').waitFor()
    await page.context().close()
  }, 60_000)

  it('以前找到过的，打开就提示，不用等它去查；写着还要下载多少；每天自己查的时候，提示一直在', async () => {
    const page = await open({ width: 390, height: 844 }, PHONE)
    await notice(page).waitFor()
    await play(page, { said: { at: 'found', loaded: 1_000_000 }, calls: [] })
    await page.reload(); await started(page)
    await notice(page).getByText('有新版本 0.3.0').waitFor({ timeout: 1000 })
    await settings(page, '关于衣序')
    await about(page).getByText('现在是 0.2.0，还要下载 2.5 MB。').waitFor()
    await button(page, '更新').waitFor()
    expect(await calls(page)).toEqual([])

    // The other day the app looks by itself. That is not seen, and neither is that GitHub cannot be reached.
    await page.evaluate(() => localStorage.removeItem('yixu:update-looked'))
    await play(page, { look: [{ at: 'looking' }] })
    await page.reload(); await started(page); await notice(page).waitFor({ timeout: 1000 })
    await page.evaluate(() => { const seen = window as unknown as { gone: number }; seen.gone = 0; const look = () => { if (!document.querySelector('.update-banner')) seen.gone++; requestAnimationFrame(look) }; look() })
    await page.waitForFunction(() => (window as unknown as { played: Played }).played.calls.includes('look'))
    await page.waitForTimeout(700); await play(page, { said: { at: 'failed', why: 'network', loaded: 1_000_000 } }); await page.waitForTimeout(700)
    expect(await page.evaluate(() => (window as unknown as { gone: number }).gone)).toBe(0)
    await settings(page, '关于衣序')
    await about(page).getByText('还要下载 2.5 MB').waitFor()
    expect(await about(page).locator('.error').count()).toBe(0)

    // All of it is here since another day: one tap leads to the phone's installer, and there is no word of a download.
    await play(page, { said: { at: 'found', loaded: 3_638_571 }, calls: [], load: [{ at: 'loading', loaded: 3_638_571 }, { at: 'loading', loaded: 3_638_571 }, { at: 'ready', loaded: 3_638_571 }] })
    await page.evaluate(() => localStorage.setItem('yixu:update-looked', JSON.stringify({ type: 'number', data: Date.now() })))
    await page.reload(); await started(page); await settings(page, '关于衣序')
    await about(page).getByText('现在是 0.2.0，已经下载好了。').waitFor()
    await button(page, '安装').click()
    for (let n = 0; n < 3; n++) { expect(await about(page).getByText('正在下载').count()).toBe(0); await page.waitForTimeout(100) }
    await page.waitForFunction(() => (window as unknown as { played: Played }).played.calls.includes('install'))
    expect(await calls(page)).toEqual(['load', 'install'])
    await page.context().close()
  }, 60_000)

  it('没有下载完的说明白，能再试，也能去 GitHub 的页面上用浏览器下载', async () => {
    const page = await open({ width: 390, height: 844 }, PHONE)
    await notice(page).waitFor()
    await play(page, { load: [{ at: 'loading' }, { at: 'failed', why: 'network', loaded: 1_000_000 }] })
    await settings(page, '关于衣序'); await button(page, '更新').click()
    await about(page).getByText('没有下载完，和 GitHub 断开了。换个网络再试，已经下载的部分不用重下。').waitFor()
    const [other] = await Promise.all([page.context().waitForEvent('page'), button(page, '用浏览器下载').click()])
    await other.waitForURL('https://github.com/EngineeMoMo/Ai_try_on/releases/latest')
    expect(outside).toEqual(['https://github.com/EngineeMoMo/Ai_try_on/releases/latest'])
    await other.close()
    await play(page, { look: [FOUND], load: [{ at: 'ready', loaded: 3_638_571 }] })
    await button(page, '再试一次').click()
    await button(page, '安装').waitFor()
    expect(await calls(page)).toEqual(['look', 'load', 'look', 'load', 'install'])
    await page.context().close()
  }, 60_000)

  it('自己点“检查更新”：正在检查，已经是最新版本，或者为什么查不到', async () => {
    const page = await open({ width: 390, height: 844 }, PHONE)
    await play(page, { look: [{ at: 'looking' }] })
    await settings(page, '关于衣序')
    await about(page).getByText('版本 0.2.0').waitFor()
    await button(page, '检查更新').click()
    await about(page).getByText('正在检查').waitFor()
    await play(page, { said: { at: 'current' } })
    await about(page).getByText('已经是最新版本').waitFor()
    await play(page, { look: [{ at: 'looking' }, { at: 'failed', why: 'busy' }] })
    await button(page, '检查更新').click()
    await about(page).getByText('GitHub 说查得太多了，过一小时再试。').waitFor()
    expect(await about(page).getByText('已经是最新版本').count()).toBe(0)
    await page.context().close()
  }, 60_000)

  it.each([['字是平常两倍大的窄手机', { width: 320, height: 700 }, PHONE, 2], ['深色的手机', { width: 390, height: 844 }, { ...PHONE, colorScheme: 'dark' as const }, 1], ['横着的平板', { width: 1180, height: 820 }, {}, 1]])('%s：每一种样子都放得下、看得清', async (_, size, more, grown) => {
    const page = await open(size, more, grown), faults: string[] = []
    const look = async (place: string) => { await still(page); for (const fault of [...await misfits(page), ...await scan(page)]) faults.push(`${place}：${fault}`) }
    await notice(page).waitFor(); await look('提示')
    await nav(page, '我的'); await look('我的')
    await settings(page, '关于衣序'); await button(page, '更新').waitFor(); await look('有新版本')
    await play(page, { said: { at: 'found', loaded: 1_000_000 } }); await page.reload(); await started(page); await settings(page, '关于衣序'); await about(page).getByText('还要下载').waitFor(); await look('下了一部分')
    await play(page, { load: [{ at: 'loading', loaded: 1_000_000 }] })
    await button(page, '更新').click(); await about(page).getByText('27%').waitFor(); await look('正在下载')
    await play(page, { said: { at: 'failed', why: 'network', loaded: 1_000_000 } })
    await button(page, '再试一次').waitFor(); await look('没有下载完')
    await play(page, { look: [FOUND], load: [{ at: 'ready' }] })
    await button(page, '再试一次').click(); await button(page, '安装').waitFor(); await look('下载好了')
    await play(page, { said: { at: '' }, look: [{ at: 'looking' }, { at: 'current' }] })
    await page.reload(); await started(page); await settings(page, '关于衣序'); await button(page, '检查更新').waitFor(); await look('没有新版本')
    await play(page, { look: [{ at: 'failed', why: 'busy' }] }); await button(page, '检查更新').click()
    await about(page).getByText('过一小时再试').waitFor(); await look('查不到')
    expect(faults).toEqual([])
    await page.context().close()
  }, 60_000)

  it('浏览器里没有这些：没有版本，没有“检查更新”', async () => {
    const page = await (await browser.newContext({ viewport: { width: 390, height: 844 }, locale: 'zh-CN', serviceWorkers: 'block', ...PHONE })).newPage()
    await page.goto(server.base); await started(page); await settings(page, '关于衣序')
    await page.getByText('不登录也能用。').waitFor()
    expect(await page.getByText('检查更新').count()).toBe(0)
    expect(await page.getByText('GitHub').count()).toBe(0)
    await page.context().close()
  })

  it('一路没有出错，除了自己点开的那一页没有向别处要过东西', () => {
    expect(problems).toEqual([])
    expect(new Set(outside)).toEqual(new Set(['https://github.com/EngineeMoMo/Ai_try_on/releases/latest']))
  })
})
