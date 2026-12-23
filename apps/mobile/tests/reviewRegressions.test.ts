import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { defaultState, type MediaAsset } from '../src/domain/schema'
import { createKeys, decryptState, encryptBlob, encryptState, kdf, unwrapWithPassword, type Envelope } from '../src/platform/vaultCrypto'
import { VaultError, type RemoteBlob, type Transport, type VaultStatus } from '../src/platform/vaultTransport'

const storage = new Map<string, string>()
const photos = new Map<string, Blob>()

vi.mock('../src/platform/media', () => ({
  isApp: () => false,
  listStoredIds: async () => [...photos.keys()],
  readLocalBlob: async (asset: MediaAsset) => photos.get(asset.id) ?? null,
  setBlobFallback: () => undefined,
  removeMedia: async (asset: MediaAsset) => { photos.delete(asset.id) },
  removeStoredBlob: async (id: string) => { photos.delete(id) },
  saveBlob: async () => { throw new Error('unused') },
  persistAppFile: async () => { throw new Error('unused') },
}))

const { wardrobe } = await import('../src/stores/wardrobe')
const sync = await import('../src/platform/vaultSync')
const account = await import('../src/platform/account')
const PASSWORD = 'isolated review storage password'

class MemoryTransport implements Transport {
  epoch = 0
  references: string[] | null = null
  envelope: Envelope | null = null
  keyVersion = 0
  blobs = new Map<string, Uint8Array>()
  doc: { data: Uint8Array, version: number, epoch?: number } | null = null
  private checkEpoch(epoch: number) { if (epoch !== this.epoch) throw new VaultError('reset', 'vault_reset', 409) }

  async status(): Promise<VaultStatus> {
    return {
      entitlement: { state: 'active', storage_enabled: true, quota_bytes: 1048576, used_bytes: 0,
        plan: null, plan_expires_at: null, grace_ends_at: null, can_read: true, can_write: true },
      has_key: this.envelope !== null, key_version: this.keyVersion,
      state_version: this.doc?.version ?? 0, state_updated_at: null, max_blob_bytes: 1048576, epoch: this.epoch, protocol: 2,
    }
  }
  async getKey() { return this.envelope ? { envelope: this.envelope, version: this.keyVersion, epoch: this.epoch } : null }
  async putKey(envelope: Envelope, expected: number, epoch = 0) {
    this.checkEpoch(epoch)
    if (expected !== this.keyVersion) throw new VaultError('conflict', 'key_conflict', 409)
    this.envelope = envelope
    return ++this.keyVersion
  }
  async listBlobs(): Promise<RemoteBlob[]> { return [...this.blobs].map(([id, data]) => ({ id, size: data.length, sha256: '' })) }
  async putBlob(id: string, data: Uint8Array, epoch = 0) { this.checkEpoch(epoch); this.blobs.set(id, data) }
  async getBlob(id: string) { return this.blobs.get(id)! }
  async deleteBlob(id: string, expected?: number, epoch = 0) {
    this.checkEpoch(epoch)
    if (expected !== undefined && expected !== (this.doc?.version ?? 0)) throw new VaultError('conflict', 'version_conflict', 409)
    if (this.references?.includes(id)) throw new VaultError('used', 'blob_referenced', 409)
    this.blobs.delete(id)
  }
  async getState() { return this.doc }
  async putState(data: Uint8Array, expected: number, device: string, references?: string[], epoch = 0) {
    this.checkEpoch(epoch)
    if (!this.envelope) throw new VaultError('key', 'vault_locked', 409)
    if (references?.some((identifier) => !this.blobs.has(identifier))) throw new VaultError('missing', 'missing_blob', 409)
    if (expected !== (this.doc?.version ?? 0)) throw new VaultError('conflict', 'version_conflict', 409)
    this.references = references ?? null
    this.doc = { data, version: expected + 1, epoch: this.epoch }
    return this.doc.version
  }
  async purge(epoch = 0) { this.checkEpoch(epoch); this.epoch++; this.envelope = null; this.keyVersion = 0; this.references = null; this.doc = null; this.blobs.clear(); return { epoch: this.epoch, pending_deletions: 0 } }
}

function deferred() {
  let resolve!: () => void
  const promise = new Promise<void>((done) => { resolve = done })
  return { promise, resolve }
}

let server: MemoryTransport

beforeEach(() => {
  storage.clear(); photos.clear()
  vi.stubGlobal('uni', {
    getStorageSync: (key: string) => storage.get(key) ?? '',
    setStorageSync: (key: string, value: string) => storage.set(key, value),
    removeStorageSync: (key: string) => storage.delete(key),
  })
  account.resetAccount()
  wardrobe.ui.data = defaultState(); wardrobe.ui.demo = false
  wardrobe.ui.initialized = true; wardrobe.ui.loadingError = ''
  sync.resetVaultForTests()
  server = new MemoryTransport()
  sync.setTransport(server); sync.wireVault(); sync.bindUser('review-user-a')
  kdf.iterations = 1000; kdf.minIterations = 1
})

afterEach(() => { sync.resetVaultForTests(); vi.restoreAllMocks() })

async function addGarment(name: string) {
  const blob = new Blob([new Uint8Array(64)], { type: 'image/png' })
  const asset: MediaAsset = {
    id: 'review-photo-' + name, kind: 'garment', storage: 'indexeddb', path: 'review-photo-' + name,
    mime: 'image/png', size: blob.size, createdAt: new Date().toISOString(), name,
  }
  photos.set(asset.id, blob)
  await wardrobe.importGarments([asset], 'owned')
  return asset
}

it('a pending remote download preserves new edits and raises a conflict', async () => {
  await sync.setupVault(PASSWORD)
  const secret = await unwrapWithPassword(server.envelope!, PASSWORD)
  const remote = defaultState()
  remote.settings.displayName = 'Remote snapshot'
  server.doc = { data: encryptState(secret, JSON.stringify(remote)), version: 1 }
  const reached = deferred(), release = deferred()
  vi.spyOn(server, 'getState').mockImplementationOnce(async () => {
    reached.resolve(); await release.promise
    return server.doc
  })
  const pending = sync.syncNow()
  await reached.promise
  await addGarment('added-during-download')
  expect(wardrobe.ui.data.garments).toHaveLength(1)
  release.resolve(); await pending
  expect(wardrobe.ui.data.garments).toHaveLength(1)
  expect(JSON.parse(storage.get('yixu.sync.v1')!).dirty).toBe(true)
  expect(sync.vault.status).toBe('conflict')
})

it('garbage collection preserves photos referenced by a newer document', async () => {
  await addGarment('original'); await sync.setupVault(PASSWORD)
  const secret = await unwrapWithPassword(server.envelope!, PASSWORD)
  await addGarment('second-local')
  const originalList = server.listBlobs.bind(server)
  let lists = 0
  vi.spyOn(server, 'listBlobs').mockImplementation(async () => {
    lists++
    if (lists === 2) {
      const newer = JSON.parse(decryptState(secret, server.doc!.data))
      const asset = { ...newer.media[0], id: 'other-device-photo', path: 'other-device-photo' }
      newer.media.push(asset)
      newer.garments.push({ ...newer.garments[0], id: 'other-device-garment', mediaId: asset.id })
      await server.putBlob(asset.id, encryptBlob(secret, new Uint8Array(64), asset.id))
      await server.putState(encryptState(secret, JSON.stringify(newer)), server.doc!.version, 'device-b', newer.media.map((item: MediaAsset) => item.id))
    }
    return originalList()
  })
  await sync.syncNow()
  const remote = JSON.parse(decryptState(secret, server.doc!.data))
  expect(remote.media.some((asset: MediaAsset) => asset.id === 'other-device-photo')).toBe(true)
  expect(server.blobs.has('other-device-photo')).toBe(true)
  expect(sync.vault.status).toBe('idle')
})

it('changing account drops the old data key and cannot write while locked', async () => {
  await addGarment('account-a-data'); await sync.setupVault(PASSWORD, true)
  account.resetAccount()
  expect(sync.vault.unlocked).toBe(false)
  const next = new MemoryTransport()
  const nextKeys = await createKeys('different account storage password')
  await next.putKey(nextKeys.envelope, 0)
  sync.setTransport(next)
  await sync.startVault('review-user-b')
  expect(sync.vault.status).toBe('locked')
  expect(sync.vault.unlocked).toBe(false)
  await sync.syncNow()
  expect(next.doc).toBeNull()
  expect(storage.has('yixu.dek.v1')).toBe(false)
})

it('purge fences an in-flight first upload by epoch', async () => {
  await sync.setupVault(PASSWORD)
  await addGarment('first-upload')
  const reached = deferred(), release = deferred()
  const originalPut = server.putState.bind(server)
  vi.spyOn(server, 'putState').mockImplementationOnce(async (...args) => {
    reached.resolve(); await release.promise
    return originalPut(...args)
  })
  const pending = sync.syncNow()
  await reached.promise
  await sync.stopSync(true)
  expect(server.doc).toBeNull(); expect(server.envelope).toBeNull()
  release.resolve(); await pending
  expect(server.doc).toBeNull()
  expect(server.envelope).toBeNull()
  expect(server.blobs.size).toBe(0)
  expect(sync.vault.status).toBe('needs-setup')
})

it('an old status response cannot unlock or update the newly bound account', async () => {
  await sync.setupVault(PASSWORD, true)
  const reached = deferred(), release = deferred()
  const originalStatus = server.status.bind(server)
  vi.spyOn(server, 'status').mockImplementationOnce(async () => { reached.resolve(); await release.promise; return originalStatus() })
  const pending = sync.startVault('review-user-a')
  await reached.promise
  sync.bindUser('review-user-b')
  release.resolve(); await pending
  expect(sync.vault.unlocked).toBe(false)
  expect(sync.vault.entitlement).toBeNull()
  expect(sync.vault.status).toBe('locked')
  expect(storage.has('yixu.dek.v1')).toBe(false)
})

it('password derivation finishing after rebind cannot adopt the old data key', async () => {
  await sync.setupVault(PASSWORD)
  const secret = await unwrapWithPassword(server.envelope!, PASSWORD)
  sync.lockVault()
  const reached = deferred(), release = deferred()
  vi.spyOn(await import('../src/platform/vaultCrypto'), 'unwrapWithPassword').mockImplementationOnce(async () => { reached.resolve(); await release.promise; return secret })
  const pending = sync.unlockWithPassword(PASSWORD).catch((error) => error)
  await reached.promise
  sync.bindUser('review-user-b')
  release.resolve()
  expect(await pending).toBeInstanceOf(Error)
  expect(sync.vault.unlocked).toBe(false)
  await sync.syncNow()
  expect(server.doc).toBeNull()
})

it('a server switch during download prevents applying the old server snapshot', async () => {
  await sync.setupVault(PASSWORD)
  const secret = await unwrapWithPassword(server.envelope!, PASSWORD)
  server.doc = { data: encryptState(secret, JSON.stringify(defaultState())), version: 1 }
  const reached = deferred(), release = deferred()
  vi.spyOn(server, 'getState').mockImplementationOnce(async () => { reached.resolve(); await release.promise; return server.doc })
  const pending = sync.syncNow()
  await reached.promise
  wardrobe.settings({ serverUrl: 'https://new.example.com' })
  release.resolve(); await pending
  expect(wardrobe.ui.data.settings.serverUrl).toBe('https://new.example.com')
  expect(sync.vault.unlocked).toBe(false); expect(sync.vault.status).toBe('unavailable')
})

it('the state response epoch must match the captured key epoch before decryption', async () => {
  await sync.setupVault(PASSWORD)
  const secret = await unwrapWithPassword(server.envelope!, PASSWORD)
  const remote = defaultState(); remote.settings.displayName = 'must not apply'
  server.doc = { data: encryptState(secret, JSON.stringify(remote)), version: 1, epoch: 1 }
  await sync.syncNow()
  expect(wardrobe.ui.data.settings.displayName).not.toBe('must not apply')
  expect(sync.vault.unlocked).toBe(false); expect(sync.vault.status).toBe('locked')
})

it('keep-cloud conflict resolution also preserves edits made during the download', async () => {
  await sync.setupVault(PASSWORD)
  const secret = await unwrapWithPassword(server.envelope!, PASSWORD)
  await addGarment('before-conflict')
  server.doc = { data: encryptState(secret, JSON.stringify(defaultState())), version: 1 }
  await sync.syncNow()
  expect(sync.vault.status).toBe('conflict')
  const reached = deferred(), release = deferred()
  vi.spyOn(server, 'getState').mockImplementationOnce(async () => { reached.resolve(); await release.promise; return server.doc })
  const pending = sync.resolveConflict('cloud')
  await reached.promise
  await addGarment('after-choice')
  release.resolve(); await pending
  expect(wardrobe.ui.data.garments).toHaveLength(2)
  expect(sync.vault.status).toBe('conflict')
  expect(JSON.parse(storage.get('yixu.sync.v1')!).dirty).toBe(true)
})

it('purge also fences an in-flight key setup and recovery-code publication', async () => {
  const reached = deferred(), release = deferred()
  const originalPut = server.putKey.bind(server)
  vi.spyOn(server, 'putKey').mockImplementationOnce(async (...args) => { reached.resolve(); await release.promise; return originalPut(...args) })
  const pending = sync.setupVault(PASSWORD, true).catch((error) => error)
  await reached.promise
  await sync.stopSync(true)
  release.resolve()
  expect(await pending).toBeInstanceOf(Error)
  expect(server.envelope).toBeNull(); expect(sync.vault.unlocked).toBe(false)
  expect(sync.vault.recoveryCode).toBe(''); expect(storage.has('yixu.dek.v1')).toBe(false)
})

it('fresh session restoration preserves a correctly scoped remembered vault key', async () => {
  const origin = 'http://localhost:8000'
  wardrobe.settings({ serverUrl: origin }); sync.bindUser('review-user-a')
  await sync.setupVault(PASSWORD, true)
  sync.resetVaultForTests(); sync.setTransport(server)
  storage.set('yixu.session.v1', JSON.stringify({ origin, token: 'test-session', expiresAt: new Date(Date.now() + 60_000).toISOString(), username: 'test-user' }))
  const status = await server.status()
  vi.stubGlobal('uni', { ...uni, request: (options: { success: (reply: unknown) => void }) => options.success({ statusCode: 200, data: { user: { id: 'review-user-a', username: 'test-user', role: 'user' }, agreement: { version: 'test-v1', sections: [{ title: '条款', text: '协议正文' }], accepted_at: '2026-11-26T10:00:00Z' }, entitlement: status.entitlement, plans: [], orders: [] } }) })
  expect(await account.restoreSession()).toBe(true)
  await vi.waitFor(() => expect(sync.vault.unlocked).toBe(true))
  expect(storage.has('yixu.dek.v1')).toBe(true)
})
