<script setup lang="ts">
import { computed, nextTick, onMounted, reactive, ref, watch } from 'vue'
import { onBackPress } from '@dcloudio/uni-app'
import { wardrobe } from '../../stores/wardrobe'
import type { Outfit } from '../../domain/schema'
import { closeTop } from '../../platform/back'
import { ride } from '../../platform/motion'
import { notify, messageOf } from '../../platform/utils'
import { adding } from '../../stores/adding'
import { renewPieces } from '../../stores/catalog'
import { addToStudio, openInStudio } from '../../stores/studio'
import { fittingView, freshView, places, wardrobeView } from '../../stores/views'
import { isCatalogId } from '../../domain/catalog'
import { account, loadConfig, paymentReturn, restoreSession, takePaymentReturn } from '../../platform/account'
import { vault, wireVault } from '../../platform/vaultSync'
import { network, OFFLINE_TEXT, watchNetwork } from '../../platform/network'
import { appUpdate, getUpdate, putOffUpdate, updateNotice, watchAppUpdate } from '../../platform/appUpdate'
import { loadUpdate, pwa } from '../../platform/pwa'
import type { IconName } from '../../components/icons'
import AppIcon from '../../components/AppIcon.vue'
import BrandMark from '../../components/BrandMark.vue'
import CsvImportSheet from '../../components/CsvImportSheet.vue'
import GarmentEditor from '../../components/GarmentEditor.vue'
import GarmentView from '../../components/GarmentView.vue'
import LinkSheet from '../../components/LinkSheet.vue'
import SaveLookSheet from '../../components/SaveLookSheet.vue'
import ScheduleSheet from '../../components/ScheduleSheet.vue'
import UndoBar from '../../components/UndoBar.vue'
import UserAgreement from '../../components/UserAgreement.vue'
import BrowsePage from '../browse/BrowsePage.vue'
import FittingPage from '../fitting/FittingPage.vue'
import PlannerPage from '../planner/PlannerPage.vue'
import ProfilePage from '../profile/ProfilePage.vue'
import StudioPage from '../studio/StudioPage.vue'
import TodayPage from '../today/TodayPage.vue'
import WardrobePage from '../wardrobe/WardrobePage.vue'

interface Tab { id: string, name: string, icon: IconName, on: IconName }
const tabs: Tab[] = [
  { id: 'today', name: '今天', icon: 'home', on: 'homeFull' }, { id: 'wardrobe', name: '衣橱', icon: 'hanger', on: 'hangerFull' }, { id: 'fitting', name: '试衣间', icon: 'shirt', on: 'shirtFull' },
  { id: 'browse', name: '挑衣服', icon: 'bag', on: 'bagFull' }, { id: 'planner', name: '计划', icon: 'calendar', on: 'calendarFull' }, { id: 'profile', name: '我的', icon: 'user', on: 'userFull' },
]
/** Five places fit at the bottom of a phone. The calendar is one step into 今天 there. */
const phoneTabs = tabs.filter((item) => item.id !== 'planner')
const tab = ref('today')
const phoneTab = computed(() => tab.value === 'planner' ? 'today' : tab.value)
const plannerDay = ref(''), profilePage = ref(''), fittingMode = ref<'studio' | 'ai'>('studio')
/** What lies over the page: one piece to look at (with its neighbours), its form, a look to be saved, a look to be planned. */
const viewing = ref<{ id: string, list: string[] } | null>(null), editing = ref(''), composing = ref<string[] | null>(null), scheduling = ref<{ id: string, day: string } | null>(null)

onMounted(() => { watchNetwork(); watchAppUpdate(); takePaymentReturn(); if (paymentReturn.state) { tab.value = 'profile'; profilePage.value = 'account' } wireVault(); void wardrobe.initialize().then(async () => { renew(); if (await loadConfig()) await restoreSession().catch(() => false) }) })
/** Better pictures for built-in pieces that were kept before: at the start, and when it may have had to wait, after a look into the cloud or once this build hands out its own files. */
const renew = () => { void renewPieces() }
watch([() => vault.lastSyncAt, () => pwa.takeovers], renew)
onBackPress(() => closeTop())

/**
 * How high the notices at the top are. Their words take two lines where the screen is narrow or the letters are large; what counts its place
 * from them would else be wrong by a line.
 */
const notices = reactive({ offline: 36, demo: 44, update: 44 })
function measured(name: keyof typeof notices) {
  let watcher: ResizeObserver | undefined
  return (one: unknown) => {
    watcher?.disconnect()
    const notice = (one as { $el?: HTMLElement } | null)?.$el
    if (!notice || typeof ResizeObserver === 'undefined') return
    // The room for the clock of the phone is not counted: the page takes it back (app.css).
    watcher = new ResizeObserver(() => { notices[name] = Math.round(notice.offsetHeight + (Number.parseFloat(getComputedStyle(notice).marginBottom) || 0)) })
    watcher.observe(notice)
  }
}
const seen = { offline: measured('offline'), demo: measured('demo'), update: measured('update') }

/** “有新版本”: of the web version, which a fresh load brings, or of the Android app. Where the app's version is shown anyway the notice is not needed. */
const news = computed(() => pwa.update || updateNotice.value && !(tab.value === 'profile' && profilePage.value === 'about'))

const toTop = (behavior: ScrollBehavior) => { if (typeof window !== 'undefined') window.scrollTo({ top: 0, behavior }) }
/**
 * A link inside the app opens the page afresh and at its beginning. The tabs (and the way back from the calendar)
 * bring one back to where one was: the page finds its search and filters again (stores/views) and is scrolled
 * to the place it was left at.
 */
function navigate(value: string, back = false) {
  const to = value === 'wishlist' ? 'wardrobe' : value === 'service' ? 'profile' : value
  if (typeof window !== 'undefined') places[tab.value] = window.scrollY
  viewing.value = null; plannerDay.value = ''; profilePage.value = value === 'service' ? 'service' : ''
  // The fitting tab holds the stage as well, which keeps its look: only “试穿这件” starts the try-on afresh.
  if (!back && to !== 'fitting') { freshView(to); if (value === 'wishlist') wardrobeView.collection = 'wishlist' }
  tab.value = to
  const top = back ? places[to] ?? 0 : 0
  if (top) void nextTick(() => { if (tab.value === to) window.scrollTo({ top, behavior: 'instant' }) }); else toTop('instant')
}
/** The tab one is on already brings the page back to its beginning. */
function pressTab(id: string) { if (tab.value !== id) navigate(id, true); else { profilePage.value = ''; toTop(ride()) } }
const schedule = (id: string, day = '') => { scheduling.value = { id, day } }
const planDay = (day: string) => { navigate('planner'); plannerDay.value = day }
const open = (id: string, list: string[] = []) => { viewing.value = { id, list } }
const edit = (id: string) => { viewing.value = null; editing.value = id }
function toStudio(change: () => void) { change(); fittingMode.value = 'studio'; navigate('fitting') }
const studioWith = (ids: string[]) => toStudio(() => openInStudio(ids))
const studioAdd = (id: string) => toStudio(() => addToStudio(id))
function studioOutfit(id: string) { const outfit = wardrobe.ui.data.outfits.find((o) => o.id === id); if (outfit) toStudio(() => openInStudio(outfit.garmentIds, outfit)) }
function fitting(id: string) { freshView('fitting'); fittingView.picked = [id]; fittingView.source = isCatalogId(id) ? 'catalog' : 'mine'; fittingMode.value = 'ai'; navigate('fitting') }
function saveOutfit(name: string, occasion: Outfit['occasion'], next: string) {
  try { const outfit = wardrobe.createOutfit(composing.value ?? [], name, occasion); composing.value = null; notify('搭配已保存'); if (next === 'plan') schedule(outfit.id) } catch (e) { notify(messageOf(e)) }
}
function updateApp() { navigate('profile'); profilePage.value = 'about'; void getUpdate() }
function added(id: string) { adding.sheet = ''; if (id) { if (tab.value === 'today') navigate('wardrobe'); editing.value = id } }
</script>
<template>
  <UserAgreement v-if="account.session && account.agreement && !account.agreement.accepted_at" :key="account.session.token + account.agreement.version" :agreement="account.agreement" :username="account.session.username" />
  <view v-else class="app-shell" :style="{ '--banner': `${(wardrobe.ui.demo ? notices.demo : 0) + (news ? notices.update : 0) + (network.online ? 0 : notices.offline)}px`, '--pinned': `${news ? notices.update : 0}px` }">
    <view class="side">
      <button class="brand" aria-label="衣序，回到今天" @click="pressTab('today')"><view class="brand-wide"><BrandMark /></view><view class="brand-small"><BrandMark mark :height="40" /></view></button>
      <view class="main-nav"><button v-for="item in tabs" :key="item.id" class="nav-item" :class="{ active: tab === item.id }" :aria-current="tab === item.id ? 'page' : undefined" @click="pressTab(item.id)"><AppIcon :name="tab === item.id ? item.on : item.icon" /><text>{{ item.name }}</text></button></view>
    </view>
    <view class="workspace">
      <view v-if="!network.online" :ref="seen.offline" class="offline-banner" role="status"><text>{{ OFFLINE_TEXT }}</text></view>
      <view v-if="wardrobe.ui.demo" :ref="seen.demo" class="demo-banner"><text>这是示例衣橱，改动不会保存</text><button class="reach" @click="wardrobe.endDemo()">退出示例</button></view>
      <view v-if="news" :ref="seen.update" class="update-banner" role="status">
        <template v-if="pwa.update"><text>有新版本</text><button class="reach" @click="loadUpdate()">刷新</button></template>
        <template v-else><text>有新版本 {{ appUpdate.next }}</text><view class="choices"><button class="reach plain" @click="putOffUpdate()">稍后</button><button class="reach" @click="updateApp()">更新</button></view></template>
      </view>
      <view class="main">
        <view v-if="!wardrobe.ui.initialized" class="opening" role="status" aria-busy="true" aria-label="正在打开衣橱">
          <view class="opening-bar"><view class="bone opening-title" /></view>
          <view class="opening-grid">
            <view class="bone opening-look" />
            <view class="opening-pieces"><view v-for="n in 3" :key="n" class="opening-piece"><view class="bone opening-thumb" /><view class="opening-words"><view class="bone opening-line" /><view class="bone opening-line short" /></view></view></view>
          </view>
        </view>
        <view v-else-if="wardrobe.ui.loadingError" class="notice error first-notice">{{ wardrobe.ui.loadingError }}</view>
        <template v-else>
          <view v-if="wardrobe.ui.notice" class="notice warning first-notice">{{ wardrobe.ui.notice }}</view>
          <TodayPage v-if="tab === 'today'" @navigate="navigate" @open="open" @added="added" @studio="studioWith" @schedule="schedule" @plan="planDay" />
          <WardrobePage v-else-if="tab === 'wardrobe'" @open="open" @added="added" @compose="composing = $event" @studio="studioWith" @navigate="navigate" />
          <template v-else-if="tab === 'fitting'">
            <StudioPage v-if="fittingMode === 'studio'" @mode="fittingMode = $event" @open="open" @schedule="schedule" @navigate="navigate" />
            <FittingPage v-else @mode="fittingMode = $event" @navigate="navigate" />
          </template>
          <BrowsePage v-else-if="tab === 'browse'" @open="open" @added="added" @navigate="navigate" />
          <PlannerPage v-else-if="tab === 'planner'" :key="plannerDay" :initial-date="plannerDay" @navigate="(to: string) => navigate(to, to === 'today')" @schedule="schedule" @studio="studioOutfit" />
          <ProfilePage v-else v-model:page="profilePage" />
        </template>
      </view>
    </view>
    <view class="bottom-nav"><button v-for="item in phoneTabs" :key="item.id" :class="{ active: phoneTab === item.id }" :aria-label="item.name" :aria-current="phoneTab === item.id ? 'page' : undefined" @click="pressTab(item.id)"><AppIcon :name="phoneTab === item.id ? item.on : item.icon" :tone="phoneTab === item.id ? 'ink' : 'muted'" /><text>{{ item.name }}</text></button></view>

    <GarmentView v-if="viewing" :id="viewing.id" :list="viewing.list" @close="viewing = null" @edit="edit" @studio="studioAdd" @fitting="fitting" @outfit="studioOutfit" />
    <GarmentEditor v-if="editing && wardrobe.ui.data.garments.some((g) => g.id === editing)" :id="editing" @close="editing = ''" />
    <SaveLookSheet v-if="composing" :garment-ids="composing" @close="composing = null" @save="saveOutfit" />
    <ScheduleSheet v-if="scheduling" :outfit-id="scheduling.id" :day="scheduling.day" @close="scheduling = null" @done="(day) => { scheduling = null; planDay(day) }" />
    <LinkSheet v-if="adding.sheet === 'link'" @close="adding.sheet = ''" @added="added" />
    <CsvImportSheet v-if="adding.sheet === 'table'" @close="adding.sheet = ''" />
    <UndoBar :free="tab !== 'fitting' ? '' : fittingMode === 'studio' ? 'left' : 'button'" />
  </view>
</template>
<style scoped>
.first-notice { margin-top: 16px; }
/* While the wardrobe is being read: grey blocks where the first page is about to stand, so nothing jumps when it comes. */
.bone { background: var(--tile); border-radius: 6px; }
.opening-bar { display: flex; align-items: center; min-height: var(--bar); }
.opening-title { width: 148px; height: 28px; }
.opening-grid { display: grid; grid-template-columns: minmax(0, 56fr) minmax(0, 44fr); gap: 0 36px; align-items: start; padding-top: 50px; }
.opening-look { aspect-ratio: 1.12; border-radius: 12px; }
.opening-piece { display: flex; align-items: center; gap: 14px; padding: 6px 0; }
.opening-thumb { width: 54px; height: 64px; flex-shrink: 0; }
.opening-line { width: 120px; height: 14px; border-radius: 4px; } .opening-line.short { width: 56px; margin-top: 10px; }
@media (max-width: 1000px) { .opening-grid { gap: 0 24px; } }
@media (max-width: 760px) {
  .opening-bar { padding-top: env(safe-area-inset-top); } .opening-title { width: 112px; height: 22px; }
  .opening-grid { display: block; padding-top: 44px; } .opening-look { margin-right: 18px; }
  .opening-pieces { display: flex; gap: 8px; margin-top: 16px; } .opening-piece { padding: 0; } .opening-thumb { width: 72px; height: 92px; } .opening-words { display: none; }
}
.brand-small { display: none; }
@media (max-width: 1180px) { .brand-wide { display: none; } .brand-small { display: block; } }
</style>
