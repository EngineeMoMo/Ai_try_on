import { afterAll, afterEach, beforeEach, expect, it, vi } from 'vitest'
import { writeFileSync } from 'node:fs'
import { defaultState, type MediaAsset } from '../../../../apps/mobile/src/domain/schema'
import { endSession } from '../../../../apps/mobile/src/platform/account'
import { encryptState, kdf, unwrapWithPassword, type Envelope } from '../../../../apps/mobile/src/platform/vaultCrypto'
import { type RemoteBlob, type Transport, type VaultStatus } from '../../../../apps/mobile/src/platform/vaultTransport'
import { wardrobe } from '../../../../apps/mobile/src/stores/wardrobe'
import * as sync from '../../../../apps/mobile/src/platform/vaultSync'

const storage = new Map<string, string>(), photos = new Map<string, Blob>()
const originalKdf = { ...kdf }
const observations: unknown[] = []
const password = 'full chain storage password'
vi.mock('../../../../apps/mobile/src/platform/media', () => ({
  isApp: () => false,
  listStoredIds: async () => [...photos.keys()],
  readLocalBlob: async (asset: MediaAsset) => photos.get(asset.id) ?? null,
  setBlobFallback: () => undefined,
  removeMedia: async (asset: MediaAsset) => { photos.delete(asset.id) },
  removeStoredBlob: async (identifier: string) => { photos.delete(identifier) },
}))

beforeEach(() => {
  storage.clear(); photos.clear()
  vi.stubGlobal('uni', { getStorageSync: (key: string) => storage.get(key) ?? '', setStorageSync: (key: string, value: string) => storage.set(key, value), removeStorageSync: (key: string) => storage.delete(key) })
  wardrobe.ui.data = defaultState(); wardrobe.ui.demo = false
  wardrobe.ui.initialized = true; wardrobe.ui.loadingError = ''
  sync.resetVaultForTests(); kdf.iterations = 1000; kdf.minIterations = 1
})
afterEach(() => { sync.resetVaultForTests(); Object.assign(kdf, originalKdf); vi.restoreAllMocks(); vi.unstubAllGlobals() })
afterAll(() => { writeFileSync(new URL('./frontend-observations.json', import.meta.url), JSON.stringify(observations, null, 2) + '\n') })

class ReviewVault implements Transport {
  envelope: Envelope | null = null
  blobs = new Map<string, Uint8Array>()
  document: { data: Uint8Array, version: number } | null = null
  writes = 0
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
  async putState(data: Uint8Array, expected: number) { this.writes++; this.document = { data, version: expected + 1 }; return expected + 1 }
  async purge() { this.envelope = null; this.document = null; this.blobs.clear() }
}

it.each([false, true])('loses dirty tracking for edits made while signed out; cloud changed=%s', async (cloudChanged) => {
  const server = new ReviewVault()
  const asset: MediaAsset = { id: 'full-chain-photo', kind: 'garment', storage: 'indexeddb', path: 'full-chain-photo', mime: 'image/png', size: 64, name: 'Original.png', createdAt: '2026-11-23T12:00:00Z' }
  photos.set(asset.id, new Blob([new Uint8Array(64)], { type: asset.mime }))
  await wardrobe.importGarments([asset], 'owned')
  sync.setTransport(server); sync.wireVault(); sync.bindUser('full-chain-user')
  await sync.setupVault(password)
  expect(sync.vault.status).toBe('idle')
  expect(JSON.parse(storage.get('yixu.sync.v1')!).dirty).toBe(false)
  const remote = wardrobe.snapshot()
  const writesBefore = server.writes
  await endSession(false)
  wardrobe.saveGarment({ ...wardrobe.ui.data.garments[0]!, name: 'My offline edit' })
  expect(wardrobe.ui.data.garments[0]!.name).toBe('My offline edit')
  expect(JSON.parse(storage.get('yixu.sync.v1')!).dirty).toBe(false)
  if (cloudChanged) {
    remote.garments[0]!.name = 'Other device edit'
    const secret = await unwrapWithPassword(server.envelope!, password)
    server.document = { data: encryptState(secret, JSON.stringify(remote)), version: server.document!.version + 1 }
  }
  sync.bindUser('full-chain-user')
  await sync.unlockWithPassword(password)
  const result = { finding: 'C01', cloudChanged, localName: wardrobe.ui.data.garments[0]!.name, newUploads: server.writes - writesBefore, status: sync.vault.status, conflict: sync.vault.conflict }
  console.log(JSON.stringify(result))
  observations.push(result)
  expect(server.writes).toBe(writesBefore)
  expect(sync.vault.status).toBe('idle')
  expect(sync.vault.conflict).toBeNull()
  expect(result.localName).toBe(cloudChanged ? 'Other device edit' : 'My offline edit')
})
