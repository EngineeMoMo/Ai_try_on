import { beforeEach, describe, expect, it, vi } from 'vitest'
import { defaultState } from '../src/domain/schema'
import { createSubmissionJournal, type SubmissionBody } from '../src/platform/submission'
import { ApiError, clearToken, hasToken, request, setToken, validBaseUrl, type Job } from '../src/platform/api'
import { wardrobe } from '../src/stores/wardrobe'
import type { KeyValueStore } from '../src/repositories/state'

const body: SubmissionBody = {
  provider_id: 'local-catvton', mode: 'photo_tryon', person_media_id: 'person-test', garment_media_id: 'garment-test',
  category: 'tops', duration_seconds: 5, idempotency_key: 'request-original-123456',
  consent: { subject_authorized: true, cloud_processing: false },
}
const job: Job = {
  id: 'job-original', provider_id: body.provider_id, mode: body.mode, status: 'queued',
  created_at: '', updated_at: '', input: body, output_media_ids: [], error: null,
  cancel_requested: false, estimated_cost: null, actual_cost: null,
}
function memory(): KeyValueStore {
  const data = new Map<string, string>()
  return { get: key => data.get(key) ?? null, set: (key, value) => { data.set(key, value) }, remove: key => { data.delete(key) } }
}
beforeEach(() => { wardrobe.ui.data = defaultState(); clearToken(); vi.unstubAllGlobals() })

describe('请求恢复与去重', () => {
  it('先保存请求再发出，超时和重新打开后仍使用相同编号', async () => {
    const storage = memory()
    const send = vi.fn().mockRejectedValueOnce(new Error('timeout')).mockResolvedValue(job)
    const first = createSubmissionJournal(storage, 'https://wardrobe.example.com', send)
    await expect(first.submit(body)).rejects.toThrow('timeout')
    expect(first.load()).toEqual(body)
    const reopened = createSubmissionJournal(storage, 'https://wardrobe.example.com/', send)
    await expect(reopened.retry()).resolves.toEqual(job)
    expect(send.mock.calls.map(call => call[0])).toEqual([body, body])
    expect(reopened.load()).toBeNull()
  })
  it('没有确认的提交会阻止新的生成', async () => {
    const send = vi.fn().mockRejectedValue(new Error('offline'))
    const journal = createSubmissionJournal(memory(), 'https://wardrobe.example.com', send)
    await expect(journal.submit(body)).rejects.toThrow()
    await expect(journal.submit({ ...body, idempotency_key: 'new-request-456' })).rejects.toThrow('还没有确认')
    expect(send).toHaveBeenCalledTimes(1)
  })
  it('恢复时认证失效不能抹掉原请求', async () => {
    const send = vi.fn().mockRejectedValueOnce(new Error('timeout')).mockRejectedValueOnce(new ApiError('unauthorized', 401))
    const journal = createSubmissionJournal(memory(), 'https://wardrobe.example.com', send)
    await expect(journal.submit(body)).rejects.toThrow()
    await expect(journal.retry()).rejects.toThrow('unauthorized')
    expect(journal.load()).toEqual(body)
  })
  it('明确首次拒绝可以解除待处理状态', async () => {
    const journal = createSubmissionJournal(memory(), 'https://wardrobe.example.com', async () => { throw new ApiError('invalid', 422) })
    await expect(journal.submit(body)).rejects.toThrow('invalid')
    expect(journal.load()).toBeNull()
  })
  it('服务返回假成功或损坏数据时保留请求', async () => {
    const journal = createSubmissionJournal(memory(), 'https://wardrobe.example.com', async () => ({ id: 'wrong' } as Job))
    await expect(journal.submit(body)).rejects.toThrow('没有确认这次提交')
    expect(journal.load()).toEqual(body)
  })
  it('不同服务的请求恢复记录隔离', async () => {
    const storage = memory()
    const first = createSubmissionJournal(storage, 'https://one.example.com', async () => { throw new Error('timeout') })
    await expect(first.submit(body)).rejects.toThrow()
    expect(createSubmissionJournal(storage, 'https://two.example.com', async () => job).load()).toBeNull()
  })
  it('无法持久化时不发出生成请求', async () => {
    const send = vi.fn()
    const journal = createSubmissionJournal({ get: () => null, set: () => { throw new Error('disk full') }, remove: () => {} }, 'https://wardrobe.example.com', send)
    await expect(journal.submit(body)).rejects.toThrow('disk full')
    expect(send).not.toHaveBeenCalled()
  })
})

describe('服务地址与口令', () => {
  it('标准化来源，拒绝含密码、路径或不安全局域网地址', () => {
    expect(validBaseUrl('https://WARDROBE.example.com:443/')).toBe('https://wardrobe.example.com')
    expect(validBaseUrl('http://127.0.0.1:8000')).toBe('http://127.0.0.1:8000')
    for (const address of ['http://192.168.1.2:8000', 'https://user:pass@example.com', 'https://example.com/private', 'https://example.com/?key=secret']) {
      expect(() => validBaseUrl(address)).toThrow()
    }
  })
  it('切换服务不发送旧服务口令', async () => {
    wardrobe.ui.data.settings.serverUrl = 'https://one.example.com'
    setToken('secret-only-for-one')
    expect(hasToken()).toBe(true)
    wardrobe.ui.data.settings.serverUrl = 'https://two.example.com'
    const transport = vi.fn()
    vi.stubGlobal('uni', { request: transport })
    expect(hasToken()).toBe(false)
    await expect(request('/api/jobs')).rejects.toThrow('填写访问口令')
    expect(transport).not.toHaveBeenCalled()
  })
  it('HTTP失败返回可区分的状态码，供请求恢复决策使用', async () => {
    wardrobe.ui.data.settings.serverUrl = 'https://one.example.com'
    setToken('test-token')
    vi.stubGlobal('uni', { request: (options: any) => options.success({ statusCode: 409, data: { detail: { message: '冲突' } } }) })
    await expect(request('/api/jobs', 'POST', {})).rejects.toMatchObject({ status: 409, message: '冲突' })
  })
})
