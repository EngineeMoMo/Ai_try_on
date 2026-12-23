import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { defaultState, type MediaAsset } from '../../../../apps/mobile/src/domain/schema'
import { kdf, type Envelope } from '../../../../apps/mobile/src/platform/vaultCrypto'
import { VaultError, type RemoteBlob, type Transport, type VaultStatus } from '../../../../apps/mobile/src/platform/vaultTransport'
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

beforeEach(() => {
  storage.clear(); photos.clear()
  vi.stubGlobal('uni', { getStorageSync: (key: string) => storage.get(key) ?? '', setStorageSync: (key: string, value: string) => storage.set(key, value), removeStorageSync: (key: string) => storage.delete(key) })
  wardrobe.ui.data = defaultState(); wardrobe.ui.demo = false
  wardrobe.ui.initialized = true; wardrobe.ui.loadingError = ''
  sync.resetVaultForTests()
  kdf.iterations = 1000; kdf.minIterations = 1
})
afterEach(() => { sync.resetVaultForTests(); Object.assign(kdf, originalKdf); vi.restoreAllMocks(); vi.unstubAllGlobals() })

class ReviewVault implements Transport {
  envelope: Envelope | null = null
  blobs = new Map<string, Uint8Array>()
  document: { data: Uint8Array, version: number } | null = null
  pending = false
  async status(): Promise<VaultStatus> {
    return { entitlement: { state: 'active', storage_enabled: true, quota_bytes: 1048576, used_bytes: 0, plan: null, plan_expires_at: null, grace_ends_at: null, can_read: true, can_write: true }, has_key: !!this.envelope, key_version: this.envelope ? 1 : 0, state_version: this.document?.version ?? 0, state_updated_at: null, max_blob_bytes: 1048576, epoch: 0 }
  }
  async getKey() { return this.envelope ? { envelope: this.envelope, version: 1, epoch: 0 } : null }
  async putKey(envelope: Envelope) { this.envelope = envelope; return 1 }
  async listBlobs(): Promise<RemoteBlob[]> { return [...this.blobs].map(([identifier, data]) => ({ id: identifier, size: data.length, sha256: '' })) }
  async putBlob(identifier: string, data: Uint8Array) {
    if (this.pending) throw new VaultError('Upload reserved but not ready', 'blob_exists', 409)
    this.blobs.set(identifier, data)
  }
  async getBlob(identifier: string) { return this.blobs.get(identifier)! }
  async deleteBlob(identifier: string) { this.blobs.delete(identifier) }
  async getState() { return this.document }
  async putState(data: Uint8Array, expected: number) { this.document = { data, version: expected + 1 }; return expected + 1 }
  async purge() { this.envelope = null; this.document = null; this.blobs.clear() }
}

it.each(['both-copies-missing', 'repair-pending'])('reports a clean successful sync despite %s', async (scenario) => {
  const server = new ReviewVault()
  const asset: MediaAsset = { id: 'saved-result', kind: 'result', storage: 'indexeddb', path: 'saved-result', mime: 'image/png', size: 64, name: 'Saved result', createdAt: '2026-11-23T12:00:00Z' }
  wardrobe.ui.data.media = [asset]
  photos.set(asset.id, new Blob([new Uint8Array(64)], { type: asset.mime }))
  sync.setTransport(server); sync.wireVault(); sync.bindUser('followup-user')
  await sync.setupVault('isolated storage password')
  expect(server.blobs.has(asset.id)).toBe(true)
  expect(server.document?.version).toBe(1)
  server.blobs.clear()
  if (scenario === 'both-copies-missing') photos.clear()
  else server.pending = true
  sync.vault.lastSyncAt = ''
  await sync.syncNow()
  expect(server.blobs.has(asset.id)).toBe(false)
  expect(sync.vault.status).toBe('idle')
  expect(sync.vault.lastSyncAt).not.toBe('')
  expect(sync.vault.message).toBe('')
  expect(sync.vault.skipped).toBe(0)
  console.log(JSON.stringify({ finding: 'F03', scenario, remoteBlobReady: false, status: sync.vault.status, successTimestampUpdated: !!sync.vault.lastSyncAt, warning: sync.vault.message, skipped: sync.vault.skipped }))
})
