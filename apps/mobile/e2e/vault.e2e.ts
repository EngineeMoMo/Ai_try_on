import { confirmAgreement, launchBrowser } from './browser'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { type Browser, type BrowserContext, type Locator, type Page } from 'playwright-core'
import { acceptFixtureAgreement, ADMIN_PASSWORD, startServer, type Server } from './server'
import { solidPng } from './png'

/** Two browsers = two devices, against a real server with accounts and storage switched on. */
const PORT = 8036
const USER = 'alice', USER_PASSWORD = 'alice login password', STORAGE_PASSWORD = 'alice storage password'
let server: Server, browser: Browser
let contexts: BrowserContext[] = []
const problems: string[] = []

const api = (path: string, init: { method?: string, body?: unknown, token?: string, raw?: Uint8Array } = {}) => fetch(server.base + path, { method: init.method ?? 'GET', headers: { ...(init.body ? { 'Content-Type': 'application/json' } : {}), ...(init.token ? { Authorization: `Bearer ${init.token}` } : {}) }, body: init.raw ? (init.raw as unknown as BodyInit) : init.body ? JSON.stringify(init.body) : undefined })
const tokens = new Map<string, string>()
/** Signs in once per account and reuses the session (the server limits sign-in attempts per minute). */
const loginToken = async (name: string, password: string) => {
  const key = `${name}:${password}`
  const cached = tokens.get(key)
  if (cached && (await api('/api/me', { token: cached })).status === 200) return cached
  const token = (await (await api('/api/auth/login', { method: 'POST', body: { username: name, password } })).json()).token as string
  await acceptFixtureAgreement(server.base, token)
  tokens.set(key, token)
  return token
}

async function device(): Promise<Page> {
  const context = await browser.newContext({ viewport: { width: 1280, height: 1000 } })
  contexts.push(context)
  const page = await context.newPage()
  page.on('pageerror', (e) => problems.push(`pageerror: ${e.message}`))
  page.on('console', (m) => { if (m.type() === 'error' && !/status of (401|403|409|422|507)|ERR_INTERNET_DISCONNECTED/.test(m.text())) problems.push(`console: ${m.text()}`) })
  page.on('request', (r) => { if (!r.url().startsWith(server.base) && !/^(data|blob):/.test(r.url())) problems.push(`external request: ${r.url()}`) })
  page.on('dialog', (d) => { void d.accept() })
  page.on('response', (r) => { if (r.status() >= 500 || (r.status() >= 400 && ![401, 403, 404, 409, 422, 507].includes(r.status()))) problems.push(`http ${r.status()}: ${r.url()}`) })
  await page.goto(server.base)
  await page.getByText('今天，穿喜欢的。').waitFor()
  return page
}
const button = (page: Page, text: string): Locator => page.locator('uni-button', { hasText: text })
const input = (page: Page, label: string): Locator => page.locator(`uni-input[aria-label="${label}"] input`)
const nav = (page: Page, name: string) => page.locator('.main-nav .nav-item', { hasText: name }).click()
const toast = (page: Page, text: string) => page.getByText(text).first().waitFor({ state: 'visible', timeout: 10000 })
const garmentNames = (page: Page) => page.evaluate(() => (JSON.parse(localStorage.getItem('yixu.wardrobe.v1') || '{"garments":[]}').garments as Array<{ name: string }>).map((g) => g.name).sort())
const statusText = (page: Page) => page.locator('.status-line .pill').first().innerText()

async function openAccount(page: Page) {
  await nav(page, '我的')
  await button(page, '保存并检查连接').click()
  await page.getByText('服务已连接').first().waitFor()
}
async function signIn(page: Page, firstLogin = false) {
  await input(page, '账号用户名').fill(USER); await input(page, '账号密码').fill(USER_PASSWORD)
  await button(page, '登录').last().click()
  if (firstLogin) await confirmAgreement(page)
  await page.getByText('云存储同步').waitFor()
}
async function addPhotos(page: Page, names: string[]) {
  await nav(page, '衣橱')
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.locator('uni-button.primary', { hasText: '添加衣物' }).click()])
  await chooser.setFiles(names.map((name, i) => ({ name: `${name}.png`, mimeType: 'image/png', buffer: solidPng(100, 140, [60 + i * 80, 120, 200 - i * 60]) })))
  await page.getByText('这件衣服').waitFor(); await page.keyboard.press('Escape')
}

beforeAll(async () => {
  server = await startServer(PORT)
  browser = await launchBrowser()
  if (!browser) throw new Error('No Edge or Chrome found for end-to-end tests.')
  // The administrator switches storage on and sells a plan; the user's account is created and paid for, all through the real API.
  const admin = await loginToken('root', ADMIN_PASSWORD)
  await api('/api/admin/settings', { method: 'PUT', token: admin, body: { storage_enabled: true } })
  const plan = (await (await api('/api/admin/plans', { method: 'POST', token: admin, body: { name: '标准', quota_mb: 50, duration_days: 30 } })).json()).plan
  const user = (await (await api('/api/admin/users', { method: 'POST', token: admin, body: { username: USER, password: USER_PASSWORD } })).json()).user
  await api(`/api/admin/users/${user.id}/grant`, { method: 'POST', token: admin, body: { plan_id: plan.id } })
})
afterAll(async () => { for (const c of contexts) await c.close(); await browser?.close(); server?.stop() })

let A: Page, B: Page, recoveryCode = ''

describe('云存储：两台设备', () => {
  it('设备 A：连接服务、登录、导入两张照片，开启云存储并拿到恢复码', async () => {
    A = await device()
    await addPhotos(A, ['蓝衬衫', '灰长裤'])
    await openAccount(A)
    await signIn(A, true)
    await A.getByText('套餐有效').first().waitFor()
    await input(A, '存储密码').fill(STORAGE_PASSWORD); await input(A, '确认存储密码').fill(STORAGE_PASSWORD)
    await button(A, '开启并开始同步').click()
    await A.getByText('请保存你的恢复码').waitFor()
    recoveryCode = (await A.locator('[aria-label="恢复码"]').innerText()).trim()
    expect(recoveryCode).toMatch(/^([0-9A-F]{8}-){7}[0-9A-F]{8}$/)
    await A.locator('uni-checkbox').last().click()
    await button(A, '完成').click()
    await expect.poll(() => statusText(A), { timeout: 20000 }).toBe('已同步')
  })

  it('服务器上只有密文：照片不是 JPEG，衣橱数据里读不到名字，管理员也看不到', async () => {
    const token = await loginToken(USER, USER_PASSWORD)
    const { blobs } = await (await api('/api/vault/blobs', { token })).json()
    expect(blobs).toHaveLength(2)
    for (const blob of blobs) {
      const bytes = new Uint8Array(await (await api(`/api/vault/blobs/${blob.id}`, { token })).arrayBuffer())
      expect(bytes.slice(0, 4)).toEqual(new Uint8Array([0x59, 0x58, 0x42, 0x31])) // Our own header, not "FF D8 FF" (JPEG).
    }
    const state = Buffer.from(await (await api('/api/vault/state', { token })).arrayBuffer())
    expect(state.toString('utf8')).not.toContain('蓝衬衫'); expect(state.toString('latin1')).not.toContain('garments')
    const admin = await loginToken('root', ADMIN_PASSWORD)
    expect((await api('/api/vault/blobs', { token: admin })).status).toBe(200) // The admin's own (empty) vault...
    expect((await (await api('/api/vault/blobs', { token: admin })).json()).blobs).toEqual([])
    const overview = await (await api('/api/admin/overview', { token: admin })).json()
    expect(overview.storage_used_bytes).toBeGreaterThan(0)
  })

  it('设备 B：登录后是锁定的；错误的存储密码解不开；正确的能解开并看到衣橱和照片', async () => {
    B = await device()
    await openAccount(B)
    await signIn(B)
    await B.getByText('输入存储密码后开始同步').waitFor()
    await input(B, '存储密码').fill('totally wrong password'); await button(B, '解锁并同步').click()
    await toast(B, '存储密码不正确')
    expect(await garmentNames(B)).toEqual([])
    await input(B, '存储密码').fill(STORAGE_PASSWORD); await button(B, '解锁并同步').click()
    await expect.poll(() => garmentNames(B), { timeout: 20000 }).toEqual(['灰长裤', '蓝衬衫'])
    await nav(B, '衣橱')
    await B.locator('.garment-card').first().waitFor()
    await expect.poll(() => B.locator('uni-image.asset-image').count(), { timeout: 20000 }).toBe(2) // Photos arrive when they are first shown.
  })

  it('B 改了名字，几秒后自动同步；A 点“立即同步”就看到', async () => {
    await B.locator('.garment-card').first().locator('button, uni-button').first().click()
    await B.getByText('这件衣服').waitFor()
    await input(B, '衣物名称').fill('B改的名字'); await button(B, '保存修改').click()
    await expect.poll(async () => (await (await api('/api/vault/status', { token: await loginToken(USER, USER_PASSWORD) })).json()).state_version, { timeout: 20000 }).toBe(2)
    await nav(A, '我的'); await button(A, '立即同步').click()
    await expect.poll(() => garmentNames(A), { timeout: 20000 }).toContain('B改的名字')
  })

  it('两边都改：A 断网时改了，B 同步后，A 联网会看到冲突弹窗，选“保留云端的”后一致', async () => {
    await A.context().setOffline(true)
    await nav(A, '衣橱'); await A.locator('.garment-card').first().locator('button, uni-button').first().click()
    await A.getByText('这件衣服').waitFor()
    await input(A, '衣物名称').fill('A断网时改的'); await button(A, '保存修改').click()
    await B.waitForTimeout(500)
    await nav(B, '衣橱'); await B.locator('.garment-card').nth(1).locator('button, uni-button').first().click()
    await B.getByText('这件衣服').waitFor()
    await input(B, '衣物名称').fill('B又改的'); await button(B, '保存修改').click()
    await expect.poll(async () => (await (await api('/api/vault/status', { token: await loginToken(USER, USER_PASSWORD) })).json()).state_version, { timeout: 20000 }).toBe(3)
    await A.context().setOffline(false)
    await nav(A, '我的'); await button(A, '立即同步').click()
    await A.getByText('两边都有新的改动').waitFor()
    expect(await garmentNames(A)).toContain('A断网时改的') // Nothing was overwritten yet.
    await button(A, '保留云端的').click(); await A.locator('.uni-modal__btn_primary').click()
    await expect.poll(() => garmentNames(A), { timeout: 20000 }).toEqual(expect.arrayContaining(['B又改的']))
    expect(await garmentNames(A)).not.toContain('A断网时改的')
    await expect.poll(() => statusText(A), { timeout: 20000 }).toBe('已同步')
  })

  it('忘记存储密码：用恢复码在新设备上解锁', async () => {
    const C = await device()
    await openAccount(C); await signIn(C)
    await button(C, '忘记密码？用恢复码').click()
    await input(C, '恢复码').fill(recoveryCode.toLowerCase()); await button(C, '解锁并同步').click()
    await expect.poll(() => garmentNames(C), { timeout: 20000 }).toHaveLength(2)
  })

  it('改存储密码后：旧密码在新设备上失效，新密码有效', async () => {
    await nav(A, '我的')
    await button(A, '修改存储密码').click()
    await input(A, '当前存储密码').fill(STORAGE_PASSWORD); await input(A, '新的存储密码').fill('a new storage password')
    await button(A, '保存新密码').click()
    await toast(A, '存储密码已修改')
    const D = await device()
    await openAccount(D); await signIn(D)
    await input(D, '存储密码').fill(STORAGE_PASSWORD); await button(D, '解锁并同步').click()
    await toast(D, '存储密码不正确')
    await input(D, '存储密码').fill('a new storage password'); await button(D, '解锁并同步').click()
    await expect.poll(() => garmentNames(D), { timeout: 20000 }).toHaveLength(2)
  })

  it('删除云端数据：服务器清空，A 的本地数据还在', async () => {
    await nav(A, '我的')
    await button(A, '删除云端的全部数据').click()
    await A.locator('.uni-modal__btn_primary').click()
    await expect.poll(async () => (await (await api('/api/vault/status', { token: await loginToken(USER, USER_PASSWORD) })).json()).has_key, { timeout: 20000 }).toBe(false)
    expect((await garmentNames(A)).length).toBe(2)
    const token = await loginToken(USER, USER_PASSWORD)
    expect((await (await api('/api/vault/blobs', { token })).json()).blobs).toEqual([])
  })

  it('忘记密码：管理员生成一次性重置码，用户在界面里设置新密码后登录；旧密码失效', async () => {
    const admin = await loginToken('root', ADMIN_PASSWORD)
    const bob = (await (await api('/api/admin/users', { method: 'POST', token: admin, body: { username: 'bob', password: 'bob old password 1' } })).json()).user
    const { code } = await (await api(`/api/admin/users/${bob.id}/reset-code`, { method: 'POST', token: admin })).json()
    expect(code).toMatch(/^[A-Z2-9]{4}-[A-Z2-9]{4}-[A-Z2-9]{4}$/)
    const P = await device()
    await openAccount(P)
    await button(P, '忘记密码？').click()
    await input(P, '重置用户名').fill('bob'); await input(P, '重置码').fill('AAAA-BBBB-CCCC'); await input(P, '新密码（重置）').fill('bob new password 1')
    await button(P, '设置新密码').click()
    await toast(P, '重置码无效')
    await input(P, '重置码').fill(code); await button(P, '设置新密码').click()
    await toast(P, '密码已重置')
    await input(P, '账号用户名').fill('bob'); await input(P, '账号密码').fill('bob new password 1'); await button(P, '登录').last().click()
    await confirmAgreement(P)
    await P.getByText('退出登录').first().waitFor()
    expect((await api('/api/auth/login', { method: 'POST', body: { username: 'bob', password: 'bob old password 1' } })).status).toBe(401)
    expect((await api('/api/auth/reset-password', { method: 'POST', body: { username: 'bob', code, new_password: 'bob third password 1' } })).status).toBe(422) // single use
  })

  it('整个过程没有页面错误、控制台错误或外部请求', () => { expect(problems).toEqual([]) })
})
