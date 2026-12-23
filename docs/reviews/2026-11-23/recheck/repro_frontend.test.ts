import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { defaultState, type MediaAsset } from '../../../../apps/mobile/src/domain/schema'
import { demoState } from '../../../../apps/mobile/src/domain/demo'
import { createRepository } from '../../../../apps/mobile/src/repositories/state'
import { ApiError } from '../../../../apps/mobile/src/platform/api'
import { createSubmissionJournal, type SubmissionBody } from '../../../../apps/mobile/src/platform/submission'
import { kdf, type Envelope } from '../../../../apps/mobile/src/platform/vaultCrypto'
import type { RemoteBlob, Transport, VaultStatus } from '../../../../apps/mobile/src/platform/vaultTransport'
import { wardrobe } from '../../../../apps/mobile/src/stores/wardrobe'
import * as sync from '../../../../apps/mobile/src/platform/vaultSync'

const storage = new Map<string, string>()
const photos = new Map<string, Blob>()
const originalKdf = { ...kdf }
vi.mock('../../../../apps/mobile/src/platform/media', () => ({
  isApp: () => false,
  listStoredIds: async () => [...photos.keys()],
  readLocalBlob: async (asset: MediaAsset) => photos.get(asset.id) ?? null,
  setBlobFallback: () => undefined,
  removeMedia: async (asset: MediaAsset) => { photos.delete(asset.id) },
  removeStoredBlob: async (identifier: string) => { photos.delete(identifier) },
  saveBlob: async () => { throw new Error('unused') },
  persistAppFile: async () => { throw new Error('unused') },
}))
const store = { get: (key: string) => storage.get(key) ?? null, set: (key: string, value: string) => { storage.set(key, value) }, remove: (key: string) => { storage.delete(key) } }

beforeEach(() => {
  storage.clear(); photos.clear()
  vi.stubGlobal('uni', { getStorageSync: (key: string) => storage.get(key) ?? '', setStorageSync: store.set, removeStorageSync: store.remove })
  wardrobe.ui.data = defaultState(); wardrobe.ui.demo = false
  wardrobe.ui.initialized = true; wardrobe.ui.loadingError = ''
  sync.resetVaultForTests()
})
afterEach(() => { sync.resetVaultForTests(); Object.assign(kdf, originalKdf); vi.restoreAllMocks(); vi.unstubAllGlobals() })

it('a second tab overwrites a garment added in the first tab and then overwrites recovery', () => {
  const first = createRepository(store), second = createRepository(store)
  const firstState = first.load().state, secondState = second.load().state
  const sample = demoState()
  firstState.media = sample.media
  firstState.garments = [sample.garments[0]!]
  first.save(firstState)
  secondState.settings.displayName = 'Another tab'
  second.save(secondState)
  expect(first.load().state.garments).toHaveLength(0)
  secondState.settings.temperature = 21
  second.save(secondState)
  expect(JSON.parse(storage.get('yixu.wardrobe.v1.previous')!).garments).toHaveLength(0)
})

it('visiting admin replaces the service worker offline wardrobe shell', async () => {
  const handlers = new Map<string, (event: any) => void>()
  const cache = new Map<string, Response>([['/', new Response('WARDROBE_APP')]])
  const fetcher = vi.fn(async () => new Response('ADMIN_CONSOLE'))
  const cacheApi = {
    open: async () => ({ put: async (key: string, value: Response) => { cache.set(key, value) } }),
    match: async (key: string) => cache.get(key)?.clone(),
  }
  runInNewContext(readFileSync(new URL('../../../../apps/mobile/public/sw.js', import.meta.url), 'utf8'), {
    self: { location: { origin: 'https://review.invalid' }, addEventListener: (name: string, callback: (event: any) => void) => handlers.set(name, callback) },
    caches: cacheApi, fetch: fetcher, URL, Response,
  })
  let result!: Promise<Response>
  handlers.get('fetch')!({ request: { method: 'GET', mode: 'navigate', url: 'https://review.invalid/admin/' }, respondWith: (response: Promise<Response>) => { result = response } })
  expect(await (await result).text()).toBe('ADMIN_CONSOLE')
  await Promise.resolve()
  fetcher.mockRejectedValueOnce(new TypeError('offline'))
  handlers.get('fetch')!({ request: { method: 'GET', mode: 'navigate', url: 'https://review.invalid/' }, respondWith: (response: Promise<Response>) => { result = response } })
  expect(await (await result).text()).toBe('ADMIN_CONSOLE')
})

it('a pending submission from account A blocks account B on the same server', async () => {
  const body: SubmissionBody = { provider_id: 'local-catvton', mode: 'photo_tryon', category: 'tops', person_media_id: 'a-person', garment_media_id: 'a-garment', duration_seconds: 5, idempotency_key: 'review-pending-a', consent: { subject_authorized: true, cloud_processing: false } }
  const first = createSubmissionJournal(store, 'https://review.invalid', async () => { throw new TypeError('response lost') })
  await expect(first.submit(body)).rejects.toThrow('response lost')
  const second = createSubmissionJournal(store, 'https://review.invalid', async () => { throw new ApiError('media belongs to A', 404) })
  expect(second.load()?.idempotency_key).toBe(body.idempotency_key)
  await expect(second.retry()).rejects.toThrow('media belongs to A')
  await expect(second.submit({ ...body, idempotency_key: 'review-new-b' })).rejects.toThrow()
  expect(second.load()?.idempotency_key).toBe(body.idempotency_key)
})

class EmptyVault implements Transport {
  envelope: Envelope | null = null
  blobs = new Map<string, Uint8Array>()
  document: { data: Uint8Array, version: number } | null = null
  async status(): Promise<VaultStatus> {
    return { entitlement: { state: 'active', storage_enabled: true, quota_bytes: 1048576, used_bytes: 0, plan: null, plan_expires_at: null, grace_ends_at: null, can_read: true, can_write: true },
      has_key: !!this.envelope, key_version: this.envelope ? 1 : 0, state_version: this.document?.version ?? 0, state_updated_at: null, max_blob_bytes: 1048576, epoch: 0 }
  }
  async getKey() { return this.envelope ? { envelope: this.envelope, version: 1, epoch: 0 } : null }
  async putKey(envelope: Envelope) { this.envelope = envelope; return 1 }
  async listBlobs(): Promise<RemoteBlob[]> { return [...this.blobs].map(([identifier, data]) => ({ id: identifier, size: data.length, sha256: '' })) }
  async putBlob(identifier: string, data: Uint8Array) { this.blobs.set(identifier, data) }
  async getBlob(identifier: string) { return this.blobs.get(identifier)! }
  async deleteBlob(identifier: string) { this.blobs.delete(identifier) }
  async getState() { return this.document }
  async putState(data: Uint8Array, expected: number) { this.document = { data, version: expected + 1 }; return expected + 1 }
  async purge() { this.envelope = null; this.document = null; this.blobs.clear() }
}

it('a wardrobe containing only saved results claims synced without uploading anything', async () => {
  kdf.iterations = 1000; kdf.minIterations = 1
  const server = new EmptyVault()
  const asset: MediaAsset = { id: 'review-result', kind: 'result', storage: 'indexeddb', path: 'review-result', mime: 'image/png', size: 64, name: 'Saved result', createdAt: '2026-11-23T12:00:00Z' }
  wardrobe.ui.data.media = [asset]
  photos.set(asset.id, new Blob([new Uint8Array(64)], { type: asset.mime }))
  sync.setTransport(server); sync.wireVault(); sync.bindUser('review-user')
  await sync.setupVault('isolated review storage password')
  expect(sync.vault.status).toBe('idle')
  expect(sync.vault.lastSyncAt).not.toBe('')
  expect(server.document).toBeNull()
  expect(server.blobs.size).toBe(0)
})
