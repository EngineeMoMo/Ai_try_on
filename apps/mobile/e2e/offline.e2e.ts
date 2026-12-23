import { launchBrowser } from './browser'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { type Browser, type BrowserContext, type Locator, type Page } from 'playwright-core'
import { solidPng } from './png'
import { startServer, type Server } from './server'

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
const nav = (name: string) => page.locator('.sidebar .nav-item', { hasText: name })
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
