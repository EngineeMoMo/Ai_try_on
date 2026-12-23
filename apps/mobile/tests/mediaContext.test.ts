import { beforeEach, expect, it, vi } from 'vitest'
import type { MediaAsset } from '../src/domain/schema'
import { readBlob, setBlobFallback } from '../src/platform/media'

const files = new Map<string, Blob>()
let beforeRead: () => void = () => undefined
const database = {
  transaction: () => {
    const transaction: any = { abort() { transaction.onabort?.() } }
    const request = (action: () => unknown) => {
      const result: any = {}
      queueMicrotask(() => { result.result = action(); result.onsuccess?.(); transaction.oncomplete?.() })
      return result
    }
    transaction.objectStore = () => ({
      get: (identifier: string) => request(() => { beforeRead(); return files.get(identifier) }),
      put: (blob: Blob, identifier: string) => request(() => { files.set(identifier, blob); return identifier }),
    })
    return transaction
  },
}
vi.stubGlobal('indexedDB', { open: () => { const request: any = { result: database }; queueMicrotask(() => request.onsuccess()); return request } })
const asset: MediaAsset = { id: 'photo', path: 'photo', storage: 'indexeddb', kind: 'garment', mime: 'image/png', size: 3, name: 'photo', createdAt: '2026-11-23T12:00:00Z' }
beforeEach(() => { files.clear(); beforeRead = () => undefined; setBlobFallback(null) })

it('没有登录云账号时仍可读取本机照片供家庭口令生成', async () => {
  const blob = new Blob(['png'], { type: asset.mime })
  files.set(asset.id, blob)
  setBlobFallback(async () => null, () => () => { throw new Error('no cloud session') })
  expect(await readBlob(asset)).toBe(blob)
})

it('本机读取期间切换账号时不会用新账号获取旧引用', async () => {
  let generation = 0
  const fetch = vi.fn(async () => new Blob(['png']))
  setBlobFallback(fetch, () => { const captured = generation; return () => { if (generation !== captured) throw new Error('changed') } })
  beforeRead = () => { generation++ }
  await expect(readBlob(asset)).rejects.toThrow('changed')
  expect(fetch).not.toHaveBeenCalled()
})

it('远程读取期间切换账号不缓存旧照片', async () => {
  let generation = 0
  setBlobFallback(async () => { generation++; return new Blob(['png']) }, () => { const captured = generation; return () => { if (generation !== captured) throw new Error('changed') } })
  await expect(readBlob(asset)).rejects.toThrow('changed')
  expect(files.size).toBe(0)
})

it('正常云端读取会保存可离线读取的副本', async () => {
  const blob = new Blob(['png'])
  setBlobFallback(async () => blob)
  expect(await readBlob(asset)).toBe(blob)
  setBlobFallback(null)
  expect(await readBlob(asset)).toBe(blob)
})
