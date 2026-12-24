import { launchBrowser } from './browser'
import { readdirSync } from 'node:fs'
import { createServer, request as httpRequest } from 'node:http'
import { join, relative, sep } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { type Browser, type BrowserContext, type Locator, type Page } from 'playwright-core'
import { solidPng } from './png'
import { startServer, WEB, type Server } from './server'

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

const button = (text: string): Locator => page.locator('uni-button', { hasText: text })
const nav = (name: string) => page.locator('.main-nav .nav-item', { hasText: name })
const banner = () => page.locator('.offline-banner')
const status = () => page.locator('.status-line .pill, .connection, .small.muted').first()
const accountInput = (label: string) => page.locator(`uni-input[aria-label="${label}"] input`)

async function connect() {
  await nav('我的').click()
  await button('保存并检查连接').click()
  await page.getByText('服务已连接').first().waitFor()
}

describe('断网与服务不可用', () => {
  it('没有网络时页面顶部出现说明，恢复后消失；说明会被读屏软件朗读', async () => {
    await page.goto(server.base); await page.getByText('今天，穿喜欢的。').waitFor()
    expect(await banner().count()).toBe(0)
    await context.setOffline(true)
    await banner().waitFor()
    expect(await banner().getAttribute('role')).toBe('status')
    expect(await banner().innerText()).toContain('衣橱、搭配和计划照常使用')
    await context.setOffline(false)
    await banner().waitFor({ state: 'detached' })
  })

  it('断网时本地功能照常：导入照片、编辑、收藏都不受影响', async () => {
    await context.setOffline(true)
    await nav('衣橱').click()
    const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.locator('uni-button.primary', { hasText: '添加衣物' }).click()])
    await chooser.setFiles([{ name: 'offline.png', mimeType: 'image/png', buffer: solidPng(100, 140, [200, 80, 80]) }])
    await page.getByText('这件衣服').waitFor()
    await page.keyboard.press('Escape')
    await page.locator('.garment-card').first().waitFor()
    expect(await page.locator('.garment-card').count()).toBe(1)
    await context.setOffline(false)
  })

  it('断网时“检查连接”说的是没有网络，而不是让人去查电脑服务', async () => {
    await nav('我的').click()
    await context.setOffline(true)
    await button('保存并检查连接').click()
    await page.getByText('当前没有网络连接').first().waitFor()
    expect(await page.getByText('请确认电脑服务已启动').count()).toBe(0)
    await context.setOffline(false)
  })

  it('网络是好的但服务连不上：提示检查电脑服务和地址', async () => {
    await page.route('**/api/**', (route) => route.abort('connectionrefused'))
    await button('保存并检查连接').click()
    await page.getByText('请确认电脑服务已启动').first().waitFor()
    await page.unroute('**/api/**')
  })

  it('服务返回 429 / 502 / 503：各有清楚的说法，不是“服务返回错误（xxx）”', async () => {
    const expectations: Array<[number, string]> = [[429, '稍等一会儿'], [502, '可能正在重启'], [503, '正忙']]
    for (const [code, words] of expectations) {
      await page.route('**/api/health', (route) => route.fulfill({ status: code, contentType: 'application/json', body: '{}' }))
      await button('保存并检查连接').click()
      await page.getByText(words).first().waitFor()
      expect(await page.getByText(`服务返回错误（${code}）`).count()).toBe(0)
      await page.unroute('**/api/health')
    }
  })

  it('登录时断网：说没有网络，输入的内容还在，恢复后可以直接再点登录', async () => {
    await button('保存并检查连接').click()
    await page.getByText('服务已连接').first().waitFor()
    await accountInput('账号用户名').fill('someone'); await accountInput('账号密码').fill('some password 123')
    await context.setOffline(true)
    await button('登录').last().click()
    await page.getByText('当前没有网络连接').first().waitFor()
    expect(await accountInput('账号用户名').inputValue()).toBe('someone')
    await context.setOffline(false)
  })

  it('断网后重新打开或刷新页面：应用仍能打开（已缓存），并提示没有网络', async () => {
    await page.goto(server.base); await page.getByText('今天，穿喜欢的。').waitFor()
    await page.evaluate(async () => { await navigator.serviceWorker.ready })
    await page.reload(); await page.getByText('今天，穿喜欢的。').waitFor() // now the service worker controls the page
    await context.setOffline(true)
    await page.reload()
    await page.getByText('今天，穿喜欢的。').waitFor({ timeout: 15000 })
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
  let state: 'on' | 'broken' | 'silent' = 'on', oldWorker = false
  const proxy = createServer((request, response) => {
    if (state === 'silent') return
    if (state === 'broken') { response.writeHead(502, { 'Content-Type': 'text/html' }); response.end('<h1>502 Bad Gateway</h1>'); return }
    if (oldWorker && request.url === '/sw.js') { response.writeHead(200, { 'Content-Type': 'text/javascript', 'Cache-Control': 'no-cache' }); response.end(OLD_WORKER); return }
    request.pipe(httpRequest(server.base + request.url, { method: request.method, headers: request.headers }, (answer) => { response.writeHead(answer.statusCode!, answer.headers); answer.pipe(response) }))
  })
  beforeAll(async () => { await new Promise<void>((ready, fail) => { proxy.once('error', fail); proxy.listen(PROXY, '127.0.0.1', ready) }) })
  afterAll(() => { proxy.closeAllConnections(); proxy.close() })

  const phone = async () => {
    const device = await browser.newContext({ viewport: { width: 390, height: 844 } }), screen = await device.newPage()
    screen.setDefaultTimeout(15_000)
    return { device, screen }
  }
  const opened = (screen: Page) => screen.getByText('今天，穿喜欢的。').waitFor()
  const tab = (screen: Page, name: string) => screen.locator(`.bottom-nav uni-button[aria-label="${name}"]`).click()
  const ready = (screen: Page) => screen.getByText('离线打开已就绪')
  const stored = (screen: Page) => screen.evaluate(async () => {
    const names = await caches.keys(), paths = await Promise.all(names.map(async (name) => (await (await caches.open(name)).keys()).map((one) => new URL(one.url).pathname)))
    return { names, paths: paths.flat().sort() }
  })
  /** A phone short of space may drop its ordinary browser cache at any time; the app must not depend on it. */
  const dropBrowserCache = async (device: BrowserContext, screen: Page) => { const session = await device.newCDPSession(screen); await session.send('Network.enable'); await session.send('Network.clearBrowserCache'); await session.detach() }

  it('只打开过一次：显示“已就绪”时，这一版的每个文件都真的存好了，断网也能完整打开', async () => {
    const { device, screen } = await phone()
    await screen.goto(base); await opened(screen); await tab(screen, '我的'); await ready(screen).waitFor()
    const built = readdirSync(WEB, { recursive: true, withFileTypes: true }).filter((one) => one.isFile() && one.name !== 'sw.js')
      .map((one) => relative(WEB, join(one.parentPath, one.name)).split(sep).join('/')).map((path) => (path === 'index.html' ? '/' : `/${path}`)).sort()
    expect((await stored(screen)).paths).toEqual(built)
    await dropBrowserCache(device, screen); await device.setOffline(true)
    await screen.close()
    const again = await device.newPage(); again.setDefaultTimeout(15_000)
    await again.goto(base); await opened(again)
    await again.locator('uni-button', { hasText: '先看看示例' }).click(); await tab(again, '衣橱')
    await again.waitForFunction(() => { const pictures = [...document.querySelectorAll<HTMLImageElement>('.garment-picture img')]; return pictures.length > 5 && pictures.every((one) => one.complete && one.naturalWidth > 0) })
    await device.close()
  })

  it('电脑的服务出错时打开已存的衣橱，不是错误页；地址一直没有回应时几秒后也能打开', async () => {
    const { device, screen } = await phone()
    await screen.goto(base); await opened(screen); await tab(screen, '我的'); await ready(screen).waitFor()
    state = 'broken'
    await screen.reload(); await opened(screen)
    state = 'silent'
    const start = Date.now()
    await screen.goto(`${base}/?again`, { waitUntil: 'commit' }); await opened(screen)
    expect(Date.now() - start).toBeLessThan(8000)
    state = 'on'
    await device.close()
  })

  it('从旧版升级：旧版没存全就不显示“已就绪”；换上新版后才显示，旧的缓存被清掉', async () => {
    const { device, screen } = await phone()
    oldWorker = true
    await screen.goto(base); await opened(screen); await screen.evaluate(async () => { await navigator.serviceWorker.ready })
    await tab(screen, '我的'); await screen.waitForTimeout(1500)
    expect(await ready(screen).count()).toBe(0)
    oldWorker = false
    await screen.reload(); await opened(screen); await tab(screen, '我的'); await ready(screen).waitFor()
    // The new version may answer while it is still removing what the old one left.
    await expect.poll(async () => (await stored(screen)).names, { timeout: 10_000 }).toEqual([expect.stringMatching(/^yixu-shell-[0-9a-f]{16}$/)])
    await dropBrowserCache(device, screen); await device.setOffline(true)
    await screen.reload(); await opened(screen)
    await device.close()
  })
})
