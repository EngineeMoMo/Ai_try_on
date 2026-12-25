import { reactive } from 'vue'
import { wardrobe } from '../stores/wardrobe'
import { ApiError, clearToken, request, setSessionToken, validBaseUrl } from './api'

/**
 * Accounts on the user's own server. Everything here is optional: if the server has no administrator (or the app
 * is not connected to a server), `config.accounts` stays false and the interface shows nothing new.
 */
export interface PublicPlan { id: string, name: string, description: string, price_text: string, quota_bytes: number, duration_days: number, price_minor?: number, currency?: string, payable_online?: boolean }
export interface PublicConfig { accounts: boolean, registration: 'closed' | 'invite' | 'open', storage: { enabled: boolean, paid_required: boolean, free_quota_bytes: number, max_blob_bytes: number }, plans: PublicPlan[], payments?: { enabled: boolean, provider: string } }
export interface Entitlement { state: 'disabled' | 'active' | 'grace' | 'expired' | 'unpaid' | 'free' | 'custom', storage_enabled: boolean, quota_bytes: number, used_bytes: number, plan: PublicPlan | null, plan_expires_at: string | null, grace_ends_at: string | null, can_read: boolean, can_write: boolean }
export interface Order { id: string, plan_id: string, plan_name: string, price_text: string, status: 'pending' | 'paid' | 'rejected' | 'canceled', source: string, note: string, created_at: string, provider?: string, amount_minor?: number, currency?: string, refunded_at?: string | null, duration_days?: number | null, quota_bytes?: number | null, snapshot_legacy?: number }
export interface Me { user: { id: string, username: string, role: 'user' | 'admin' }, entitlement: Entitlement, plans: PublicPlan[], orders: Order[] }
export interface Agreement { version: string, sections: { title: string, text: string }[], accepted_at: string | null }
type AccountProfile = (Me | Pick<Me, 'user'>) & { agreement: Agreement }

type SessionListener = (session: { token: string, username: string, userId: string } | null) => void
const sessionListeners = new Set<SessionListener>()
/** Told whenever someone signs in (or a saved session comes back) and when they sign out. */
export function onSessionChange(listener: SessionListener): () => void { sessionListeners.add(listener); return () => sessionListeners.delete(listener) }
function announce(): void { for (const l of sessionListeners) { try { l(account.session && account.me ? { token: account.session.token, username: account.session.username, userId: account.me.user.id } : null) } catch { /* Listeners are best effort. */ } } }

export const account = reactive({
  config: null as PublicConfig | null,
  session: null as { token: string, expiresAt: string, username: string } | null,
  me: null as Me | null,
  agreement: null as Agreement | null,
  busy: false,
})

const STORE = 'yixu.session.v1'
// Paying happens on another site: the page is left and later reopened. The sign-in is carried across in this tab only
// (sessionStorage is gone when the tab closes), so the person is not forced to choose "保持登录" just to pay.
const STASH = 'yixu.session.checkout'
let generation = 0
let configGeneration = 0
interface SessionContext { generation: number, origin: string, token?: string }
function context(withToken = false): SessionContext { return { generation, origin: origin(), ...(withToken ? { token: account.session?.token ?? '' } : {}) } }
function current(captured: SessionContext): boolean { return captured.generation === generation && captured.origin === origin() && (captured.token === undefined || captured.token === (account.session?.token ?? '')) }
function assertCurrent(captured: SessionContext): void { if (!current(captured)) throw new ApiError('账号或服务器已切换，请重新登录。', 409) }
function dropSession(announceEmpty = true): void {
  const had = account.session !== null
  generation++; account.session = null; account.me = null; account.agreement = null
  setSessionToken(''); if (typeof uni !== 'undefined') uni.removeStorageSync(STORE)
  try { if (typeof sessionStorage !== 'undefined') sessionStorage.removeItem(STASH) } catch {}
  if (had || announceEmpty) announce()
}
function takeStash(): string {
  try { const raw = typeof sessionStorage === 'undefined' ? null : sessionStorage.getItem(STASH); if (raw) sessionStorage.removeItem(STASH); return raw ?? '' } catch { return '' }
}
function stashSession(): void {
  if (!account.session || typeof sessionStorage === 'undefined') return
  try { sessionStorage.setItem(STASH, JSON.stringify({ origin: origin(), token: account.session.token, expiresAt: account.session.expiresAt, username: account.session.username })) } catch { /* Private mode: the person signs in again. */ }
}

/** What the payment page sent the person back with (?payment=success or canceled), read once at start-up. */
export const paymentReturn = reactive({ state: '' as '' | 'success' | 'canceled' })
export function takePaymentReturn(): void {
  if (typeof window === 'undefined') return
  try {
    const url = new URL(window.location.href)
    const value = url.searchParams.get('payment')
    if (value !== 'success' && value !== 'canceled') return
    paymentReturn.state = value
    url.searchParams.delete('payment')
    window.history.replaceState(null, '', url.pathname + (url.search || '') + url.hash)
  } catch { /* No window or an odd address: nothing to show. */ }
}

function origin(): string { try { return validBaseUrl(wardrobe.ui.data.settings.serverUrl) } catch { return '' } }
function persist(remember: boolean): void {
  if (!remember || !account.session) { uni.removeStorageSync(STORE); return }
  uni.setStorageSync(STORE, JSON.stringify({ origin: origin(), token: account.session.token, expiresAt: account.session.expiresAt, username: account.session.username }))
}

/** Ask the server what it offers. Returns false (and shows nothing) when there is no server or it has no accounts. */
export async function loadConfig(): Promise<boolean> {
  const captured = context(), operation = ++configGeneration
  account.config = null
  if (!origin()) return false
  try {
    const config = await request<PublicConfig>('/api/public/config', 'GET', undefined, true)
    if (!current(captured) || operation !== configGeneration) return false
    account.config = config
  } catch { if (!current(captured) || operation !== configGeneration) return false; account.config = null }
  return !!account.config?.accounts
}

export async function refreshMe(): Promise<Me | null> {
  if (!account.session) { account.me = null; return null }
  const captured = context(true)
  let profile: AccountProfile
  try {
    profile = await request<AccountProfile>('/api/me')
  } catch (error) {
    if (!current(captured)) return null
    if (error instanceof ApiError && error.status === 401) await endSession(false)
    throw error
  }
  if (!current(captured)) return null
  const agreement = profile?.agreement
  if (!agreement?.version || !Array.isArray(agreement.sections) || !agreement.sections.length || !agreement.sections.every(section => section?.title && section.text) ||
      !(agreement.accepted_at === null || (typeof agreement.accepted_at === 'string' && agreement.accepted_at && 'entitlement' in profile))) {
    await endSession()
    throw new Error('服务器没有给出用户协议，请联系管理员。')
  }
  const wasActive = !!account.me
  account.session.username = profile.user.username
  account.agreement = agreement
  account.me = agreement.accepted_at && 'entitlement' in profile ? profile : null
  if (wasActive !== !!account.me) announce()
  return account.me
}

/**
 * Bring back a remembered session ("保持登录") if it is for this server and has not expired. It is forgotten only when it cannot be used
 * (expired, another server, unreadable) or the server refuses it. A server that is slow, down or busy says nothing about the login, so what
 * was remembered stays where it was and is tried again the next time the app opens.
 */
export async function restoreSession(): Promise<boolean> {
  const remembered = uni.getStorageSync(STORE)
  const stashed = takeStash()
  const raw = stashed || remembered
  if (!raw || typeof raw !== 'string') return false
  dropSession(false)
  const captured = context()
  let usable = false
  const keep = () => {
    if (raw === remembered) uni.setStorageSync(STORE, raw)
    if (stashed) { try { sessionStorage.setItem(STASH, stashed) } catch { /* Private mode: the person signs in again. */ } }
  }
  try {
    const saved = JSON.parse(raw) as { origin: string, token: string, expiresAt: string, username: string }
    if (saved.origin !== captured.origin || !saved.token || !Number.isFinite(Date.parse(saved.expiresAt)) || Date.parse(saved.expiresAt) <= Date.now()) return false
    account.session = { token: saved.token, expiresAt: saved.expiresAt, username: saved.username }
    setSessionToken(saved.token)
    usable = true
    keep() // Before the answer, not after: the page may be closed while the server is asked.
    await refreshMe()
    if (!current(captured) || !account.agreement) return false
    if (stashed) { try { sessionStorage.removeItem(STASH) } catch { /* Nothing was kept there. */ } }
    persist(raw === remembered)
    return true
  } catch {
    // A refusal has ended the session already (refreshMe), and then this is no longer the current one.
    if (current(captured)) { dropSession(); if (usable) keep() }
    return false
  }
}

export async function login(username: string, password: string, remember = false): Promise<void> {
  dropSession(false)
  const captured = context()
  const data = await request<{ token: string, expires_at: string, user: { username: string } }>('/api/auth/login', 'POST', { username: username.trim(), password }, true)
  assertCurrent(captured)
  account.session = { token: data.token, expiresAt: data.expires_at, username: data.user.username }
  setSessionToken(data.token)
  persist(remember)
  try { await refreshMe() } catch (error) { if (current(captured)) dropSession(); throw error }
  assertCurrent(captured)
}

export async function acceptAgreement(version: string): Promise<void> {
  const captured = context(true)
  if (!captured.token || account.agreement?.version !== version) throw new Error('用户协议更新了，请重新阅读。')
  try {
    await request('/api/me/agreement', 'POST', { version, accepted: true })
  } catch (error) {
    assertCurrent(captured)
    if (error instanceof ApiError && error.status === 409) await refreshMe()
    if (error instanceof ApiError && error.status === 401) await endSession(false)
    throw error
  }
  assertCurrent(captured)
  await refreshMe()
  assertCurrent(captured)
}

export async function register(username: string, password: string, inviteCode = ''): Promise<void> {
  await request('/api/auth/register', 'POST', { username: username.trim(), password, invite_code: inviteCode.trim() }, true)
}

export async function endSession(callServer = true): Promise<void> {
  const had = account.session
  const logout = callServer && had ? request('/api/auth/logout', 'POST').catch(() => undefined) : undefined
  dropSession()
  await logout
}

export async function applyForPlan(planId: string, note = ''): Promise<void> { await request('/api/me/orders', 'POST', { plan_id: planId, note }); await refreshMe() }
/** Start an online payment. Returns nothing: the page is replaced by the payment page. Nothing is granted until the payment service confirms to the server. */
export async function payOnline(planId: string): Promise<void> {
  const captured = context(true)
  const { url } = await request<{ url: string, order_id: string }>('/api/me/checkout', 'POST', { plan_id: planId, note: '' })
  assertCurrent(captured)
  let target: URL
  try { target = new URL(url) } catch { throw new Error('支付页面地址无效。') }
  if (target.protocol !== 'https:' || !(target.hostname === 'stripe.com' || target.hostname.endsWith('.stripe.com'))) throw new Error('支付页面地址不在预期的支付服务上，已停止。')
  stashSession()
  window.location.assign(target.toString())
}
/** Choose a new password with the one-time code an administrator handed over. No sign-in needed. */
export async function resetPasswordWithCode(username: string, code: string, newPassword: string): Promise<void> {
  await request('/api/auth/reset-password', 'POST', { username: username.trim(), code: code.trim(), new_password: newPassword }, true)
}
export function priceLabel(plan: { price_minor?: number, currency?: string }): string {
  if (!plan.price_minor || !plan.currency) return ''
  const digits = plan.currency.toLowerCase() === 'jpy' ? 0 : 2
  return `${(plan.price_minor / 10 ** digits).toFixed(digits)} ${plan.currency.toUpperCase()}`
}
export async function cancelOrder(orderId: string): Promise<void> { await request(`/api/me/orders/${encodeURIComponent(orderId)}`, 'DELETE'); await refreshMe() }
export async function redeemCode(code: string): Promise<void> { await request('/api/me/redeem', 'POST', { code: code.trim() }); await refreshMe() }
/** Delete this account and everything it has on the server (needs the password). The sign-in is dropped here too. */
export async function deleteAccount(password: string): Promise<{ pending: boolean }> { const captured = context(true); const result = await request<{ deletion_pending?: boolean } | void>('/api/me/delete', 'POST', { password }); assertCurrent(captured); await endSession(false); return { pending: !!result?.deletion_pending } }
export async function changePassword(current: string, next: string): Promise<void> { await request('/api/me/password', 'POST', { current_password: current, new_password: next }) }

/** Forget everything (used when the server address changes). */
export function resetAccount(): void { configGeneration++; account.config = null; dropSession(); clearToken() }

export const STATE_LABEL: Record<Entitlement['state'], string> = {
  disabled: '管理员还没有开启云存储', active: '套餐有效', grace: '套餐已过期（宽限期内：只能读取，可续费）', expired: '套餐已过期（只能读取，请续费）', unpaid: '还没有开通套餐', free: '免费额度', custom: '管理员为你指定了额度',
}
