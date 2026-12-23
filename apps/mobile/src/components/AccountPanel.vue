<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { account, applyForPlan, cancelOrder, changePassword, deleteAccount, endSession, login, payOnline, paymentReturn, priceLabel, redeemCode, refreshMe, register, resetPasswordWithCode, STATE_LABEL } from '../platform/account'
import { confirmAction, messageOf, notify } from '../platform/utils'
import { formatBytes } from '../domain/mediaAudit'
import AppIcon from './AppIcon.vue'
import VaultPanel from './VaultPanel.vue'
import ModalSheet from './ModalSheet.vue'
import UserAgreement from './UserAgreement.vue'

const mode = ref<'login' | 'register' | 'reset'>('login')
const resetCode = ref('')
const readingAgreement = ref(false)
const username = ref(''), password = ref(''), invite = ref(''), remember = ref(false), busy = ref(false)
const redeem = ref(''), oldPassword = ref(''), newPassword = ref(''), passwordOpen = ref(false), note = ref('')
const config = computed(() => account.config)
const me = computed(() => account.me)
const ent = computed(() => me.value?.entitlement)
const pending = computed(() => me.value?.orders.find((o) => o.status === 'pending'))
const percent = computed(() => ent.value && ent.value.quota_bytes ? Math.min(100, Math.round((ent.value.used_bytes / ent.value.quota_bytes) * 100)) : 0)
const ORDER = { pending: '等待管理员确认', paid: '已开通', rejected: '已拒绝', canceled: '已取消' } as const
const planLine = (days: number) => days ? `${days} 天` : '永久'
const when = (iso: string | null) => iso ? new Date(iso).toLocaleDateString('zh-CN') : '永久'

async function run(task: () => Promise<void>, done = '') {
  if (busy.value) return
  busy.value = true
  try { await task(); if (done) notify(done) } catch (e) { notify(messageOf(e)) } finally { busy.value = false }
}
const signIn = () => run(async () => { await login(username.value, password.value, remember.value); password.value = '' })
const signUp = () => run(async () => {
  await register(username.value, password.value, invite.value)
  await login(username.value, password.value, remember.value); password.value = ''; invite.value = ''
}, '账号已创建')
const doReset = () => run(async () => {
  await resetPasswordWithCode(username.value, resetCode.value, password.value)
  resetCode.value = ''; password.value = ''; mode.value = 'login'
}, '密码已重置，请用新密码登录')
const pay = async (id: string, name: string) => {
  if (!(await confirmAction('去付款', `会打开支付页面购买「${name}」，付款由支付服务商处理，衣序看不到银行卡信息。付款完成后会回到这里，套餐通常几秒内开通。`, '去付款'))) return
  await run(() => payOnline(id))
}
// After coming back from the payment page the server may need a few seconds to hear from the payment service.
let timer: ReturnType<typeof setInterval> | undefined
onMounted(() => {
  if (paymentReturn.state !== 'success') return
  let tries = 0
  timer = setInterval(() => { tries += 1; if (tries > 10 || !account.session) { clearInterval(timer); return } void refreshMe().then(() => { if (me.value?.orders.some((o) => o.status === 'paid' && o.provider === 'stripe')) clearInterval(timer) }).catch(() => clearInterval(timer)) }, 3000)
})
onBeforeUnmount(() => { if (timer) clearInterval(timer) })
const signOut = () => run(async () => { await endSession() }, '已退出登录')
const apply = (planId: string) => run(async () => { await applyForPlan(planId, note.value); note.value = '' }, '申请已提交，等待管理员确认')
const cancel = async (id: string) => { if (await confirmAction('取消申请', '取消后可以重新申请。', '取消申请')) await run(() => cancelOrder(id), '已取消') }
const useCode = () => run(async () => { await redeemCode(redeem.value); redeem.value = '' }, '兑换成功')
const savePassword = () => run(async () => { await changePassword(oldPassword.value, newPassword.value); oldPassword.value = ''; newPassword.value = ''; passwordOpen.value = false }, '密码已修改，其他设备上的登录已退出')
const reload = () => run(async () => { await refreshMe() })
const deleting = ref(false), deletePassword = ref('')
const removeAccount = async () => {
  if (!(await confirmAction('删除账号', '会永久删除这个账号和服务器上的全部照片、衣橱数据，无法恢复。尚未下载到本机的照片也会丢失，请先导出完整备份，或在云存储中停止同步并保存本机副本。', '永久删除'))) return
  await run(async () => { const result = await deleteAccount(deletePassword.value); deletePassword.value = ''; deleting.value = false; notify(result.pending ? '账号已停用，剩余文件正在后台删除' : '账号已删除') })
}
</script>
<template>
  <view v-if="config && config.accounts" class="panel profile-section account-panel">
    <view class="row"><AppIcon name="user" color="#344B9B" /><text class="section-title">账号与云存储</text></view>

    <view v-if="paymentReturn.state === 'success'" class="notice">付款已提交。支付服务商确认后套餐会自动开通，通常几秒钟；{{ account.session ? '这里会自动刷新。' : '请登录后查看。' }}</view>
    <view v-else-if="paymentReturn.state === 'canceled'" class="notice warning">你取消了付款，没有扣款。</view>

    <template v-if="!account.session">
      <text v-if="mode !== 'reset'" class="profile-copy">登录你在这台服务上的账号。{{ config.storage.enabled ? '开通套餐后，照片和衣橱可以加密保存到服务器。' : '云存储由管理员开启，目前还没有开启。' }}</text>
      <view v-if="mode === 'reset'">
        <text class="profile-copy reset-copy">忘记密码：向管理员要一个一次性重置码（1 小时内有效、只能用一次），再在这里设置新密码。重置密码不影响“存储密码”，存储密码丢了管理员也无法找回。</text>
        <view class="field"><text class="field-label">用户名</text><input v-model="username" class="field-input" maxlength="64" aria-label="重置用户名" /></view>
        <view class="field"><text class="field-label">重置码</text><input v-model="resetCode" class="field-input" maxlength="64" placeholder="XXXX-XXXX-XXXX" aria-label="重置码" /></view>
        <view class="field"><text class="field-label">新密码（至少 10 个字符）</text><input v-model="password" class="field-input" password maxlength="256" autocomplete="new-password" aria-label="新密码（重置）" @confirm="doReset" /></view>
        <button class="primary" :disabled="busy || !username || resetCode.trim().length < 4 || password.length < 10" @click="doReset">{{ busy ? '处理中…' : '设置新密码' }}</button>
        <button class="text-button small" :disabled="busy" @click="mode = 'login'">返回登录</button>
      </view>
      <template v-else>
      <view v-if="config.registration !== 'closed'" class="chips mode-chips"><button class="chip" :class="{ selected: mode === 'login' }" @click="mode = 'login'">登录</button><button class="chip" :class="{ selected: mode === 'register' }" @click="mode = 'register'">注册</button></view>
      <view class="field"><text class="field-label">用户名</text><input v-model="username" class="field-input" maxlength="64" autocomplete="username" aria-label="账号用户名" /></view>
      <view class="field"><text class="field-label">{{ mode === 'register' ? '密码（至少 10 个字符）' : '密码' }}</text><input v-model="password" class="field-input" password maxlength="256" autocomplete="current-password" aria-label="账号密码" @confirm="mode === 'login' ? signIn() : signUp()" /></view>
      <view v-if="mode === 'register' && config.registration === 'invite'" class="field"><text class="field-label">邀请码</text><input v-model="invite" class="field-input" maxlength="64" aria-label="邀请码" /></view>
      <label v-if="mode === 'login'" class="remember"><checkbox :checked="remember" @click="remember = !remember" />保持登录（登录凭证保存在这台设备上，可随时退出）</label>
      <button class="primary" :disabled="busy || !username || !password" @click="mode === 'login' ? signIn() : signUp()">{{ busy ? '处理中…' : mode === 'login' ? '登录' : '注册并登录' }}</button>
      <text v-if="config.registration === 'closed'" class="small muted note">目前不开放注册，账号由管理员创建。</text>
      <button v-if="mode === 'login'" class="text-button small" :disabled="busy" @click="mode = 'reset'">忘记密码？</button>
      </template>
    </template>

    <template v-else-if="me">
      <view class="between row who"><text class="account-name">{{ account.session.username }}</text><button class="text-button small" :disabled="busy" @click="signOut">退出登录</button></view>
      <button class="text-button small" @click="readingAgreement = true">查看用户协议</button>
      <ModalSheet v-if="readingAgreement && account.agreement" title="衣序用户协议" @close="readingAgreement = false"><UserAgreement :agreement="account.agreement" /></ModalSheet>
      <view v-if="ent" class="plan-card">
        <view class="between row"><text class="plan-state">{{ STATE_LABEL[ent.state] }}</text><button class="text-button small" :disabled="busy" @click="reload">刷新</button></view>
        <text v-if="ent.plan" class="small muted">{{ ent.plan.name }} · 到期 {{ when(ent.plan_expires_at) }}<template v-if="ent.grace_ends_at"> · 宽限到 {{ when(ent.grace_ends_at) }}</template></text>
        <template v-if="ent.storage_enabled">
          <view class="meter" role="progressbar" :aria-valuenow="percent" aria-valuemin="0" aria-valuemax="100" aria-label="云存储已用比例"><view class="meter-fill" :style="{ width: percent + '%' }" /></view>
          <text class="small muted">已用 {{ formatBytes(ent.used_bytes) }} / {{ formatBytes(ent.quota_bytes) }}</text>
        </template>
      </view>

      <template v-if="config.storage.enabled">
        <text class="small block-title">{{ ent && ent.plan ? '续费或更换套餐' : '开通套餐' }}</text>
        <view v-if="!config.plans.length" class="small muted">管理员还没有上架套餐。</view>
        <view v-for="p in config.plans" :key="p.id" class="plan-row">
          <view class="plan-info"><text class="plan-name">{{ p.name }}</text><text class="small muted">{{ formatBytes(p.quota_bytes) }} · {{ planLine(p.duration_days) }}{{ p.price_text ? ' · ' + p.price_text : '' }}</text><text v-if="p.description" class="small muted">{{ p.description }}</text></view>
          <view class="plan-actions"><button v-if="config.payments?.enabled && p.payable_online" class="primary" :disabled="busy" :aria-label="`在线支付${p.name}`" @click="pay(p.id, p.name)">在线支付 {{ priceLabel(p) }}</button>
            <button class="secondary" :disabled="busy || !!pending" :aria-label="`申请开通${p.name}`" @click="apply(p.id)">申请开通</button></view>
        </view>
        <view v-if="config.plans.length && !pending" class="field"><text class="field-label">给管理员的留言（选填，比如付款方式或时间）</text><input v-model="note" class="field-input" maxlength="300" aria-label="申请留言" /></view>
        <view v-if="pending" class="notice warning">{{ pending.provider === 'stripe' ? '你有一笔在线付款还没有完成：' + pending.plan_name + '。如果已经付款，请稍等几秒再刷新；也可以重新点“在线支付”。' : '你有一个申请正在等待管理员确认：' + pending.plan_name + '。付款在衣序之外完成，管理员确认收到后会开通。' }}<button class="text-button small" :disabled="busy" @click="cancel(pending.id)">取消申请</button></view>

        <view class="field redeem-field"><text class="field-label">有兑换码？</text><view class="redeem-row"><input v-model="redeem" class="field-input" maxlength="64" placeholder="XXXX-XXXX-XXXX" aria-label="兑换码" /><button class="secondary" :disabled="busy || redeem.trim().length < 4" @click="useCode">兑换</button></view></view>
        <view v-if="me && me.orders.length" class="orders"><text class="small block-title">最近的申请与开通</text><view v-for="o in me.orders.slice(0, 5)" :key="o.id" class="order-line"><text class="small">{{ o.plan_name }}</text><text class="small muted">{{ o.refunded_at ? '已退款' : o.snapshot_legacy ? '历史权益需管理员核对' : ORDER[o.status] }} · {{ new Date(o.created_at).toLocaleDateString('zh-CN') }}</text></view></view>
      </template>
      <text v-else class="small muted note">管理员还没有开启云存储。账号可以先登录，开启后这里会出现套餐。</text>
      <VaultPanel v-if="config.storage.enabled" />

      <button class="text-button" :disabled="busy" @click="passwordOpen = !passwordOpen">{{ passwordOpen ? '收起' : '修改登录密码' }}</button>
      <template v-if="passwordOpen">
        <view class="field"><text class="field-label">当前密码</text><input v-model="oldPassword" class="field-input" password maxlength="256" aria-label="当前密码" /></view>
        <view class="field"><text class="field-label">新密码（至少 10 个字符）</text><input v-model="newPassword" class="field-input" password maxlength="256" aria-label="新密码" /></view>
        <button class="secondary" :disabled="busy || !oldPassword || newPassword.length < 10" @click="savePassword">保存新密码</button>
      </template>
      <view class="delete-zone"><button class="text-button small danger-text" :disabled="busy" @click="deleting = !deleting">{{ deleting ? '取消' : '删除账号…' }}</button>
        <template v-if="deleting"><view class="field"><text class="field-label">输入登录密码确认删除</text><input v-model="deletePassword" class="field-input" password maxlength="256" aria-label="删除账号确认密码" /></view><button class="secondary" :disabled="busy || !deletePassword" @click="removeAccount">永久删除账号和云端数据</button></template></view>
    </template>
  </view>
</template>
<style scoped>
.account-panel .profile-copy { margin-bottom: 14px; }
.mode-chips { margin-bottom: 8px; }
.reset-copy { display: block; margin-bottom: 14px; line-height: 1.8; }
.remember { display: flex; align-items: center; gap: 8px; font-size: 12px; color: var(--muted); margin: 12px 0 4px; line-height: 1.6; }
.note { display: block; margin-top: 12px; line-height: 1.8; }
.who { margin: 14px 0 12px; }
.account-name { font-size: 16px; font-weight: 600; }
.plan-card { background: #f4f6fb; border-radius: 10px; padding: 14px 16px; margin-bottom: 16px; }
.plan-state { font-size: 14px; font-weight: 600; color: var(--accent); }
.meter { height: 8px; background: #e1e6f0; border-radius: 4px; overflow: hidden; margin: 12px 0 6px; }
.meter-fill { height: 100%; background: var(--accent); border-radius: 4px; }
.block-title { display: block; font-weight: 600; margin: 8px 0 6px; }
.plan-row { display: flex; align-items: center; justify-content: space-between; gap: 12px; padding: 11px 0; border-top: 1px solid var(--line); }
.plan-actions { display: flex; flex-direction: column; gap: 6px; align-items: stretch; }
.plan-info { min-width: 0; } .plan-name { display: block; font-size: 14px; font-weight: 600; } .plan-info .small { display: block; }
.redeem-field { margin-top: 14px; } .redeem-row { display: flex; gap: 8px; } .redeem-row .field-input { flex: 1; }
.delete-zone { margin-top: 16px; border-top: 1px dashed var(--line); padding-top: 8px; } .danger-text { color: var(--danger); }
.orders { margin-top: 14px; } .order-line { display: flex; justify-content: space-between; gap: 8px; padding: 6px 0; border-top: 1px solid var(--line); }
</style>
