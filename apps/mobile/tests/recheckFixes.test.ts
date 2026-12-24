import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { defaultState, type MediaAsset } from '../src/domain/schema'
import { demoState } from '../src/domain/demo'
import { createRepository } from '../src/repositories/state'
import { ApiError, type Job } from '../src/platform/api'
import { createSubmissionJournal, type SubmissionBody } from '../src/platform/submission'
import { kdf, type Envelope } from '../src/platform/vaultCrypto'
import type { RemoteBlob, Transport, VaultStatus } from '../src/platform/vaultTransport'
import { wardrobe } from '../src/stores/wardrobe'
import * as sync from '../src/platform/vaultSync'

const storage = new Map<string, string>()
const photos = new Map<string, Blob>()
const originalKdf = { ...kdf }
vi.mock('../src/platform/media', () => ({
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
const body: SubmissionBody = { provider_id: 'local-catvton', mode: 'photo_tryon', category: 'tops', person_media_id: 'person', garment_media_id: 'garment', duration_seconds: 5, idempotency_key: 'original-request', consent: { subject_authorized: true, cloud_processing: false } }
const job = { id: 'accepted-job', mode: body.mode, provider_id: body.provider_id, status: 'queued' } as Job

beforeEach(() => {
  storage.clear(); photos.clear()
  vi.stubGlobal('uni', { getStorageSync: (key: string) => storage.get(key) ?? '', setStorageSync: store.set, removeStorageSync: store.remove })
  wardrobe.ui.data = defaultState(); wardrobe.ui.demo = false
  wardrobe.ui.initialized = true; wardrobe.ui.loadingError = ''
  sync.resetVaultForTests()
})
afterEach(() => { sync.resetVaultForTests(); Object.assign(kdf, originalKdf); vi.restoreAllMocks(); vi.unstubAllGlobals() })

it('rejects a stale page without overwriting the wardrobe or recovery snapshot', () => {
  const first = createRepository(store), second = createRepository(store)
  const firstState = first.load().state, secondState = second.load().state
  first.save(firstState)
  const sample = demoState()
  firstState.media = sample.media; firstState.garments = [sample.garments[0]!]
  first.save(firstState)
  const before = new Map(storage)
  secondState.settings.displayName = 'Another tab'
  expect(() => second.save(secondState)).toThrow('另一个页面')
  expect(() => second.save(secondState)).toThrow('另一个页面')
  expect(storage).toEqual(before)
  const latest = second.load().state
  latest.settings.displayName = 'Fresh tab'
  second.save(latest)
  expect(first.load().state.garments).toHaveLength(1)
})

it('allows saving a recovered snapshot while keeping its valid recovery copy', () => {
  const repository = createRepository(store)
  repository.save(defaultState())
  repository.save(demoState())
  store.set('yixu.wardrobe.v1', 'broken')
  const loaded = repository.load()
  expect(loaded.recovered).toBe(true)
  const next = structuredClone(loaded.state)
  next.settings.displayName = 'Recovered wardrobe'
  repository.save(next, loaded.state)
  expect(repository.load().state.settings.displayName).toBe('Recovered wardrobe')
  expect(JSON.parse(store.get('yixu.wardrobe.v1.previous')!).settings.displayName).toBe('')
})

it('does not intercept admin or arbitrary same-origin pages and preserves the offline shell', async () => {
  const handlers = new Map<string, (event: any) => void>()
  const cache = new Map<string, Response>([['/', new Response('WARDROBE_APP')]])
  const fetcher = vi.fn().mockRejectedValue(new TypeError('offline'))
  const cacheApi = { open: async () => ({ put: async (key: string, value: Response) => { cache.set(key, value) } }), match: async (key: string) => cache.get(key)?.clone() }
  runInNewContext(readFileSync(new URL('../public/sw.js', import.meta.url), 'utf8'), {
    self: { location: { origin: 'https://test.invalid' }, addEventListener: (name: string, callback: (event: any) => void) => handlers.set(name, callback) },
    caches: cacheApi, fetch: fetcher, URL, Response, setTimeout, clearTimeout,
  })
  for (const path of ['/admin', '/admin/', '/admin/app.js', '/other-page', '/api/jobs']) {
    const respondWith = vi.fn()
    handlers.get('fetch')!({ request: { method: 'GET', mode: 'navigate', url: 'https://test.invalid' + path }, respondWith })
    expect(respondWith).not.toHaveBeenCalled()
  }
  let response!: Promise<Response>
  handlers.get('fetch')!({ request: { method: 'GET', mode: 'navigate', url: 'https://test.invalid/' }, respondWith: (value: Promise<Response>) => { response = value } })
  expect(await (await response).text()).toBe('WARDROBE_APP')
})

it('keeps unknown requests with their account and lets another account submit', async () => {
  const first = createSubmissionJournal(store, 'https://test.invalid', async () => { throw new TypeError('response lost') }, 'account:a')
  await expect(first.submit(body)).rejects.toThrow('response lost')
  const second = createSubmissionJournal(store, 'https://test.invalid', async () => job, 'account:b')
  expect(second.load()).toBeNull()
  await expect(second.submit({ ...body, idempotency_key: 'different-account-request' })).resolves.toBe(job)
  expect(first.load()?.idempotency_key).toBe(body.idempotency_key)
  const reopened = createSubmissionJournal(store, 'https://test.invalid', async () => job, 'account:a')
  await expect(reopened.retry()).resolves.toBe(job)
  expect(first.load()).toBeNull()
})

it('looks up legacy requests without replaying them under another account', async () => {
  const legacy = 'yixu.pending-job.v1:https://test.invalid'
  store.set(legacy, JSON.stringify(body))
  const send = vi.fn(async () => job)
  const other = createSubmissionJournal(store, 'https://test.invalid', send, 'account:b', async () => { throw new ApiError('not owned', 404) })
  await expect(other.submit({ ...body, idempotency_key: 'account-b-request' })).resolves.toBe(job)
  expect(store.get(legacy)).not.toBeNull()
  const ownerSend = vi.fn()
  const owner = createSubmissionJournal(store, 'https://test.invalid', ownerSend, 'account:a', async () => job)
  await expect(owner.submit(body)).rejects.toThrow('旧版本留下的提交')
  await expect(owner.retry()).resolves.toBe(job)
  expect(ownerSend).not.toHaveBeenCalled()
  expect(store.get(legacy)).toBeNull()
})

it('retains a legacy request when lookup is offline', async () => {
  store.set('yixu.pending-job.v1:https://test.invalid', JSON.stringify(body))
  const send = vi.fn()
  const journal = createSubmissionJournal(store, 'https://test.invalid', send, 'account:a', async () => { throw new TypeError('offline') })
  await expect(journal.submit(body)).rejects.toThrow('offline')
  expect(send).not.toHaveBeenCalled()
  expect(journal.hasLegacy()).toBe(true)
})

it('clears a new request rejected for capacity but preserves an uncertain recovery', async () => {
  const send = vi.fn().mockRejectedValue(new ApiError('capacity full', 507))
  const journal = createSubmissionJournal(store, 'https://test.invalid', send, 'account:a')
  await expect(journal.submit(body)).rejects.toThrow('capacity full')
  expect(journal.load()).toBeNull()
  send.mockRejectedValueOnce(new TypeError('response lost'))
  await expect(journal.submit(body)).rejects.toThrow('response lost')
  await expect(journal.retry()).rejects.toThrow('capacity full')
  expect(journal.load()).not.toBeNull()
})

it('migrates an unconfirmed legacy request only after its input ownership is verified', async () => {
  store.set('yixu.pending-job.v1:https://test.invalid', JSON.stringify(body))
  const send = vi.fn(async () => job)
  const journal = createSubmissionJournal(store, 'https://test.invalid', send, 'account:a', async () => null)
  await expect(journal.submit({ ...body, idempotency_key: 'new-request' })).rejects.toThrow('还没有确认')
  expect(send).not.toHaveBeenCalled()
  expect(journal.load()?.idempotency_key).toBe(body.idempotency_key)
  await journal.retry()
  expect(send).toHaveBeenCalledWith(body)
})

class EmptyVault implements Transport {
  envelope: Envelope | null = null
  blobs = new Map<string, Uint8Array>()
  document: { data: Uint8Array, version: number } | null = null
  async status(): Promise<VaultStatus> {
    return { entitlement: { state: 'active', storage_enabled: true, quota_bytes: 1048576, used_bytes: 0, plan: null, plan_expires_at: null, grace_ends_at: null, can_read: true, can_write: true }, has_key: !!this.envelope, key_version: this.envelope ? 1 : 0, state_version: this.document?.version ?? 0, state_updated_at: null, max_blob_bytes: 1048576, epoch: 0 }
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

it('backs up saved results alone and repairs missing files even without new edits', async () => {
  kdf.iterations = 1000; kdf.minIterations = 1
  const server = new EmptyVault()
  const asset: MediaAsset = { id: 'saved-result', kind: 'result', storage: 'indexeddb', path: 'saved-result', mime: 'image/png', size: 64, name: 'Saved result', createdAt: '2026-11-23T12:00:00Z' }
  wardrobe.ui.data.media = [asset]
  photos.set(asset.id, new Blob([new Uint8Array(64)], { type: asset.mime }))
  sync.setTransport(server); sync.wireVault(); sync.bindUser('test-user')
  await sync.setupVault('isolated storage password')
  expect(sync.vault.status).toBe('idle')
  expect(server.document?.version).toBe(1)
  expect(server.blobs.has(asset.id)).toBe(true)
  server.blobs.clear()
  await sync.syncNow()
  expect(server.blobs.has(asset.id)).toBe(true)
  expect(server.document?.version).toBe(2)
})
