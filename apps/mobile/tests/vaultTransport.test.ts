import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { defaultState } from '../src/domain/schema'
import { wardrobe } from '../src/stores/wardrobe'
import { setToken } from '../src/platform/api'
import { HttpTransport, VaultError } from '../src/platform/vaultTransport'

const json = (status: number, body: unknown, headers: Record<string, string> = {}) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } })
let fetchMock: ReturnType<typeof vi.fn>

beforeEach(() => {
  vi.useFakeTimers()
  vi.stubGlobal('uni', { getStorageSync: () => '', setStorageSync: () => undefined, removeStorageSync: () => undefined })
  wardrobe.ui.data = defaultState(); wardrobe.ui.initialized = true
  wardrobe.settings({ serverUrl: 'http://localhost:8000' }); setToken('household-token-0123456789abcdef')
  fetchMock = vi.fn(); vi.stubGlobal('fetch', fetchMock)
})
afterEach(() => { vi.useRealTimers() })

describe('云存储传输', () => {
  it('分页包含空页时仍能读取后续照片', async () => {
    fetchMock.mockResolvedValueOnce(json(200, { blobs: [], next: 'missing', epoch: 1 }))
      .mockResolvedValueOnce(json(200, { blobs: [{ id: 'present', size: 1, sha256: '' }], next: null, epoch: 1 }))
    expect(await new HttpTransport().listBlobs(false)).toHaveLength(1)
    expect(fetchMock.mock.calls[1]![0]).toContain('verify=false&after=missing')
  })
  it('分页中途被清空时不接受混合清单', async () => {
    fetchMock.mockResolvedValueOnce(json(200, { blobs: [], next: 'last', epoch: 1 }))
      .mockResolvedValueOnce(json(200, { blobs: [], next: null, epoch: 2 }))
    await expect(new HttpTransport().listBlobs()).rejects.toMatchObject({ code: 'vault_reset' })
  })
  it('重复分页游标会终止请求', async () => {
    fetchMock.mockImplementation(async () => json(200, { blobs: [], next: 'last', epoch: 1 }))
    await expect(new HttpTransport().listBlobs()).rejects.toMatchObject({ code: 'invalid_inventory' })
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })
  it('传输实例固定首次请求的服务器和凭证', async () => {
    fetchMock.mockImplementation(async () => json(200, { blobs: [] }))
    const transport = new HttpTransport()
    await transport.listBlobs()
    wardrobe.settings({ serverUrl: 'https://new.example.com' }); setToken('new-household-token')
    await transport.listBlobs()
    expect(fetchMock.mock.calls[1]![0]).toBe('http://localhost:8000/api/vault/blobs?limit=200&verify=true&after=')
    expect(fetchMock.mock.calls[1]![1].headers.Authorization).toBe('Bearer household-token-0123456789abcdef')
  })
  it('取消会立即结束限速等待，不再重试', async () => {
    fetchMock.mockResolvedValue(json(429, {}, { 'retry-after': '30' }))
    const transport = new HttpTransport()
    const pending = transport.listBlobs().catch((error) => error)
    await vi.advanceTimersByTimeAsync(1)
    transport.cancel()
    expect(await pending).toMatchObject({ code: 'cancelled' })
    await vi.advanceTimersByTimeAsync(30_000)
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })
  it('协议二打包引用清单，并传递清空代次和读取快照代次', async () => {
    fetchMock.mockResolvedValueOnce(json(200, { version: 4 })).mockResolvedValueOnce(new Response(new Uint8Array([8]), { headers: { 'x-vault-version': '4', 'x-vault-epoch': '2' } }))
    const transport = new HttpTransport()
    await transport.putState(new Uint8Array([1, 2]), 3, 'device-1', ['photo-1'], 2)
    const init = fetchMock.mock.calls[0]![1]
    expect(init.headers).toMatchObject({ 'X-Vault-Protocol': '2', 'X-Vault-Epoch': '2' })
    const body = init.body as Uint8Array
    const length = new DataView(body.buffer).getUint32(0)
    expect(JSON.parse(new TextDecoder().decode(body.slice(4, 4 + length)))).toEqual(['photo-1'])
    expect([...body.slice(4 + length)]).toEqual([1, 2])
    expect(await transport.getState()).toEqual({ data: new Uint8Array([8]), version: 4, epoch: 2 })
  })
  it('每个请求都带凭证，发往同一个来源', async () => {
    fetchMock.mockResolvedValue(json(200, { blobs: [] }))
    await new HttpTransport().listBlobs()
    const [url, init] = fetchMock.mock.calls[0]!
    expect(url).toBe('http://localhost:8000/api/vault/blobs?limit=200&verify=true&after=')
    expect(init.headers.Authorization).toBe('Bearer household-token-0123456789abcdef'); expect(init.redirect).toBe('error'); expect(init.cache).toBe('no-store')
  })
  it('被要求放慢（429）时按 Retry-After 等待后重试，成功就继续', async () => {
    fetchMock.mockResolvedValueOnce(json(429, { detail: { code: 'rate_limited', message: 'slow' } }, { 'retry-after': '3' })).mockResolvedValueOnce(json(200, { blobs: [{ id: 'a', size: 1, sha256: '' }] }))
    const pending = new HttpTransport().listBlobs()
    await vi.advanceTimersByTimeAsync(2900)
    expect(fetchMock).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(200)
    expect(await pending).toHaveLength(1); expect(fetchMock).toHaveBeenCalledTimes(2)
  })
  it('一直被限速：重试 3 次后报错，不会无限等', async () => {
    fetchMock.mockResolvedValue(json(429, { detail: { code: 'rate_limited', message: '请求过于频繁' } }, { 'retry-after': '1' }))
    const pending = new HttpTransport().listBlobs().catch((e) => e)
    await vi.advanceTimersByTimeAsync(10_000)
    const error = await pending
    expect(error).toBeInstanceOf(VaultError); expect(error.code).toBe('rate_limited'); expect(fetchMock).toHaveBeenCalledTimes(4)
  })
  it('网络不通：离线错误，便于界面显示“联网后自动同步”', async () => {
    fetchMock.mockRejectedValue(new TypeError('Failed to fetch'))
    await expect(new HttpTransport().status()).rejects.toMatchObject({ code: 'offline', status: 0 })
  })
  it('服务器的错误码和版本号原样带出：冲突、已存在、额度', async () => {
    fetchMock.mockResolvedValueOnce(json(409, { detail: { code: 'version_conflict', message: 'x', current_version: 7 } }))
    await expect(new HttpTransport().putState(new Uint8Array([1]), 3, 'dev')).rejects.toMatchObject({ code: 'version_conflict', status: 409, currentVersion: 7 })
    fetchMock.mockResolvedValueOnce(json(507, { detail: { code: 'storage_quota_exceeded', message: '满了' } }))
    await expect(new HttpTransport().putBlob('b1', new Uint8Array([1]))).rejects.toMatchObject({ code: 'storage_quota_exceeded', status: 507 })
  })
  it('没有密钥/没有数据时返回 null，而不是报错', async () => {
    fetchMock.mockResolvedValueOnce(json(404, { detail: { code: 'key_not_found', message: '' } })).mockResolvedValueOnce(json(404, { detail: { code: 'state_not_found', message: '' } }))
    expect(await new HttpTransport().getKey()).toBeNull(); expect(await new HttpTransport().getState()).toBeNull()
  })
  it('保存衣橱数据时带上期望版本和设备编号，读取时带回版本号', async () => {
    fetchMock.mockResolvedValueOnce(json(200, { version: 4 })).mockResolvedValueOnce(new Response(new Uint8Array([9, 8, 7]), { status: 200, headers: { 'x-vault-version': '4' } }))
    expect(await new HttpTransport().putState(new Uint8Array([1, 2]), 3, 'dev-1')).toBe(4)
    expect(fetchMock.mock.calls[0]![1].headers).toMatchObject({ 'X-Vault-Expected-Version': '3', 'X-Vault-Device': 'dev-1' })
    expect(await new HttpTransport().getState()).toEqual({ data: new Uint8Array([9, 8, 7]), version: 4 })
  })
  it('素材编号会被编码，不会改变请求路径', async () => {
    fetchMock.mockResolvedValue(new Response(new Uint8Array([1]), { status: 200 }))
    await new HttpTransport().getBlob('a/b?c')
    expect(fetchMock.mock.calls[0]![0]).toBe('http://localhost:8000/api/vault/blobs/a%2Fb%3Fc')
  })
})
