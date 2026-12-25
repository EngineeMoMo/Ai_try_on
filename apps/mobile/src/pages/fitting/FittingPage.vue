<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, toRef, watch } from 'vue'
import { wardrobe } from '../../stores/wardrobe'
import { chooseImages, chooseVideo, mediaUrl, removeMedia } from '../../platform/media'
import { confirmAction, makeId, messageOf, notify } from '../../platform/utils'
import { request, upload, downloadResult, hasToken, authHeader, validBaseUrl, captureRequestContext, assertRequestContext, MODE_LABELS, STATUS_LABELS, type Provider, type TryOnMode, type Job, type JobInput } from '../../platform/api'
import { generationActivity, submissionJournal } from '../../platform/submission'
import { createPoller, finishedSince, isWorking } from '../../platform/jobPolling'
import { account } from '../../platform/account'
import { CATEGORIES, TRY_ON_CATEGORIES, type Category, type Garment, type MediaAsset } from '../../domain/schema'
import { CATALOG_GARMENTS, isCatalogId } from '../../domain/catalog'
import { pickForFitting } from '../../domain/fitting'
import { ensureCutout, tryOnPictureId } from '../../stores/cutouts'
import { ride } from '../../platform/motion'
import AppIcon from '../../components/AppIcon.vue'
import AssetImage from '../../components/AssetImage.vue'
import CutoutSheet from '../../components/CutoutSheet.vue'
import FittingTabs, { type FittingMode } from '../../components/FittingTabs.vue'
import GarmentImage from '../../components/GarmentImage.vue'
import PageBar from '../../components/PageBar.vue'
import TryOnPiece from '../../components/TryOnPiece.vue'
import { findPicture } from '../../components/assetUrl'
import { posture } from '../../components/figure'

const props = defineProps<{ initialGarmentId?: string }>()
let active = true
onUnmounted(() => { active = false; poller.stop() })
const emit = defineEmits<{ mode: [value: FittingMode], navigate: [tab: string] }>()
const mode = ref<TryOnMode>('photo_tryon')
const providers = ref<Provider[]>([]), jobs = ref<Job[]>([])
const providerId = ref(wardrobe.ui.data.settings.providerId)
const personId = ref(''), picked = ref<string[]>(props.initialGarmentId ? [props.initialGarmentId] : []), sourceJobId = ref('')
const busy = toRef(generationActivity, 'busy')
const error = ref(''), stage = ref(''), videoSrc = ref(''), resultId = ref(''), resultVideo = ref('')
const subjectConsent = ref(false), cloudConsent = ref(false), pending = ref(false), compareOriginal = ref(false)
const legacyPending = ref(false)
const jobPeople = new Map<string, string>()
const selectedProvider = computed(() => providers.value.find(p => p.id === providerId.value))
const capability = computed(() => selectedProvider.value?.modes.find(m => m.mode === mode.value))
/** Moving pictures are offered as soon as a service can make them; what is missing for that is said in the settings. */
const modes = computed(() => (Object.keys(MODE_LABELS) as TryOnMode[]).filter(key => key === 'photo_tryon' || providers.value.some(p => p.modes.some(m => m.mode === key && m.available))))
watch(modes, list => { if (!list.includes(mode.value)) mode.value = 'photo_tryon' })
/** What the try-on models know: clothes for the upper body, for the lower body, and for both at once. */
const mine = computed(() => wardrobe.ui.data.garments.filter(g => TRY_ON_CATEGORIES.includes(g.category)))
const builtIn = CATALOG_GARMENTS.filter(g => TRY_ON_CATEGORIES.includes(g.category))
const garments = computed(() => [...mine.value, ...builtIn])
/** Which clothes are on offer. Somebody without photos of their own starts with the built-in ones; a pick stays when the list changes. */
const source = ref<'mine' | 'catalog'>((props.initialGarmentId ? isCatalogId(props.initialGarmentId) : !mine.value.length) ? 'catalog' : 'mine')
const kind = ref<Category | 'all'>('all')
const PART = 10
const limit = ref(PART)
const offered = computed(() => source.value === 'mine' ? mine.value : builtIn)
const listed = computed(() => offered.value.filter(g => kind.value === 'all' || g.category === kind.value))
watch([source, kind], () => { limit.value = PART })
function choose(value: 'mine' | 'catalog') { source.value = value; kind.value = 'all' }
const people = computed(() => wardrobe.ui.data.people.filter(p => p.kind === (mode.value === 'video_tryon' ? 'video' : 'image')))
const person = computed(() => people.value.find(p => p.id === personId.value))
const pairs = computed(() => !!capability.value?.pairs)
/** One garment, or a top and a bottom. A service that does one at a time gets the first of a pair; the pair is back when a service can do it again. */
const chosen = computed(() => {
  const list = picked.value.map(id => garments.value.find(g => g.id === id)).filter((g): g is Garment => !!g)
  return pairs.value ? list : list.slice(0, 1)
})
const chosenIds = computed(() => chosen.value.map(g => g.id))
// The clothes are sent without the room around them, which the models would paint onto the person. That is prepared as soon as they are picked.
watch(chosenIds, ids => { ids.forEach(id => { void ensureCutout(id) }) }, { immediate: true })
const adjusting = ref('')
/** The try-on that finished while this page was open: its picture is one tap away. */
const ready = ref<Job | null>(null)
const waiting = computed(() => jobs.value.some(isWorking))
const photoJobs = computed(() => jobs.value.filter(j => j.mode === 'photo_tryon' && j.status === 'succeeded'))
const savedResults = computed(() => wardrobe.ui.data.media.filter(m => m.kind === 'result'))
const selectedResult = computed(() => savedResults.value.find(m => m.id === resultId.value))
const originalId = computed(() => {
  const id = selectedResult.value?.sourcePersonMediaId
  return id && wardrobe.ui.data.media.some(m => m.id === id) ? id : ''
})
const blocked = computed(() => {
  if (wardrobe.ui.demo) return '示例衣橱不能生成，退出示例后再试。'
  if (!wardrobe.ui.data.settings.serverUrl) return '试穿在你自己的电脑上生成，先连接试穿服务。'
  if (!hasToken()) return '还没有填写试穿服务的访问口令。'
  if (pending.value) return '上一次提交还没有确认，先恢复它，免得重复生成。'
  return capability.value?.available ? '' : capability.value?.reason || '试穿服务里还没有能用的模型。'
})

watch(() => props.initialGarmentId, value => { if (value) { picked.value = [value]; choose(isCatalogId(value) ? 'catalog' : 'mine') } })
watch([mode, people], () => {
  if (!people.value.some(p => p.id === personId.value)) personId.value = people.value[0]?.id ?? ''
}, { immediate: true })
watch([mode, personId, () => chosenIds.value.join(), providerId], () => {
  resultId.value = ''; compareOriginal.value = false; cloudConsent.value = false
})
let videoVersion = 0
watch(person, async value => {
  const current = ++videoVersion
  videoSrc.value = ''
  const asset = wardrobe.ui.data.media.find(a => a.id === value?.mediaId)
  if (asset && value?.kind === 'video') {
    try { const url = await mediaUrl(asset); if (current === videoVersion) videoSrc.value = url }
    catch { if (current === videoVersion) error.value = '视频读取不了。' }
  }
}, { immediate: true })
watch(selectedResult, async value => {
  resultVideo.value = ''
  if (value?.mime.startsWith('video/')) {
    try { const url = await mediaUrl(value); if (resultId.value === value.id) resultVideo.value = url }
    catch { error.value = '保存的视频读取不了。' }
  }
})

function readPending() {
  if (!wardrobe.ui.data.settings.serverUrl || !hasToken()) { pending.value = false; legacyPending.value = false; return }
  try { const journal = submissionJournal(); pending.value = !!journal.load(); legacyPending.value = journal.hasLegacy() }
  catch (e) { pending.value = true; error.value = messageOf(e) }
}
let jobsVersion = 0
/** Only the newest question counts: a slow answer to an earlier one must not bring back an older list, or the list of another account. */
async function loadJobs() {
  const version = ++jobsVersion
  const latest = (await request<{ jobs: Job[] }>('/api/jobs')).jobs
  if (!active || version !== jobsVersion) return
  const finished = finishedSince(jobs.value, latest)
  jobs.value = latest
  const done = finished.find(j => j.status === 'succeeded')
  if (done) { ready.value = done; resultId.value = ''; notify('试穿完成') }
  else if (finished.some(j => j.status !== 'canceled')) notify('试穿没有完成，原因在记录里')
}
const poller = createPoller({ needed: () => hasToken() && waiting.value, load: loadJobs })
watch(jobs, () => { poller.update() })
async function refresh() {
  readPending()
  if (wardrobe.ui.demo || !wardrobe.ui.data.settings.serverUrl || !hasToken()) return
  try {
    const [c] = await Promise.all([request<{ providers: Provider[] }>('/api/capabilities'), loadJobs()])
    providers.value = c.providers
    if (!providers.value.some(p => p.id === providerId.value)) providerId.value = providers.value[0]?.id ?? ''
  } catch (e) { providers.value = []; error.value = messageOf(e) }
}
onMounted(() => { void refresh() })
watch(() => account.me?.user.id, () => { jobsVersion++; jobs.value = []; void refresh() })

async function addPerson() {
  if (busy.value) return
  busy.value = true
  try {
    wardrobe.assertReal()
    const selectedMode = mode.value
    if (!await confirmAction(selectedMode === 'video_tryon' ? '添加本人视频' : '添加本人照片', '请确认里面是成年人，并且本人同意用来试穿。现在只存到这台设备，生成时才会发送给试穿服务。', '已同意')) return
    const asset = selectedMode === 'video_tryon' ? await chooseVideo() : (await chooseImages('person-image'))[0]
    if (!asset) return
    await wardrobe.addPerson(asset, selectedMode === 'video_tryon' ? '我的短视频' : '我的试穿照片')
    personId.value = wardrobe.ui.data.people.at(-1)?.id ?? ''; subjectConsent.value = true
  } catch (e) { notify(messageOf(e)) }
  finally { busy.value = false }
}

async function generate() {
  if (busy.value) return
  busy.value = true; error.value = ''
  const uploaded: string[] = []
  let accepted = false, journal: ReturnType<typeof submissionJournal> | undefined
  let origin = ''
  let authorization = ''
  try {
    if (blocked.value) throw new Error(blocked.value)
    if (!subjectConsent.value) throw new Error('先勾选“照片里的人已同意用来试穿”。')
    const provider = selectedProvider.value
    if (!provider) throw new Error('先选择试穿服务。')
    if (provider.location === 'cloud' && !cloudConsent.value) throw new Error('先勾选同意把图片发送给云服务。')
    const selectedMode = mode.value, category = chosen.value[0]?.category, source = sourceJobId.value
    const personAsset = wardrobe.ui.data.media.find(m => m.id === person.value?.mediaId)
    if (selectedMode !== 'image_to_video') {
      stage.value = '正在去掉衣服照片里的背景'
      await Promise.all(chosenIds.value.map(ensureCutout))
    }
    const [garmentAsset, bottomsAsset] = chosen.value.map(g => {
      const asset = findPicture(tryOnPictureId(g))
      if (!asset && selectedMode !== 'image_to_video') throw new Error(`「${g.name}」还没有照片，先在衣橱里补一张。`)
      return asset
    })
    if (selectedMode !== 'image_to_video' && (!personAsset || !garmentAsset)) throw new Error(personAsset ? '先选一件衣服。' : '先添加一张本人照片。')
    if (selectedMode === 'image_to_video' && !source) throw new Error('先选一张已完成的试穿照片。')
    origin = validBaseUrl(wardrobe.ui.data.settings.serverUrl)
    authorization = authHeader().Authorization ?? ''
    const ensureOrigin = () => { if (validBaseUrl(wardrobe.ui.data.settings.serverUrl) !== origin || authHeader().Authorization !== authorization) throw new Error('账号或服务地址已改变，已停止。') }
    journal = submissionJournal()
    const asPhoto = selectedMode === 'image_to_video' ? [] : chosen.value.filter(g => !isCatalogId(g.id) && tryOnPictureId(g) === g.mediaId)
    const names = chosen.value.map(g => `「${g.name}」`).join('')
    const sent = selectedMode === 'image_to_video' ? '选中的试穿照片' : `${selectedMode === 'video_tryon' ? '本人视频' : '本人照片'}和${names}${asPhoto.length ? `，其中${asPhoto.map(g => `「${g.name}」`).join('')}是带背景的原照片` : ''}`
    if (!await confirmAction('发送并生成', `会发送${sent}。\n由${provider.name}处理。${provider.privacy}${chosen.value.length > 1 ? '\n上装和下装先后生成，时间大约是单件的两倍。' : ''}`, '开始生成')) return
    ensureOrigin(); stage.value = '正在发送'
    const input: JobInput = { provider_id: provider.id, mode: selectedMode, duration_seconds: 5 }
    if (selectedMode === 'image_to_video') input.source_job_id = source
    else {
      const p = await upload(personAsset!, selectedMode === 'video_tryon' ? 'person_video' : 'person_image')
      uploaded.push(p.id); input.person_media_id = p.id
      ensureOrigin()
      const g = await upload(garmentAsset!, 'garment_image')
      uploaded.push(g.id); input.garment_media_id = g.id; input.category = category
      if (bottomsAsset) {
        ensureOrigin()
        const b = await upload(bottomsAsset, 'garment_image')
        uploaded.push(b.id); input.bottoms_media_id = b.id
      }
    }
    ensureOrigin()
    const estimate = await request<{ can_submit: boolean; reason: string | null; estimate: { amount: number; unit: string } | null }>('/api/jobs/estimate', 'POST', input)
    if (!estimate.can_submit) throw new Error(estimate.reason || '这个服务现在不能生成。')
    // What costs money is asked for separately, with the price. The computer at home costs nothing.
    if (estimate.estimate && !await confirmAction('确认费用', `${MODE_LABELS[selectedMode]}，预计 ${estimate.estimate.amount} ${estimate.estimate.unit}，由${provider.name}收取。`, '确认并生成')) return
    ensureOrigin(); stage.value = '正在提交任务'
    const job = await journal.submit({ ...input, idempotency_key: makeId('job-request'), consent: { subject_authorized: true, cloud_processing: provider.location === 'cloud' } })
    accepted = true
    if (personAsset) jobPeople.set(job.id, personAsset.id)
    ready.value = null; await refresh(); notify('开始生成了')
  } catch (e) { error.value = messageOf(e) }
  finally {
    let unresolved = true
    try { unresolved = !!journal?.load() } catch { /* Keep uploaded inputs when submission status is unclear. */ }
    let sameIdentity = false
    try { sameIdentity = origin === validBaseUrl(wardrobe.ui.data.settings.serverUrl) && authorization === authHeader().Authorization } catch {}
    if (!accepted && !unresolved && sameIdentity) {
      const cleanup = await Promise.allSettled(uploaded.map(id => request(`/api/media/${id}`, 'DELETE')))
      if (cleanup.some(r => r.status === 'rejected')) error.value += ' 有图片还留在试穿服务上，可以在服务里清理。'
    }
    readPending(); busy.value = false; stage.value = ''
  }
}
async function recover() {
  if (busy.value || !hasToken()) return
  busy.value = true; error.value = ''
  try {
    if (!await confirmAction('恢复上一次提交', '会取回上一次的任务，不会重复生成。如果当时没有送达，就继续那一次你确认过的生成。', '恢复')) return
    await submissionJournal().retry(); await refresh(); notify('已恢复，没有重复生成')
  } catch (e) { error.value = messageOf(e) }
  finally { readPending(); busy.value = false }
}
async function save(job: Job) {
  if (busy.value || !job.output_media_ids[0]) return
  busy.value = true
  let asset: MediaAsset | undefined
  try {
    const captured = captureRequestContext(), origin = captured.origin
    const guard = () => { assertRequestContext(captured); if (!active) throw new Error('已离开试穿页面，没有保存。') }
    const existing = savedResults.value.find(m => m.sourceJobId === job.id && m.serviceOrigin === origin)
    if (existing) { show(existing.id); return }
    asset = await downloadResult(job.output_media_ids[0], guard)
    guard()
    const sourcePersonMediaId = jobPeople.get(job.id)
    wardrobe.saveResult({ ...asset, sourceJobId: job.id, serviceOrigin: origin, ...(sourcePersonMediaId ? { sourcePersonMediaId } : {}) })
    show(asset.id); notify('已保存到这台设备')
  } catch (e) { if (asset) await removeMedia(asset).catch(() => undefined); notify(messageOf(e)) }
  finally { busy.value = false }
}
async function cancel(job: Job) {
  if (busy.value) return
  busy.value = true
  try { await request(`/api/jobs/${job.id}/cancel`, 'POST'); await refresh(); notify('已请求取消，正在处理的可能仍会完成') }
  catch (e) { notify(messageOf(e)) }
  finally { busy.value = false }
}
async function resume(job: Job) {
  if (busy.value) return
  busy.value = true
  try { await request(`/api/jobs/${job.id}/resume-status`, 'POST'); await refresh(); notify('继续查询这个任务') }
  catch (e) { notify(messageOf(e)) }
  finally { busy.value = false }
}
async function deleteJob(job: Job) {
  if (busy.value) return
  busy.value = true
  try {
    if (!await confirmAction('删除这条记录', '试穿服务上的任务和它用到的图片会一起删除，保存在这台设备上的结果不受影响。', '删除')) return
    const result = await request<{ unreferenced_media_ids: string[] }>(`/api/jobs/${job.id}`, 'DELETE')
    const cleanup = await Promise.allSettled(result.unreferenced_media_ids.map(id => request(`/api/media/${id}`, 'DELETE')))
    await refresh()
    if (ready.value?.id === job.id) ready.value = null
    notify(cleanup.some(r => r.status === 'rejected') ? '记录已删除，有图片还留在试穿服务上' : '记录和图片已删除')
  } catch (e) { notify(messageOf(e)) }
  finally { busy.value = false }
}
/** A result is shown at the top of the page, wherever it was tapped. */
function show(id: string) { resultId.value = id; compareOriginal.value = false; ready.value = null; if (typeof window !== 'undefined') window.scrollTo({ top: 0, behavior: ride() }); else uni.pageScrollTo({ scrollTop: 0, duration: 200 }) }
/** Keeping a finger (or the mouse) on the result shows the photo it was made from. */
const peeking = ref(false)
let peekTimer: ReturnType<typeof setTimeout> | undefined
function peek(on: boolean) { clearTimeout(peekTimer); if (!on) peeking.value = false; else if (originalId.value) peekTimer = setTimeout(() => { peeking.value = true }, 160) }
const before = computed(() => !!originalId.value && (compareOriginal.value || peeking.value))
async function deleteSaved(id: string) {
  if (busy.value) return
  busy.value = true
  try {
    if (!await confirmAction('删除这张结果', '只删除这台设备上保存的这一张。', '删除')) return
    await wardrobe.deleteResult(id)
    if (resultId.value === id) resultId.value = ''
    notify('已删除')
  } catch (e) { notify(messageOf(e)) }
  finally { busy.value = false }
}
</script>

<template>
  <PageBar title="试衣间" quiet>
    <FittingTabs mode="ai" @mode="emit('mode', $event)" />
    <template #actions><button class="icon-button" aria-label="刷新" :disabled="busy" @click="refresh"><AppIcon name="refresh" :size="22" /></button></template>
  </PageBar>
  <view v-if="modes.length > 1" class="chips plain one-line" role="group" aria-label="试穿方式"><button v-for="key in modes" :key="key" class="chip" :class="{ selected: mode === key }" :aria-pressed="mode === key" :disabled="busy" @click="mode = key">{{ MODE_LABELS[key] }}</button></view>
  <view v-if="pending" class="notice warning row-notice"><text>上一次提交还没有确认，恢复它不会重复生成。</text><button class="secondary small" :disabled="busy || !hasToken()" @click="recover">恢复</button></view>
  <view v-if="legacyPending && !pending" class="notice warning row-notice"><text>有一次旧版本留下的提交，登录原来的账号后可以恢复。</text><button class="secondary small" :disabled="busy || !hasToken()" @click="recover">恢复</button></view>
  <view class="fitting">
    <view class="canvas-col">
      <view class="canvas daylight">
        <video v-if="selectedResult?.mime.startsWith('video/') && resultVideo" :src="resultVideo" controls class="canvas-fill" />
        <view v-else-if="selectedResult" class="canvas-fill result-canvas" @touchstart="peek(true)" @touchend="peek(false)" @touchcancel="peek(false)" @mousedown="peek(true)" @mouseup="peek(false)" @mouseleave="peek(false)"><AssetImage :media-id="before ? originalId : resultId" :label="before ? '生成时用的本人照片' : '试穿结果'" /></view>
        <video v-else-if="mode === 'video_tryon' && videoSrc" :src="videoSrc" controls class="canvas-fill" />
        <view v-else-if="person" class="canvas-fill"><AssetImage :media-id="person.mediaId" label="本人照片" /></view>
        <view v-else class="person-empty">
          <image class="person-figure" :src="posture" mode="aspectFit" aria-hidden="true" />
          <text class="person-title">{{ mode === 'video_tryon' ? '添加一段本人视频' : '添加一张全身照' }}</text>
          <text class="person-note">{{ mode === 'video_tryon' ? '10 秒以内，只有一个人。' : '正面站好，光线均匀，手臂稍微张开。' }}</text>
          <button class="primary" :disabled="busy" @click="addPerson">{{ mode === 'video_tryon' ? '添加视频' : '添加照片' }}</button>
        </view>
        <text v-if="selectedResult || person" class="canvas-badge">{{ !selectedResult ? '本人照片，只存在这台设备' : before ? '原照片' : 'AI 生成，仅供参考' }}</text>
        <view v-if="waiting && !selectedResult" class="canvas-state" role="status"><text>正在生成</text><view class="working-line" /></view>
        <view v-else-if="ready && !selectedResult" class="canvas-state"><text>试穿完成</text><button class="primary small" :disabled="busy" @click="save(ready)">查看</button></view>
      </view>
      <view v-if="selectedResult" class="canvas-actions"><button v-if="originalId" class="secondary" :aria-pressed="compareOriginal" @click="compareOriginal = !compareOriginal">{{ compareOriginal ? '看试穿结果' : '对比原照片' }}</button><button class="secondary" @click="resultId = ''; compareOriginal = false">再试一套</button></view>
      <view v-else-if="people.length" class="people" role="group" aria-label="用哪一张">
        <button v-for="p in people" :key="p.id" class="person-thumb daylight" :class="{ selected: personId === p.id }" :aria-pressed="personId === p.id" :aria-label="p.name" :disabled="busy" @click="personId = p.id"><AssetImage v-if="p.kind === 'image'" :media-id="p.mediaId" :label="p.name" mode="aspectFill" /><AppIcon v-else name="video" tone="muted" /></button>
        <button class="person-thumb person-add daylight" :aria-label="mode === 'video_tryon' ? '添加视频' : '添加照片'" :disabled="busy" @click="addPerson"><AppIcon name="plus" tone="muted" /></button>
      </view>
    </view>
    <view class="pick-col">
      <view class="pick-head"><text class="section-title">{{ mode === 'image_to_video' ? '选试穿照片' : pairs ? '选衣服，上装下装可以一起试' : '选衣服' }}</text></view>
      <view v-if="mode === 'image_to_video'" class="field"><picker :range="photoJobs" range-key="id" :disabled="busy" @change="sourceJobId = photoJobs[Number($event.detail.value)]?.id ?? ''"><view class="field-select">{{ sourceJobId ? '已选好' : '选一张已完成的' }}</view></picker><text v-if="!photoJobs.length" class="panel-note">还没有完成的照片试穿。</text></view>
      <template v-else>
        <view class="pick-tools"><view class="chips sources" role="group" aria-label="从哪里选"><button class="chip reach" :class="{ selected: source === 'mine' }" :aria-pressed="source === 'mine'" @click="choose('mine')">我的衣服</button><button class="chip reach" :class="{ selected: source === 'catalog' }" :aria-pressed="source === 'catalog'" @click="choose('catalog')">内置款式</button></view>
          <view v-if="offered.length > PART" class="chips plain kinds" role="group" aria-label="类别"><button class="chip" :class="{ selected: kind === 'all' }" :aria-pressed="kind === 'all'" @click="kind = 'all'">全部</button><button v-for="k in TRY_ON_CATEGORIES" :key="k" class="chip" :class="{ selected: kind === k }" :aria-pressed="kind === k" @click="kind = k">{{ CATEGORIES.find(c => c.id === k)?.label }}</button></view></view>
        <view v-if="offered.length" class="fitting-garments">
          <button v-for="g in listed.slice(0, limit)" :key="g.id" class="fitting-item" :class="{ selected: chosenIds.includes(g.id) }" :aria-pressed="chosenIds.includes(g.id)" :disabled="busy" @click="picked = pickForFitting(chosenIds, g, garments, pairs)"><view class="fitting-thumb daylight"><GarmentImage :garment="g" fill /><view v-if="chosenIds.includes(g.id)" class="fitting-mark"><AppIcon name="check" :size="14" tone="white" /></view></view><text class="fitting-name">{{ g.name }}</text></button>
          <button v-if="listed.length > limit" class="fitting-item more-garments" @click="limit = listed.length"><view class="fitting-thumb daylight"><text>还有 {{ listed.length - limit }} 件</text></view></button>
        </view>
        <text v-else class="panel-copy">衣橱里还没有上装、下装或连衣裙，可以先用内置款式。</text>
        <view v-if="chosen.length" class="picked"><TryOnPiece v-for="g in chosen" :key="g.id" :garment="g" :disabled="busy" @adjust="adjusting = g.id" /></view>
      </template>
      <view v-if="providers.length > 1" class="field"><text class="field-label">试穿服务</text><picker :range="providers" range-key="name" :disabled="busy" @change="providerId = providers[Number($event.detail.value)]?.id ?? ''"><view class="field-select">{{ selectedProvider?.name || '选一个' }}</view></picker><text v-if="selectedProvider" class="panel-note">{{ selectedProvider.price_note }}</text></view>
      <button class="check-row" role="checkbox" :aria-checked="subjectConsent" :disabled="busy" @click="subjectConsent = !subjectConsent"><view class="check-box" :class="{ checked: subjectConsent }"><AppIcon v-if="subjectConsent" name="check" :size="14" tone="white" /></view><text>照片里的人已同意用来试穿</text></button>
      <button v-if="selectedProvider?.location === 'cloud'" class="check-row" role="checkbox" :aria-checked="cloudConsent" :disabled="busy" @click="cloudConsent = !cloudConsent"><view class="check-box" :class="{ checked: cloudConsent }"><AppIcon v-if="cloudConsent" name="check" :size="14" tone="white" /></view><text>同意把这次的图片发送给 {{ selectedProvider.name }}，并了解它的保留政策</text></button>
      <view v-if="blocked" class="notice warning row-notice"><text>{{ blocked }}</text><button v-if="!providers.length && !wardrobe.ui.demo" class="secondary small" @click="emit('navigate', 'service')">去连接</button></view>
      <view v-if="error" class="notice error" role="alert">{{ error }}</view>
      <view class="go"><button class="primary generate-button" :disabled="busy || !!blocked" @click="generate">{{ busy ? stage || '处理中' : mode === 'photo_tryon' ? '生成试穿照片' : `生成${MODE_LABELS[mode]}` }}</button></view>
    </view>
  </view>
  <template v-if="jobs.length">
    <view class="section-heading"><text class="section-title">试穿记录</text></view>
    <view v-for="job in jobs" :key="job.id" class="job-row">
      <view class="job-words"><view class="job-name"><text>{{ MODE_LABELS[job.mode] }}{{ job.input.bottoms_media_id ? '，上装和下装' : '' }}</text><text class="pill">{{ STATUS_LABELS[job.status] || job.status }}</text></view><text class="small muted">{{ new Date(job.created_at).toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' }) }}</text><text v-if="job.cancel_requested && job.status === 'succeeded'" class="job-line muted">取消前已经生成完，费用以账单为准。</text><text v-if="job.error" class="job-line danger-text">{{ job.error.message }}</text></view>
      <view class="job-actions">
        <button v-if="job.status === 'succeeded'" class="secondary small" :disabled="busy" @click="save(job)">查看</button>
        <button v-if="['queued', 'running'].includes(job.status)" class="secondary small" :disabled="busy" @click="cancel(job)">取消</button>
        <button v-if="job.status === 'submission_unknown'" class="secondary small" :disabled="busy" @click="resume(job)">重新查询</button>
        <button v-if="['succeeded', 'failed', 'canceled'].includes(job.status)" class="icon-button" aria-label="删除这条记录" :disabled="busy" @click="deleteJob(job)"><AppIcon name="delete" :size="20" tone="muted" /></button>
      </view>
    </view>
  </template>
  <CutoutSheet v-if="adjusting" :garment-id="adjusting" @close="adjusting = ''" />
  <template v-if="savedResults.length">
    <view class="section-heading"><text class="section-title">保存的结果</text></view>
    <view class="saved-results">
      <view v-for="asset in savedResults" :key="asset.id" class="saved-result">
        <button class="saved-preview daylight" :aria-label="`看${new Date(asset.createdAt).toLocaleDateString('zh-CN')}的结果`" @click="show(asset.id)"><AppIcon v-if="asset.mime.startsWith('video/')" name="video" :size="44" tone="muted" /><AssetImage v-else :media-id="asset.id" label="试穿结果" /></button>
        <view class="saved-foot"><text class="small muted">{{ new Date(asset.createdAt).toLocaleDateString('zh-CN') }}</text><button class="icon-button" aria-label="删除这张结果" :disabled="busy" @click="deleteSaved(asset.id)"><AppIcon name="delete" :size="18" tone="muted" /></button></view>
      </view>
    </view>
  </template>
</template>

<style scoped>
.row-notice { display: flex; align-items: center; justify-content: space-between; gap: 12px; } .row-notice .secondary { flex-shrink: 0; background: var(--white); }
.fitting { display: grid; grid-template-columns: minmax(300px, 9fr) minmax(0, 13fr); gap: 32px; align-items: start; }
.canvas-col { position: sticky; top: var(--bar); }
.canvas { position: relative; height: calc(100vh - var(--bar) - 124px); min-height: 400px; max-height: 720px; background: var(--tile); border-radius: 12px; overflow: hidden; }
.canvas-fill { width: 100%; height: 100%; } .result-canvas { user-select: none; -webkit-touch-callout: none; cursor: zoom-in; }
.person-empty { height: 100%; display: flex; flex-direction: column; align-items: center; justify-content: flex-end; padding: 16px 20px 24px; text-align: center; }
.person-figure { flex: 1; min-height: 0; width: 100%; margin-bottom: 14px; }
.person-title { font-size: 17px; font-weight: 600; } .person-note { margin: 2px 0 14px; font-size: 14px; color: var(--muted); }
.canvas-badge { position: absolute; left: 0; bottom: 0; padding: 2px 10px; border-radius: 0 8px 0 0; background: #000000a6; color: #fff; font-size: 12px; }
.canvas-state { position: absolute; left: 12px; right: 12px; bottom: 34px; display: flex; align-items: center; justify-content: space-between; min-height: 48px; padding: 0 8px 0 16px; background: var(--white); border-radius: 8px; box-shadow: 0 2px 12px #0000001f; overflow: hidden; }
.working-line { position: absolute; left: 0; bottom: 0; width: 40%; height: 2px; background: var(--ink); animation: working 1.4s ease-in-out infinite; }
@keyframes working { from { transform: translateX(-100%); } to { transform: translateX(260%); } }
.canvas-actions { display: flex; gap: 8px; margin-top: 12px; } .canvas-actions > uni-button { flex: 1; }
.people { display: flex; gap: 8px; margin-top: 12px; overflow-x: auto; scrollbar-width: none; } .people::-webkit-scrollbar { display: none; }
.person-thumb { position: relative; width: 52px; height: 68px; flex-shrink: 0; display: flex; align-items: center; justify-content: center; background: var(--tile); border-radius: 6px; overflow: hidden; }
.person-thumb.selected::after { content: ''; position: absolute; inset: 0; border: 2px solid var(--ink); border-radius: 6px; }
.pick-head { display: flex; align-items: center; min-height: 40px; }
.pick-tools { display: flex; align-items: center; flex-wrap: wrap; gap: 4px 16px; margin-bottom: 12px; } .kinds { flex-wrap: nowrap; }
.fitting-garments { display: grid; grid-template-columns: repeat(auto-fill, minmax(104px, 1fr)); gap: 16px 12px; }
.fitting-item { min-width: 0; text-align: left; }
.fitting-thumb { position: relative; aspect-ratio: 3 / 4; background: var(--tile); border-radius: 8px; overflow: hidden; transition: transform .15s; } .fitting-item:active .fitting-thumb { transform: scale(.96); }
.fitting-item.selected .fitting-thumb::after { content: ''; position: absolute; inset: 0; border: 2px solid var(--ink); border-radius: 8px; }
.fitting-mark { position: absolute; right: 6px; top: 6px; z-index: 1; width: 20px; height: 20px; display: flex; align-items: center; justify-content: center; border-radius: 50%; background: var(--ink); }
.fitting-name { display: block; margin-top: 6px; font-size: 13px; line-height: 1.4; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.more-garments .fitting-thumb { display: flex; align-items: center; justify-content: center; color: var(--muted); font-size: 13px; }
.picked { display: grid; grid-template-columns: repeat(auto-fit, minmax(270px, 1fr)); gap: 12px 24px; margin-top: 20px; padding-top: 16px; border-top: 1px solid var(--line); }
.go { margin-top: 8px; background: var(--white); } .generate-button { width: 100%; min-height: 48px; font-size: 16px; }
.job-row { display: flex; align-items: center; justify-content: space-between; gap: 12px; padding: 10px 0; border-top: 1px solid var(--line); }
.job-words { min-width: 0; } .job-name { display: flex; align-items: center; gap: 8px; } .job-line { display: block; font-size: 13px; }
.job-actions { display: flex; align-items: center; gap: 4px; flex-shrink: 0; }
.saved-results { display: grid; grid-template-columns: repeat(auto-fill, minmax(150px, 1fr)); gap: 12px 16px; }
.saved-preview { display: flex; align-items: center; justify-content: center; width: 100%; aspect-ratio: 3 / 4; background: var(--tile); border-radius: 8px; overflow: hidden; }
.saved-foot { display: flex; align-items: center; justify-content: space-between; min-height: 40px; } .saved-foot .icon-button { width: 36px; height: 36px; margin-right: -8px; }
@media (max-width: 760px) {
  .fitting { display: block; }
  .row-notice { margin-top: 8px; }
  .canvas-col { position: static; } .canvas { height: 56vh; min-height: 340px; margin: 0 calc(-1 * var(--edge)); border-radius: 0; }
  .people, .canvas-actions { margin-top: 10px; } .person-thumb { width: 48px; height: 62px; }
  .pick-head { margin-top: 12px; }
  .sources .chip { min-height: 32px; } .kinds .chip { min-height: 36px; }
  .fitting-garments { display: flex; gap: 8px; margin: 0 calc(-1 * var(--edge)); padding: 0 var(--edge); overflow-x: auto; scrollbar-width: none; } .fitting-garments::-webkit-scrollbar { display: none; }
  .fitting-item { flex: 0 0 92px; } .fitting-name { margin-top: 4px; font-size: 12px; }
  .picked { margin-top: 14px; padding-top: 12px; }
  /* The button stays in reach over the tab bar. */
  .go { position: sticky; bottom: calc(54px + env(safe-area-inset-bottom)); z-index: 12; margin: 0 calc(-1 * var(--edge)); padding: 8px var(--edge) 10px; }
  .saved-results { grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 8px; }
}
</style>
