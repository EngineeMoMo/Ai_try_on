import { beforeEach, describe, expect, it, vi } from 'vitest'
import { defaultState } from '../src/domain/schema'
import { wardrobe } from '../src/stores/wardrobe'
import { acceptAgreement, account, applyForPlan, deleteAccount, endSession, loadConfig, login, onSessionChange, redeemCode, refreshMe, resetAccount, restoreSession } from '../src/platform/account'
import { hasToken, setToken } from '../src/platform/api'

interface Call { url: string, method: string, header: Record<string, string>, data: unknown }
let calls: Call[]
let storage: Map<string, string>
let handler: (call: Call) => { status: number, body: unknown }

const ORIGIN = 'http://localhost:8000'
const AGREEMENT = { version: 'test-v1', sections: [{ title: '素材授权', text: '请使用已获授权的照片。' }], accepted_at: '2026-11-26T10:00:00Z' }
const ME = { agreement: AGREEMENT, user: { id: 'u1', username: 'amy', role: 'user' }, entitlement: { state: 'unpaid', storage_enabled: true, quota_bytes: 0, used_bytes: 0, plan: null, plan_expires_at: null, grace_ends_at: null, can_read: true, can_write: false }, plans: [], orders: [] }

beforeEach(() => {
  calls = []; storage = new Map()
  resetAccount()
  wardrobe.ui.data = defaultState(); wardrobe.ui.initialized = true; wardrobe.ui.loadingError = ''
  vi.stubGlobal('uni', {
    getStorageSync: (k: string) => storage.get(k) ?? '', setStorageSync: (k: string, v: string) => storage.set(k, v), removeStorageSync: (k: string) => storage.delete(k),
    request: (options: { url: string, method: string, header: Record<string, string>, data: unknown, success: (r: unknown) => void }) => {
      const call = { url: options.url.replace(ORIGIN, ''), method: options.method, header: options.header ?? {}, data: options.data }
      calls.push(call)
      const { status, body } = handler(call)
      options.success({ statusCode: status, data: body })
    },
  })
  handler = ({ url, method, data }) => {
    if (url === '/api/public/config') return { status: 200, body: { accounts: true, registration: 'closed', storage: { enabled: true }, plans: [] } }
    if (url === '/api/auth/login') return (data as { password: string }).password === 'right password' ? { status: 200, body: { token: 'ys_tok', expires_at: new Date(Date.now() + 864e5).toISOString(), user: { username: 'amy' } } } : { status: 401, body: { detail: { message: '用户名或密码不正确。' } } }
    if (url === '/api/me') return { status: 200, body: ME }
    if (url === '/api/auth/logout') return { status: 204, body: null }
    return { status: 200, body: {} }
  }
})
const connect = () => wardrobe.settings({ serverUrl: ORIGIN })

interface PendingRequest { url: string, success: (response: { statusCode: number, data: unknown }) => void }
function holdNext(route: string) {
  const original = uni.request as unknown as (options: PendingRequest) => unknown
  let pending: PendingRequest | null = null
  let held = false
  vi.stubGlobal('uni', { ...uni, request: (options: PendingRequest) => {
    if (!held && options.url.endsWith(route)) { held = true; pending = options; return }
    return original(options)
  } })
  return { release: (status: number, data: unknown) => { expect(pending).not.toBeNull(); pending!.success({ statusCode: status, data }) } }
}

describe('账号异步会话边界', () => {
  const loginReply = (token: string) => ({ token, expires_at: new Date(Date.now() + 864e5).toISOString(), user: { username: 'amy' } })
  it('旧服务器登录响应不能把旧令牌绑定到新服务器', async () => {
    connect()
    const held = holdNext('/api/auth/login')
    const old = login('amy', 'right password', true).catch((error) => error)
    resetAccount(); wardrobe.settings({ serverUrl: 'https://new.example.com' })
    handler = ({ url }) => url.endsWith('/api/auth/login') ? { status: 200, body: loginReply('new-token') } : { status: 200, body: ME }
    await login('amy', 'right password', true)
    held.release(200, loginReply('old-token'))
    expect(await old).toBeInstanceOf(Error)
    expect(account.session?.token).toBe('new-token')
    expect(JSON.parse(storage.get('yixu.session.v1')!).origin).toBe('https://new.example.com')
  })
  it('旧会话的迟到 401 不会退出新的登录', async () => {
    connect(); await login('amy', 'right password')
    const held = holdNext('/api/me')
    const old = refreshMe()
    await login('amy', 'right password', true)
    held.release(401, { detail: { message: 'old session expired' } })
    expect(await old).toBeNull()
    expect(account.session).not.toBeNull(); expect(account.me?.user.id).toBe('u1')
    expect(storage.has('yixu.session.v1')).toBe(true)
  })
  it('退出立即通知并清除本地会话，旧注销响应不能清除新登录', async () => {
    connect(); await login('amy', 'right password')
    const listener = vi.fn(), unsubscribe = onSessionChange(listener)
    const held = holdNext('/api/auth/logout')
    const old = endSession()
    expect(account.session).toBeNull(); expect(listener).toHaveBeenCalledWith(null)
    await login('amy', 'right password', true)
    held.release(204, null); await old
    expect(account.session).not.toBeNull(); expect(storage.has('yixu.session.v1')).toBe(true)
    unsubscribe()
  })
  it('旧会话恢复失败不会擦除新保存的登录', async () => {
    connect()
    storage.set('yixu.session.v1', JSON.stringify({ origin: ORIGIN, token: 'old-saved', expiresAt: new Date(Date.now() + 1e6).toISOString(), username: 'amy' }))
    const held = holdNext('/api/me')
    const old = restoreSession()
    await login('amy', 'right password', true)
    held.release(401, {})
    expect(await old).toBe(false)
    expect(account.session?.token).toBe('ys_tok'); expect(storage.has('yixu.session.v1')).toBe(true)
  })
  it('迟到的公开配置不会覆盖切换后的状态', async () => {
    connect()
    const held = holdNext('/api/public/config')
    const old = loadConfig()
    resetAccount(); wardrobe.settings({ serverUrl: 'https://new.example.com' })
    held.release(200, { accounts: true })
    expect(await old).toBe(false); expect(account.config).toBeNull()
  })
  it('账号删除返回后台清理状态，并结束本地登录', async () => {
    connect(); await login('amy', 'right password')
    handler = () => ({ status: 202, body: { deletion_pending: true } })
    expect(await deleteAccount('right password')).toEqual({ pending: true })
    expect(account.session).toBeNull()
  })
})

describe('登录后用户协议', () => {
  function pendingProfile() {
    const original = handler
    let version = AGREEMENT.version
    handler = (call) => call.url === '/api/me' ? { status: 200, body: { user: ME.user, agreement: { ...AGREEMENT, version, accepted_at: null } } } : original(call)
    return { changeVersion: (next: string) => { version = next } }
  }

  it('登录或恢复会话都不代表同意；拒绝可退出，不启动云同步', async () => {
    connect(); pendingProfile()
    const listener = vi.fn(), off = onSessionChange(listener)
    try {
      await login('amy', 'right password', true)
      expect(account.session).not.toBeNull(); expect(account.me).toBeNull()
      expect(account.agreement?.accepted_at).toBeNull(); expect(listener).not.toHaveBeenCalled()
      const saved = JSON.parse(storage.get('yixu.session.v1')!)
      storage.set('yixu.session.v1', JSON.stringify({ ...saved, username: '旧设备名称', accepted_at: AGREEMENT.accepted_at }))
      expect(await restoreSession()).toBe(true)
      expect(account.session?.username).toBe('amy')
      expect(account.me).toBeNull(); expect(account.agreement?.version).toBe(AGREEMENT.version)
      expect(listener.mock.calls.every(([session]) => session === null)).toBe(true)
      expect(calls.some(call => call.url === '/api/me/agreement')).toBe(false)
      await endSession(); expect(account.agreement).toBeNull(); expect(storage.has('yixu.session.v1')).toBe(false)
    } finally { off() }
  })

  it('只提交所读版本；失败不放行，服务端确认之后才通知同步', async () => {
    connect(); pendingProfile(); await login('amy', 'right password')
    const listener = vi.fn(), off = onSessionChange(listener)
    try {
      handler = () => ({ status: 503, body: {} })
      await expect(acceptAgreement(AGREEMENT.version)).rejects.toThrow()
      expect(account.me).toBeNull(); expect(listener).not.toHaveBeenCalled()
      handler = (call) => call.url === '/api/me/agreement' ? { status: 204, body: null } : { status: 200, body: ME }
      await acceptAgreement(AGREEMENT.version)
      expect(calls.at(-2)).toMatchObject({ method: 'POST', url: '/api/me/agreement', header: { Authorization: 'Bearer ys_tok' }, data: { version: AGREEMENT.version, accepted: true } })
      expect(account.agreement?.accepted_at).toBe(AGREEMENT.accepted_at)
      expect(listener).toHaveBeenCalledTimes(1); expect(listener).toHaveBeenCalledWith(expect.objectContaining({ userId: 'u1' }))
    } finally { off() }
  })

  it('阅读时换版不沿用勾选，也不会自动提交新版', async () => {
    connect(); const terms = pendingProfile(); await login('amy', 'right password')
    const previous = handler
    handler = call => call.url === '/api/me/agreement' ? { status: 409, body: { detail: { message: '协议已更新' } } } : previous(call)
    terms.changeVersion('test-v2')
    await expect(acceptAgreement(AGREEMENT.version)).rejects.toThrow('协议已更新')
    expect(account.agreement?.version).toBe('test-v2'); expect(account.me).toBeNull()
    expect(calls.filter(call => call.url === '/api/me/agreement')).toHaveLength(1)
  })

  it('迟到的同意回执不会解锁后来登录的会话', async () => {
    connect(); pendingProfile(); await login('amy', 'right password')
    const held = holdNext('/api/me/agreement')
    const previous = acceptAgreement(AGREEMENT.version).catch(error => error)
    await endSession(false); await login('amy', 'right password')
    held.release(204, null)
    expect(await previous).toBeInstanceOf(Error); expect(account.me).toBeNull()
  })

  it('旧服务没有可阅读的协议时不启用账号', async () => {
    connect(); const original = handler
    handler = call => call.url === '/api/me' ? { status: 200, body: { ...ME, agreement: undefined } } : original(call)
    await expect(login('amy', 'right password')).rejects.toThrow('用户协议')
    expect(account.session).toBeNull()
  })
})

describe('账号：服务器配置', () => {
  it('没有服务器地址时不请求，也不显示任何账号功能', async () => {
    expect(await loadConfig()).toBe(false)
    expect(calls).toEqual([])
  })
  it('服务器没有管理员/账号功能时返回 false；有则 true 且不带凭证', async () => {
    connect()
    handler = () => ({ status: 200, body: { accounts: false, registration: 'closed', storage: { enabled: false }, plans: [] } })
    expect(await loadConfig()).toBe(false)
    handler = () => ({ status: 200, body: { accounts: true, registration: 'open', storage: { enabled: true }, plans: [] } })
    expect(await loadConfig()).toBe(true)
    expect(calls.every((c) => !c.header.Authorization)).toBe(true)
  })
  it('服务器连不上时静默视为没有账号功能', async () => {
    connect()
    handler = () => { throw new Error('offline') }
    vi.stubGlobal('uni', { ...(globalThis as unknown as { uni: object }).uni, request: (o: { fail: () => void }) => o.fail() })
    expect(await loadConfig()).toBe(false)
  })
})

describe('账号：登录与会话', () => {
  it('登录成功：保存会话、之后的请求带会话凭证、读取我的信息；密码不写入存储', async () => {
    connect()
    await login('amy', 'right password', false)
    expect(account.session?.username).toBe('amy')
    expect(account.me?.user.username).toBe('amy')
    const meCall = calls.find((c) => c.url === '/api/me')!
    expect(meCall.header.Authorization).toBe('Bearer ys_tok')
    expect([...storage.values()].join('')).not.toContain('right password')
    expect(storage.has('yixu.session.v1')).toBe(false) // Not remembered unless asked.
  })
  it('错误密码：抛出服务器给的说明，不留下会话', async () => {
    connect()
    await expect(login('amy', 'nope nope nope')).rejects.toThrow('用户名或密码不正确')
    expect(account.session).toBeNull(); expect(hasToken()).toBe(false)
  })
  it('勾选“保持登录”才保存会话；退出时清除并通知服务器', async () => {
    connect()
    await login('amy', 'right password', true)
    expect(JSON.parse(storage.get('yixu.session.v1')!)).toMatchObject({ origin: ORIGIN, token: 'ys_tok', username: 'amy' })
    await endSession()
    expect(calls.some((c) => c.url === '/api/auth/logout' && c.header.Authorization === 'Bearer ys_tok')).toBe(true)
    expect(storage.has('yixu.session.v1')).toBe(false); expect(account.session).toBeNull(); expect(hasToken()).toBe(false)
  })
  it('服务器没响应时退出也会在本地清掉会话', async () => {
    connect(); await login('amy', 'right password', true)
    handler = () => ({ status: 500, body: {} })
    await endSession()
    expect(account.session).toBeNull(); expect(storage.has('yixu.session.v1')).toBe(false)
  })
  it('会话凭证优先于家庭口令；退出后回到家庭口令', async () => {
    connect(); setToken('household-token-0123456789abcdef')
    await login('amy', 'right password')
    calls.length = 0
    await redeemCode('AAAA-BBBB-CCCC')
    expect(calls[0]!.header.Authorization).toBe('Bearer ys_tok')
    await endSession(false)
    calls.length = 0; await applyForPlan('p1').catch(() => undefined)
    expect(calls[0]!.header.Authorization).toBe('Bearer household-token-0123456789abcdef')
  })
})

describe('账号：恢复保存的会话', () => {
  const save = (patch: object) => storage.set('yixu.session.v1', JSON.stringify({ origin: ORIGIN, token: 'ys_saved', expiresAt: new Date(Date.now() + 1e6).toISOString(), username: 'amy', ...patch }))
  it('有效且服务器匹配：恢复并校验', async () => {
    connect(); save({})
    expect(await restoreSession()).toBe(true)
    expect(account.session?.token).toBe('ys_saved'); expect(account.me?.user.username).toBe('amy')
  })
  it('已过期、换了服务器、或内容损坏：不恢复并清除', async () => {
    connect()
    for (const bad of [{ expiresAt: new Date(Date.now() - 1000).toISOString() }, { origin: 'https://other.example.com' }]) {
      save(bad); expect(await restoreSession()).toBe(false); expect(storage.has('yixu.session.v1')).toBe(false)
    }
    storage.set('yixu.session.v1', '{not json'); expect(await restoreSession()).toBe(false); expect(storage.has('yixu.session.v1')).toBe(false)
  })
  it('服务器说会话已失效（401）：清掉本地会话', async () => {
    connect(); save({})
    handler = () => ({ status: 401, body: { detail: { message: '登录已失效' } } })
    expect(await restoreSession()).toBe(false)
    expect(account.session).toBeNull(); expect(storage.has('yixu.session.v1')).toBe(false)
  })
  it('没有保存的会话：什么都不发生', async () => {
    connect(); expect(await restoreSession()).toBe(false); expect(calls).toEqual([])
  })
  it('服务器出错或太忙（500、429）：这次不登录，但记住的登录还在，下次打开时恢复', async () => {
    connect(); save({})
    const working = handler
    for (const status of [500, 429]) {
      handler = () => ({ status, body: {} })
      expect(await restoreSession()).toBe(false)
      expect(account.session).toBeNull(); expect(storage.has('yixu.session.v1')).toBe(true)
    }
    handler = working
    expect(await restoreSession()).toBe(true)
    expect(account.session?.token).toBe('ys_saved')
  })
  it('服务器还没回答时关掉页面：记住的登录没有丢', async () => {
    connect(); save({})
    const held = holdNext('/api/me')
    const restoring = restoreSession()
    expect(storage.has('yixu.session.v1')).toBe(true)
    held.release(200, ME)
    expect(await restoring).toBe(true); expect(storage.has('yixu.session.v1')).toBe(true)
  })
})

describe('在线支付与重置码', () => {
  const stubBrowser = (href = ORIGIN + '/') => {
    const session = new Map<string, string>()
    const assign = vi.fn(), replaceState = vi.fn()
    vi.stubGlobal('window', { location: { href, assign }, history: { replaceState } })
    vi.stubGlobal('sessionStorage', { getItem: (k: string) => session.get(k) ?? null, setItem: (k: string, v: string) => session.set(k, v), removeItem: (k: string) => session.delete(k) })
    return { session, assign, replaceState }
  }
  const signedIn = async () => { connect(); await login('amy', 'right password') }

  it('去付款：服务器返回 Stripe 页面地址就跳转，并把登录暂存到本标签页', async () => {
    const browser = stubBrowser(); await signedIn()
    handler = (call) => call.url === '/api/me/checkout' ? { status: 201, body: { url: 'https://checkout.stripe.com/c/pay/cs_test_1', order_id: 'o1' } } : { status: 200, body: ME }
    const { payOnline } = await import('../src/platform/account')
    await payOnline('p1')
    expect(calls.find((c) => c.url === '/api/me/checkout')?.data).toEqual({ plan_id: 'p1', note: '' })
    expect(browser.assign).toHaveBeenCalledWith('https://checkout.stripe.com/c/pay/cs_test_1')
    expect(browser.session.size).toBe(1)
    expect(storage.has('yixu.session.v1')).toBe(false) // not a permanent "stay signed in"
  })
  it('服务器返回的不是 Stripe 的地址（被篡改或出错）：不跳转', async () => {
    const browser = stubBrowser(); await signedIn()
    const { payOnline } = await import('../src/platform/account')
    for (const url of ['https://evil.example.com/pay', 'http://checkout.stripe.com/x', 'https://stripe.com.evil.example/x', 'javascript:alert(1)', 'nonsense']) {
      handler = (call) => call.url === '/api/me/checkout' ? { status: 201, body: { url, order_id: 'o1' } } : { status: 200, body: ME }
      await expect(payOnline('p1')).rejects.toThrow()
    }
    expect(browser.assign).not.toHaveBeenCalled(); expect(browser.session.size).toBe(0)
  })
  it('付款回来：用暂存的登录恢复一次，之后即清除', async () => {
    const browser = stubBrowser(); connect()
    browser.session.set('yixu.session.checkout', JSON.stringify({ origin: ORIGIN, token: 'ys_stash', expiresAt: new Date(Date.now() + 1e6).toISOString(), username: 'amy' }))
    expect(await restoreSession()).toBe(true)
    expect(account.session?.token).toBe('ys_stash'); expect(browser.session.size).toBe(0)
    await endSession(false)
    expect(await restoreSession()).toBe(false)
  })
  it('付款回来时服务器刚好出错：暂存的登录留在本标签页，刷新后还能恢复；没有变成长期的“保持登录”', async () => {
    const browser = stubBrowser(); connect()
    browser.session.set('yixu.session.checkout', JSON.stringify({ origin: ORIGIN, token: 'ys_stash', expiresAt: new Date(Date.now() + 1e6).toISOString(), username: 'amy' }))
    const working = handler
    handler = () => ({ status: 503, body: {} })
    expect(await restoreSession()).toBe(false)
    expect(browser.session.size).toBe(1); expect(storage.has('yixu.session.v1')).toBe(false)
    handler = working
    expect(await restoreSession()).toBe(true)
    expect(account.session?.token).toBe('ys_stash'); expect(browser.session.size).toBe(0); expect(storage.has('yixu.session.v1')).toBe(false)
  })
  it('读取 ?payment=success|canceled 并从地址栏去掉；其他值忽略', async () => {
    const { takePaymentReturn, paymentReturn } = await import('../src/platform/account')
    const browser = stubBrowser(ORIGIN + '/?payment=success#/pages/x'); paymentReturn.state = ''
    takePaymentReturn()
    expect(paymentReturn.state).toBe('success'); expect(browser.replaceState).toHaveBeenCalledWith(null, '', '/#/pages/x')
    paymentReturn.state = ''; stubBrowser(ORIGIN + '/?payment=weird'); takePaymentReturn()
    expect(paymentReturn.state).toBe('')
  })
  it('价格显示：两位小数，日元不带小数；没有价格就不显示', async () => {
    const { priceLabel } = await import('../src/platform/account')
    expect(priceLabel({ price_minor: 990, currency: 'usd' })).toBe('9.90 USD')
    expect(priceLabel({ price_minor: 500, currency: 'jpy' })).toBe('500 JPY')
    expect(priceLabel({ price_minor: 0, currency: '' })).toBe(''); expect(priceLabel({})).toBe('')
  })
  it('重置密码：不带登录凭证，只发用户名、重置码和新密码', async () => {
    connect()
    const { resetPasswordWithCode } = await import('../src/platform/account')
    handler = () => ({ status: 204, body: null })
    await resetPasswordWithCode(' amy ', ' AAAA-BBBB-CCCC ', 'a brand new password')
    expect(calls[0]!.url).toBe('/api/auth/reset-password'); expect(calls[0]!.data).toEqual({ username: 'amy', code: 'AAAA-BBBB-CCCC', new_password: 'a brand new password' })
    expect(calls[0]!.header.Authorization).toBeUndefined()
    handler = () => ({ status: 422, body: { detail: { message: '重置码无效、已过期或已用过。请联系管理员重新生成。' } } })
    await expect(resetPasswordWithCode('amy', 'AAAA', 'a brand new password')).rejects.toThrow('重置码无效')
  })
})
