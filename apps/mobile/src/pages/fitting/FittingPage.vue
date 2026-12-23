<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, toRef, watch } from 'vue'
import { wardrobe } from '../../stores/wardrobe'
import { chooseImages, chooseVideo, mediaUrl, removeMedia } from '../../platform/media'
import { confirmAction, makeId, messageOf, notify } from '../../platform/utils'
import { request, upload, downloadResult, hasToken, authHeader, validBaseUrl, captureRequestContext, assertRequestContext, MODE_LABELS, STATUS_LABELS, type Provider, type TryOnMode, type Job, type JobInput } from '../../platform/api'
import { generationActivity, submissionJournal } from '../../platform/submission'
import { createPoller, finishedSince, isWorking } from '../../platform/jobPolling'
import { account } from '../../platform/account'
import type { Garment, MediaAsset } from '../../domain/schema'
import { pickForFitting } from '../../domain/fitting'
import AppIcon from '../../components/AppIcon.vue'
import AssetImage from '../../components/AssetImage.vue'

const props = defineProps<{ initialGarmentId?: string }>()
let active = true
onUnmounted(() => { active = false; poller.stop() })
const emit = defineEmits<{ navigate: [tab: string] }>()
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
const garments = computed(() => wardrobe.ui.data.garments.filter(g => ['tops', 'bottoms', 'one-pieces'].includes(g.category)))
const people = computed(() => wardrobe.ui.data.people.filter(p => p.kind === (mode.value === 'video_tryon' ? 'video' : 'image')))
const person = computed(() => people.value.find(p => p.id === personId.value))
const pairs = computed(() => !!capability.value?.pairs)
/** One garment, or a top and a bottom. A service that does one at a time gets the first of a pair; the pair is back when a service can do it again. */
const chosen = computed(() => {
  const list = picked.value.map(id => garments.value.find(g => g.id === id)).filter((g): g is Garment => !!g)
  return pairs.value ? list : list.slice(0, 1)
})
const chosenIds = computed(() => chosen.value.map(g => g.id))
const waiting = computed(() => jobs.value.some(isWorking))
const photoJobs = computed(() => jobs.value.filter(j => j.mode === 'photo_tryon' && j.status === 'succeeded'))
const savedResults = computed(() => wardrobe.ui.data.media.filter(m => m.kind === 'result'))
const selectedResult = computed(() => savedResults.value.find(m => m.id === resultId.value))
const originalId = computed(() => {
  const id = selectedResult.value?.sourcePersonMediaId
  return id && wardrobe.ui.data.media.some(m => m.id === id) ? id : ''
})
const blocked = computed(() => {
  if (wardrobe.ui.demo) return '示例素材仅用于体验衣橱，不提交AI。'
  if (!wardrobe.ui.data.settings.serverUrl) return '先连接你自己的试穿服务。'
  if (!hasToken()) return '请在「我的」输入当前服务的访问口令。'
  if (pending.value) return '有一次提交结果待核对，请先恢复原请求，避免重复生成。'
  return capability.value?.available ? '' : capability.value?.reason || '该模式尚未配置可用的模型。'
})

watch(() => props.initialGarmentId, value => { if (value) picked.value = [value] })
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
    catch { if (current === videoVersion) error.value = '视频素材无法读取。' }
  }
}, { immediate: true })
watch(selectedResult, async value => {
  resultVideo.value = ''
  if (value?.mime.startsWith('video/')) {
    try { const url = await mediaUrl(value); if (resultId.value === value.id) resultVideo.value = url }
    catch { error.value = '已保存的视频无法读取。' }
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
  if (finished.some(j => j.status === 'succeeded')) notify('试穿完成，可以在下方的试穿记录里查看')
  else if (finished.some(j => j.status !== 'canceled')) notify('试穿没有完成，原因写在下方的试穿记录里')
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
    if (!await confirmAction('添加本人素材', '请确认素材中的成年人已同意用于试穿。素材先保存在本机，上传时会再次确认。', '已获得同意')) return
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
    if (!subjectConsent.value) throw new Error('请先确认本人已授权使用素材。')
    const provider = selectedProvider.value
    if (!provider) throw new Error('请选择处理服务。')
    if (provider.location === 'cloud' && !cloudConsent.value) throw new Error('请同意将本次素材发送给选定云服务。')
    const selectedMode = mode.value, category = chosen.value[0]?.category, source = sourceJobId.value
    const personAsset = wardrobe.ui.data.media.find(m => m.id === person.value?.mediaId)
    const [garmentAsset, bottomsAsset] = chosen.value.map(g => {
      const asset = wardrobe.ui.data.media.find(m => m.id === g.mediaId)
      if (!asset && selectedMode !== 'image_to_video') throw new Error(`「${g.name}」还没有照片，先在衣橱里补一张。`)
      return asset
    })
    if (selectedMode !== 'image_to_video' && (!personAsset || !garmentAsset)) throw new Error('请选择本人素材和衣物照片。')
    if (selectedMode === 'image_to_video' && !source) throw new Error('请选择已完成的照片试穿结果。')
    origin = validBaseUrl(wardrobe.ui.data.settings.serverUrl)
    authorization = authHeader().Authorization ?? ''
    const ensureOrigin = () => { if (validBaseUrl(wardrobe.ui.data.settings.serverUrl) !== origin || authHeader().Authorization !== authorization) throw new Error('账号或服务地址已改变，本次操作已停止。') }
    journal = submissionJournal()
    if (!await confirmAction('上传选中的试穿素材', `处理位置：${provider.name}。${provider.privacy}\n只上传本次选中的素材；生成费用会再次确认。`, '允许上传')) return
    ensureOrigin(); stage.value = '正在上传选中的素材'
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
    if (!estimate.can_submit) throw new Error(estimate.reason || '当前服务不能提交该任务。')
    const cost = estimate.estimate ? `${estimate.estimate.amount} ${estimate.estimate.unit}` : '无云端计费；本机运算可能较慢'
    if (!await confirmAction('确认生成', `${MODE_LABELS[selectedMode]} · ${provider.name}\n${input.bottoms_media_id ? '上装和下装先后生成，大约需要单件的两倍时间。\n' : ''}预估：${cost}\n结果仅供视觉参考，不保证尺码合身。`, '开始生成')) return
    ensureOrigin(); stage.value = '正在提交任务'
    const job = await journal.submit({ ...input, idempotency_key: makeId('job-request'), consent: { subject_authorized: true, cloud_processing: provider.location === 'cloud' } })
    accepted = true
    if (personAsset) jobPeople.set(job.id, personAsset.id)
    await refresh(); notify('任务已提交，状态会自动更新')
  } catch (e) { error.value = messageOf(e) }
  finally {
    let unresolved = true
    try { unresolved = !!journal?.load() } catch { /* Keep uploaded inputs when submission status is unclear. */ }
    let sameIdentity = false
    try { sameIdentity = origin === validBaseUrl(wardrobe.ui.data.settings.serverUrl) && authorization === authHeader().Authorization } catch {}
    if (!accepted && !unresolved && sameIdentity) {
      const cleanup = await Promise.allSettled(uploaded.map(id => request(`/api/media/${id}`, 'DELETE')))
      if (cleanup.some(r => r.status === 'rejected')) error.value += ' 部分服务端临时素材未删除，请在服务中清理。'
    }
    readPending(); busy.value = false; stage.value = ''
  }
}
async function recover() {
  if (busy.value || !hasToken()) return
  busy.value = true; error.value = ''
  try {
    if (!await confirmAction('恢复原请求', '使用之前保存的同一请求编号继续提交或取回原任务，不创建新的编号。若原请求未送达，会继续执行你此前确认的那一次生成。', '恢复原请求')) return
    await submissionJournal().retry(); await refresh(); notify('已取回原任务，未新建重复请求')
  } catch (e) { error.value = messageOf(e) }
  finally { readPending(); busy.value = false }
}
async function save(job: Job) {
  if (busy.value || !job.output_media_ids[0]) return
  busy.value = true
  let asset: MediaAsset | undefined
  try {
    const captured = captureRequestContext(), origin = captured.origin
    const guard = () => { assertRequestContext(captured); if (!active) throw new Error('已离开试穿页面，本次保存已停止。') }
    const existing = savedResults.value.find(m => m.sourceJobId === job.id && m.serviceOrigin === origin)
    if (existing) { resultId.value = existing.id; return }
    asset = await downloadResult(job.output_media_ids[0], guard)
    guard()
    const sourcePersonMediaId = jobPeople.get(job.id)
    wardrobe.saveResult({ ...asset, sourceJobId: job.id, serviceOrigin: origin, ...(sourcePersonMediaId ? { sourcePersonMediaId } : {}) })
    resultId.value = asset.id; notify('结果已保存到本机')
  } catch (e) { if (asset) await removeMedia(asset).catch(() => undefined); notify(messageOf(e)) }
  finally { busy.value = false }
}
async function cancel(job: Job) {
  if (busy.value) return
  busy.value = true
  try { await request(`/api/jobs/${job.id}/cancel`, 'POST'); await refresh(); notify('已请求取消；正在执行的任务仍可能完成并计费') }
  catch (e) { notify(messageOf(e)) }
  finally { busy.value = false }
}
async function resume(job: Job) {
  if (busy.value) return
  busy.value = true
  try { await request(`/api/jobs/${job.id}/resume-status`, 'POST'); await refresh(); notify('已恢复原远端任务的状态查询') }
  catch (e) { notify(messageOf(e)) }
  finally { busy.value = false }
}
async function deleteJob(job: Job) {
  if (busy.value) return
  busy.value = true
  try {
    if (!await confirmAction('删除服务端任务与素材', '删除此任务及不再被其他任务引用的服务端素材。本机已保存结果不受影响；第三方记录和已产生的费用不会因此删除。', '删除')) return
    const result = await request<{ unreferenced_media_ids: string[] }>(`/api/jobs/${job.id}`, 'DELETE')
    const cleanup = await Promise.allSettled(result.unreferenced_media_ids.map(id => request(`/api/media/${id}`, 'DELETE')))
    await refresh()
    notify(cleanup.some(r => r.status === 'rejected') ? '任务已删除，但部分素材仍需在服务端清理' : '任务及无引用素材已删除')
  } catch (e) { notify(messageOf(e)) }
  finally { busy.value = false }
}
async function deleteSaved(id: string) {
  if (busy.value) return
  busy.value = true
  try {
    if (!await confirmAction('删除本机结果', '只删除本机保存的结果，不删除服务端任务。', '删除')) return
    await wardrobe.deleteResult(id)
    if (resultId.value === id) resultId.value = ''
    notify('本机结果已删除')
  } catch (e) { notify(messageOf(e)) }
  finally { busy.value = false }
}
</script>

<template>
  <view class="page-heading">
    <view><text class="title">试衣间</text><text class="subtitle">先看看上身，再决定今天的搭配。</text></view>
    <button class="secondary" :disabled="busy" @click="refresh"><AppIcon name="shuffle" :size="17" />刷新状态</button>
  </view>
  <view class="tabs"><button v-for="(label,key) in MODE_LABELS" :key="key" class="tab" :class="{active:mode===key}" :disabled="busy" @click="mode=key">{{label}}</button></view>
  <view class="notice">{{mode==='photo_tryon'?`一张本人照片，加一件衣服图${pairs?'，或者一件上装配一件下装':''}。结果只用于视觉搭配参考，不保证真实尺码与面料效果。`:mode==='video_tryon'?'保留原视频动作的换装实验。请选10秒以内单人视频；模型未通过实测前不会标记为可用。':'用已完成的试穿照片生成新的短动态。不是原视频换装，没拍到的角度可能由模型补画。'}}</view>
  <view v-if="pending" class="notice warning pending-notice"><text>有一次提交尚待核对。原请求编号已保存，关闭页面后也可以恢复。</text><button class="secondary" :disabled="busy||!hasToken()" @click="recover">恢复原请求</button></view>
  <view v-if="legacyPending && !pending" class="notice warning pending-notice"><text>保留了一份旧版请求记录。请登录原账号核对，核对过程不会重新生成。</text><button class="secondary" :disabled="busy||!hasToken()" @click="recover">核对旧请求</button></view>
  <view class="fitting-layout">
    <view>
      <view class="fitting-canvas">
        <video v-if="selectedResult?.mime.startsWith('video/')&&resultVideo" :src="resultVideo" controls class="person-video" />
        <view v-else-if="selectedResult" class="result-canvas"><AssetImage :media-id="compareOriginal&&originalId?originalId:resultId" :label="compareOriginal?'生成时的本人照片':'已保存的试穿结果'" /></view>
        <video v-else-if="mode==='video_tryon'&&videoSrc" :src="videoSrc" controls class="person-video" />
        <AssetImage v-else-if="person" :media-id="person.mediaId" label="本人试穿照片" />
        <view v-else class="person-empty">
          <view class="person-outline"><AppIcon name="user" :size="95" color="#A6B3C9" /></view>
          <text class="canvas-title">留一张自己的样子</text>
          <text class="canvas-note">正面全身、光线均匀，双臂稍微离开身体。<br />普通贴身衣着即可，不需要裸露照片。</text>
          <button class="secondary" :disabled="busy" @click="addPerson"><AppIcon :name="mode==='video_tryon'?'video':'camera'" :size="17" />{{mode==='video_tryon'?'添加本人视频':'添加本人照片'}}</button>
        </view>
        <text class="canvas-badge">{{selectedResult?(compareOriginal&&originalId?'生成时的本人素材':'AI生成结果 · 本机副本'):'本人素材 · 本机保存'}}</text>
      </view>
      <view v-if="selectedResult" class="actions" style="margin-top:12px">
        <button v-if="originalId" class="secondary" @click="compareOriginal=!compareOriginal">{{compareOriginal?'查看试穿结果':'对比原照片'}}</button>
        <button class="text-button" @click="resultId='';compareOriginal=false">返回素材选择</button>
      </view>
      <view v-else class="row between" style="margin-top:12px"><text class="small muted">{{person?.name||'尚未选择本人素材'}}</text><button class="text-button small" :disabled="busy" @click="addPerson">添加 / 更换素材</button></view>
      <view v-if="people.length>1" class="chips"><button v-for="p in people" :key="p.id" class="chip" :class="{selected:personId===p.id}" :disabled="busy" @click="personId=p.id">{{p.name}}</button></view>
    </view>
    <view class="fitting-controls">
      <text class="section-title">{{mode==='image_to_video'?'选择试穿照片':'今天想试哪件？'}}</text>
      <text v-if="pairs&&garments.length" class="small muted pair-hint">可以同时选一件上装和一件下装，一次看整套；再点一下取消。</text>
      <view v-if="mode==='image_to_video'" class="field" style="margin-top:18px"><picker :range="photoJobs" range-key="id" :disabled="busy" @change="sourceJobId=photoJobs[Number($event.detail.value)]?.id??''"><view class="field-select">{{sourceJobId?'已选择试穿结果':'选择已完成的照片试穿'}}</view></picker><text class="small muted">{{photoJobs.length?'只使用成功的照片任务':'还没有成功的照片试穿任务。'}}</text></view>
      <view v-else class="fitting-garments">
        <button v-for="g in garments" :key="g.id" class="fitting-item" :class="{selected:chosenIds.includes(g.id)}" :aria-pressed="chosenIds.includes(g.id)" :disabled="busy" @click="picked=pickForFitting(chosenIds,g,garments,pairs)"><view class="fitting-thumb"><AssetImage :media-id="g.mediaId" :label="g.name" /></view><text>{{g.name}}</text></button>
        <view v-if="!garments.length" class="small muted">先在衣橱添加上装、下装或连衣裙照片。</view>
      </view>
      <view class="divider" />
      <view class="field"><text class="field-label">处理服务</text>
        <picker v-if="providers.length" :range="providers" range-key="name" :disabled="busy" @change="providerId=providers[Number($event.detail.value)]?.id??''"><view class="field-select">{{selectedProvider?.name||'选择服务'}}</view></picker>
        <view v-else class="service-unavailable"><AppIcon name="cloud" :size="20" /><text>尚未连接试穿服务</text><button class="text-button small" @click="emit('navigate','profile')">去连接</button></view>
        <text v-if="selectedProvider" class="small muted">{{selectedProvider.price_note}}</text>
      </view>
      <button class="check-row" :disabled="busy" @click="subjectConsent=!subjectConsent"><view class="check-box" :class="{checked:subjectConsent}"><AppIcon v-if="subjectConsent" name="check" :size="14" color="#FFF" /></view><text>本人已同意使用这些素材进行试穿。</text></button>
      <button v-if="selectedProvider?.location==='cloud'" class="check-row" :disabled="busy" @click="cloudConsent=!cloudConsent"><view class="check-box" :class="{checked:cloudConsent}"><AppIcon v-if="cloudConsent" name="check" :size="14" color="#FFF" /></view><text>同意将本次选中的素材交给 {{selectedProvider.name}} 处理，并了解其保留政策。</text></button>
      <view v-if="blocked" class="notice warning">{{blocked}}</view><view v-if="error" class="notice error">{{error}}</view>
      <button class="primary generate-button" :disabled="busy||!!blocked" @click="generate"><AppIcon name="sparkle" :size="18" color="#FFF" />{{busy?stage||'处理中…':`生成${MODE_LABELS[mode]}`}}</button>
      <text class="small muted" style="display:block;margin-top:12px">不会在本地失败后自动转云，也不会自动充值。</text>
    </view>
  </view>
  <view class="section-heading"><text class="section-title">试穿记录</text><text class="small muted">{{waiting?'正在处理，状态会自动更新':'任务保存在你的服务中'}}</text></view>
  <view v-if="!jobs.length" class="history-empty">还没有试穿任务。连接服务后，每次生成的状态和结果都会保留在这里。</view>
  <view v-for="job in jobs" :key="job.id" class="job-row">
    <view><text class="job-name">{{MODE_LABELS[job.mode]}}{{job.input.bottoms_media_id?' · 上装和下装':''}} <text class="pill">{{STATUS_LABELS[job.status]||job.status}}</text></text><text class="small muted">{{new Date(job.created_at).toLocaleString('zh-CN')}}</text><text v-if="job.cancel_requested&&job.status==='succeeded'" class="small muted" style="display:block">取消前模型已执行，任务仍然完成；费用以账单为准。</text><text v-if="job.error" class="job-error">{{job.error.message}}</text></view>
    <view class="actions">
      <button v-if="job.status==='succeeded'" class="secondary" :disabled="busy" @click="save(job)">保存 / 查看</button>
      <button v-if="['queued','running'].includes(job.status)" class="text-button" :disabled="busy" @click="cancel(job)">取消任务</button>
      <button v-if="job.status==='submission_unknown'" class="text-button" :disabled="busy" @click="resume(job)">恢复状态查询</button>
      <button v-if="['succeeded','failed','canceled'].includes(job.status)" class="text-button" :disabled="busy" @click="deleteJob(job)">删除任务</button>
    </view>
  </view>
  <view v-if="savedResults.length" class="section-heading"><text class="section-title">保存在本机的结果</text><text class="small muted">{{savedResults.length}} 份</text></view>
  <view v-if="savedResults.length" class="saved-results">
    <view v-for="asset in savedResults" :key="asset.id" class="saved-result">
      <button class="saved-preview" @click="resultId=asset.id;compareOriginal=false"><AppIcon v-if="asset.mime.startsWith('video/')" name="video" :size="44" /><AssetImage v-else :media-id="asset.id" label="本机试穿结果" /></button>
      <view class="row between"><text class="small muted">{{new Date(asset.createdAt).toLocaleDateString('zh-CN')}}</text><button class="text-button small" :disabled="busy" @click="deleteSaved(asset.id)">删除</button></view>
    </view>
  </view>
</template>

<style scoped>
.fitting-layout{display:grid;grid-template-columns:minmax(0,1.25fr) minmax(280px,1fr);gap:28px}.fitting-canvas{height:500px;background:#EDF1F5;border-radius:14px;position:relative;overflow:hidden;padding:20px;display:flex;align-items:center;justify-content:center}.fitting-canvas :deep(.asset-image){width:100%;height:100%}.person-empty{text-align:center;display:flex;align-items:center;flex-direction:column}.person-outline{width:160px;height:180px;border:1px dashed #B5C3D8;border-radius:80px 80px 22px 22px;display:flex;align-items:center;justify-content:center;margin-bottom:24px}.canvas-title{font-size:20px;font-weight:550}.canvas-note{font-size:12px;color:var(--muted);line-height:1.9;margin:12px 0 22px}.canvas-badge{position:absolute;bottom:15px;left:16px;background:#ffffffdb;border-radius:5px;padding:4px 9px;font-size:10px;color:#566479}.fitting-controls{background:white;border:1px solid var(--line);padding:24px;border-radius:14px}.pair-hint{display:block;margin-top:8px;line-height:1.8}.fitting-garments{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:10px;max-height:240px;overflow:auto;margin-top:18px}.fitting-item{text-align:center;font-size:10px;color:var(--muted);min-width:0}.fitting-thumb{height:96px;padding:8px;background:#F2F4F7;border-radius:8px;border:2px solid transparent;margin-bottom:5px}.fitting-thumb :deep(.asset-image){width:100%;height:100%}.fitting-item.selected .fitting-thumb{border-color:var(--accent);background:var(--accent-soft)}.fitting-item text{display:block;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}.service-unavailable{display:flex;gap:10px;align-items:center;font-size:12px;background:#F5F7FB;border-radius:8px;padding:8px 11px;flex-wrap:wrap}.generate-button{width:100%;margin-top:12px}.history-empty{font-size:13px;color:var(--muted);padding:22px 0;border-top:1px solid var(--line)}.job-row{display:flex;align-items:center;justify-content:space-between;gap:12px;padding:18px 0;border-bottom:1px solid var(--line)}.job-name{display:block;font-size:14px;margin-bottom:5px}.job-error{display:block;font-size:12px;color:var(--danger);margin-top:6px}.person-video,.result-canvas{width:100%;height:100%}.pending-notice{display:flex;align-items:center;justify-content:space-between;gap:15px}.saved-results{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:16px}.saved-preview{height:200px;width:100%;background:#EDF1F5;border-radius:10px;padding:10px;display:flex;align-items:center;justify-content:center}.saved-preview :deep(.asset-image){width:100%;height:100%}
@media(max-width:1050px){.fitting-layout{grid-template-columns:1fr}.saved-results{grid-template-columns:repeat(3,minmax(0,1fr))}}@media(max-width:760px){.fitting-canvas{height:410px}.fitting-controls{padding:18px}.fitting-thumb{height:105px}.fitting-layout{gap:20px}.job-row{align-items:flex-start;flex-wrap:wrap}.job-row .secondary{font-size:12px;padding:8px}.saved-results{grid-template-columns:repeat(2,minmax(0,1fr))}.pending-notice{align-items:flex-start;flex-direction:column}}
</style>
