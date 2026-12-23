'use strict'
/* 衣序管理后台。所有数据都通过 textContent 写入页面，不使用 innerHTML；登录会话只存在这个标签页的 sessionStorage 里。 */
const $ = (selector) => document.querySelector(selector)
const MB = 1024 * 1024
const KEY = 'yixu.admin.session'
let session = null
let tab = 'overview'
let viewVersion = 0

function h(tag, attrs, ...children) {
  const el = document.createElement(tag)
  for (const [key, value] of Object.entries(attrs || {})) {
    if (key === 'class') el.className = value
    else if (key === 'on') for (const [event, fn] of Object.entries(value)) el.addEventListener(event, fn)
    else if (value === true) el.setAttribute(key, '')
    else if (value !== false && value != null) el.setAttribute(key, value)
  }
  for (const child of children.flat()) if (child != null && child !== false) el.append(child.nodeType ? child : String(child))
  return el
}
const bytes = (n) => n < 1024 * 1024 ? `${Math.round(n / 1024)} KB` : n < 1024 ** 3 ? `${(n / MB).toFixed(1)} MB` : `${(n / 1024 ** 3).toFixed(2)} GB`
const when = (iso) => iso ? new Date(iso).toLocaleString('zh-CN', { hour12: false }) : '—'
function toast(message) {
  const el = $('#toast'); el.textContent = message; el.classList.add('show')
  clearTimeout(toast.timer); toast.timer = setTimeout(() => el.classList.remove('show'), 3200)
}
class ApiError extends Error { constructor(message, status) { super(message); this.status = status } }

async function api(path, method = 'GET', body) {
  const response = await fetch(path, { method, headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...(session ? { Authorization: `Bearer ${session.token}` } : {}) }, body: body ? JSON.stringify(body) : undefined })
  if (response.status === 204) return null
  let data = null
  try { data = await response.json() } catch { /* empty body */ }
  if (!response.ok) {
    if (response.status === 401 && session) { signOut(false); throw new ApiError('登录已过期，请重新登录。', 401) }
    const detail = data && data.detail
    throw new ApiError((detail && (detail.message || detail)) || `请求失败（${response.status}）`, response.status)
  }
  return data
}
const guard = (fn) => async (...args) => { try { await fn(...args) } catch (error) { toast(error.message || '操作失败') } }

// ---- sign in / out ----------------------------------------------------------------------------------------------
function showLogin() { $('#login').hidden = false; $('#agreement').hidden = true; $('#app').hidden = true; $('#logout').hidden = true; $('#who').textContent = '' }
function signOut(callServer = true) {
  if (callServer && session) api('/api/auth/logout', 'POST').catch(() => undefined)
  viewVersion++; session = null; sessionStorage.removeItem(KEY); showLogin()
}
async function start() {
  try { session = JSON.parse(sessionStorage.getItem(KEY) || 'null') } catch { session = null }
  if (!session) return showLogin()
  try { await openAccount() } catch (error) { signOut(); $('#login-error').textContent = error.message }
}
async function openAccount() {
  const active = session
  const { user, agreement } = await api('/api/me')
  if (session !== active) return
  if (user.role !== 'admin') throw new Error('这个账号不是管理员。')
  if (!agreement?.version || !agreement.sections?.length) throw new Error('未能读取用户协议，请联系管理员更新服务。')
  if (agreement.accepted_at) return enter()
  $('#login').hidden = true; $('#app').hidden = true; $('#agreement').hidden = false
  $('#who').textContent = `已登录：${user.username}`
  $('#agreement').dataset.version = agreement.version
  $('#agreement-version').textContent = `协议版本：${agreement.version}。确认后，服务器会为此账号记录协议版本和同意时间。`
  $('#agreement-text').replaceChildren(...agreement.sections.map(section => h('section', {}, h('h2', {}, section.title), h('p', {}, section.text))))
  $('#agreement-check').checked = false; $('#agreement-accept').disabled = true; $('#agreement-error').textContent = ''
  $('#agreement h1').focus()
}
function enter() {
  $('#login').hidden = true; $('#agreement').hidden = true; $('#app').hidden = false; $('#logout').hidden = false
  $('#who').textContent = `已登录：${session.user.username}`
  renderTabs(); show(tab)
}
$('#login-form').addEventListener('submit', guard(async (event) => {
  event.preventDefault()
  const form = new FormData(event.target)
  $('#login-error').textContent = ''
  try {
    const data = await api('/api/auth/login', 'POST', { username: form.get('username'), password: form.get('password') })
    session = { token: data.token, user: data.user }
    if (data.user.role !== 'admin') { signOut(); throw new Error('这个账号不是管理员。') }
    sessionStorage.setItem(KEY, JSON.stringify(session)); event.target.reset()
    try { await openAccount() } catch (error) { signOut(); throw error }
  } catch (error) { $('#login-error').textContent = error.message }
}))
$('#logout').addEventListener('click', () => signOut())
$('#agreement-decline').addEventListener('click', () => signOut())
$('#agreement-check').addEventListener('change', () => { $('#agreement-accept').disabled = !$('#agreement-check').checked })
$('#agreement-accept').addEventListener('click', guard(async () => {
  const active = session, check = $('#agreement-check'), button = $('#agreement-accept')
  if (!active || !check.checked || button.disabled) return
  check.disabled = true; button.disabled = true
  try {
    await api('/api/me/agreement', 'POST', { version: $('#agreement').dataset.version, accepted: true })
    if (session === active) await openAccount()
  } catch (error) {
    if (session !== active) return
    if (error.status === 409) await openAccount()
    $('#agreement-error').textContent = error.message
  } finally { check.disabled = false; button.disabled = !check.checked }
}))

// ---- tabs -------------------------------------------------------------------------------------------------------
const TABS = [['overview', '概览'], ['operations', '异常处理'], ['users', '用户'], ['plans', '套餐'], ['orders', '订单'], ['codes', '兑换码与邀请码'], ['settings', '存储与设置'], ['audit', '审计']]
function renderTabs() {
  $('#tabs').replaceChildren(...TABS.map(([id, label]) => h('button', { type: 'button', 'aria-current': id === tab ? 'page' : false, on: { click: () => show(id) } }, label)))
}
async function show(id) {
  const version = ++viewVersion, token = session?.token
  const current = () => version === viewVersion && token === session?.token
  tab = id; renderTabs()
  const view = $('#view'); view.replaceChildren(h('p', { class: 'muted' }, '加载中…'))
  try { const content = await VIEWS[id](); if (current()) view.replaceChildren(...content) }
  catch (error) { if (current()) view.replaceChildren(h('p', { class: 'error' }, error.message)) }
  if (current()) view.focus({ preventScroll: true })
}
const reload = () => show(tab)

// ---- overview ---------------------------------------------------------------------------------------------------
async function overview() {
  const o = await api('/api/admin/overview')
  const stat = (label, value) => h('div', { class: 'stat' }, h('span', { class: 'muted' }, label), h('b', {}, value))
  return [
    h('h1', {}, '概览'),
    h('div', { class: 'grid' }, stat('用户', `${o.active_users} / ${o.users}`), stat('管理员', o.admins), stat('待处理订单', o.pending_orders), stat('已收款订单', o.paid_orders), stat('套餐数', o.plans), stat('服务器存储占用', bytes(o.storage_used_bytes))),
    h('p', { class: 'muted' }, `服务器存储：${o.settings.storage_enabled ? '已开启' : '未开启'} · 注册方式：${{ closed: '关闭', invite: '凭邀请码', open: '开放' }[o.settings.registration]} · ${o.settings.storage_paid_required ? '需要购买套餐' : '有免费额度'}`),
    o.pending_orders ? h('p', {}, h('button', { class: 'primary', on: { click: () => show('orders') } }, `去处理 ${o.pending_orders} 个订单`)) : null,
  ]
}

// ---- users ------------------------------------------------------------------------------------------------------
const STATE = { active: '套餐有效', grace: '已过期（宽限中）', expired: '已过期', unpaid: '未开通', free: '免费额度', custom: '管理员指定', disabled: '存储未开启' }
async function users() {
  const query = users.q || ''
  const [data, plans] = await Promise.all([api(`/api/admin/users?q=${encodeURIComponent(query)}`), api('/api/admin/plans')])
  const newUser = h('form', { class: 'form card', on: { submit: guard(async (event) => {
    event.preventDefault(); const f = new FormData(event.target)
    await api('/api/admin/users', 'POST', { username: f.get('username'), password: f.get('password') }); toast('已创建用户'); reload()
  }) } },
  h('label', {}, '新用户名', h('input', { name: 'username', required: true, maxlength: 32 })), h('label', {}, '初始密码（至少 10 位）', h('input', { name: 'password', type: 'password', required: true, minlength: 10 })), h('button', { class: 'primary', type: 'submit' }, '创建用户'))
  const search = h('form', { on: { submit: (event) => { event.preventDefault(); users.q = new FormData(event.target).get('q'); reload() } } }, h('label', {}, '搜索用户名', h('input', { name: 'q', value: query, maxlength: 32 })))
  const planPick = h('select', {}, ...plans.plans.filter((p) => p.active).map((p) => h('option', { value: p.id }, `${p.name}（${p.quota_bytes / MB} MB）`)))
  const resetOut = h('div', { class: 'card', hidden: true })
  const rows = data.users.map((u) => {
    const e = u.entitlement
    return h('tr', {},
      h('td', {}, u.username, ' ', u.role === 'admin' ? h('span', { class: 'pill' }, '管理员') : null, u.status === 'disabled' ? h('span', { class: 'pill bad' }, '已停用') : null),
      h('td', {}, STATE[e.state] || e.state, e.plan ? h('div', { class: 'muted' }, `${e.plan.name} · 到期 ${e.plan_expires_at ? when(e.plan_expires_at) : '永久'}`) : null),
      h('td', {}, `${bytes(e.used_bytes)} / ${bytes(e.quota_bytes)}`), h('td', {}, when(u.last_login_at)),
      h('td', {}, h('div', { class: 'row' },
        h('button', { on: { click: guard(async () => { await api(`/api/admin/users/${u.id}`, 'PATCH', { status: u.status === 'active' ? 'disabled' : 'active' }); reload() }) } }, u.status === 'active' ? '停用' : '启用'),
        e.plan ? h('button', { class: 'danger', on: { click: guard(async () => { if (confirm(`收回 ${u.username} 的套餐「${e.plan.name}」？他在云端的数据不会被删除，只是不能再新增（有免费额度的除外）。`)) { await api(`/api/admin/users/${u.id}/revoke-plan`, 'POST'); toast('已收回套餐'); reload() } }) } }, '收回套餐') : null,
        u.role === 'admin' ? null : h('button', { on: { click: guard(async () => {
          if (!confirm(`为 ${u.username} 生成一次性重置码？旧的重置码会作废。`)) return
          const r = await api(`/api/admin/users/${u.id}/reset-code`, 'POST')
          resetOut.hidden = false
          resetOut.replaceChildren(h('h3', {}, `${r.username} 的重置码（只显示这一次，1 小时内有效，只能用一次）`), h('pre', { class: 'codes' }, r.code),
            h('p', { class: 'muted' }, '请通过私下渠道（当面、私信）交给本人。他在应用“账号”里点“忘记密码”，填用户名、这个码和新密码即可。重置不会影响他的“存储密码”。'),
            h('button', { on: { click: () => navigator.clipboard && navigator.clipboard.writeText(r.code).then(() => toast('已复制')) } }, '复制'))
          resetOut.scrollIntoView()
        }) } }, '生成重置码'),
        h('button', { on: { click: guard(async () => { const p = prompt(`给 ${u.username} 设置新密码（至少 10 位）。他的所有登录会退出。`); if (p) { await api(`/api/admin/users/${u.id}/password`, 'POST', { new_password: p }); toast('密码已重置') } }) } }, '重置密码'),
        h('button', { on: { click: guard(async () => { if (!planPick.value) throw new Error('还没有上架的套餐。'); const name = planPick.selectedOptions[0].textContent; if (confirm(`给 ${u.username} 开通「${name}」？这会记一笔已收款订单。`)) { await api(`/api/admin/users/${u.id}/grant`, 'POST', { plan_id: planPick.value, note: '管理员开通' }); toast('已开通'); reload() } }) } }, '开通所选套餐'),
        h('button', { on: { click: guard(async () => { const v = prompt('额度覆盖（MB）。留空表示取消覆盖：', u.quota_override_bytes != null ? String(u.quota_override_bytes / MB) : ''); if (v === null) return; await api(`/api/admin/users/${u.id}`, 'PATCH', v.trim() === '' ? { clear_quota_override: true } : { quota_override_mb: Number(v) }); reload() }) } }, '指定额度'))))
  })
  return [h('h1', {}, '用户'), newUser, search, resetOut, h('p', { class: 'muted' }, '“开通所选套餐”使用下面选中的套餐：', planPick), h('table', {}, h('thead', {}, h('tr', {}, ...['用户', '套餐状态', '已用 / 额度', '最近登录', '操作'].map((t) => h('th', {}, t)))), h('tbody', {}, ...rows)), rows.length ? null : h('p', { class: 'muted' }, '没有找到用户。')]
}

// ---- money -------------------------------------------------------------------------------------------------------
const DECIMALS = { usd: 2, eur: 2, gbp: 2, cny: 2, hkd: 2, sgd: 2, aud: 2, cad: 2, jpy: 0 }
const toMinor = (amount, currency) => Math.round(Number(amount) * 10 ** DECIMALS[currency])
const money = (minor, currency) => (currency && minor > 0 ? `${(minor / 10 ** DECIMALS[currency]).toFixed(DECIMALS[currency])} ${currency.toUpperCase()}` : '')

// ---- plans ------------------------------------------------------------------------------------------------------
async function plans() {
  const { plans: list } = await api('/api/admin/plans')
  const form = h('form', { class: 'form card', on: { submit: guard(async (event) => {
    event.preventDefault(); const f = new FormData(event.target)
    await api('/api/admin/plans', 'POST', { name: f.get('name'), price_text: f.get('price_text'), description: f.get('description'), quota_mb: Number(f.get('quota_mb')), duration_days: Number(f.get('duration_days')), ...(f.get('amount') ? { price_minor: toMinor(f.get('amount'), f.get('currency')), currency: f.get('currency') } : {}) }); toast('套餐已创建'); reload()
  }) } },
  h('label', {}, '名称', h('input', { name: 'name', required: true, maxlength: 60 })), h('label', {}, '价格说明（只是文字，不收款）', h('input', { name: 'price_text', maxlength: 60, placeholder: '如 ¥9 / 月' })),
  h('label', {}, '容量（MB）', h('input', { name: 'quota_mb', type: 'number', min: 1, value: 1024, required: true })), h('label', {}, '有效天数（0 = 永久）', h('input', { name: 'duration_days', type: 'number', min: 0, value: 30, required: true })),
  h('label', {}, '在线价格（选填；留空 = 不支持在线支付）', h('input', { name: 'amount', type: 'number', min: 0, step: 'any', placeholder: '如 9.90' })), h('label', {}, '币种', h('select', { name: 'currency' }, ...Object.keys(DECIMALS).map((c) => h('option', { value: c }, c.toUpperCase())))),
  h('label', { class: 'wide' }, '说明', h('input', { name: 'description', maxlength: 300 })), h('button', { class: 'primary', type: 'submit' }, '创建套餐'))
  const rows = list.map((p) => h('tr', {}, h('td', {}, p.name, ' ', p.active ? h('span', { class: 'pill ok' }, '上架') : h('span', { class: 'pill' }, '已下架')), h('td', {}, p.price_text || '—'), h('td', {}, money(p.price_minor, p.currency) || '—'), h('td', {}, bytes(p.quota_bytes)), h('td', {}, p.duration_days ? `${p.duration_days} 天` : '永久'),
    h('td', {}, h('div', { class: 'row' },
      h('button', { on: { click: guard(async () => { await api(`/api/admin/plans/${p.id}`, 'PATCH', { active: !p.active }); reload() }) } }, p.active ? '下架' : '上架'),
      h('button', { on: { click: guard(async () => { const name = prompt('套餐名称', p.name); if (name) { await api(`/api/admin/plans/${p.id}`, 'PATCH', { name }); reload() } }) } }, '改名'),
      h('button', { on: { click: guard(async () => { const cur = (prompt('币种（' + Object.keys(DECIMALS).join('、') + '）', p.currency || 'usd') || '').toLowerCase(); if (!cur) return; const v = prompt('在线价格（填 0 表示不支持在线支付）', p.price_minor ? String(p.price_minor / 10 ** DECIMALS[cur]) : '0'); if (v === null) return; const minor = toMinor(v, cur); await api(`/api/admin/plans/${p.id}`, 'PATCH', minor > 0 ? { price_minor: minor, currency: cur } : { price_minor: 0, currency: '' }); reload() }) } }, '改在线价格'),
      h('button', { on: { click: guard(async () => { const v = prompt('容量（MB）', String(p.quota_bytes / MB)); if (v) { await api(`/api/admin/plans/${p.id}`, 'PATCH', { quota_mb: Number(v) }); reload() } }) } }, '改容量'),
      h('button', { class: 'danger', on: { click: guard(async () => { if (confirm(`删除套餐「${p.name}」？有用户、订单或兑换码在用的套餐不能删除，请改为下架。`)) { await api(`/api/admin/plans/${p.id}`, 'DELETE'); reload() } }) } }, '删除')))))
  return [h('h1', {}, '套餐'), h('p', { class: 'muted' }, '填了“在线价格”的套餐，在开通在线支付后用户可以直接付款，款项由支付服务商（Stripe）处理，衣序不碰银行卡信息。没填价格的套餐只能线下收款后由你在“订单”里确认，或发兑换码。'), form, h('table', {}, h('thead', {}, h('tr', {}, ...['名称', '价格说明', '在线价格', '容量', '有效期', '操作'].map((t) => h('th', {}, t)))), h('tbody', {}, ...rows))]
}

// ---- orders -----------------------------------------------------------------------------------------------------
async function orders() {
  const { orders: list } = await api('/api/admin/orders')
  const label = { pending: '待处理', paid: '已收款', rejected: '已拒绝', canceled: '已取消' }, source = { application: '用户申请', admin_grant: '管理员开通', redeem: '兑换码' }, sourceOf = (o) => (o.provider === 'stripe' ? `在线支付 ${money(o.amount_minor, o.currency)}` : source[o.source])
  const rows = list.map((o) => h('tr', {}, h('td', {}, when(o.created_at)), h('td', {}, o.username), h('td', {}, o.plan_name, o.price_text ? h('div', { class: 'muted' }, o.price_text) : null), h('td', {}, sourceOf(o)), h('td', {}, o.note || '—'),
    h('td', {}, h('span', { class: `pill ${o.refunded_at ? 'bad' : o.status === 'paid' ? 'ok' : o.status === 'rejected' ? 'bad' : ''}` }, o.refunded_at ? '已退款' : o.snapshot_legacy ? '历史权益需人工核对' : label[o.status])),
    h('td', {}, o.status === 'pending' ? h('div', { class: 'row' },
      h('button', { class: 'primary', style: 'margin:0', disabled: !!o.snapshot_legacy, on: { click: guard(async () => { if (confirm(`确认已收到 ${o.username} 的款项并开通「${o.plan_name}」？`)) { await api(`/api/admin/orders/${o.id}/confirm`, 'POST'); toast('已开通'); reload() } }) } }, o.snapshot_legacy ? '请核对后重新开通' : '确认收款并开通'),
      h('button', { on: { click: guard(async () => { await api(`/api/admin/orders/${o.id}/reject`, 'POST'); reload() }) } }, '拒绝'))
      : o.status === 'paid' && !o.refunded_at ? h('button', { class: 'danger', on: { click: guard(async () => { if (confirm(`记录「${o.username} · ${o.plan_name}」已退款，并收回这个订单开通的套餐时长？（退款本身请在 Stripe 后台或线下完成；用户在云端的数据不会被删除。）`)) { const r = await api(`/api/admin/orders/${o.id}/refund`, 'POST'); toast(r.outcome === 'manual_review' ? '已记录退款；历史权益缺少可信快照，请人工核对并调整，尚未自动收回' : r.outcome === 'plan_changed' ? '已记录退款（当前套餐属于后续开通，未改动当前权益）' : '已记录退款并收回套餐'); reload() } }) } }, '标记退款并收回套餐') : '—')))
  return [h('h1', {}, '订单'), h('table', {}, h('thead', {}, h('tr', {}, ...['时间', '用户', '套餐', '来源', '备注', '状态', '操作'].map((t) => h('th', {}, t)))), h('tbody', {}, ...rows)), rows.length ? null : h('p', { class: 'muted' }, '还没有订单。')]
}

// ---- codes ------------------------------------------------------------------------------------------------------
async function codes() {
  const [redeem, invite, planList] = await Promise.all([api('/api/admin/codes?kind=redeem'), api('/api/admin/codes?kind=invite'), api('/api/admin/plans')])
  const out = h('div')
  const make = (kind) => h('form', { class: 'form card', on: { submit: guard(async (event) => {
    event.preventDefault(); const f = new FormData(event.target)
    const body = { kind, count: Number(f.get('count')), max_uses: Number(f.get('max_uses')), note: f.get('note') }
    if (f.get('expires_days')) body.expires_days = Number(f.get('expires_days'))
    if (kind === 'redeem') body.plan_id = f.get('plan_id')
    const { codes: made } = await api('/api/admin/codes', 'POST', body)
    out.replaceChildren(h('h3', {}, '新生成的码（只显示这一次，请复制保存）'), h('pre', { class: 'codes' }, made.join('\n')), h('button', { on: { click: () => navigator.clipboard && navigator.clipboard.writeText(made.join('\n')).then(() => toast('已复制')) } }, '复制全部'))
    toast('已生成')
  }) } },
  kind === 'redeem' ? h('label', {}, '套餐', h('select', { name: 'plan_id' }, ...planList.plans.filter((p) => p.active).map((p) => h('option', { value: p.id }, p.name)))) : null,
  h('label', {}, '数量', h('input', { name: 'count', type: 'number', min: 1, max: 200, value: 1, required: true })), h('label', {}, '每个码可用次数', h('input', { name: 'max_uses', type: 'number', min: 1, value: 1, required: true })),
  h('label', {}, '有效天数（留空 = 不过期）', h('input', { name: 'expires_days', type: 'number', min: 1 })), h('label', {}, '备注', h('input', { name: 'note', maxlength: 200 })), h('button', { class: 'primary', type: 'submit' }, kind === 'redeem' ? '生成兑换码' : '生成邀请码'))
  const table = (list) => h('table', {}, h('thead', {}, h('tr', {}, ...['末 4 位', '已用 / 可用', '过期', '备注', '创建'].map((t) => h('th', {}, t)))), h('tbody', {}, ...list.codes.map((c) => h('tr', {}, h('td', {}, `…${c.hint}`), h('td', {}, `${c.uses} / ${c.max_uses}`), h('td', {}, c.expires_at ? when(c.expires_at) : '不过期'), h('td', {}, c.note || '—'), h('td', {}, when(c.created_at))))))
  return [h('h1', {}, '兑换码与邀请码'), h('p', { class: 'muted' }, '完整的码只在生成时显示一次，数据库里只保存哈希，之后看不到原码。'), out, h('h2', {}, '兑换码（开通套餐）'), make('redeem'), table(redeem), h('h2', {}, '邀请码（注册方式为“凭邀请码”时使用）'), make('invite'), table(invite)]
}

// ---- settings ---------------------------------------------------------------------------------------------------
async function settings() {
  const { settings: s, secrets_configured: secrets, s3_ready: s3ready } = await api('/api/admin/settings')
  const field = (name, label, control) => h('label', { class: 'wide' }, label, control)
  const check = (name, label, value) => h('label', { class: 'check wide' }, h('input', { type: 'checkbox', name, checked: value }), label)
  const form = h('form', { class: 'card form', on: { submit: guard(async (event) => {
    event.preventDefault(); const f = new FormData(event.target)
    const body = { storage_enabled: f.get('storage_enabled') === 'on', storage_paid_required: f.get('storage_paid_required') === 'on',
      registration: f.get('registration'), free_quota_mb: Number(f.get('free_quota_mb')), grace_days: Number(f.get('grace_days')), max_blob_mb: Number(f.get('max_blob_mb')),
      payments_enabled: f.get('payments_enabled') === 'on',
      s3_endpoint: f.get('s3_endpoint'), s3_region: f.get('s3_region'), s3_bucket: f.get('s3_bucket'), s3_prefix: f.get('s3_prefix'), s3_path_style: f.get('s3_path_style') === 'on' }
    // Save the cloud fields first, then try to switch the backend: a refused switch must not lose what was typed.
    await api('/api/admin/settings', 'PUT', body)
    try { await api('/api/admin/settings', 'PUT', { backend: f.get('backend') }); toast('设置已保存，立即生效') } catch (error) { toast(error.message) }
    reload()
  }) } },
  check('storage_enabled', '开启服务器存储（关闭后，应用里不会出现云存储功能）', s.storage_enabled),
  check('storage_paid_required', '需要购买套餐才能使用（关闭后，所有账号都能使用下面的免费额度）', s.storage_paid_required),
  field('registration', '注册方式', h('select', { name: 'registration' }, ...[['closed', '关闭（只能由管理员创建账号）'], ['invite', '凭邀请码注册'], ['open', '开放注册']].map(([v, l]) => h('option', { value: v, selected: s.registration === v }, l)))),
  field('free_quota_mb', '免费额度（MB，仅在“不需要购买套餐”时生效）', h('input', { name: 'free_quota_mb', type: 'number', min: 0, value: s.free_quota_mb })),
  field('grace_days', '套餐过期后的宽限天数（宽限期内只能读取、不能新增，仍可续费；本系统不会自动删除用户的服务器数据）', h('input', { name: 'grace_days', type: 'number', min: 0, max: 3650, value: s.grace_days })),
  field('max_blob_mb', '单张照片（加密后）大小上限（MB）', h('input', { name: 'max_blob_mb', type: 'number', min: 1, max: 200, value: s.max_blob_mb })),
  h('h3', { class: 'wide' }, '在线支付（Stripe）'),
  check('payments_enabled', '开启在线支付（还需要服务端配置好下面的密钥和公开地址；关闭后用户只能线下付款或兑换码）', s.payments_enabled),
  h('p', { class: 'muted wide' }, `密钥不在这里设置，由服务端的 Docker secret 或环境变量提供（YIXU_STRIPE_SECRET_KEY、YIXU_STRIPE_WEBHOOK_SECRET、YIXU_PUBLIC_URL）。当前：API 密钥 ${secrets.stripe_secret_key ? '已配置' : '未配置'}，Webhook 签名密钥 ${secrets.stripe_webhook_secret ? '已配置' : '未配置'}，公开地址 ${secrets.public_url ? '已配置' : '未配置'}。整体状态：${secrets.payments_ready ? '可以收款' : '尚未就绪（三项齐全且公开地址是 https 才行）'}。在 Stripe 后台添加 Webhook，地址填 ${location.origin}/api/payments/stripe/webhook ，事件选 checkout.session.completed、checkout.session.async_payment_succeeded、checkout.session.expired、charge.refunded（全额退款时自动收回套餐）。这个地址必须能被 Stripe 从公网访问。`),
  h('h3', { class: 'wide' }, '存储位置'),
  field('backend', '新上传的照片放在哪里（已经上传的不会自动搬家，见部署手册的“迁移”）', h('select', { name: 'backend' }, ...[['local', '这台服务器的磁盘'], ['s3', 'S3 兼容云存储（AWS S3、阿里云 OSS、腾讯云 COS、Cloudflare R2、MinIO……）']].map(([v, l]) => h('option', { value: v, selected: s.backend === v }, l)))),
  field('s3_endpoint', '云存储地址（https://…，不含存储桶和路径）', h('input', { name: 's3_endpoint', value: s.s3_endpoint, maxlength: 200, placeholder: 'https://s3.amazonaws.com' })),
  field('s3_region', '区域', h('input', { name: 's3_region', value: s.s3_region, maxlength: 40, placeholder: 'us-east-1' })),
  field('s3_bucket', '存储桶名称', h('input', { name: 's3_bucket', value: s.s3_bucket, maxlength: 63 })),
  field('s3_prefix', '路径前缀（选填）', h('input', { name: 's3_prefix', value: s.s3_prefix, maxlength: 60, placeholder: 'yixu/' })),
  check('s3_path_style', '路径风格（存储桶在路径里：MinIO、R2、多数自建服务。AWS 虚拟主机风格请取消勾选）', s.s3_path_style),
  h('p', { class: 'muted wide' }, `访问密钥不在这里设置：服务端用 Docker secret 或环境变量提供（YIXU_S3_ACCESS_KEY_ID、YIXU_S3_SECRET_ACCESS_KEY）。当前：访问密钥 ID ${secrets.s3_access_key_id ? '已配置' : '未配置'}，私密密钥 ${secrets.s3_secret_access_key ? '已配置' : '未配置'}。${s3ready ? '云存储配置完整。' : '云存储配置还不完整。'}`),
  h('button', { class: 'wide', type: 'button', on: { click: guard(async () => { const r = await api('/api/admin/storage/test', 'POST'); toast(r.ok ? `连接正常（${r.latency_ms} 毫秒）：写入、读回、删除都成功` : `连接失败：${r.message}`) }) } }, '测试连接（先保存设置）'),
  h('button', { class: 'primary wide', type: 'submit' }, '保存设置'))
  return [h('h1', {}, '存储与设置'), h('p', { class: 'muted' }, '改动立即生效，不需要重启服务。云存储和支付的密钥不在这里设置，见部署手册。'), form]
}

// ---- audit ------------------------------------------------------------------------------------------------------
async function audit() {
  const { events } = await api('/api/admin/audit?tail=200')
  const rows = events.slice().reverse().map((e) => h('tr', {}, h('td', {}, when(e.ts)), h('td', {}, e.event), h('td', {}, Object.entries(e).filter(([k]) => !['ts', 'event'].includes(k)).map(([k, v]) => `${k}=${typeof v === 'object' ? JSON.stringify(v) : v}`).join('  '))))
  return [h('h1', {}, '最近的审计记录'), h('p', { class: 'muted' }, '只记录时间、来源、动作，不记录密码、口令和照片内容。'), h('table', {}, h('thead', {}, h('tr', {}, ...['时间', '事件', '详情'].map((t) => h('th', {}, t)))), h('tbody', {}, ...rows))]
}

async function operations() {
  const data = await api('/api/admin/operations')
  const summary = (title, queue) => h('p', {}, `${title}：${queue.count} 项 · 最老 ${Math.floor(queue.oldest_age_seconds / 60)} 分钟（${when(queue.oldest_at)}）。最多显示前 100 项。`)
  const jobRows = data.unknown_jobs.items.map((job) => h('li', {}, `${job.id} · ${job.owner} · ${job.provider_id} `,
    h('button', { on: { click: guard(async () => {
      if (job.has_remote) await api(`/api/admin/jobs/${encodeURIComponent(job.id)}/resume-status`, 'POST')
      else {
        const note = prompt('请先核对模型服务及账单。填写核对依据（至少 5 字）；此操作终结未知任务，不会重新生成。')
        if (!note) return
        const cost = prompt('实际费用（服务商使用的最小单位，整数；免费任务填 0）。')
        if (cost === null) return
        if (!/^\d+$/.test(cost) || !Number.isSafeInteger(Number(cost))) throw new Error('请输入非负整数费用。')
        if (!confirm('确认已核对原任务及费用，终结该未知任务？')) return
        await api(`/api/admin/jobs/${encodeURIComponent(job.id)}/resolve`, 'POST', { confirmed: true, note, actual_cost: Number(cost) })
      }
      await reload()
    }) } }, job.has_remote ? '恢复原任务状态查询' : '核对并终结')))
  const paymentRows = data.payments.items.map((event) => h('li', {}, `${event.id} · 订单 ${event.order_id || '待匹配'} · ${event.result || '等待处理'} · 重试 ${event.attempts} 次 `,
    event.status === 'processed' ? h('button', { on: { click: guard(async () => {
      const note = prompt('先在支付后台完成核实、退款或其他必要处理，再填写处理凭据（至少 5 字）。这里只记录处理结果，不会转账或补发权益。')
      if (!note) return
      if (!confirm('确认已完成外部处理并记录凭据？')) return
      await api(`/api/admin/operations/payments/${encodeURIComponent(event.id)}/review`, 'POST', { confirmed: true, note }); await reload()
    }) } }, '记录处理凭据') : h('span', { class: 'muted' }, '保留事件，等待订单匹配后自动重试')))
  return [h('h1', {}, '异常处理'),
    h('button', { on: { click: guard(async () => { const result = await api('/api/admin/operations/retry', 'POST'); toast(`已删除 ${result.deletions.deleted} 项，支付对账完成 ${result.payments_processed} 项；未到重试时间的文件继续等待。`); await reload() }) } }, '重试到期删除与支付对账'),
    h('h2', {}, '未知生成任务'), summary('待核对', data.unknown_jobs), h('ul', {}, ...jobRows),
    h('h2', {}, '文件删除'), summary('待删除', data.deletions), h('ul', {}, ...data.deletions.items.map((item) => h('li', {}, `${item.id} · ${item.backend} · 失败 ${item.attempts} 次 · 下次 ${when(item.retry_at)}`))),
    h('h2', {}, '支付异常'), summary('待处理', data.payments), h('p', { class: 'muted' }, '停用账号收款、金额不符及部分退款需要核实，确认前不会补发权益。'), h('ul', {}, ...paymentRows),
    h('h2', {}, '未完成上传'), summary('待上传', data.pending_uploads), h('p', { class: 'muted' }, '超过一小时的上传预留会自动清理。照片缺失或超过限制的详细提示显示在用户的云存储面板。')]
}

const VIEWS = { overview, operations, users, plans, orders, codes, settings, audit }
start()
