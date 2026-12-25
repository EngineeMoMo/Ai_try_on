import { computed, onMounted, onUnmounted, ref, watch, type Ref } from 'vue'
import { account } from '../../platform/account'
import { hasToken, request, type Job, type Provider } from '../../platform/api'
import { createPoller, finishedSince, isWorking } from '../../platform/jobPolling'
import { confirmAction, messageOf, notify } from '../../platform/utils'
import { wardrobe } from '../../stores/wardrobe'

/**
 * What the try-on service knows: the models it has and the tasks it was given. Asked when the page opens, again and
 * again while a task is being worked on, and after everything that changes it.
 * `opening` runs before every such question, `finished` when a task has just come out well.
 */
export function useJobs(page: { busy: Ref<boolean>, error: Ref<string>, opening: () => void, finished: () => void }) {
  let active = true
  onUnmounted(() => { active = false; poller.stop() })
  const providers = ref<Provider[]>([]), jobs = ref<Job[]>([])
  const providerId = ref(wardrobe.ui.data.settings.providerId)
  const selectedProvider = computed(() => providers.value.find(p => p.id === providerId.value))
  /** The try-on that finished while this page was open: its picture is one tap away. */
  const ready = ref<Job | null>(null)
  const waiting = computed(() => jobs.value.some(isWorking))
  const photoJobs = computed(() => jobs.value.filter(j => j.mode === 'photo_tryon' && j.status === 'succeeded'))

  let jobsVersion = 0
  /** Only the newest question counts: a slow answer to an earlier one must not bring back an older list, or the list of another account. */
  async function loadJobs() {
    const version = ++jobsVersion
    const latest = (await request<{ jobs: Job[] }>('/api/jobs')).jobs
    if (!active || version !== jobsVersion) return
    const finished = finishedSince(jobs.value, latest)
    jobs.value = latest
    const done = finished.find(j => j.status === 'succeeded')
    if (done) { ready.value = done; page.finished(); notify('试穿完成') }
    else if (finished.some(j => j.status !== 'canceled')) notify('试穿没有完成，原因在记录里')
  }
  const poller = createPoller({ needed: () => hasToken() && waiting.value, load: loadJobs })
  watch(jobs, () => { poller.update() })
  async function refresh() {
    page.opening()
    if (wardrobe.ui.demo || !wardrobe.ui.data.settings.serverUrl || !hasToken()) return
    try {
      const [c] = await Promise.all([request<{ providers: Provider[] }>('/api/capabilities'), loadJobs()])
      providers.value = c.providers
      if (!providers.value.some(p => p.id === providerId.value)) providerId.value = providers.value[0]?.id ?? ''
    } catch (e) { providers.value = []; page.error.value = messageOf(e) }
  }
  onMounted(() => { void refresh() })
  watch(() => account.me?.user.id, () => { jobsVersion++; jobs.value = []; void refresh() })

  async function cancel(job: Job) {
    if (page.busy.value) return
    page.busy.value = true
    try { await request(`/api/jobs/${job.id}/cancel`, 'POST'); await refresh(); notify('已请求取消，正在处理的可能仍会完成') }
    catch (e) { notify(messageOf(e)) }
    finally { page.busy.value = false }
  }
  async function resume(job: Job) {
    if (page.busy.value) return
    page.busy.value = true
    try { await request(`/api/jobs/${job.id}/resume-status`, 'POST'); await refresh(); notify('继续查询这个任务') }
    catch (e) { notify(messageOf(e)) }
    finally { page.busy.value = false }
  }
  async function deleteJob(job: Job) {
    if (page.busy.value) return
    page.busy.value = true
    try {
      if (!await confirmAction('删除这条记录', '试穿服务上的任务和它用到的图片会一起删除，保存在这台设备上的结果不受影响。', '删除')) return
      const result = await request<{ unreferenced_media_ids: string[] }>(`/api/jobs/${job.id}`, 'DELETE')
      const cleanup = await Promise.allSettled(result.unreferenced_media_ids.map(id => request(`/api/media/${id}`, 'DELETE')))
      await refresh()
      if (ready.value?.id === job.id) ready.value = null
      notify(cleanup.some(r => r.status === 'rejected') ? '记录已删除，有图片还留在试穿服务上' : '记录和图片已删除')
    } catch (e) { notify(messageOf(e)) }
    finally { page.busy.value = false }
  }

  return { providers, jobs, providerId, selectedProvider, ready, waiting, photoJobs, refresh, cancel, resume, deleteJob, alive: () => active }
}
