import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { defaultState, type MediaAsset } from '../src/domain/schema'
import { kdf, type Envelope } from '../src/platform/vaultCrypto'
import { VaultError, type RemoteBlob, type Transport, type VaultStatus } from '../src/platform/vaultTransport'
import { wardrobe } from '../src/stores/wardrobe'
import * as sync from '../src/platform/vaultSync'

const storage = new Map<string, string>(), photos = new Map<string, Blob>()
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

beforeEach(() => {
  storage.clear(); photos.clear()
  vi.stubGlobal('uni', { getStorageSync: (key: string) => storage.get(key) ?? '', setStorageSync: (key: string, value: string) => storage.set(key, value), removeStorageSync: (key: string) => storage.delete(key) })
  wardrobe.ui.data = defaultState(); wardrobe.ui.demo = false
  wardrobe.ui.initialized = true; wardrobe.ui.loadingError = ''
  sync.resetVaultForTests(); kdf.iterations = 1000; kdf.minIterations = 1
})
afterEach(() => { sync.resetVaultForTests(); Object.assign(kdf, originalKdf); vi.restoreAllMocks(); vi.unstubAllGlobals() })

class FakeVault implements Transport {
  envelope: Envelope | null = null
  blobs = new Map<string, Uint8Array>()
  document: { data: Uint8Array, version: number } | null = null
  references: string[] = []
  pending = ''
  maxBlob = 1048576
  async status(): Promise<VaultStatus> {
    return { entitlement: { state: 'active', storage_enabled: true, quota_bytes: 1048576, used_bytes: 0, plan: null, plan_expires_at: null, grace_ends_at: null, can_read: true, can_write: true }, has_key: !!this.envelope, key_version: this.envelope ? 1 : 0, state_version: this.document?.version ?? 0, state_updated_at: null, max_blob_bytes: this.maxBlob, epoch: 0 }
  }
  async getKey() { return this.envelope ? { envelope: this.envelope, version: 1, epoch: 0 } : null }
  async putKey(envelope: Envelope) { this.envelope = envelope; return 1 }
  async listBlobs(): Promise<RemoteBlob[]> { return [...this.blobs].map(([identifier, data]) => ({ id: identifier, size: data.length, sha256: '' })) }
  async putBlob(identifier: string, data: Uint8Array) {
    if (this.pending) throw new VaultError('not ready', this.pending, 409)
    this.blobs.set(identifier, data)
  }
  async getBlob(identifier: string) { return this.blobs.get(identifier)! }
  async deleteBlob(identifier: string) { this.blobs.delete(identifier) }
  async getState() { return this.document }
  async putState(data: Uint8Array, expected: number, device: string, references: string[] = []) {
    if (references.some((identifier) => !this.blobs.has(identifier))) throw new VaultError('not ready', 'missing_blob', 409)
    this.references = references; this.document = { data, version: expected + 1 }; return expected + 1
  }
  async purge() { this.envelope = null; this.document = null; this.blobs.clear() }
}

async function setup() {
  const server = new FakeVault()
  const asset: MediaAsset = { id: 'saved-result', kind: 'result', storage: 'indexeddb', path: 'saved-result', mime: 'image/png', size: 64, name: 'Saved result', createdAt: '2026-11-23T12:00:00Z' }
  wardrobe.ui.data.media = [asset]
  photos.set(asset.id, new Blob([new Uint8Array(64)], { type: asset.mime }))
  sync.setTransport(server); sync.wireVault(); sync.bindUser('followup-user')
  await sync.setupVault('isolated storage password')
  expect(sync.vault.status).toBe('idle')
  return { server, asset }
}

it.each(['missing', 'blob_exists', 'blob_pending', 'blob_changed'])('reports incomplete photos and recovers without a local edit: %s', async (scenario) => {
  const { server, asset } = await setup()
  const originalPhoto = photos.get(asset.id)!
  server.blobs.clear()
  if (scenario === 'missing') photos.clear()
  else server.pending = scenario
  sync.vault.lastSyncAt = ''
  await sync.syncNow()
  expect(sync.vault.status).toBe('partial')
  expect(sync.vault.lastSyncAt).toBe('')
  expect(sync.vault.message).toContain(scenario === 'missing' ? '从备份恢复' : '重新同步')
  expect(sync.vault.missing + sync.vault.pending).toBe(1)
  expect(server.document?.version).toBe(1)
  photos.set(asset.id, originalPhoto); server.pending = ''
  await sync.syncNow()
  expect(sync.vault.status).toBe('idle')
  expect(sync.vault.lastSyncAt).not.toBe('')
  expect(sync.vault.missing + sync.vault.pending).toBe(0)
  expect(server.document?.version).toBe(2)
  expect(server.references).toEqual([asset.id])
})

it('rechecks a duplicate upload and succeeds only when the object is ready', async () => {
  const { server, asset } = await setup()
  const originalList = server.listBlobs.bind(server)
  vi.spyOn(server, 'listBlobs').mockResolvedValueOnce([]).mockImplementation(originalList)
  server.pending = 'blob_exists'
  await sync.syncNow()
  expect(sync.vault.status).toBe('idle')
  expect(sync.vault.pending).toBe(0)
  expect(server.references).toEqual([asset.id])
})

it('retains incomplete state for oversized photos and publishes references after recovery', async () => {
  const { server, asset } = await setup()
  server.blobs.clear(); server.maxBlob = 32
  const completed = sync.vault.lastSyncAt
  await sync.syncNow()
  expect(sync.vault.status).toBe('partial')
  expect(sync.vault.skipped).toBe(1)
  expect(sync.vault.lastSyncAt).toBe(completed)
  server.maxBlob = 1048576
  await sync.syncNow()
  expect(sync.vault.status).toBe('idle')
  expect(server.references).toEqual([asset.id])
})

it('clears incomplete photo counts when changing accounts', async () => {
  const { server } = await setup()
  server.blobs.clear(); photos.clear()
  await sync.syncNow()
  expect(sync.vault.missing).toBe(1)
  sync.bindUser('another-user')
  expect(sync.vault.missing + sync.vault.pending + sync.vault.skipped).toBe(0)
  expect(sync.vault.message).toBe('')
  expect(sync.vault.lastSyncAt).toBe('')
})
