import { launchBrowser } from './browser'
import { readdirSync, readFileSync } from 'node:fs'
import { createServer, request as httpRequest } from 'node:http'
import { join, relative, sep } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { type Browser, type BrowserContext, type Locator, type Page } from 'playwright-core'
import { addPhotos, button as buttonOn, closeSheet, connect, edit, field, nav, reload, settings, started } from './app'
import { solidPng } from './png'
import { startServer, WEB, type Server } from './server'
import { savedWardrobe } from './wardrobe'

/** What a person sees when the network or the server is not there: clear sentences, local features still working, nothing silently lost. */
const PORT = 8040
let server: Server, browser: Browser, context: BrowserContext, page: Page
const problems: string[] = []

beforeAll(async () => {
  server = await startServer(PORT)
  browser = await launchBrowser()
  if (!browser) throw new Error('No Edge or Chrome found for end-to-end tests.')
  context = await browser.newContext({ viewport: { width: 1280, height: 900 } })
  page = await context.newPage()
  page.on('pageerror', (e) => problems.push(`pageerror: ${e.message}`))
  page.on('request', (r) => { if (!r.url().startsWith(server.base) && !/^(data|blob):/.test(r.url())) problems.push(`external request: ${r.url()}`) })
})
afterAll(async () => { await context?.setOffline(false); await browser?.close(); server?.stop() })

const button = (text: string): Locator => buttonOn(page, text)
const banner = () => page.locator('.offline-banner')
const accountInput = (label: string) => page.locator(`uni-input[aria-label="${label}"] input`)

describe('断网与服务不可用', () => {
  it('没有网络时页面顶部出现说明，恢复后消失；说明会被读屏软件朗读', async () => {
    await page.goto(server.base); await started(page)
    expect(await banner().count()).toBe(0)
    await context.setOffline(true)
    await banner().waitFor()
    expect(await banner().getAttribute('role')).toBe('status')
    expect(await banner().innerText()).toMatch(/衣橱、搭配和计划/)
    await context.setOffline(false)
    await banner().waitFor({ state: 'detached' })
  })

  it('断网时本地功能照常：导入照片、编辑、收藏都不受影响', async () => {
    await context.setOffline(true)
    await addPhotos(page, [{ name: 'offline.png', mimeType: 'image/png', buffer: solidPng(100, 140, [200, 80, 80]) }])
    await closeSheet(page)
    await page.locator('.garment-card').first().waitFor()
    expect(await page.locator('.garment-card').count()).toBe(1)
    await context.setOffline(false)
  })

  it('断网时去连接服务，说的是没有网络，而不是让人去查电脑', async () => {
    await settings(page, '试穿服务')
    await context.setOffline(true)
    await button('保存并连接').click()
    await page.locator('.connection', { hasText: '没有网络' }).waitFor()
    expect(await page.getByText('请确认电脑开着').count()).toBe(0)
    await context.setOffline(false)
  })

  it('网络是好的但服务连不上：提示检查电脑服务和地址', async () => {
    await page.route('**/api/**', (route) => route.abort('connectionrefused'))
    await button('保存并连接').click()
    await page.locator('.connection', { hasText: '请确认电脑开着' }).waitFor()
    await page.unroute('**/api/**')
  })

  it('服务返回 429 / 502 / 503：各有清楚的说法，不是“服务出错了（xxx）”', async () => {
    const expectations: Array<[number, string]> = [[429, '稍等一会儿'], [502, '可能正在重启'], [503, '正忙']]
    for (const [code, words] of expectations) {
      await page.route('**/api/health', (route) => route.fulfill({ status: code, contentType: 'application/json', body: '{}' }))
      await button('保存并连接').click()
      await page.getByText(words).first().waitFor()
      expect(await page.getByText(`服务出错了（${code}）`).count()).toBe(0)
      await page.unroute('**/api/health')
    }
  })

  it('登录时断网：说没有网络，输入的内容还在，恢复后可以直接再点登录', async () => {
    await connect(page); await settings(page, '账号与云存储')
    await accountInput('账号用户名').fill('someone'); await accountInput('账号密码').fill('some password 123')
    await context.setOffline(true)
    await button('登录').last().click()
    await page.locator('uni-toast', { hasText: '没有网络' }).waitFor()
    expect(await accountInput('账号用户名').inputValue()).toBe('someone')
    await context.setOffline(false)
  })

  it('断网后重新打开或刷新页面：应用仍能打开（已缓存），并提示没有网络', async () => {
    await page.goto(server.base); await started(page)
    await page.evaluate(async () => { await navigator.serviceWorker.ready })
    await page.reload(); await started(page) // now the service worker controls the page
    await context.setOffline(true)
    await page.reload()
    await started(page)
    await banner().waitFor()
    await context.setOffline(false)
  })

  it('整个过程没有页面错误或外部请求', () => { expect(problems).toEqual([]) })
})

/**
 * The same address as on a phone, but the test decides how the computer behind it behaves: answering, answering with an
 * error (the proxy runs, the service does not), or never answering (away from home). Service workers send their requests here too.
 */
describe('装在手机上之后，电脑不在身边', () => {
  const PROXY = 8048, base = `http://127.0.0.1:${PROXY}`
  // The worker of builds before December 2026: it stored only the start page and icons, and does not answer questions.
  const OLD_WORKER = `const V='yixu-shell-v2'
self.addEventListener('install', (e) => e.waitUntil(caches.open(V).then((c) => c.addAll(['/', '/manifest.webmanifest'])).then(() => self.skipWaiting())))
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()))
self.addEventListener('fetch', () => undefined)`
  let state: 'on' | 'broken' | 'silent' = 'on', oldWorker = false, nextBuild = false, formerBuild = false, holdWorker = false, workerRequests = 0
  // A newer build on the computer: the same app, but its style sheet has another name, as a file has after any change of its content.
  // (Not the start script: the other scripts load it by its name, and under a second name the app would be started twice.)
  const STYLE = readFileSync(join(WEB, 'index.html'), 'utf8').match(/href="(\/assets\/index-[^"]+\.css)"/)![1]!, NEXT_STYLE = '/assets/index-next.css'
  // And the build before: two of its pictures were others. Its worker hands them out until the one of this build has taken over.
  const SLUGS = ['black-slip-dress', 'charcoal-slacks'], cutOf = (slug: string) => `/static/catalog/${slug}-cut.webp`
  const FORMER = new Map(SLUGS.map((slug) => [cutOf(slug), readFileSync(new URL(`../tests/fixtures/former-cutouts/${slug}.webp`, import.meta.url))]))
  const proxy = createServer((request, response) => {
    if (state === 'silent') return
    if (holdWorker && request.url === '/sw.js') { setTimeout(() => proxy.emit('request', request, response), 50); return }
    if (state === 'broken') { response.writeHead(502, { 'Content-Type': 'text/html' }); response.end('<h1>502 Bad Gateway</h1>'); return }
    if (request.url === '/sw.js') workerRequests++
    if (oldWorker && request.url === '/sw.js') { response.writeHead(200, { 'Content-Type': 'text/javascript', 'Cache-Control': 'no-cache' }); response.end(OLD_WORKER); return }
    if (formerBuild && FORMER.has(request.url!)) { response.writeHead(200, { 'Content-Type': 'image/webp', 'Cache-Control': 'no-cache' }); response.end(FORMER.get(request.url!)); return }
    if ((nextBuild && request.url === '/') || ((nextBuild || formerBuild) && request.url === '/sw.js')) {
      void fetch(server.base + request.url).then(async (answer) => {
        const text = (await answer.text()).replaceAll(STYLE, nextBuild ? NEXT_STYLE : STYLE).replace(/yixu-shell-[0-9a-f]{16}/, 'yixu-shell-' + '0'.repeat(16))
        response.writeHead(200, { 'Content-Type': answer.headers.get('content-type') ?? 'text/plain', 'Cache-Control': 'no-cache' }); response.end(text)
      })
      return
    }
    const path = nextBuild && request.url === NEXT_STYLE ? STYLE : request.url
    request.pipe(httpRequest(server.base + path, { method: request.method, headers: request.headers }, (answer) => { response.writeHead(answer.statusCode!, answer.headers); answer.pipe(response) }))
  })
  beforeAll(async () => { await new Promise<void>((ready, fail) => { proxy.once('error', fail); proxy.listen(PROXY, '127.0.0.1', ready) }) })
  afterAll(() => { proxy.closeAllConnections(); proxy.close() })

  const phone = async () => {
    const device = await browser.newContext({ viewport: { width: 390, height: 844 } }), screen = await device.newPage()
    screen.setDefaultTimeout(15_000)
    return { device, screen }
  }
  const opened = started, install = (screen: Page) => settings(screen, '添加到主屏幕')
  const ready = (screen: Page) => screen.getByText('离线打开已经准备好')
  const stored = (screen: Page) => screen.evaluate(async () => {
    const names = await caches.keys(), paths = await Promise.all(names.map(async (name) => (await (await caches.open(name)).keys()).map((one) => new URL(one.url).pathname)))
    return { names, paths: paths.flat().sort() }
  })
  /** A phone short of space may drop its ordinary browser cache at any time; the app must not depend on it. */
  const dropBrowserCache = async (device: BrowserContext, screen: Page) => { const session = await device.newCDPSession(screen); await session.send('Network.enable'); await session.send('Network.clearBrowserCache'); await session.detach() }

  it('只打开过一次：显示“已经准备好”时，这一版的每个文件都真的存好了，断网也能完整打开', async () => {
    const { device, screen } = await phone()
    await screen.goto(base); await opened(screen); await install(screen); await ready(screen).waitFor()
    // All but the pictures an iPhone shows while the app starts: the phone takes the one for its own screen when the app is put on the home screen, and the app itself never asks for them.
    const built = readdirSync(WEB, { recursive: true, withFileTypes: true }).filter((one) => one.isFile() && one.name !== 'sw.js' && relative(WEB, one.parentPath) !== 'startup')
      .map((one) => relative(WEB, join(one.parentPath, one.name)).split(sep).join('/')).map((path) => (path === 'index.html' ? '/' : `/${path}`)).sort()
    expect((await stored(screen)).paths).toEqual(built)
    await dropBrowserCache(device, screen); await device.setOffline(true)
    await screen.close()
    const again = await device.newPage(); again.setDefaultTimeout(15_000)
    await again.goto(base); await opened(again)
    await buttonOn(again, '看看示例').click(); await nav(again, '衣橱')
    await again.waitForFunction(() => { const pictures = [...document.querySelectorAll<HTMLImageElement>('.garment-picture img')]; return pictures.length > 5 && pictures.every((one) => one.complete && one.naturalWidth > 0) })
    await device.close()
  })

  it('电脑的服务出错时打开已存的衣橱，不是错误页；地址一直没有回应时几秒后也能打开', async () => {
    const { device, screen } = await phone()
    await screen.goto(base); await opened(screen); await install(screen); await ready(screen).waitFor()
    state = 'broken'
    await screen.reload(); await opened(screen)
    state = 'silent'
    const start = Date.now()
    await screen.goto(`${base}/?again`, { waitUntil: 'commit' }); await opened(screen)
    expect(Date.now() - start).toBeLessThan(8000)
    state = 'on'
    await device.close()
  })

  it('从旧版升级：旧版没存全就不说已经准备好；换上新版后才显示，旧的缓存被清掉', async () => {
    const { device, screen } = await phone()
    oldWorker = true
    await screen.goto(base); await opened(screen); await screen.evaluate(async () => { await navigator.serviceWorker.ready })
    await install(screen); await screen.waitForTimeout(1500)
    expect(await ready(screen).count()).toBe(0)
    oldWorker = false
    await screen.reload(); await opened(screen); await install(screen); await ready(screen).waitFor()
    // The new version may answer while it is still removing what the old one left.
    await expect.poll(async () => (await stored(screen)).names, { timeout: 10_000 }).toEqual([expect.stringMatching(/^yixu-shell-[0-9a-f]{16}$/)])
    await dropBrowserCache(device, screen); await device.setOffline(true)
    await screen.reload(); await opened(screen)
    await device.close()
  })

  it('更新后第一次打开，图还是旧版给的：新版一接手，以前留下的内置款式就换成现在的图；正在编辑的那件等下次打开，改的都在', async () => {
    const { device, screen } = await phone()
    const cuts = async () => { const { garments, media } = await savedWardrobe(screen); return garments.map((one) => media.find((file) => file.id === one.cutout!.mediaId)!.size) }
    const former = SLUGS.map((slug) => FORMER.get(cutOf(slug))!.length), today = SLUGS.map((slug) => readFileSync(join(WEB, cutOf(slug))).length)
    formerBuild = true
    await screen.goto(base); await opened(screen); await install(screen); await ready(screen).waitFor()
    await nav(screen, '挑衣服')
    for (const name of ['黑色吊带裙', '炭灰垂感西裤']) {
      await screen.locator('.piece-card', { hasText: name }).click()
      await screen.locator('.tool', { hasText: '想买' }).click(); await screen.locator('.tool', { hasText: '已想买' }).waitFor()
      await closeSheet(screen)
    }
    expect(await cuts()).toEqual(former)
    formerBuild = false; holdWorker = true
    await screen.reload(); await opened(screen)
    await nav(screen, '衣橱'); await screen.locator('.tabs .tab', { hasText: '想买' }).click()
    await edit(screen, screen.locator('.garment-card', { hasText: '黑色吊带裙' }))
    holdWorker = false
    await expect.poll(cuts, { timeout: 15_000 }).toEqual([former[0], today[1]])
    await field(screen, '标价').fill('399'); await buttonOn(screen, '保存').click(); await screen.locator('.modal-backdrop').waitFor({ state: 'detached' })
    await reload(screen); await opened(screen)
    await expect.poll(cuts).toEqual(today)
    expect((await savedWardrobe(screen)).garments[0]).toMatchObject({ name: '黑色吊带裙', price: 399 })
    await device.close()
  })

  it('电脑上换了新版本：一直开着的应用回到前台时会发现，提示“有新版本”，往下滑也看得见；点“刷新”后用上新版，提示消失，页面在最上面', async () => {
    const { device, screen } = await phone()
    const notice = () => screen.locator('.update-banner')
    const toFront = () => screen.evaluate(() => { document.dispatchEvent(new Event('visibilitychange')) })
    await screen.goto(base); await opened(screen)
    await screen.waitForFunction(() => !!navigator.serviceWorker.controller)
    await screen.waitForTimeout(500); expect(await notice().count()).toBe(0) // The page and what is stored are the same build.
    nextBuild = true
    const asked = workerRequests
    await toFront(); await screen.waitForTimeout(800)
    expect(workerRequests).toBe(asked) // It has only just looked: coming to the front again so soon asks nothing.
    await screen.evaluate(() => { const now = Date.now; Date.now = () => now() + 11 * 60_000 }) // Ten minutes later.
    await toFront()
    await notice().waitFor()
    expect(await notice().getAttribute('role')).toBe('status')
    expect(await notice().innerText()).toContain('有新版本')
    // Far down in a long page it is still the first thing on the screen, and what sticks to the top stands right below it.
    await nav(screen, '挑衣服'); await screen.locator('.piece-card').first().waitFor()
    const size = screen.viewportSize()!
    /** How far each part begins below the end of the one before it; the first one, below the edge of the screen. */
    const gaps = (parts: string[]) => screen.evaluate((all) => {
      const boxes = all.map((one) => document.querySelector(one)!.getBoundingClientRect())
      return boxes.map((box, at) => Math.round(box.top - (at ? boxes[at - 1]!.bottom : 0)))
    }, parts)
    const onTop = () => buttonOn(screen, '刷新').evaluate((one) => { const box = one.getBoundingClientRect(); return one.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2)) })
    for (const { width, height, parts } of [{ ...size, parts: ['.update-banner', '.page-bar', '.kinds'] }, { width: 1280, height: 700, parts: ['.update-banner', '.page-bar'] }]) {
      await screen.setViewportSize({ width, height })
      await screen.evaluate(() => { window.scrollTo(0, 700) })
      await expect.poll(() => gaps(parts)).toEqual(parts.map(() => 0))
      expect(await screen.evaluate(() => window.scrollY)).toBeGreaterThan(300)
      expect(await onTop()).toBe(true)
    }
    await screen.setViewportSize(size)
    await buttonOn(screen, '刷新').click()
    await screen.waitForFunction((style) => !!document.querySelector(`link[href="${style}"]`), NEXT_STYLE)
    await opened(screen); await screen.waitForTimeout(800)
    expect(await notice().count()).toBe(0)
    // The button was pressed far down in the page. The new version begins at the top, and stays there when the first sheet closes.
    const place = () => screen.evaluate(() => window.scrollY)
    expect(await place()).toBe(0)
    await nav(screen, '挑衣服'); await screen.locator('.piece-card').first().click(); await screen.locator('.modal').waitFor()
    await closeSheet(screen); await screen.waitForTimeout(300)
    expect(await place()).toBe(0)
    nextBuild = false
    await device.close()
  })
})
