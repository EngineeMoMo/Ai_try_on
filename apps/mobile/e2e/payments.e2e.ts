import { confirmAgreement, launchBrowser } from './browser'
import { createHmac } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { type Browser, type Locator, type Page } from 'playwright-core'
import { acceptFixtureAgreement, ADMIN_PASSWORD, startServer, type Server } from './server'

/**
 * The payment screens with payments switched on. The real Stripe is never contacted (the keys here are fake and the test never
 * presses "去付款"); the signed webhook is exercised against the real server process.
 */
const PORT = 8037
const WEBHOOK_SECRET = 'whsec_e2e_fake_secret_0123456789'
let server: Server, browser: Browser, page: Page
const problems: string[] = []
const api = (path: string, init: { method?: string, body?: unknown, token?: string } = {}) => fetch(server.base + path, { method: init.method ?? 'GET', headers: { ...(init.body ? { 'Content-Type': 'application/json' } : {}), ...(init.token ? { Authorization: `Bearer ${init.token}` } : {}) }, body: init.body ? JSON.stringify(init.body) : undefined })
const button = (text: string): Locator => page.locator('uni-button', { hasText: text })
const input = (label: string): Locator => page.locator(`uni-input[aria-label="${label}"] input`)

beforeAll(async () => {
  server = await startServer(PORT, { YIXU_STRIPE_SECRET_KEY: 'sk_test_e2e_fake', YIXU_STRIPE_WEBHOOK_SECRET: WEBHOOK_SECRET, YIXU_PUBLIC_URL: `http://localhost:${PORT}` })
  browser = await launchBrowser()
  if (!browser) throw new Error('No Edge or Chrome found for end-to-end tests.')
  const admin = (await (await api('/api/auth/login', { method: 'POST', body: { username: 'root', password: ADMIN_PASSWORD } })).json()).token as string
  await acceptFixtureAgreement(server.base, admin)
  await api('/api/admin/settings', { method: 'PUT', token: admin, body: { registration: 'open', storage_enabled: true, payments_enabled: true } })
  await api('/api/admin/plans', { method: 'POST', token: admin, body: { name: '在线版', quota_mb: 100, duration_days: 30, price_minor: 990, currency: 'usd' } })
  await api('/api/admin/plans', { method: 'POST', token: admin, body: { name: '线下版', quota_mb: 100, duration_days: 30 } })
  await api('/api/admin/users', { method: 'POST', token: admin, body: { username: 'payer', password: 'payer login password' } })
  page = await (await browser.newContext({ viewport: { width: 1280, height: 1000 } })).newPage()
  page.on('pageerror', (e) => problems.push(`pageerror: ${e.message}`))
  page.on('console', (m) => { if (m.type() === 'error' && !/status of (401|403|409|422)/.test(m.text())) problems.push(`console: ${m.text()}`) })
  page.on('request', (r) => { if (!r.url().startsWith(server.base) && !/^(data|blob):/.test(r.url())) problems.push(`external request: ${r.url()}`) })
})
afterAll(async () => { await browser?.close(); server?.stop() })

describe('登录后用户协议', () => {
  it('注册后不默认同意，拒绝会退出；恢复登录仍需确认，但同一版本只需同意一次', async () => {
    await page.goto(server.base)
    await page.locator('.main-nav .nav-item', { hasText: '我的' }).click()
    await button('保存并检查连接').click()
    await page.getByRole('button', { name: '注册', exact: true }).click()
    const credentials = async () => { await input('账号用户名').fill('termsreader'); await input('账号密码').fill('agreement login password') }
    await credentials(); await button('注册并登录').click()
    const check = page.getByRole('checkbox', { name: '我已阅读并同意《衣序用户协议》' })
    const submit = page.getByRole('button', { name: '同意并继续' })
    await check.waitFor()
    expect(await check.getAttribute('aria-checked')).toBe('false')
    expect(await submit.isDisabled()).toBe(true)
    expect(await page.locator('.plan-card, .main-nav').count()).toBe(0)
    await page.getByRole('button', { name: '不同意，退出登录' }).click()
    await credentials(); await page.locator('.remember uni-checkbox').click()
    await button('登录').last().click(); await check.click()
    await page.reload(); await check.waitFor()
    expect(await submit.isDisabled()).toBe(true)
    await confirmAgreement(page)
    await page.locator('.main-nav .nav-item', { hasText: '我的' }).click()
    await page.getByRole('button', { name: '查看用户协议' }).click()
    await page.getByText(/已于.*同意/).waitFor()
    await page.keyboard.press('Escape')
    await page.reload()
    await page.locator('.main-nav .nav-item', { hasText: '我的' }).click()
    await page.getByRole('button', { name: '退出登录', exact: true }).click()
    await input('账号用户名').waitFor()
  })
})

describe('在线支付界面', () => {
  it('开启后：有在线价格的套餐出现“在线支付”按钮，没有价格的套餐只有“申请开通”', async () => {
    await page.goto(server.base)
    await page.getByText('今天，穿喜欢的。').waitFor()
    await page.locator('.main-nav .nav-item', { hasText: '我的' }).click()
    await button('保存并检查连接').click()
    await page.getByText('服务已连接').first().waitFor()
    await input('账号用户名').fill('payer'); await input('账号密码').fill('payer login password')
    await button('登录').last().click()
    await confirmAgreement(page)
    await page.getByRole('button', { name: '退出登录', exact: true }).waitFor()
    await page.locator('uni-button[aria-label="在线支付在线版"]').waitFor()
    expect(await page.locator('uni-button[aria-label="在线支付在线版"]').innerText()).toContain('9.90 USD')
    expect(await page.locator('uni-button[aria-label="在线支付线下版"]').count()).toBe(0)
    expect(await page.locator('uni-button[aria-label="申请开通线下版"]').count()).toBe(1)
  })

  it('付款后回到应用：自动停在“我的”，提示已提交，地址栏的参数被去掉；取消则提示没有扣款', async () => {
    await page.goto(`${server.base}/?payment=success`)
    await page.getByText('付款已提交').waitFor()
    expect(new URL(page.url()).searchParams.has('payment')).toBe(false)
    await page.goto(`${server.base}/?payment=canceled`)
    await page.getByText('你取消了付款，没有扣款').waitFor()
  })

  it('Webhook：没有签名或签名不对被拒绝；签名正确但订单不存在则只是被确认收到，不会开通任何东西', async () => {
    const body = JSON.stringify({ type: 'checkout.session.completed', data: { object: { id: 'cs_x', client_reference_id: 'no-such-order', amount_total: 990, currency: 'usd', payment_status: 'paid' } } })
    const send = (header: Record<string, string>) => fetch(`${server.base}/api/payments/stripe/webhook`, { method: 'POST', body, headers: { 'Content-Type': 'application/json', ...header } })
    expect((await send({})).status).toBe(400)
    expect((await send({ 'Stripe-Signature': 't=1,v1=' + '0'.repeat(64) })).status).toBe(400)
    const t = Math.floor(Date.now() / 1000)
    const v1 = createHmac('sha256', WEBHOOK_SECRET).update(`${t}.${body}`).digest('hex')
    expect((await send({ 'Stripe-Signature': `t=${t},v1=${v1}` })).status).toBe(200)
  })

  it('整个过程没有页面错误、控制台错误或外部请求（Stripe 没有被联系）', () => { expect(problems).toEqual([]) })
})
