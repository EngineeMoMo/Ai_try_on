import { launchBrowser } from './browser'
import { afterAll, beforeAll, expect, it } from 'vitest'
import { type Browser, type BrowserContext, type Page } from 'playwright-core'
import { reload, started } from './app'
import { startServer, type Server } from './server'

let server: Server, browser: Browser, context: BrowserContext, page: Page

beforeAll(async () => {
  server = await startServer(8047)
  browser = await launchBrowser()
  if (!browser) throw new Error('No browser available')
  context = await browser.newContext()
  page = await context.newPage()
})
afterAll(async () => { await context?.setOffline(false); await browser?.close(); server?.stop() })

it('holds a single writer lock across tabs and releases it when its page closes', async () => {
  await page.goto(server.base)
  await started(page)
  await page.waitForFunction(async () => (await navigator.locks.query()).held?.some(lock => lock.name === 'yixu.wardrobe.writer'))
  const second = await context.newPage()
  await second.goto(server.base)
  await second.getByText('衣橱已经在另一个页面打开。关掉那个页面，再刷新这里。', { exact: false }).waitFor()
  expect(await second.evaluate(async () => (await navigator.locks.query()).held?.filter(lock => lock.name === 'yixu.wardrobe.writer').length)).toBe(1)
  await page.close()
  await second.reload()
  await started(second)
  await expect.poll(async () => second.getByText('衣橱已经在另一个页面打开。', { exact: false }).count()).toBe(0)
  expect(await second.evaluate(async () => (await navigator.locks.query()).held?.filter(lock => lock.name === 'yixu.wardrobe.writer').length)).toBe(1)
  page = second
})

it('keeps the wardrobe shell after visiting admin and opening it offline', async () => {
  await page.evaluate(async () => { await navigator.serviceWorker.ready })
  await reload(page)
  await started(page)
  await page.goto(server.base + '/admin/')
  await page.waitForLoadState('domcontentloaded')
  const cached = await page.evaluate(async () => (await caches.match('/'))?.text())
  expect(cached).toContain('/assets/')
  expect(cached).not.toContain('admin-console')
  await context.setOffline(true)
  await page.goto(server.base)
  await started(page)
  await context.setOffline(false)
})
