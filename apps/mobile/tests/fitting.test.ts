import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { demoState } from '../src/domain/demo'
import { gaveWay, pickForFitting } from '../src/domain/fitting'
import { ApiError, type Job } from '../src/platform/api'
import { createPoller, finishedSince, isWorking } from '../src/platform/jobPolling'
import { createSubmissionJournal, type SubmissionBody } from '../src/platform/submission'

const garments = demoState().garments
const all = (category: string) => garments.filter((g) => g.category === category)
const [top, otherTop] = all('tops') as [typeof garments[0], typeof garments[0]]
const [bottom, otherBottom] = all('bottoms') as [typeof garments[0], typeof garments[0]]
const dress = all('one-pieces')[0]!
const pick = (picked: string[], garment: typeof top, pairs = true) => pickForFitting(picked, garment, garments, pairs)

describe('选要试的衣服', () => {
  it('上装和下装可以一起选，不管先点哪件，上装都排在前面', () => {
    expect(pick(pick([], top), bottom)).toEqual([top.id, bottom.id])
    expect(pick(pick([], bottom), top)).toEqual([top.id, bottom.id])
  })
  it('换一件只换同一类，另一件留着', () => {
    expect(pick([top.id, bottom.id], otherTop)).toEqual([otherTop.id, bottom.id])
    expect(pick([top.id, bottom.id], otherBottom)).toEqual([top.id, otherBottom.id])
  })
  it('连衣裙是整套，会换掉上装和下装，反过来也一样', () => {
    expect(pick([top.id, bottom.id], dress)).toEqual([dress.id])
    expect(pick([dress.id], bottom)).toEqual([bottom.id])
  })
  it('再点一下就取消，另一件不受影响', () => {
    expect(pick([top.id, bottom.id], top)).toEqual([bottom.id])
    expect(pick([bottom.id], bottom)).toEqual([])
  })
  it('让出来的是哪几类说得出名字；同一类换一件、再点一下取消都不算', () => {
    const gone = (before: string[], garment: typeof top, pairs = true) => gaveWay(before, pick(before, garment, pairs), garments)
    expect(gone([top.id, bottom.id], dress)).toEqual(['上装', '下装'])
    expect(gone([bottom.id], dress)).toEqual(['下装'])
    expect(gone([dress.id], top)).toEqual(['连衣裙'])
    expect(gone([top.id], bottom, false)).toEqual(['上装']) // One at a time: the top cannot stay.
    expect(gone([top.id], bottom)).toEqual([])
    expect(gone([top.id, bottom.id], otherTop)).toEqual([])
    expect(gone([], dress)).toEqual([])
  })
  it('服务一次只能试一件时，永远只选中一件', () => {
    expect(pick([top.id], bottom, false)).toEqual([bottom.id])
    expect(pick([top.id], otherTop, false)).toEqual([otherTop.id])
  })
})

const job = (id: string, status: string): Job => ({
  id, provider_id: 'local-catvton', mode: 'photo_tryon', status, created_at: '', updated_at: '', input: { provider_id: 'local-catvton', mode: 'photo_tryon', duration_seconds: 5 },
  output_media_ids: [], error: null, cancel_requested: false, estimated_cost: null, actual_cost: null,
})

describe('试穿进度自动更新', () => {
  beforeEach(() => { vi.useFakeTimers() })
  afterEach(() => { vi.useRealTimers() })

  /** A poller over a fake server; `answers` are the statuses the one job goes through. */
  function setup(answers: Array<string | Error>, first = 'queued') {
    let jobs = [job('a', first)]
    const page = { visible: true }
    const load = vi.fn(async () => {
      const next = answers.shift() ?? jobs[0]!.status
      if (next instanceof Error) throw next
      jobs = [job('a', next)]
    })
    const poller = createPoller({ needed: () => jobs.some(isWorking), load, visible: () => page.visible })
    return { poller, load, page, status: () => jobs[0]!.status, restart: (status: string) => { jobs = [job('a', status)]; poller.update() } }
  }

  it('任务没结束就每 3 秒问一次，结束后不再问', async () => {
    const { poller, load, status } = setup(['running', 'running', 'succeeded'])
    poller.update()
    expect(load).toHaveBeenCalledTimes(0)
    await vi.advanceTimersByTimeAsync(9000)
    expect(status()).toBe('succeeded')
    await vi.advanceTimersByTimeAsync(600_000)
    expect(load).toHaveBeenCalledTimes(3)
  })
  it('没有在处理的任务时一次也不问；待人工核对的任务也不算', async () => {
    for (const status of ['succeeded', 'failed', 'canceled', 'submission_unknown']) {
      const { poller, load } = setup([], status)
      poller.update()
      await vi.advanceTimersByTimeAsync(60_000)
      expect(load, status).not.toHaveBeenCalled()
    }
  })
  it('重复通知不会让请求变多', async () => {
    const { poller, load } = setup([])
    for (let i = 0; i < 10; i++) poller.update()
    await vi.advanceTimersByTimeAsync(3000)
    for (let i = 0; i < 10; i++) poller.update()
    await vi.advanceTimersByTimeAsync(3000)
    expect(load).toHaveBeenCalledTimes(2)
  })
  it('上一次还没答复时不发下一次', async () => {
    let release = () => {}
    const load = vi.fn(() => new Promise<void>((resolve) => { release = resolve }))
    const poller = createPoller({ needed: () => true, load, visible: () => true })
    poller.update()
    await vi.advanceTimersByTimeAsync(3000)
    poller.update()
    await vi.advanceTimersByTimeAsync(60_000)
    expect(load).toHaveBeenCalledTimes(1)
    release()
    await vi.advanceTimersByTimeAsync(3000)
    expect(load).toHaveBeenCalledTimes(2)
    poller.stop()
  })
  it('页面在后台时不请求，回到前台后继续', async () => {
    const { poller, load, page } = setup(['running'])
    page.visible = false
    poller.update()
    await vi.advanceTimersByTimeAsync(60_000)
    expect(load).not.toHaveBeenCalled()
    page.visible = true
    await vi.advanceTimersByTimeAsync(3000)
    expect(load).toHaveBeenCalledTimes(1)
    poller.stop()
  })
  it('服务连不上时间隔逐次加倍，最长半分钟，恢复后回到 3 秒', async () => {
    const down = new Error('连接失败')
    const { poller, load } = setup([down, down, down, down, down, 'running'])
    poller.update()
    const times: number[] = []
    for (let second = 1; second <= 130; second++) {
      const before = load.mock.calls.length
      await vi.advanceTimersByTimeAsync(1000)
      if (load.mock.calls.length > before) times.push(second)
    }
    expect(times.slice(0, 7)).toEqual([3, 9, 21, 45, 75, 105, 108])
    poller.stop()
  })
  it('口令失效时立刻停止：反复用错口令会让服务锁定这个地址；重新连上后继续', async () => {
    const { poller, load, restart } = setup([new ApiError('访问口令无效', 401), 'succeeded'])
    poller.update()
    await vi.advanceTimersByTimeAsync(600_000)
    expect(load).toHaveBeenCalledTimes(1)
    restart('running')
    await vi.advanceTimersByTimeAsync(3000)
    expect(load).toHaveBeenCalledTimes(2)
  })
  it('离开页面后不再请求，正在等的那次也不会接着排下一次', async () => {
    const { poller, load } = setup([])
    poller.update()
    await vi.advanceTimersByTimeAsync(3000)
    poller.stop()
    poller.update()
    await vi.advanceTimersByTimeAsync(60_000)
    expect(load).toHaveBeenCalledTimes(1)
  })
  it('只报告刚刚结束的任务', () => {
    const before = [job('a', 'running'), job('b', 'queued'), job('c', 'succeeded')]
    const after = [job('a', 'succeeded'), job('b', 'running'), job('c', 'succeeded'), job('d', 'failed')]
    expect(finishedSince(before, after).map((j) => j.id)).toEqual(['a'])
  })
})

it('恢复未送达的请求时，下装不会丢', async () => {
  const body: SubmissionBody = {
    provider_id: 'local-catvton', mode: 'photo_tryon', person_media_id: 'person', garment_media_id: 'top', bottoms_media_id: 'bottom', category: 'tops',
    duration_seconds: 5, idempotency_key: 'pair-request-1', consent: { subject_authorized: true, cloud_processing: false },
  }
  const data = new Map<string, string>()
  const storage = { get: (key: string) => data.get(key) ?? null, set: (key: string, value: string) => { data.set(key, value) }, remove: (key: string) => { data.delete(key) } }
  const send = vi.fn().mockRejectedValueOnce(new Error('timeout')).mockResolvedValue({ ...job('a', 'queued'), input: body })
  await expect(createSubmissionJournal(storage, 'https://wardrobe.example.com', send).submit(body)).rejects.toThrow('timeout')
  await createSubmissionJournal(storage, 'https://wardrobe.example.com', send).retry()
  expect(send.mock.calls.map((call) => call[0])).toEqual([body, body])
})
