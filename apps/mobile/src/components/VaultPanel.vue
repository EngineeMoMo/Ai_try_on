<script setup lang="ts">
import { computed, ref } from 'vue'
import { account } from '../platform/account'
import { acknowledgeRecoveryCode, changeStoragePassword, lockVault, setupVault, stopSync, syncNow, unlockWithPassword, unlockWithRecovery, vault, type SyncStatus } from '../platform/vaultSync'
import { confirmAction, messageOf, notify } from '../platform/utils'
import ConflictSheet from './ConflictSheet.vue'
import ModalSheet from './ModalSheet.vue'

const password = ref(''), again = ref(''), recovery = ref(''), remember = ref(false), useRecovery = ref(false), busy = ref(false)
const oldPassword = ref(''), newPassword = ref(''), changing = ref(false), saved = ref(false)

const LABEL: Record<SyncStatus, string> = { unavailable: '不可用', 'needs-setup': '还没开启', locked: '已锁定', idle: '已同步', partial: '同步未完成', syncing: '正在同步…', offline: '离线（联网后自动同步）', conflict: '需要你选择', quota: '云存储空间已满', readonly: '套餐已过期（只读）', error: '同步出错' }
const tone = computed(() => ({ idle: 'ok', partial: 'warn', syncing: '', locked: '', 'needs-setup': '', unavailable: '', offline: 'warn', conflict: 'warn', quota: 'bad', readonly: 'warn', error: 'bad' } as Record<SyncStatus, string>)[vault.status])
const lastSync = computed(() => vault.lastSyncAt ? new Date(vault.lastSyncAt).toLocaleString('zh-CN', { hour12: false }) : '还没有同步过')
const canSetup = computed(() => password.value.length >= 10 && password.value === again.value)

async function run(task: () => Promise<void>, done = '') {
  if (busy.value) return
  busy.value = true
  try { await task(); if (done) notify(done) } catch (e) { notify(messageOf(e)) } finally { busy.value = false }
}
const setup = () => run(async () => { await setupVault(password.value, remember.value); password.value = ''; again.value = '' })
const unlock = () => run(async () => {
  if (useRecovery.value) await unlockWithRecovery(recovery.value, remember.value)
  else await unlockWithPassword(password.value, remember.value)
  password.value = ''; recovery.value = ''
}, '已解锁')
const syncHere = () => run(async () => { await syncNow() })
const lock = () => { lockVault(); notify('已锁定') }
const savePassword = () => run(async () => { await changeStoragePassword(oldPassword.value, newPassword.value); oldPassword.value = ''; newPassword.value = ''; changing.value = false }, '存储密码已修改。其他设备下次要用新密码解锁')
async function stop(deleteCloud: boolean) {
  const ok = deleteCloud
    ? await confirmAction('删除云端的数据', '会先下载并检查本机衣橱的全部照片副本，再永久删除服务器上的照片、衣橱数据和存储密码。缺图、空间不足或云端更新时会停止删除。', '永久删除')
    : await confirmAction('停止这台设备的同步', '会先保存完整的本机照片副本，再停止上传和下载。云端数据会保留；缺图时需要先解锁并恢复照片。', '停止同步')
  if (ok) await run(async () => { await stopSync(deleteCloud); notify(vault.message) })
}
async function copyCode() { try { await navigator.clipboard.writeText(vault.recoveryCode); notify('已复制') } catch { notify('复制失败，请手动选中抄写') } }
function downloadCode() {
  const url = URL.createObjectURL(new Blob([`衣序云存储恢复码\n${vault.recoveryCode}\n\n忘记存储密码时，用它可以解锁云端的数据。请离线保管，不要和备份文件放在一起。\n`], { type: 'text/plain;charset=utf-8' }))
  const link = document.createElement('a'); link.href = url; link.download = '衣序恢复码.txt'; link.click(); setTimeout(() => URL.revokeObjectURL(url), 30000)
}
const done = () => { acknowledgeRecoveryCode(); saved.value = false }
</script>
<template>
  <view class="vault">
    <text class="block-title">云存储同步</text>
    <text class="small muted explain">照片和衣橱数据会在这台设备上加密后再上传，服务器和管理员看不到内容。解锁用的“存储密码”只有你知道。</text>

    <template v-if="vault.status === 'unavailable'"><text class="small muted">{{ vault.message || '云存储现在不可用。' }}</text></template>

    <template v-else-if="vault.status === 'needs-setup'">
      <view v-if="!account.me?.entitlement.can_write" class="notice warning">开通套餐后才能开启云存储同步。</view>
      <template v-else>
        <view class="notice">先给云存储设一个<b>存储密码</b>（至少 10 个字符，和登录密码不同更安全）。<b>忘记它又丢了恢复码，云端的数据就再也打不开</b>，没有人能帮你找回。</view>
        <view class="field"><text class="field-label">存储密码</text><input v-model="password" class="field-input" password maxlength="256" aria-label="存储密码" /></view>
        <view class="field"><text class="field-label">再输入一次</text><input v-model="again" class="field-input" password maxlength="256" aria-label="确认存储密码" /></view>
        <label class="remember"><checkbox :checked="remember" @click="remember = !remember" />在这台设备上记住（下次不用重新输入；只在这台设备上保存）</label>
        <button class="primary" :disabled="busy || !canSetup" @click="setup">{{ busy ? '处理中…' : '开启并开始同步' }}</button>
      </template>
    </template>

    <template v-else-if="vault.status === 'locked'">
      <text class="small muted">{{ vault.message }}</text>
      <view v-if="!useRecovery" class="field"><text class="field-label">存储密码</text><input v-model="password" class="field-input" password maxlength="256" aria-label="存储密码" @confirm="unlock" /></view>
      <view v-else class="field"><text class="field-label">恢复码（XXXXXXXX-… 共 64 个字符）</text><input v-model="recovery" class="field-input" maxlength="100" aria-label="恢复码" @confirm="unlock" /></view>
      <label class="remember"><checkbox :checked="remember" @click="remember = !remember" />在这台设备上记住</label>
      <view class="actions"><button class="primary" :disabled="busy || (useRecovery ? recovery.length < 16 : !password)" @click="unlock">{{ busy ? '处理中…' : '解锁并同步' }}</button><button class="text-button" @click="useRecovery = !useRecovery">{{ useRecovery ? '用存储密码' : '忘记密码？用恢复码' }}</button></view>
      <button class="text-button small" :disabled="busy" @click="stop(false)">这台设备不使用云存储</button>
    </template>

    <template v-else>
      <view class="status-line"><text class="pill" :class="tone">{{ LABEL[vault.status] }}</text><text class="small muted">上次完整同步：{{ lastSync }}</text></view>
      <text v-if="vault.message && vault.status !== 'idle'" class="small status-msg" role="status">{{ vault.message }}</text>
      <text v-if="vault.uploading" class="small muted">还有 {{ vault.uploading }} 张照片待上传…</text>
      <text v-if="vault.skipped" class="small muted">有 {{ vault.skipped }} 张照片超过服务器的大小限制，没有上传（仍保存在这台设备上）。</text>
      <view class="actions"><button class="secondary" :disabled="busy || vault.status === 'syncing'" @click="syncHere">立即同步</button><button class="text-button" @click="lock">锁定</button><button class="text-button" @click="changing = !changing">{{ changing ? '收起' : '修改存储密码' }}</button></view>
      <template v-if="changing">
        <view class="field"><text class="field-label">当前存储密码</text><input v-model="oldPassword" class="field-input" password maxlength="256" aria-label="当前存储密码" /></view>
        <view class="field"><text class="field-label">新的存储密码（至少 10 个字符）</text><input v-model="newPassword" class="field-input" password maxlength="256" aria-label="新的存储密码" /></view>
        <button class="secondary" :disabled="busy || !oldPassword || newPassword.length < 10" @click="savePassword">保存新密码</button>
      </template>
      <view class="actions danger-zone"><button class="text-button small" :disabled="busy" @click="stop(false)">这台设备停止同步</button><button class="text-button small danger-text" :disabled="busy" @click="stop(true)">删除云端的全部数据</button></view>
    </template>

    <ConflictSheet v-if="vault.conflict" />
    <ModalSheet v-if="vault.recoveryCode" title="请保存你的恢复码" @close="() => undefined">
      <view class="notice warning">这是<b>唯一一次</b>显示。忘记存储密码时，只有它能打开云端的数据。请抄写或下载后离线保管，不要和备份文件放在一起。</view>
      <text class="recovery-code" selectable user-select aria-label="恢复码">{{ vault.recoveryCode }}</text>
      <view class="actions"><button class="secondary" @click="copyCode">复制</button><button class="secondary" @click="downloadCode">下载为文本</button></view>
      <label class="remember"><checkbox :checked="saved" @click="saved = !saved" />我已经把恢复码保存好了</label>
      <template #footer><button class="primary" :disabled="!saved" @click="done">完成</button></template>
    </ModalSheet>
  </view>
</template>
<style scoped>
.vault { margin-top: 18px; padding-top: 16px; border-top: 1px solid var(--line); }
.block-title { display: block; font-weight: 600; margin-bottom: 6px; }
.explain { display: block; line-height: 1.8; margin-bottom: 12px; }
.remember { display: flex; align-items: center; gap: 8px; font-size: 12px; color: var(--muted); margin: 12px 0 4px; line-height: 1.6; }
.status-line { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; margin-bottom: 8px; }
.pill.ok { background: #dff2ec; color: var(--success); } .pill.warn { background: #fff4de; color: #80612e; } .pill.bad { background: #fbe3e7; color: var(--danger); }
.status-msg { display: block; margin: 4px 0 8px; line-height: 1.7; }
.actions { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; margin-top: 10px; }
.danger-zone { margin-top: 18px; border-top: 1px dashed var(--line); padding-top: 8px; }
.danger-text { color: var(--danger); }
.recovery-code { display: block; font-family: ui-monospace, Consolas, monospace; font-size: 15px; line-height: 2; letter-spacing: .5px; background: #f1f4fa; border-radius: 8px; padding: 14px; margin: 14px 0; word-break: break-all; user-select: all; }
</style>
