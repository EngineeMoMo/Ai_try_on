import { launchBrowser } from './browser'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { type Browser, type Page } from 'playwright-core'
import { acceptFixtureAgreement, ADMIN_PASSWORD, startServer, type Server } from './server'

let server: Server, browser: Browser, page: Page
const problems: string[] = []
const PORT = 8034

beforeAll(async () => {
  server = await startServer(PORT)
  browser = await launchBrowser()
  if (!browser) throw new Error('No Edge or Chrome found for end-to-end tests.')
  page = await (await browser.newContext({ viewport: { width: 1280, height: 900 } })).newPage()
  page.on('pageerror', (e) => problems.push(`pageerror: ${e.message}`))
  // The browser logs every 4xx as a console error; the ones this test provokes on purpose (bad password, non-admin) are expected.
  page.on('console', (m) => { if (m.type() === 'error' && !/status of (401|403|409|422)/.test(m.text())) problems.push(`console: ${m.text()}`) })
  page.on('response', (r) => { if (r.status() >= 500 || (r.status() >= 400 && ![401, 403, 409, 422].includes(r.status()))) problems.push(`http ${r.status()}: ${r.url()}`) })
  page.on('request', (r) => { if (!r.url().startsWith(server.base) && !/^(data|blob):/.test(r.url())) problems.push(`external request: ${r.url()}`) })
  // The app asks for the dialogs below with prompt()/confirm(); answer them like an administrator would.
  page.on('dialog', async (d) => { if (d.type() === 'prompt') await d.accept(d.message().includes('新密码') ? 'a brand new password' : d.defaultValue()); else await d.accept() })
})
afterAll(async () => { await browser?.close(); server?.stop() })

const tab = (name: string) => page.locator('#tabs button', { hasText: name }).click()
const api = (path: string, init: { method?: string, body?: unknown, token?: string } = {}) => fetch(server.base + path, { method: init.method ?? 'GET', headers: { 'Content-Type': 'application/json', ...(init.token ? { Authorization: `Bearer ${init.token}` } : {}) }, body: init.body ? JSON.stringify(init.body) : undefined })

describe('管理员后台', () => {
  it('未登录先看到登录页；普通用户不能进入后台', async () => {
    server.cli(['create-user', 'plainuser', '--password-stdin'], 'plain user password\n')
    await page.goto(`${server.base}/admin/`)
    await page.getByRole('heading', { name: '管理员登录' }).waitFor()
    await page.fill('input[name=username]', 'plainuser'); await page.fill('input[name=password]', 'plain user password'); await page.click('button[type=submit]')
    await page.getByText('这个账号不是管理员').waitFor()
    expect(await page.locator('#app').isHidden()).toBe(true)
  })

  it('错误密码有提示；管理员登录进入概览', async () => {
    await page.fill('input[name=username]', 'root'); await page.fill('input[name=password]', 'wrong wrong wrong'); await page.click('button[type=submit]')
    await page.getByText('用户名或密码不正确').waitFor()
    await page.fill('input[name=password]', ADMIN_PASSWORD); await page.click('button[type=submit]')
    await page.getByRole('heading', { name: '衣序用户协议' }).waitFor()
    expect(await page.locator('#agreement-accept').isDisabled()).toBe(true)
    expect(await page.locator('#app').isHidden()).toBe(true)
    await page.reload()
    await page.getByRole('checkbox', { name: '我已阅读并同意《衣序用户协议》' }).check()
    await page.getByRole('button', { name: '同意并继续' }).click()
    await page.getByRole('heading', { name: '概览' }).waitFor()
    await page.getByText('已登录：root').waitFor()
  })

  it('创建套餐，创建用户，用户提交申请，管理员确认收款后用户的套餐生效', async () => {
    await tab('套餐')
    await page.fill('input[name=name]', '基础版'); await page.fill('input[name=price_text]', '¥9 / 月'); await page.fill('input[name=quota_mb]', '200'); await page.fill('input[name=duration_days]', '30')
    await page.click('button:has-text("创建套餐")')
    await page.locator('td', { hasText: '基础版' }).first().waitFor()
    await tab('用户')
    await page.fill('form.card input[name=username]', 'shopper'); await page.fill('form.card input[name=password]', 'shopper password 1')
    await page.click('button:has-text("创建用户")')
    await page.locator('td', { hasText: 'shopper' }).first().waitFor()
    // The shopper signs in through the API and applies for the plan.
    const login = await (await api('/api/auth/login', { method: 'POST', body: { username: 'shopper', password: 'shopper password 1' } })).json()
    await acceptFixtureAgreement(server.base, login.token)
    const plans = (await (await api('/api/public/config')).json()).plans
    expect((await api('/api/me/orders', { method: 'POST', body: { plan_id: plans[0].id, note: '微信已付' }, token: login.token })).status).toBe(201)
    await tab('订单')
    await page.locator('td', { hasText: '微信已付' }).waitFor()
    await page.click('button:has-text("确认收款并开通")')
    await page.locator('.pill', { hasText: '已收款' }).waitFor()
    await tab('用户')
    // Storage is still switched off at this point, so the state reads "存储未开启"; the plan itself is already attached.
    await page.locator('tr', { hasText: 'shopper' }).getByText('基础版', { exact: false }).waitFor()
  })

  it('标记退款：订单显示已退款，用户的套餐被收回（用户的数据不受影响），再点“收回套餐”入口随之消失', async () => {
    await tab('订单')
    await page.click('button:has-text("标记退款并收回套餐")')
    await page.locator('.pill', { hasText: '已退款' }).waitFor()
    expect(await page.locator('button:has-text("标记退款并收回套餐")').count()).toBe(0)
    await tab('用户')
    const row = page.locator('tr', { hasText: 'shopper' })
    await row.waitFor()
    expect(await row.innerText()).not.toContain('基础版')
    expect(await row.getByText('收回套餐').count()).toBe(0)
    await tab('审计')
    await page.getByText('order.refund').first().waitFor()
  })

  it('套餐可以设在线价格；用户行能生成一次性重置码（只显示一次，管理员账号没有这个按钮）', async () => {
    await tab('套餐')
    await page.fill('input[name=name]', '在线版'); await page.fill('input[name=quota_mb]', '500'); await page.fill('input[name=duration_days]', '30')
    await page.fill('input[name=amount]', '9.9'); await page.selectOption('select[name=currency]', 'usd')
    await page.click('button:has-text("创建套餐")')
    await page.locator('td', { hasText: '9.90 USD' }).waitFor()
    const plans = (await (await api('/api/public/config')).json()).plans as Array<{ name: string, price_minor: number, currency: string, payable_online: boolean }>
    const online = plans.find((p) => p.name === '在线版')!
    expect(online.price_minor).toBe(990); expect(online.currency).toBe('usd'); expect(online.payable_online).toBe(true)
    expect(plans.find((p) => p.name === '基础版')!.payable_online).toBe(false)
    await tab('用户')
    expect(await page.locator('tr', { hasText: 'root' }).getByText('生成重置码').count()).toBe(0)
    await page.locator('tr', { hasText: 'shopper' }).getByText('生成重置码').click()
    const code = (await page.locator('pre.codes').innerText()).trim()
    expect(code).toMatch(/^[A-Z2-9]{4}-[A-Z2-9]{4}-[A-Z2-9]{4}$/)
    await tab('审计')
    await page.getByText('user.reset_code').first().waitFor()
    expect(await page.locator('#view').innerText()).not.toContain(code)
  })

  it('开关服务器存储和注册方式：保存后公开配置立刻变化', async () => {
    await tab('存储与设置')
    await page.getByText('尚未就绪').waitFor() // no payment keys on this test server
    await page.check('input[name=storage_enabled]'); await page.selectOption('select[name=registration]', 'invite')
    await page.click('button[type=submit]:has-text("保存设置")')
    await page.getByText('设置已保存').waitFor()
    const config = await (await api('/api/public/config')).json()
    expect(config.storage.enabled).toBe(true); expect(config.registration).toBe('invite')
  })

  it('生成兑换码只显示一次，列表里只有末四位', async () => {
    await tab('兑换码与邀请码')
    await page.locator('form.card').first().locator('button:has-text("生成兑换码")').click()
    const shown = await page.locator('pre.codes').innerText()
    expect(shown).toMatch(/^[A-Z2-9]{4}-[A-Z2-9]{4}-[A-Z2-9]{4}$/)
    await tab('用户'); await tab('兑换码与邀请码')
    expect(await page.locator('pre.codes').count()).toBe(0)
    expect(await page.locator('table').first().innerText()).toContain('…' + shown.replace(/-/g, '').slice(-4))
  })

  it('审计里有管理员动作，没有任何密码', async () => {
    await tab('审计')
    await page.getByText('order.confirm').first().waitFor()
    const text = await page.locator('#view').innerText()
    expect(text).toContain('admin'); expect(text).toContain('plan.create'); expect(text).toContain('order.confirm')
    for (const secret of [ADMIN_PASSWORD, 'shopper password 1', 'plain user password', 'wrong wrong wrong']) expect(text).not.toContain(secret)
  })

  it('切换页面后较晚返回的用户列表不会覆盖当前页面', async () => {
    let release!: () => void, entered!: () => void
    const held = new Promise<void>(resolve => { release = resolve })
    const arrived = new Promise<void>(resolve => { entered = resolve })
    let finished!: () => void
    const delivered = new Promise<void>(resolve => { finished = resolve })
    const route = async (request: import('playwright-core').Route) => {
      const response = await request.fetch(); entered(); await held; await request.fulfill({ response }); finished()
    }
    await page.route('**/api/admin/users?*', route)
    try {
      await tab('用户'); await arrived
      await tab('兑换码与邀请码')
      await page.getByRole('heading', { name: '兑换码与邀请码', exact: true }).waitFor()
      release(); await delivered
      await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))))
      expect(await page.locator('#view h1').innerText()).toBe('兑换码与邀请码')
    } finally { release(); await page.unroute('**/api/admin/users?*', route) }
  })

  it('异常处理显示数量和等待时间，能够运行到期重试', async () => {
    await tab('异常处理')
    await page.getByRole('heading', { name: '未知生成任务' }).waitFor()
    expect(await page.locator('#view').innerText()).toContain('最老 0 分钟')
    await page.getByRole('button', { name: '重试到期删除与支付对账' }).click()
    await page.getByText('已删除 0 项', { exact: false }).waitFor()
    await tab('审计')
    await page.getByText('operations.retry', { exact: false }).first().waitFor()
  })

  it('退出登录后回到登录页，旧会话不能再用', async () => {
    const token = await page.evaluate(() => JSON.parse(sessionStorage.getItem('yixu.admin.session')!).token as string)
    await page.click('#logout')
    await page.getByRole('heading', { name: '管理员登录' }).waitFor()
    await expect.poll(async () => (await api('/api/admin/overview', { token })).status).toBe(401)
  })

  it('整个过程没有页面错误、控制台错误或外部请求', () => { expect(problems).toEqual([]) })
})
