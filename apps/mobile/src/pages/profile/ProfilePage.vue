<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { wardrobe } from '../../stores/wardrobe'
import { adding } from '../../stores/adding'
import { renewPieces } from '../../stores/catalog'
import { ApiError, request, setToken, hasToken, validBaseUrl, MODE_LABELS, type Provider } from '../../platform/api'
import { BackupCanceled, exportBackup, selectBackup, stageRestore, type BackupProgress } from '../../platform/backup'
import { confirmAction, messageOf, notify } from '../../platform/utils'
import { chooseImages, isApp, storageEstimate } from '../../platform/media'
import { pwa, promptInstall, requestPersistence } from '../../platform/pwa'
import { downloadText } from '../../platform/files'
import { OLD_SERVER, inShell, refusedByServer } from '../../platform/shell'
import { appUpdate } from '../../platform/appUpdate'
import { holdBack } from '../../platform/back'
import { garmentsToCsv } from '../../domain/csv'
import { conditions } from '../../domain/conditions'
import { dateKey } from '../../domain/outfits'
import { formatBytes, type MediaAudit } from '../../domain/mediaAudit'
import { account, loadConfig, resetAccount, restoreSession } from '../../platform/account'
import AccountPanel from '../../components/AccountPanel.vue'
import AppIcon from '../../components/AppIcon.vue'
import AppUpdate from '../../components/AppUpdate.vue'
import AssetImage from '../../components/AssetImage.vue'
import PageBar from '../../components/PageBar.vue'
import type { IconName } from '../../components/icons'

/** `page`: the setting that is open; kept outside, so that it is still there after the user agreement took the whole screen. */
const props = withDefaults(defineProps<{ page?: string }>(), { page: '' })
const emit = defineEmits<{ 'update:page': [id: string] }>()

/* ---- a list of settings; on a phone each one is a page of its own, on a wide screen it stands beside the list ---- */
interface Page { id: string, name: string, icon: IconName, value?: string, title?: string }
const service = computed(() => wardrobe.ui.data.settings.serverUrl ? (hasToken() ? '已连接' : '缺访问口令') : '未连接')
const groups = computed<Page[][]>(() => [
  [{ id: 'service', name: '试穿服务', icon: 'server', value: service.value }, ...(account.config?.accounts ? [{ id: 'account', name: '账号与云存储', icon: 'cloud' as const, value: account.session?.username ?? '未登录' }] : []), { id: 'people', name: '本人照片', icon: 'camera', value: wardrobe.ui.data.people.length ? `${wardrobe.ui.data.people.length} 份` : '' }],
  [{ id: 'backup', name: '备份与导出', icon: 'download' }, { id: 'storage', name: '存储空间', icon: 'storage', value: usage.value && !wardrobe.ui.demo ? formatBytes(usage.value.usage) : '' }, ...(isApp() || inShell() ? [] : [{ id: 'install', name: '添加到主屏幕', icon: 'phone' as const, value: pwa.standalone || pwa.installed ? '已添加' : '' }])],
  [{ id: 'about', name: '关于衣序', icon: 'info', value: appUpdate.next ? '有新版本' : appUpdate.version }],
])
const pages = computed(() => [{ id: 'me', name: '个人资料', icon: 'user' as IconName }, ...groups.value.flat()])
const shown = computed(() => pages.value.find((item) => item.id === props.page) ?? pages.value[0]!)
/** A setting begins at its top, and the way back leads to where the list was left. */
let left = 0
const toPlace = (top: number) => { if (typeof window !== 'undefined') window.scrollTo({ top }) }
function close() { emit('update:page', ''); void nextTick(() => toPlace(left)) }
function open(id: string) { if (!props.page && typeof window !== 'undefined') left = window.scrollY; emit('update:page', id); toPlace(0) }
let release = () => {}
/** On a phone the back button leads from the setting to the list. */
watch(() => props.page, (id) => { release(); release = id && typeof window !== 'undefined' && window.innerWidth <= 760 ? holdBack(close) : () => {} }, { immediate: true })
onBeforeUnmount(() => release())

/* ---- 个人资料 ---- */
const name = ref(wardrobe.ui.data.settings.displayName), temperature = ref(String(conditions(wardrobe.ui.data.settings).temperature ?? ''))
const numbers = computed(() => { const d = wardrobe.ui.data; return [`${d.garments.filter((g) => g.collection === 'owned').length} 件衣服`, `${d.outfits.length} 套搭配`] })
function saveProfile() {
  try {
    const typed = String(temperature.value).trim(), value = Number(typed)
    if (typed && !(value >= -30 && value <= 50)) throw new Error('气温请填 -30 到 50 之间的数字，或者留空。')
    wardrobe.settings({ displayName: name.value.trim(), ...(typed ? { temperature: value, temperatureSetOn: dateKey() } : { temperatureSetOn: null }) })
    notify('已保存')
  } catch (e) { notify(messageOf(e)) }
}

/* ---- 试穿服务 ---- */
const server = ref(wardrobe.ui.data.settings.serverUrl || suggestedServer()), token = ref(''), busy = ref(false), connection = ref(''), connected = ref(false)
const abilities = ref<Array<{ name: string, ready: boolean, reason: string }>>([])
async function connect() {
  if (busy.value) return
  try {
    wardrobe.assertReal(); busy.value = true; connection.value = ''; connected.value = false; abilities.value = []
    const base = validBaseUrl(server.value)
    const changed = base !== wardrobe.ui.data.settings.serverUrl
    // A token or login from another server is never carried over. This must happen BEFORE the new token is stored: resetAccount() also clears
    // the household token, so doing it afterwards threw away the token the person had just typed (the first connection to a server always lost it).
    if (changed) resetAccount()
    wardrobe.settings({ serverUrl: base })
    if (token.value.trim()) setToken(token.value)
    // In the Android app a server from before that app is there and still gives no answer: that gets its own sentence.
    const asked = Date.now()
    try { await request('/api/health', 'GET', undefined, true) } catch (e) { if (!(e instanceof ApiError) && await refusedByServer(base, Date.now() - asked)) throw new Error(OLD_SERVER, { cause: e }); throw e }
    const accounts = await loadConfig()
    if (accounts && !account.session) await restoreSession().catch(() => false)
    if (hasToken() && !account.session) {
      const data = await request<{ providers: Provider[] }>('/api/capabilities')
      abilities.value = Object.entries(MODE_LABELS).map(([mode, label]) => {
        const offers = data.providers.flatMap((p) => p.modes).filter((m) => m.mode === mode), ready = offers.some((m) => m.available)
        return { name: label, ready, reason: ready ? '' : offers.find((m) => m.reason)?.reason ?? '' }
      })
      connection.value = '已连接'
    } else connection.value = accounts ? '已连接。可以登录账号，试穿还需要访问口令。' : '已连接，试穿还需要访问口令。'
    connected.value = true; token.value = ''
  } catch (e) { connection.value = messageOf(e) } finally { busy.value = false }
}
/** The page of a browser came from the server it will use. That of the Android app came out of the app, and the address has to be typed. */
function suggestedServer() { if (inShell() || typeof location === 'undefined' || location.port === '5173') return ''; try { return validBaseUrl(location.origin) } catch { return '' } }

/* ---- 本人照片 ---- */
async function addPerson() {
  if (busy.value) return
  busy.value = true
  try {
    wardrobe.assertReal()
    if (!await confirmAction('添加本人照片', '请确认里面是成年人，并且本人同意用来试穿。现在只存到这台设备，生成时才会发送给试穿服务。', '已同意')) return
    const asset = (await chooseImages('person-image'))[0]
    if (asset) await wardrobe.addPerson(asset, '我的试穿照片')
  } catch (e) { notify(messageOf(e)) } finally { busy.value = false }
}
async function deletePerson(id: string) {
  const video = wardrobe.ui.data.people.find((p) => p.id === id)?.kind === 'video'
  if (!await confirmAction(video ? '删除这段视频' : '删除这张照片', '从这台设备删除。已经发送到试穿服务的，要在服务里另外删除。', '删除')) return
  try { await wardrobe.deletePerson(id); notify('已删除') } catch (e) { notify(messageOf(e)) }
}

/* ---- 备份与导出 ---- */
const password = ref(''), progress = ref<{ label: string, percent: number } | null>(null)
let abort: AbortController | null = null
function backupHooks() { abort = new AbortController(); progress.value = { label: '准备中', percent: 0 }; return { signal: abort.signal, onProgress: (p: BackupProgress) => { progress.value = { label: p.label, percent: p.total ? Math.min(99, Math.round(p.done / p.total * 100)) : 0 } } } }
const cancelBackup = () => abort?.abort()
async function backup() {
  try {
    wardrobe.assertReal(); busy.value = true
    const where = await exportBackup(wardrobe.snapshot(), password.value, backupHooks())
    notify(where ? `${where}，请保存好密码` : '备份已生成，请保存好密码'); password.value = ''
  } catch (e) { notify(e instanceof BackupCanceled ? e.message : messageOf(e)) } finally { busy.value = false; progress.value = null; abort = null }
}
async function restore() {
  try {
    wardrobe.assertReal()
    if (!password.value) throw new Error('先输入这份备份的密码。')
    const file = await selectBackup()
    if (!file) return
    if (!await confirmAction('用备份替换现在的衣橱', '现在的衣服、搭配和计划会被备份里的替换，不会合并。需要的话先导出一份备份。', '替换')) return
    busy.value = true
    const staged = await stageRestore(file, password.value, backupHooks())
    try { wardrobe.restore(staged.state) } catch (e) { await staged.rollback(); throw e }
    void renewPieces() // The backup may be from before the built-in pictures changed.
    notify('衣橱已恢复'); password.value = ''
  } catch (e) { notify(e instanceof BackupCanceled ? e.message : messageOf(e)) } finally { busy.value = false; progress.value = null; abort = null }
}
async function exportCsv() { try { wardrobe.assertReal(); notify(await downloadText(`衣序衣服清单-${dateKey()}.csv`, garmentsToCsv(wardrobe.snapshot())) || '已导出表格') } catch (e) { notify(messageOf(e)) } }
function importCsv() { try { wardrobe.assertReal(); adding.sheet = 'table' } catch (e) { notify(messageOf(e)) } }

/* ---- 存储空间 ---- */
const audit = ref<MediaAudit | null>(null), usage = ref<{ usage: number, quota: number } | null>(null)
const leftovers = computed(() => audit.value ? audit.value.unused.length + audit.value.untrackedIds.length : 0)
async function refreshAudit() { try { audit.value = await wardrobe.auditMedia(); usage.value = await storageEstimate() } catch { audit.value = null } }
async function cleanup() {
  if (busy.value || !audit.value || !leftovers.value) return
  if (!await confirmAction('清理没用到的照片', `删除 ${leftovers.value} 份没有衣服在用的照片${audit.value.unusedBytes ? `，约 ${formatBytes(audit.value.unusedBytes)}` : ''}。试穿结果会保留。清理后不能恢复。`, '清理')) return
  try { wardrobe.assertReal(); busy.value = true; const result = await wardrobe.cleanupUnusedMedia(); notify(result.failed ? `清理了 ${result.removed} 份，${result.failed} 份没有成功，稍后再试` : `已清理 ${result.removed} 份`) } catch (e) { notify(messageOf(e)) } finally { busy.value = false; await refreshAudit() }
}
async function persist() { const ok = await requestPersistence(); notify(ok ? '已开启' : '浏览器没有同意，请定期备份') }
onMounted(() => { void refreshAudit(); void loadConfig().then((on) => on && !account.session ? restoreSession().catch(() => false) : false) })

/* ---- 添加到主屏幕 ---- */
const installHint = computed(() => {
  if (pwa.standalone || pwa.installed) return '已经添加，可以从桌面打开。'
  if (!pwa.secure) return '当前地址不是 HTTPS，浏览器不允许添加。请用 HTTPS 地址打开。'
  if (pwa.ios) return '在 Safari 里点分享按钮，选“添加到主屏幕”。'
  return '在浏览器菜单里选“安装应用”或“添加到主屏幕”。'
})
async function install() { const outcome = await promptInstall(); if (outcome === 'accepted') notify('已添加到主屏幕'); else if (outcome === 'unavailable') notify('请用浏览器菜单里的“添加到主屏幕”') }
</script>
<template>
  <view class="profile" :class="{ inside: page }">
    <view class="profile-list">
      <PageBar title="我的" />
      <button class="person" :class="{ active: shown.id === 'me' }" @click="open('me')">
        <view class="avatar" aria-hidden="true"><text v-if="wardrobe.ui.data.settings.displayName">{{ wardrobe.ui.data.settings.displayName.slice(0, 1) }}</text><AppIcon v-else name="userFull" :size="28" tone="faint" /></view>
        <view class="person-words"><text class="person-name">{{ wardrobe.ui.data.settings.displayName || '设置昵称' }}</text><view class="person-numbers"><text v-for="text in numbers" :key="text">{{ text }}</text></view></view>
        <AppIcon name="right" :size="18" tone="faint" />
      </button>
      <view v-for="(group, i) in groups" :key="i" class="cells"><button v-for="item in group" :key="item.id" class="cell" :class="{ active: shown.id === item.id }" :aria-current="shown.id === item.id ? 'true' : undefined" @click="open(item.id)"><AppIcon :name="item.icon" :size="22" /><view class="cell-words"><text class="cell-main">{{ item.name }}</text><text v-if="item.value" class="cell-value">{{ item.value }}</text></view><AppIcon name="right" :size="18" tone="faint" /></button></view>
    </view>

    <view class="profile-page">
      <PageBar :title="shown.name" back="我的" @back="close" />
      <view v-if="shown.id === 'me'" class="form">
        <view class="field"><text class="field-label">昵称</text><input v-model="name" class="field-input" maxlength="32" placeholder="选填" aria-label="昵称" /></view>
        <view class="field"><text class="field-label">今天的气温（℃）</text><input v-model="temperature" class="field-input" type="number" placeholder="不填就按季节判断" aria-label="今天的气温" /><text class="panel-note">只用于今天的推荐，明天自动清空。</text></view>
        <button class="primary" @click="saveProfile">保存</button>
      </view>

      <view v-else-if="shown.id === 'service'" class="form">
        <text class="panel-copy">试穿在你自己的电脑上生成。在电脑上启动服务，再把地址和口令填到这里。</text>
        <view class="field"><text class="field-label">服务地址</text><input v-model="server" class="field-input" maxlength="512" placeholder="https://" aria-label="试穿服务地址" /><text class="panel-note">手机上要填电脑的 HTTPS 地址，不能填 localhost。</text></view>
        <view class="field"><text class="field-label">访问口令</text><input v-model="token" class="field-input" password maxlength="256" :placeholder="hasToken() ? '已填写，不改就留空' : '启动服务时生成的那一串'" aria-label="服务访问口令" /><text class="panel-note">关闭页面后要重新填。云厂商的 API Key 不要填在这里。</text></view>
        <button class="primary" :disabled="busy" @click="connect">{{ busy ? '连接中' : '保存并连接' }}</button>
        <view v-if="connection" class="notice connection" :class="{ error: !connected }" role="status">{{ connection }}</view>
        <view v-if="abilities.length" class="cells inset"><view v-for="a in abilities" :key="a.name" class="cell"><view class="cell-main"><text class="line">{{ a.name }}</text><text v-if="a.reason" class="line small muted">{{ a.reason }}</text></view><text class="cell-value">{{ a.ready ? '可用' : '不可用' }}</text></view></view>
      </view>

      <AccountPanel v-else-if="shown.id === 'account'" class="form" />

      <view v-else-if="shown.id === 'people'" class="form">
        <text class="panel-copy">试穿时用的照片，只存在这台设备上。</text>
        <view class="people"><view v-for="p in wardrobe.ui.data.people" :key="p.id" class="one"><view class="one-photo daylight"><AssetImage v-if="p.kind === 'image'" :media-id="p.mediaId" :label="p.name" mode="aspectFill" small /><AppIcon v-else name="video" :size="36" tone="muted" /></view><button class="text-button small danger-text" :aria-label="`删除${p.name}`" @click="deletePerson(p.id)">删除</button></view>
          <button class="one-photo add-one daylight" :disabled="busy" aria-label="添加照片" @click="addPerson"><AppIcon name="plus" :size="28" tone="muted" /></button></view>
      </view>

      <view v-else-if="shown.id === 'backup'" class="form">
        <text class="panel-copy">{{ isApp() ? 'App 里暂时不能备份，请在浏览器版里导出。' : inShell() ? '衣服和照片只存在这台手机上。卸载衣序或清除它的数据会把它们删掉，记得定期备份。' : '衣服和照片只存在这台设备上。清理浏览器数据会把它们删掉，记得定期备份。' }}</text>
        <template v-if="!isApp()">
          <view class="field"><text class="field-label">备份密码</text><input v-model="password" class="field-input" password maxlength="128" placeholder="至少 10 个字符" aria-label="备份密码" /><text class="panel-note">备份里有私人照片，会用这个密码加密。密码忘了就打不开，也没有人能找回。</text></view>
          <view class="actions"><button class="primary" :disabled="busy || wardrobe.ui.demo" @click="backup">{{ busy ? '处理中' : '导出备份' }}</button><button class="secondary" :disabled="busy || wardrobe.ui.demo" @click="restore">从备份恢复</button></view>
          <view v-if="progress" class="notice progress"><view class="between row"><text>{{ progress.label }}</text><text class="small muted">{{ progress.percent }}%</text></view><view class="meter" role="progressbar" :aria-valuenow="progress.percent" aria-valuemin="0" aria-valuemax="100" aria-label="备份进度"><view class="meter-fill" :style="{ width: progress.percent + '%' }" /></view><button class="text-button small" aria-label="取消备份或恢复" @click="cancelBackup">取消</button></view>
          <view class="cells inset"><button class="cell" :disabled="wardrobe.ui.demo" @click="exportCsv"><view class="cell-main"><text class="line">导出表格</text><text class="line small muted">CSV，不含照片</text></view><AppIcon name="right" :size="18" tone="faint" /></button><button class="cell" :disabled="wardrobe.ui.demo" @click="importCsv"><view class="cell-main"><text class="line">导入表格</text><text class="line small muted">一次添加很多件</text></view><AppIcon name="right" :size="18" tone="faint" /></button></view>
        </template>
      </view>

      <view v-else-if="shown.id === 'storage'" class="form">
        <text v-if="wardrobe.ui.demo" class="panel-copy">示例衣橱不占空间。</text>
        <template v-else-if="audit">
          <view class="cells inset">
            <view v-if="usage" class="cell"><view class="cell-words"><text class="cell-main">已用空间</text><text class="cell-value">{{ formatBytes(usage.usage) }}，可用 {{ formatBytes(Math.max(0, usage.quota - usage.usage)) }}</text></view></view>
            <view class="cell"><view class="cell-words"><text class="cell-main">没用到的照片</text><text class="cell-value">{{ leftovers }} 份{{ audit.unusedBytes ? `，${formatBytes(audit.unusedBytes)}` : '' }}</text></view></view>
            <view v-if="!isApp() && pwa.persisted !== null" class="cell"><view class="cell-main"><text class="line">防止浏览器自动清除</text></view><text v-if="pwa.persisted" class="cell-value">已开启</text><button v-else class="secondary small" @click="persist">开启</button></view>
          </view>
          <text class="panel-note">换掉照片或删除衣服以后，旧照片可能还留着。</text>
          <button class="secondary clean" :disabled="busy || !leftovers" @click="cleanup">清理没用到的照片</button>
        </template>
        <text v-else class="panel-copy">暂时读不到存储信息。</text>
      </view>

      <view v-else-if="shown.id === 'install'" class="form">
        <text class="panel-copy">添加以后可以像 App 一样从桌面打开，没有网络也能看衣橱。</text>
        <button v-if="pwa.installable" class="primary" @click="install">添加到主屏幕</button><view v-else class="notice">{{ installHint }}</view>
        <text v-if="pwa.offlineReady" class="panel-note">离线打开已经准备好。</text>
      </view>

      <view v-else class="form">
        <AppUpdate v-if="appUpdate.version" />
        <text class="section-title">隐私</text><text class="panel-copy">不登录也能用。衣服、照片和计划存在这台设备上，只有生成试穿时，选中的图片才会发送到你自己的试穿服务。试穿失败不会改用云端服务，也不会自动付费。{{ appUpdate.version ? '每天向 GitHub 查一次有没有新版本，不带你的任何信息。' : '' }}</text>
        <text class="section-title">AI 试穿</text><text class="panel-copy">图片由模型生成，只能看搭配效果，不代表尺码、垂感和花纹。</text>
        <text class="section-title">内置款式和示例模特</text><text class="panel-copy">图片由 AI 生成，不是商品照片，也不是真人。去商店会打开京东、天猫、淘宝或亚马逊自己的页面，衣序不收佣金，也不知道你买了什么。</text>
      </view>
    </view>
  </view>
</template>
<style scoped>
.profile { display: grid; grid-template-columns: 300px minmax(0, 560px); gap: 0 56px; align-items: start; }
.profile-list { position: sticky; top: var(--pinned); }
.person { display: flex; align-items: center; gap: 14px; width: 100%; padding: 12px; border-radius: 12px; text-align: left; } .person:hover { background: var(--tile); }
.avatar { width: 56px; height: 56px; flex-shrink: 0; display: flex; align-items: center; justify-content: center; border-radius: 50%; background: var(--fill); font-size: 22px; font-weight: 600; }
.person-words { flex: 1; min-width: 0; } .person-name { display: block; font-size: 18px; font-weight: 600; line-height: 1.4; } .person-numbers { display: flex; flex-wrap: wrap; gap: 0 14px; font-size: 13px; color: var(--muted); }
.profile-list .cells { margin-top: 12px; padding-top: 12px; border-top: 1px solid var(--line); border-radius: 0; } .profile-list .cell { padding: 0 12px; border-radius: 8px; } .profile-list .cell + .cell::before { display: none; } .profile-list .cell-value { max-width: calc(120px * var(--text)); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
/* What a setting is at stands next to its name, and under it where there is no room. */
.cell-words { display: flex; flex: 1; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 0 12px; min-width: 0; } .cell-words .cell-main { flex: none; max-width: 100%; }
.active { background: var(--tile); }
.form .field { max-width: 440px; } .line { display: block; }
.inset { margin-top: 20px; background: var(--tile); } .inset .secondary { background: var(--white); }
.connection { margin: 16px 0 0; } .progress { margin: 16px 0 0; } .clean { margin-top: 14px; }
.form > .section-title { display: block; margin-top: 8px; } .form > .section-title + .panel-copy { margin-bottom: 18px; }
.people { display: flex; flex-wrap: wrap; gap: 12px; } .one { width: 112px; text-align: center; } .one-photo { display: flex; align-items: center; justify-content: center; width: 112px; height: 150px; background: var(--tile); border-radius: 8px; overflow: hidden; }
@media (max-width: 1100px) { .profile { grid-template-columns: 260px minmax(0, 1fr); gap: 0 32px; } }
@media (min-width: 761px) and (forced-colors: active) { .active { box-shadow: inset 0 0 0 2px var(--ink); } .profile-list .cells { box-shadow: none; } }
@media (max-width: 760px) {
  .profile { display: block; }
  .profile-page, .profile.inside .profile-list { display: none; }
  .profile.inside .profile-page { display: block; animation: next-page .24s cubic-bezier(.2, 0, 0, 1); }
  .profile-list { position: static; margin: 0 calc(-1 * var(--edge)) -100px; padding: 0 0 110px; min-height: 100vh; background: var(--page); }
  .profile-list :deep(.page-bar) { margin: 0; }
  .person { padding: 14px 16px 20px; border-radius: 0; background: var(--white); } .avatar { width: 60px; height: 60px; }
  .profile-list .cells { margin: 10px 12px 0; padding: 0; border: 0; border-radius: 12px; } .profile-list .cell { padding: 0 12px 0 14px; border-radius: 0; } .profile-list .cell + .cell::before { display: block; left: 48px; }
  .active { background: none; } .person.active { background: var(--white); }
  .form { padding-top: 8px; } .form .field { max-width: none; } .form > .primary { width: 100%; } .form .actions > uni-button { flex: 1; min-width: min-content; padding: 0 10px; }
}
@keyframes next-page { from { transform: translateX(30%); opacity: 0; } }
</style>
