import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { defaultState, type MediaAsset } from '../src/domain/schema'

const media = vi.hoisted(() => ({ saveBlob: vi.fn(), removeMedia: vi.fn(), isApp: vi.fn(() => false) }))
vi.mock('../src/platform/media', () => ({ ...media, listStoredIds: vi.fn(), removeStoredBlob: vi.fn(), readBlob: vi.fn(), persistAppFile: vi.fn() }))
const { wardrobe } = await import('../src/stores/wardrobe')
const api = await import('../src/platform/api')
const asset: MediaAsset = { id: 'downloaded', storage: 'indexeddb', path: 'downloaded', kind: 'result', name: 'result', mime: 'image/png', size: 4, createdAt: '2026-11-23T12:00:00Z' }
const info = { id: 'result-id', mime_type: 'image/png', size_bytes: 4 }

beforeEach(() => {
  wardrobe.ui.data = defaultState(); wardrobe.ui.data.settings.serverUrl = 'http://localhost:8000'
  api.clearToken(); api.setSessionToken('account-A')
  vi.stubGlobal('uni', { request: (options: any) => options.success({ statusCode: 200, data: info }) })
  vi.stubGlobal('fetch', vi.fn(async () => new Response(new Uint8Array(4), { headers: { 'content-type': 'image/png' } })))
  media.saveBlob.mockResolvedValue(asset); media.removeMedia.mockResolvedValue(undefined)
})
afterEach(() => { vi.clearAllMocks(); vi.unstubAllGlobals() })

it('账号未变化时完成保存', async () => { expect(await api.downloadResult('result-id')).toEqual(asset); expect(media.removeMedia).not.toHaveBeenCalled() })

it.each(['info', 'download', 'stream', 'persist'])('在%s阶段换账号不会提交旧结果', async (stage) => {
  if (stage === 'info') vi.stubGlobal('uni', { request: (options: any) => { api.setSessionToken('account-B'); options.success({ statusCode: 200, data: info }) } })
  if (stage === 'download') vi.mocked(fetch).mockImplementation(async () => { api.setSessionToken('account-B'); return new Response(new Uint8Array(4)) })
  if (stage === 'stream') vi.mocked(fetch).mockResolvedValue(new Response(new ReadableStream({ pull(controller) { api.setSessionToken('account-B'); controller.enqueue(new Uint8Array(4)); controller.close() } }), { headers: { 'content-type': 'image/png' } }))
  if (stage === 'persist') media.saveBlob.mockImplementation(async () => { api.setSessionToken('account-B'); return asset })
  await expect(api.downloadResult('result-id')).rejects.toThrow('账号或服务已改变')
  if (stage === 'persist') expect(media.removeMedia).toHaveBeenCalledWith(asset)
  else expect(media.saveBlob).not.toHaveBeenCalled()
})

it('服务切换后再切回也不能继续旧下载', async () => {
  vi.mocked(fetch).mockImplementation(async () => { wardrobe.ui.data.settings.serverUrl = 'http://localhost:8001'; wardrobe.ui.data.settings.serverUrl = 'http://localhost:8000'; return new Response(new Uint8Array(4)) })
  await expect(api.downloadResult('result-id')).rejects.toThrow('账号或服务已改变')
  expect(media.saveBlob).not.toHaveBeenCalled()
})

it('页面在持久化期间退出会清理未提交的文件', async () => {
  let active = true
  media.saveBlob.mockImplementation(async () => { active = false; return asset })
  await expect(api.downloadResult('result-id', () => { if (!active) throw new Error('page closed') })).rejects.toThrow('page closed')
  expect(media.removeMedia).toHaveBeenCalledWith(asset)
})
