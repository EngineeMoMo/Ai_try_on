<script setup lang="ts">
import { computed, ref, toRef, watch } from 'vue'
import { wardrobe } from '../../stores/wardrobe'
import { fittingView } from '../../stores/views'
import { chooseImages, chooseVideo, mediaUrl, removeMedia } from '../../platform/media'
import { confirmAction, makeId, messageOf, notify } from '../../platform/utils'
import { request, upload, downloadResult, hasToken, authHeader, validBaseUrl, captureRequestContext, assertRequestContext, MODE_LABELS, type TryOnMode, type Job, type JobInput } from '../../platform/api'
import { generationActivity, submissionJournal } from '../../platform/submission'
import type { MediaAsset } from '../../domain/schema'
import { isCatalogId } from '../../domain/catalog'
import { MODELS } from '../../domain/models'
import { ensureCutout, tryOnPictureId } from '../../stores/cutouts'
import { usePicking } from '../../stores/fitting'
import { ride } from '../../platform/motion'
import AppIcon from '../../components/AppIcon.vue'
import AssetImage from '../../components/AssetImage.vue'
import FaceImage from '../../components/FaceImage.vue'
import FittingTabs, { type FittingMode } from '../../components/FittingTabs.vue'
import PageBar from '../../components/PageBar.vue'
import TryOnClothes from '../../components/TryOnClothes.vue'
import TryOnRecords from '../../components/TryOnRecords.vue'
import TryOnResults from '../../components/TryOnResults.vue'
import { findPicture } from '../../components/assetUrl'
import { posture } from '../../components/figure'
import { useJobs } from './jobs'

/**
 * AI try-on: who is dressed, in which pose and in what (人像 + 姿势 + 服饰), sending that to the service, and what came out and was saved.
 * The clothes to choose from are TryOnClothes, the tasks of the service are jobs.ts and TryOnRecords, the saved
 * pictures are TryOnResults.
 */
const emit = defineEmits<{ mode: [value: FittingMode], navigate: [tab: string] }>()
const mode = ref<TryOnMode>('photo_tryon')
// Who is being dressed, the pose and the clothes outlive the page: the tab brings one back to them. “试穿这件” elsewhere sets them from outside.
const who = toRef(fittingView, 'who'), personId = toRef(fittingView, 'personId')
const sourceJobId = ref('')
const busy = toRef(generationActivity, 'busy')
const error = ref(''), stage = ref(''), videoSrc = ref(''), resultId = ref(''), resultVideo = ref('')
const subjectConsent = ref(false), cloudConsent = ref(false), pending = ref(false), compareOriginal = ref(false)
const legacyPending = ref(false)
const jobPeople = new Map<string, string>()
const { providers, jobs, providerId, selectedProvider, ready, waiting, photoJobs, refresh, cancel, resume, deleteJob, alive } = useJobs({ busy, error, opening: readPending, finished: () => { resultId.value = '' } })
const capability = computed(() => selectedProvider.value?.modes.find(m => m.mode === mode.value))
/** Moving pictures are offered as soon as a service can make them; what is missing for that is said in the settings. */
const modes = computed(() => (Object.keys(MODE_LABELS) as TryOnMode[]).filter(key => key === 'photo_tryon' || providers.value.some(p => p.modes.some(m => m.mode === key && m.available))))
watch(modes, list => { if (!list.includes(mode.value)) mode.value = 'photo_tryon' })
/** The photos one has added of oneself; for a moving try-on, the videos. */
const own = computed(() => wardrobe.ui.data.people.filter(p => p.kind === (mode.value === 'video_tryon' ? 'video' : 'image')))
interface Pose { id: string, mediaId: string, label: string, kind: 'image' | 'video' }
interface Figure { id: string, name: string, sample: boolean, poses: Pose[] }
/**
 * Who can be dressed: oneself, or one of the sample models. A try-on keeps the pose of the picture it is given, so the pose is chosen by
 * choosing the picture: the sample models come with a few, of oneself every photo one adds is one. A video is only ever of oneself.
 */
const figures = computed<Figure[]>(() => [
  { id: 'me', name: '我自己', sample: false, poses: own.value.map(p => ({ id: p.id, mediaId: p.mediaId, label: p.name, kind: p.kind })) },
  ...(mode.value === 'video_tryon' ? [] : MODELS.map(m => ({ id: m.id, name: m.name, sample: true, poses: m.poses.map(p => ({ id: p.id, mediaId: p.id, label: p.label, kind: 'image' as const })) }))),
])
const figure = computed(() => figures.value.find(f => f.id === who.value) ?? figures.value[0]!)
const person = computed(() => figure.value.poses.find(p => p.id === personId.value))
function choose(id: string) { who.value = id; personId.value = figures.value.find(f => f.id === id)?.poses[0]?.id ?? '' }
/** Whether a top and a bottom go together in one job. Without a service nobody knows yet, so both may be chosen; one that does them one at a time gets the first. */
const pairs = computed(() => capability.value ? !!capability.value.pairs : mode.value === 'photo_tryon' && !providers.value.length)
const { chosen, chosenIds } = usePicking(pairs)
// The clothes are sent without the room around them, which the models would paint onto the person. That is prepared as soon as they are picked.
watch(chosenIds, ids => { ids.forEach(id => { void ensureCutout(id) }) }, { immediate: true })
const savedResults = computed(() => wardrobe.ui.data.media.filter(m => m.kind === 'result'))
const selectedResult = computed(() => savedResults.value.find(m => m.id === resultId.value))
const originalId = computed(() => {
  const id = selectedResult.value?.sourcePersonMediaId
  return id && findPicture(id) ? id : ''
})
const blocked = computed(() => {
  if (wardrobe.ui.demo) return '示例衣橱不能生成，退出示例后再试。'
  if (!wardrobe.ui.data.settings.serverUrl) return '试穿在你自己的电脑上生成，先连接试穿服务。'
  if (!hasToken()) return '还没有填写试穿服务的访问口令。'
  if (pending.value) return '上一次提交还没有确认，先恢复它，免得重复生成。'
  return capability.value?.available ? '' : capability.value?.reason || '试穿服务里还没有能用的模型。'
})

watch([mode, figures], () => {
  // Nobody chosen yet: oneself when there is a photo, otherwise the first sample model, so that the page can be tried at once.
  if (!figures.value.some(f => f.id === who.value)) who.value = own.value.length ? 'me' : figures.value.at(1)?.id ?? 'me'
  if (!figure.value.poses.some(p => p.id === personId.value)) personId.value = figure.value.poses[0]?.id ?? ''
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
    catch { if (resultId.value === value.id) error.value = '保存的视频读取不了。' } // One that was deleted while it was read is not on show any more.
  }
})

function readPending() {
  if (!wardrobe.ui.data.settings.serverUrl || !hasToken()) { pending.value = false; legacyPending.value = false; return }
  try { const journal = submissionJournal(); pending.value = !!journal.load(); legacyPending.value = journal.hasLegacy() }
  catch (e) { pending.value = true; error.value = messageOf(e) }
}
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
    who.value = 'me'; personId.value = wardrobe.ui.data.people.at(-1)?.id ?? ''; subjectConsent.value = true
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
    // A sample model is nobody: there is no one to ask.
    if (!figure.value.sample && !subjectConsent.value) throw new Error('先勾选“照片里的人已同意用来试穿”。')
    const provider = selectedProvider.value
    if (!provider) throw new Error('先选择试穿服务。')
    if (provider.location === 'cloud' && !cloudConsent.value) throw new Error('先勾选同意把图片发送给云服务。')
    const selectedMode = mode.value, category = chosen.value[0]?.category, source = sourceJobId.value
    const personAsset = findPicture(person.value?.mediaId), sample = figure.value.sample ? figure.value.name : ''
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
    const sent = selectedMode === 'image_to_video' ? '选中的试穿照片' : `${sample ? `示例模特“${sample}”的照片` : selectedMode === 'video_tryon' ? '本人视频' : '本人照片'}和${names}${asPhoto.length ? `，其中${asPhoto.map(g => `「${g.name}」`).join('')}是带背景的原照片` : ''}`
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
    const guard = () => { assertRequestContext(captured); if (!alive()) throw new Error('已离开试穿页面，没有保存。') }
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
        <view v-else-if="selectedResult" class="canvas-fill result-canvas" @touchstart="peek(true)" @touchend="peek(false)" @touchcancel="peek(false)" @mousedown="peek(true)" @mouseup="peek(false)" @mouseleave="peek(false)"><AssetImage :media-id="before ? originalId : resultId" :label="before ? '生成时用的照片' : '试穿结果'" /></view>
        <video v-else-if="mode === 'video_tryon' && videoSrc" :src="videoSrc" controls class="canvas-fill" />
        <view v-else-if="person" class="canvas-fill"><AssetImage :media-id="person.mediaId" :label="figure.sample ? `示例模特${figure.name}，${person.label}` : '本人照片'" /></view>
        <view v-else class="person-empty">
          <image class="person-figure" :src="posture" mode="aspectFit" aria-hidden="true" />
          <text class="person-title">{{ mode === 'video_tryon' ? '添加一段本人视频' : '添加一张全身照' }}</text>
          <text class="person-note">{{ mode === 'video_tryon' ? '10 秒以内，只有一个人。' : '正面站好，光线均匀，手臂稍微张开。' }}</text>
          <button class="primary" :disabled="busy" @click="addPerson">{{ mode === 'video_tryon' ? '添加视频' : '添加照片' }}</button>
        </view>
        <text v-if="selectedResult || person" class="canvas-badge">{{ !selectedResult ? (figure.sample ? '示例模特，不是真人' : '本人照片，只存在这台设备') : before ? '原照片' : 'AI 生成，仅供参考' }}</text>
        <view v-if="waiting && !selectedResult" class="canvas-state" role="status"><text>正在生成</text><view class="working-line" /></view>
        <view v-else-if="ready && !selectedResult" class="canvas-state"><text>试穿完成</text><button class="primary small" :disabled="busy" @click="save(ready)">查看</button></view>
      </view>
      <view v-if="selectedResult" class="canvas-actions"><button v-if="originalId" class="secondary" :aria-pressed="compareOriginal" @click="compareOriginal = !compareOriginal">{{ compareOriginal ? '看试穿结果' : '对比原照片' }}</button><button class="secondary" @click="resultId = ''; compareOriginal = false">再试一套</button></view>
    </view>
    <view class="pick-col">
      <template v-if="mode !== 'image_to_video'">
        <template v-if="figures.length > 1">
          <view class="pick-head"><text class="section-title">人像</text><text v-if="figure.sample" class="pick-hint">示例模特是 AI 生成的，不是真人</text></view>
          <view class="strip" role="group" aria-label="人像">
            <button v-for="f in figures" :key="f.id" class="figure" :class="{ selected: figure.id === f.id }" :aria-pressed="figure.id === f.id" :disabled="busy" @click="choose(f.id)">
              <view class="figure-face daylight"><FaceImage v-if="f.poses[0]?.kind === 'image'" :media-id="f.poses[0].mediaId" :label="f.name" :close="f.sample" /><AppIcon v-else name="user" tone="muted" /><view v-if="figure.id === f.id" class="chosen-mark"><AppIcon name="check" :size="12" tone="white" /></view></view>
              <text class="strip-name">{{ f.name }}</text>
            </button>
          </view>
        </template>
        <view class="pick-head"><text class="section-title">姿势</text><text v-if="!figure.sample" class="pick-hint">{{ mode === 'video_tryon' ? '一段视频一个姿势' : '一张照片一个姿势' }}</text></view>
        <view class="strip" role="group" aria-label="姿势">
          <button v-for="p in figure.poses" :key="p.id" class="pose" :aria-pressed="personId === p.id" :aria-label="p.label" :disabled="busy" @click="personId = p.id">
            <view class="person-thumb daylight" :class="{ selected: personId === p.id }"><AssetImage v-if="p.kind === 'image'" :media-id="p.mediaId" :label="p.label" mode="aspectFill" small /><AppIcon v-else name="video" tone="muted" /><view v-if="personId === p.id" class="chosen-mark"><AppIcon name="check" :size="12" tone="white" /></view></view>
            <text v-if="figure.sample" class="strip-name">{{ p.label }}</text>
          </button>
          <button v-if="!figure.sample" class="pose" :aria-label="mode === 'video_tryon' ? '添加视频' : '添加照片'" :disabled="busy" @click="addPerson"><view class="person-thumb person-add daylight"><AppIcon name="plus" tone="muted" /></view></button>
        </view>
      </template>
      <view class="pick-head"><text class="section-title">{{ mode === 'image_to_video' ? '选试穿照片' : '服饰' }}</text><text v-if="capability && mode !== 'image_to_video'" class="pick-hint">{{ capability.pairs ? '上装下装可以一起试' : '一次试一件' }}</text></view>
      <view v-if="mode === 'image_to_video'" class="field"><picker :range="photoJobs" range-key="id" :disabled="busy" @change="sourceJobId = photoJobs[Number($event.detail.value)]?.id ?? ''"><view class="field-select">{{ sourceJobId ? '已选好' : '选一张已完成的' }}</view></picker><text v-if="!photoJobs.length" class="panel-note">还没有完成的照片试穿。</text></view>
      <TryOnClothes v-else :pairs="pairs" :busy="busy" />
      <view v-if="providers.length > 1" class="field provider"><text class="field-label">试穿服务</text><picker :range="providers" range-key="name" :disabled="busy" @change="providerId = providers[Number($event.detail.value)]?.id ?? ''"><view class="field-select">{{ selectedProvider?.name || '选一个' }}</view></picker><text v-if="selectedProvider" class="panel-note">{{ selectedProvider.price_note }}</text></view>
      <button v-if="!figure.sample" class="check-row" role="checkbox" :aria-checked="subjectConsent" :disabled="busy" @click="subjectConsent = !subjectConsent"><view class="check-box" :class="{ checked: subjectConsent }"><AppIcon v-if="subjectConsent" name="check" :size="14" tone="white" /></view><text>照片里的人已同意用来试穿</text></button>
      <button v-if="selectedProvider?.location === 'cloud'" class="check-row" role="checkbox" :aria-checked="cloudConsent" :disabled="busy" @click="cloudConsent = !cloudConsent"><view class="check-box" :class="{ checked: cloudConsent }"><AppIcon v-if="cloudConsent" name="check" :size="14" tone="white" /></view><text>同意把这次的图片发送给 {{ selectedProvider.name }}，并了解它的保留政策</text></button>
      <view v-if="blocked" class="notice warning row-notice"><text>{{ blocked }}</text><button v-if="!providers.length && !wardrobe.ui.demo" class="secondary small" @click="emit('navigate', 'service')">去连接</button></view>
      <view v-if="error" class="notice error" role="alert">{{ error }}</view>
      <view class="go"><button class="primary generate-button" :disabled="busy || !!blocked" @click="generate">{{ busy ? stage || '处理中' : mode === 'photo_tryon' ? '生成试穿照片' : `生成${MODE_LABELS[mode]}` }}</button></view>
    </view>
  </view>
  <TryOnRecords :jobs="jobs" :busy="busy" @view="save" @cancel="cancel" @resume="resume" @remove="deleteJob" />
  <TryOnResults :results="savedResults" :busy="busy" @show="show" @remove="deleteSaved" />
</template>

<style scoped>
.row-notice { display: flex; align-items: center; justify-content: space-between; gap: 12px; } .row-notice .secondary { flex-shrink: 0; background: var(--white); }
.fitting { display: grid; grid-template-columns: minmax(300px, 9fr) minmax(0, 13fr); gap: 32px; align-items: start; }
.canvas-col { position: sticky; top: calc(var(--bar) + var(--pinned)); }
.canvas { position: relative; height: calc(100vh - var(--bar) - var(--pinned) - 124px); min-height: 400px; max-height: 720px; background: var(--tile); border-radius: 12px; overflow: hidden; }
.canvas-fill { width: 100%; height: 100%; } .result-canvas { user-select: none; -webkit-touch-callout: none; cursor: zoom-in; }
.person-empty { height: 100%; display: flex; flex-direction: column; align-items: center; justify-content: flex-end; padding: 16px 20px 24px; text-align: center; }
.person-figure { flex: 1; min-height: 0; width: 100%; margin-bottom: 14px; }
.person-title { font-size: 17px; font-weight: 600; } .person-note { margin: 2px 0 14px; font-size: 14px; color: var(--muted); }
.canvas-badge { position: absolute; left: 0; bottom: 0; padding: 2px 10px; border-radius: 0 8px 0 0; background: #000000a6; color: #fff; font-size: 12px; }
.canvas-state { position: absolute; left: 12px; right: 12px; bottom: 34px; display: flex; align-items: center; justify-content: space-between; min-height: 48px; padding: 0 8px 0 16px; background: var(--white); border-radius: 8px; box-shadow: 0 2px 12px #0000001f; overflow: hidden; }
.working-line { position: absolute; left: 0; bottom: 0; width: 40%; height: 2px; background: var(--ink); animation: working 1.4s ease-in-out infinite; }
@keyframes working { from { transform: translateX(-100%); } to { transform: translateX(260%); } }
.canvas-actions { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 12px; } .canvas-actions > uni-button { flex: 1; min-width: min-content; padding: 0 10px; }
.strip { display: flex; gap: 10px; margin-bottom: 8px; overflow-x: auto; scrollbar-width: none; } .strip::-webkit-scrollbar { display: none; }
.figure, .pose { flex-shrink: 0; text-align: center; } .figure:active, .pose:active { opacity: .6; }
.figure-face { position: relative; width: 60px; height: 60px; margin: 0 auto; display: flex; align-items: center; justify-content: center; background: var(--tile); border-radius: 8px; overflow: hidden; }
.figure.selected .figure-face::after { content: ''; position: absolute; inset: 0; border: 2px solid var(--ink); border-radius: 8px; }
.strip-name { display: block; max-width: calc(60px * var(--text)); margin-top: 4px; font-size: 12px; line-height: 1.4; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.person-thumb { position: relative; width: 60px; height: 80px; margin: 0 auto; display: flex; align-items: center; justify-content: center; background: var(--tile); border-radius: 6px; overflow: hidden; }
.person-thumb.selected::after { content: ''; position: absolute; inset: 0; border: 2px solid var(--ink); border-radius: 6px; }
/* As on the clothes below: at night the frame stands on a dark page and cannot be seen, the mark lies on the light picture. */
.chosen-mark { position: absolute; right: 4px; top: 4px; z-index: 1; width: 18px; height: 18px; display: flex; align-items: center; justify-content: center; border-radius: 50%; background: var(--ink); }
.pick-head { display: flex; align-items: baseline; gap: 10px; min-height: 40px; padding: 8px 0 6px; } .pick-head .section-title { flex-shrink: 0; } .pick-hint { font-size: 12px; color: var(--muted); }
.provider { margin-top: 16px; } .go { margin-top: 8px; background: var(--white); } .generate-button { width: 100%; min-height: 48px; font-size: calc(16px * var(--bar-text)); }
@media (max-width: 760px) {
  .fitting { display: block; }
  .row-notice { margin-top: 8px; }
  .canvas-col { position: static; } .canvas { height: 50vh; min-height: 320px; margin: 0 calc(-1 * var(--edge)); border-radius: 0; }
  .canvas-actions { margin-top: 10px; }
  .strip { margin: 0 calc(-1 * var(--edge)) 4px; padding: 0 var(--edge); }
  .pick-head { margin-top: 6px; }
  /* The button stays in reach over the tab bar. */
  .go { position: sticky; bottom: calc(54px + env(safe-area-inset-bottom)); z-index: 12; margin: 0 calc(-1 * var(--edge)); padding: 8px var(--edge) 10px; }
}
</style>
