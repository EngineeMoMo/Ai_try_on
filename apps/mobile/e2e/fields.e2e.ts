import { launchBrowser } from './browser'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { type Browser, type BrowserContext, type Page } from 'playwright-core'
import { acceptFixtureAgreement, ADMIN_PASSWORD, startServer, type Server } from './server'
import { button, connect, field as input, settings, started } from './app'

/**
 * A form goes out with what its fields show, however soon after the last key it is sent. uni-app would hand the text of a field
 * to the page at most once in 100 ms, so a form sent inside that time went out with the text from before the last keys.
 * The build takes that wait out (fieldDelay.ts); without it both of these fail.
 */
const PORT = 8047
const PASSWORD = 'carol login password 1'
let server: Server, browser: Browser, admin = ''
const contexts: BrowserContext[] = []
const problems: string[] = []

const api = (path: string, init: { method?: string, body?: unknown, token?: string } = {}) => fetch(server.base + path, { method: init.method ?? 'GET', headers: { ...(init.body ? { 'Content-Type': 'application/json' } : {}), ...(init.token ? { Authorization: `Bearer ${init.token}` } : {}) }, body: init.body ? JSON.stringify(init.body) : undefined })
async function person(name: string, password: string): Promise<string> {
  return (await (await api('/api/admin/users', { method: 'POST', token: admin, body: { username: name, password } })).json()).user.id as string
}
/** A browser at the sign-in form, and what it sends from there. */
async function atAccount(): Promise<{ page: Page, sent: Array<Record<string, unknown>> }> {
  const context = await browser.newContext({ viewport: { width: 1280, height: 1000 } })
  contexts.push(context)
  const page = await context.newPage()
  const sent: Array<Record<string, unknown>> = []
  page.on('pageerror', (e) => problems.push(`pageerror: ${e.message}`))
  page.on('request', (r) => { if (/\/api\/auth\/(login|reset-password)$/.test(r.url())) sent.push(r.postDataJSON() as Record<string, unknown>) })
  await page.goto(server.base); await started(page)
  await connect(page); await settings(page, '账号与云存储')
  return { page, sent }
}

beforeAll(async () => {
  server = await startServer(PORT)
  browser = await launchBrowser()
  admin = (await (await api('/api/auth/login', { method: 'POST', body: { username: 'root', password: ADMIN_PASSWORD } })).json()).token as string
  await acceptFixtureAgreement(server.base, admin)
})
afterAll(async () => { for (const c of contexts) await c.close(); await browser?.close(); server?.stop() })

describe('输入框：发出去的就是看到的', () => {
  it('很快地打完密码、紧接着按回车：登录用的是打完的密码', async () => {
    await person('carol', PASSWORD)
    await acceptFixtureAgreement(server.base, (await (await api('/api/auth/login', { method: 'POST', body: { username: 'carol', password: PASSWORD } })).json()).token as string)
    const { page, sent } = await atAccount()
    // A key every 5 ms: a password manager that types, or a scanner. Faster than a person, and the same thing as a person's last two keys.
    await input(page, '账号用户名').pressSequentially('carol', { delay: 5 })
    await input(page, '账号密码').pressSequentially(PASSWORD, { delay: 5 })
    await page.keyboard.press('Enter')
    await expect.poll(() => sent.length).toBe(1)
    expect(sent[0]).toMatchObject({ username: 'carol', password: PASSWORD })
    await page.getByText('退出登录').first().waitFor()
  })

  it('同一个输入框连着改两次、马上点按钮：发出去的是后一次的内容', async () => {
    const id = await person('dave', 'dave old password 1')
    const { code } = await (await api(`/api/admin/users/${id}/reset-code`, { method: 'POST', token: admin })).json() as { code: string }
    const { page, sent } = await atAccount()
    await button(page, '忘记密码').click()
    await input(page, '重置用户名').fill('dave'); await input(page, '新密码（重置）').fill('dave new password 1')
    await input(page, '重置码').fill('AAAA-BBBB-CCCC'); await input(page, '重置码').fill(code)
    await button(page, '设置新密码').click()
    await expect.poll(() => sent.length).toBe(1)
    expect(sent[0]).toMatchObject({ username: 'dave', code, new_password: 'dave new password 1' })
    await page.getByText('密码已重置').first().waitFor()
  })

  it('整个过程没有页面错误', () => { expect(problems).toEqual([]) })
})
