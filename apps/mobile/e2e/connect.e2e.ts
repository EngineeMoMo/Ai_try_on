import { launchBrowser } from './browser'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { type Browser, type Locator, type Page } from 'playwright-core'
import { reload, settings, started } from './app'
import { startServer, type Server } from './server'

/** Connecting the app to a service for the first time, with the household access token. */
const PORT = 8044
let server: Server, browser: Browser, page: Page
const problems: string[] = []
const button = (text: string): Locator => page.locator('uni-button', { hasText: text })
const field = (label: string): Locator => page.locator(`uni-input[aria-label="${label}"] input`)
const note = (): Locator => page.locator('.connection')

beforeAll(async () => {
  server = await startServer(PORT)
  browser = await launchBrowser()
  if (!browser) throw new Error('No Edge or Chrome found for end-to-end tests.')
  page = await (await browser.newContext({ viewport: { width: 1280, height: 1000 } })).newPage()
  page.on('pageerror', (e) => problems.push(`pageerror: ${e.message}`))
  page.on('console', (m) => { if (m.type() === 'error' && !/401|429/.test(m.text())) problems.push(`console: ${m.text()}`) })
  await page.goto(server.base)
  await started(page)
  await settings(page, '试穿服务')
})
afterAll(async () => { await browser?.close(); server?.stop() })

describe('第一次连接服务', () => {
  it('不填口令：说明服务已连上，试穿口令可以稍后再填', async () => {
    await field('试穿服务地址').fill(server.base)
    await button('保存并连接').click()
    await note().waitFor()
    expect(await note().innerText()).toBe('已连接。可以登录账号，试穿还需要访问口令。')
  })

  it('填了错误的口令：说口令无效，而不是假装连上', async () => {
    await field('服务访问口令').fill('this-is-definitely-not-the-token')
    await button('保存并连接').click()
    await page.waitForFunction(() => /口令|无效|未授权/.test(document.querySelector('.connection.error')?.textContent ?? ''), null, { timeout: 15000 })
    expect(await note().innerText()).not.toContain('已连接')
  })

  it('填了正确的口令：第一次点击就连上，并逐项说明能不能用（这里没有配置模型，都不可用）', async () => {
    // Regression: the first connection to a server used to throw the typed token away, so people had to connect twice.
    await reload(page)
    await settings(page, '试穿服务')
    await field('试穿服务地址').fill(server.base)
    await field('服务访问口令').fill(server.token)
    await button('保存并连接').click()
    await page.locator('.profile-page .cell', { hasText: '照片试穿' }).waitFor({ timeout: 15000 })
    expect(await note().innerText()).toBe('已连接')
    expect(await page.locator('.profile-page .cell .cell-value').allInnerTexts()).toEqual(['不可用', '不可用', '不可用'])
    expect(await page.locator('.profile-list .cell', { hasText: '试穿服务' }).innerText()).toContain('已连接')
    // the field is cleared right after use (the token stays in memory only); the DOM updates a moment after the message appears
    await page.waitForFunction(() => (document.querySelector('uni-input[aria-label="服务访问口令"] input') as HTMLInputElement).value === '', null, { timeout: 5000 })
  })

  it('整个过程没有页面错误', () => { expect(problems).toEqual([]) })
})
