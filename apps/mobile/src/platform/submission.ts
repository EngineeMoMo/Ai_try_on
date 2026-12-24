import { reactive } from 'vue'
import { z } from 'zod'
import { ApiError, authHeader, request, validBaseUrl, type Job, type JobInput } from './api'
import { account } from './account'
import { platformStorage, type KeyValueStore } from '../repositories/state'
import { wardrobe } from '../stores/wardrobe'

const bodySchema = z.object({
  provider_id: z.string().min(1).max(80),
  mode: z.enum(['photo_tryon', 'video_tryon', 'image_to_video']),
  person_media_id: z.string().max(80).optional(),
  garment_media_id: z.string().max(80).optional(),
  bottoms_media_id: z.string().max(80).optional(),
  source_job_id: z.string().max(80).optional(),
  category: z.string().max(40).optional(),
  duration_seconds: z.number().int().min(1).max(10),
  idempotency_key: z.string().min(8).max(160),
  consent: z.object({ subject_authorized: z.literal(true), cloud_processing: z.boolean() }),
})
export type SubmissionBody = JobInput & {
  idempotency_key: string
  consent: { subject_authorized: true, cloud_processing: boolean }
}
export const generationActivity = reactive({ busy: false })
const definitiveErrors = new Set([400, 401, 403, 404, 409, 410, 411, 413, 415, 422, 507])

export function createSubmissionJournal(storage: KeyValueStore, origin: string, send: (body: SubmissionBody) => Promise<Job>, identity = 'household', lookup?: (body: SubmissionBody) => Promise<Job | null>) {
  const legacyKey = `yixu.pending-job.v1:${validBaseUrl(origin)}`
  const key = `yixu.pending-job.v2:${validBaseUrl(origin)}:${encodeURIComponent(identity)}`
  const read = (source: string): SubmissionBody | null => {
    const raw = storage.get(source)
    if (!raw) return null
    const result = bodySchema.safeParse(JSON.parse(raw))
    if (!result.success) throw new Error('上一次提交的记录损坏了。请先看试穿记录里有没有它，不要直接重新生成。')
    return result.data
  }
  const load = () => read(key)
  const removeMatching = (source: string, body: SubmissionBody) => { if (read(source)?.idempotency_key === body.idempotency_key) storage.remove(source) }
  const checkLegacy = async (): Promise<Job | null> => {
    const legacy = read(legacyKey)
    if (!legacy) return null
    if (!lookup) throw new Error('原来的账号还有一次没有确认的提交，请先登录那个账号恢复。')
    try {
      const existing = await lookup(legacy)
      if (!existing) {
        if (load()) throw new Error('上一次提交还没有确认，请先点“恢复”。')
        storage.set(key, JSON.stringify(legacy))
        removeMatching(legacyKey, legacy)
      }
      return existing
    } catch (error) {
      if (error instanceof ApiError && error.status === 404) return null
      if (error instanceof ApiError && error.status === 410) { removeMatching(legacyKey, legacy); return null }
      throw error
    }
  }
  const deliver = async (body: SubmissionBody, recovering = false): Promise<Job> => {
    try {
      const job = await send(body)
      if (!job || typeof job.id !== 'string' || !job.id || job.mode !== body.mode || job.provider_id !== body.provider_id || typeof job.status !== 'string') {
        throw new Error('服务没有确认这次提交，请点“恢复”，不会重复生成。')
      }
      removeMatching(key, body)
      return job
    } catch (error) {
      // A rejected recovery attempt does not prove the original request was never accepted.
      if (error instanceof ApiError && (error.status === 410 || !recovering && definitiveErrors.has(error.status))) removeMatching(key, body)
      throw error
    }
  }
  return {
    load,
    hasLegacy: () => storage.get(legacyKey) !== null,
    async submit(body: SubmissionBody): Promise<Job> {
      if (load()) throw new Error('上一次提交还没有确认，请先点“恢复”。')
      if (await checkLegacy()) throw new Error('找到了旧版本留下的提交，请先点“恢复”，免得重复生成。')
      if (load()) throw new Error('上一次提交还没有确认，请先点“恢复”。')
      const parsed = bodySchema.parse(body)
      // Commit the exact request before sending. A timeout must never create a new request ID.
      storage.set(key, JSON.stringify(parsed))
      return deliver(parsed)
    },
    async retry(): Promise<Job> {
      const body = load()
      if (!body) {
        const legacy = read(legacyKey)
        const existing = await checkLegacy()
        if (existing && legacy) { removeMatching(legacyKey, legacy); return existing }
        const migrated = load()
        if (migrated) return deliver(migrated, true)
        throw new Error('这个账号没有要恢复的提交，请登录原来的账号再恢复。')
      }
      return deliver(body, true)
    },
  }
}
export function submissionJournal() {
  const origin = validBaseUrl(wardrobe.ui.data.settings.serverUrl)
  if (account.session && !account.me?.user.id) throw new Error('账号还没有加载完，请稍后再试。')
  const identity = account.session ? `account:${account.me!.user.id}` : 'household'
  const authorization = authHeader().Authorization
  const assertIdentity = () => {
    const current = account.session ? `account:${account.me?.user.id}` : 'household'
    if (validBaseUrl(wardrobe.ui.data.settings.serverUrl) !== origin || current !== identity || authHeader().Authorization !== authorization) throw new Error('账号或服务换过了，请回到原来的账号再恢复。')
  }
  return createSubmissionJournal(platformStorage, origin, body => {
    assertIdentity()
    return request<Job>('/api/jobs', 'POST', body)
  }, identity, async body => {
    assertIdentity()
    const { idempotency_key, consent, ...input } = body
    const result = await request<Job | { pending: true }>('/api/jobs/lookup', 'POST', { idempotency_key, input })
    assertIdentity()
    return 'pending' in result ? null : result
  })
}
