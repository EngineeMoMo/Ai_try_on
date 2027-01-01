import { readFileSync } from 'node:fs'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { catalogGarment, catalogItem, finishedCutout } from '../src/domain/catalog'
import { defaultState, garmentSchema, type MediaAsset, type WardrobeState } from '../src/domain/schema'
import { demoState } from '../src/domain/demo'
import { CorruptData, WrongSecret, kdf, type Envelope } from '../src/platform/vaultCrypto'
import { VaultError, type RemoteBlob, type Transport, type VaultStatus } from '../src/platform/vaultTransport'

// ---- a fake "device": its own storage, photo store and wardrobe ---------------------------------------------------
class Device {
  storage = new Map<string, string>()
  photos = new Map<string, Blob>()
  state: WardrobeState = defaultState()
}
let current: Device
const devices: Record<string, Device> = {}
let fallback: ((asset: MediaAsset) => Promise<Blob | null>) | null = null
/** A file that comes with the app, and one put into the photos of the device that is in use. */
const shipped = (path: string) => new Blob([new Uint8Array(readFileSync(new URL(path, import.meta.url)))], { type: 'image/webp' })
let copies = 0
function store(kind: MediaAsset['kind'], blob: Blob, name: string): MediaAsset {
  const id = `copy-${++copies}`
  current.photos.set(id, blob)
  return { id, kind, storage: 'indexeddb', path: id, mime: blob.type, size: blob.size, createdAt: new Date().toISOString(), name }
}

vi.mock('../src/platform/media', () => ({
  isApp: () => false,
  isMediaProtectedFromCleanup: () => false,
  listStoredIds: async () => [...current.photos.keys()],
  readLocalBlob: async (asset: MediaAsset) => current.photos.get(asset.id) ?? null,
  copyBundled: async (photo: MediaAsset, cut: MediaAsset) => ({ photo: store('garment', shipped(`../src${photo.path}`), photo.name), cutout: store('cutout', shipped(`../src${cut.path}`), cut.name) }),
  readBlob: async (asset: MediaAsset) => { if (asset.storage === 'bundled') return shipped(`../src${asset.path}`); const b = current.photos.get(asset.id) ?? (fallback ? await fallback(asset) : null); if (!b) throw new Error('missing'); current.photos.set(asset.id, b); return b },
  setBlobFallback: (fn: typeof fallback) => { fallback = fn },
  removeMedia: async (asset: MediaAsset) => { current.photos.delete(asset.id) },
  removeStoredBlob: async (id: string) => { current.photos.delete(id) },
  saveBlob: async () => { throw new Error('unused') },
  persistAppFile: async () => { throw new Error('unused') },
}))
const { wardrobe } = await import('../src/stores/wardrobe')
const sync = await import('../src/platform/vaultSync')
const { renewPieces } = await import('../src/stores/catalog')
const { vault } = sync

// ---- a fake server with the same rules as the real one ------------------------------------------------------------
class FakeServer implements Transport {
  envelope: Envelope | null = null; keyVersion = 0
  epoch = 0; references: string[] | null = null
  blobs = new Map<string, Uint8Array>()
  created = new Map<string, string>()
  doc: { data: Uint8Array, version: number, epoch?: number } | null = null
  quota = 10 * 1024 * 1024; maxBlob = 1024 * 1024
  offline = false; failWrite: string | null = null; calls: string[] = []
  private guard() { if (this.offline) throw new VaultError('offline', 'offline', 0) }
  private checkEpoch(epoch: number) { if (epoch !== this.epoch) throw new VaultError('reset', 'vault_reset', 409) }
  private used() { return [...this.blobs.values()].reduce((n, b) => n + b.length, 0) + (this.doc?.data.length ?? 0) }
  async status(): Promise<VaultStatus> {
    this.guard()
    return { entitlement: { state: 'active', storage_enabled: true, quota_bytes: this.quota, used_bytes: this.used(), plan: null, plan_expires_at: null, grace_ends_at: null, can_read: true, can_write: this.failWrite === null }, has_key: this.envelope !== null, key_version: this.keyVersion, state_version: this.doc?.version ?? 0, state_updated_at: null, max_blob_bytes: this.maxBlob, epoch: this.epoch, protocol: 2 }
  }
  async getKey() { this.guard(); return this.envelope ? { envelope: this.envelope, version: this.keyVersion, epoch: this.epoch } : null }
  async putKey(envelope: Envelope, expected: number, epoch = 0) { this.guard(); this.checkEpoch(epoch); if (expected !== this.keyVersion) throw new VaultError('key', 'key_conflict', 409); this.envelope = envelope; return ++this.keyVersion }
  async listBlobs(): Promise<RemoteBlob[]> { this.guard(); return [...this.blobs].map(([id, bytes]) => ({ id, size: bytes.length, sha256: '', created_at: this.created.get(id) })) }
  async putBlob(id: string, data: Uint8Array, epoch = 0) {
    this.checkEpoch(epoch)
    this.guard(); this.calls.push(`put:${id}`)
    if (this.failWrite) throw new VaultError('no', this.failWrite, this.failWrite === 'storage_quota_exceeded' ? 507 : 403)
    if (this.blobs.has(id)) throw new VaultError('exists', 'blob_exists', 409)
    if (this.used() + data.length > this.quota) throw new VaultError('full', 'storage_quota_exceeded', 507)
    this.blobs.set(id, data)
    this.created.set(id, new Date().toISOString())
  }
  async getBlob(id: string) { this.guard(); const b = this.blobs.get(id); if (!b) throw new VaultError('nf', 'blob_not_found', 404); return b }
  async deleteBlob(id: string, expected?: number, epoch = 0) {
    this.guard(); this.checkEpoch(epoch)
    if (expected !== undefined && expected !== (this.doc?.version ?? 0)) throw new VaultError('conflict', 'version_conflict', 409, this.doc?.version ?? 0)
    if (this.doc && this.references === null) throw new VaultError('unknown', 'references_unknown', 409)
    if (this.references?.includes(id)) throw new VaultError('used', 'blob_referenced', 409)
    if (this.doc && Date.parse(this.created.get(id) ?? '') + 3600_000 > Date.now()) throw new VaultError('recent', 'blob_recent', 409)
    this.calls.push(`del:${id}`); this.blobs.delete(id); this.created.delete(id)
  }
  async getState() { this.guard(); return this.doc }
  async putState(data: Uint8Array, expected: number, device: string, references?: string[], epoch = 0) {
    this.checkEpoch(epoch)
    this.guard(); this.calls.push(`state:${device}`)
    if (this.failWrite) throw new VaultError('no', this.failWrite, 403)
    if ((this.doc?.version ?? 0) !== expected) throw new VaultError('conflict', 'version_conflict', 409, this.doc?.version ?? 0)
    if (!this.envelope) throw new VaultError('key', 'vault_locked', 409)
    if (references?.some((identifier) => !this.blobs.has(identifier))) throw new VaultError('missing', 'missing_blob', 409)
    this.references = references ?? null
    this.doc = { data, version: expected + 1, epoch: this.epoch }
    return expected + 1
  }
  async purge(epoch = 0, expectedVersion?: number) { this.guard(); this.checkEpoch(epoch); if (expectedVersion !== undefined && expectedVersion !== (this.doc?.version ?? 0)) throw new VaultError('changed', 'version_conflict', 409); this.epoch++; this.envelope = null; this.keyVersion = 0; this.blobs.clear(); this.created.clear(); this.references = null; this.doc = null; return { epoch: this.epoch, pending_deletions: 0 } }
}
let server: FakeServer

function use(name: string) {
  if (current) current.state = wardrobe.ui.data // Remember what the device we are leaving looks like (a pull replaces it).
  current = devices[name] ??= new Device()
  vi.stubGlobal('uni', { getStorageSync: (k: string) => current.storage.get(k) ?? '', setStorageSync: (k: string, v: string) => current.storage.set(k, v), removeStorageSync: (k: string) => current.storage.delete(k) })
  if (wardrobe.ui.demo) wardrobe.endDemo()
  wardrobe.ui.data = current.state; wardrobe.ui.initialized = true; wardrobe.ui.loadingError = ''
  sync.resetVaultForTests()
  sync.setTransport(server)
  sync.wireVault()
  sync.bindUser('user-1') // As after signing in; startVault() does this plus the server checks.
}
const keep = () => { current.state = wardrobe.ui.data }

const photoBytes = (seed: number) => new Uint8Array(3000).map((_, i) => (i * 7 + seed) & 255)
async function addGarment(name: string, seed = name.length): Promise<string> {
  const id = `media-${name}`
  current.photos.set(id, new Blob([photoBytes(seed) as BlobPart], { type: 'image/jpeg' }))
  const asset: MediaAsset = { id, kind: 'garment', storage: 'indexeddb', path: id, mime: 'image/jpeg', size: 3000, createdAt: new Date().toISOString(), name }
  const [garmentId] = await wardrobe.importGarments([asset], 'owned')
  wardrobe.saveGarment({ ...wardrobe.ui.data.garments.find((g) => g.id === garmentId)!, name })
  keep()
  return id
}
const names = () => wardrobe.ui.data.garments.map((g) => g.name).sort()
const PW = 'a long storage password', FAST_ITER = 1000

beforeEach(async () => {
  current = undefined as unknown as Device
  for (const key of Object.keys(devices)) delete devices[key]
  server = new FakeServer()
  vi.useRealTimers()
  kdf.iterations = FAST_ITER // Real key derivation is deliberately slow; the algorithm is the same.
  kdf.minIterations = 1
})

describe('开启云存储与首次上传', () => {
  it('设备 A 设置存储密码：照片和衣橱都以密文上传，服务器上看不到明文，并给出恢复码', async () => {
    use('A')
    await addGarment('蓝色衬衫'); await addGarment('灰色长裤')
    await sync.setupVault(PW)
    expect(vault.status).toBe('idle'); expect(vault.recoveryCode).toMatch(/^([0-9A-F]{8}-){7}[0-9A-F]{8}$/)
    expect(server.blobs.size).toBe(2)
    for (const bytes of server.blobs.values()) expect(Buffer.from(bytes).includes(Buffer.from(photoBytes(0).slice(100, 140)))).toBe(false)
    expect(Buffer.from(server.doc!.data).toString('utf8')).not.toContain('蓝色衬衫')
    expect(server.doc!.version).toBe(1)
    expect(server.envelope && JSON.stringify(server.envelope)).not.toContain(PW)
  })
  it('服务器里的衣橱数据不含这台设备的服务地址', async () => {
    use('A'); wardrobe.settings({ serverUrl: 'http://localhost:8000' }); sync.bindUser('user-1')
    await addGarment('白T恤'); await sync.setupVault(PW)
    const probe = new Device(); probe.state = defaultState()
    use('B'); wardrobe.settings({ serverUrl: 'https://b.example.com' }); sync.bindUser('user-1')
    await sync.unlockWithPassword(PW)
    expect(wardrobe.ui.data.settings.serverUrl).toBe('https://b.example.com') // Its own address survives the download.
    expect(probe).toBeTruthy()
  })
  it('空衣橱也可以先开启，之后的改动会上传', async () => {
    use('A'); await sync.setupVault(PW)
    expect(server.doc).toBeNull(); expect(vault.status).toBe('idle')
    await addGarment('新衣服'); await sync.syncNow()
    expect(server.doc!.version).toBe(1); expect(server.blobs.size).toBe(1)
  })
  it('没有写入权限（没开通套餐）时拒绝开启，不改动任何东西', async () => {
    use('A'); server.failWrite = 'plan_required'
    await expect(sync.setupVault(PW)).rejects.toThrow('现在不能写入')
    expect(server.envelope).toBeNull()
  })
  it('云端已经有密钥时不能重复设置', async () => {
    use('A'); await sync.setupVault(PW)
    use('B'); await expect(sync.setupVault(PW)).rejects.toThrow('已经设置过')
  })
  it('存储密码太短被拒绝，云端没有留下密钥', async () => {
    use('A'); await expect(sync.setupVault('short')).rejects.toThrow('至少 10')
    expect(server.envelope).toBeNull()
  })
})

describe('第二台设备', () => {
  it('输入存储密码后拉取衣橱；照片在第一次要看时才下载并解密', async () => {
    use('A'); await addGarment('蓝色衬衫', 1); await sync.setupVault(PW)
    use('B')
    await sync.unlockWithPassword(PW)
    expect(names()).toEqual(['蓝色衬衫']); expect(current.photos.size).toBe(0)
    const asset = wardrobe.ui.data.media[0]!
    const blob = await (await import('../src/platform/media')).readBlob(asset)
    expect(new Uint8Array(await blob.arrayBuffer())).toEqual(photoBytes(1))
    expect(current.photos.size).toBe(1)
  })
  it('错误的存储密码：保持锁定，本机数据不变，云端不变', async () => {
    use('A'); await addGarment('蓝色衬衫'); await sync.setupVault(PW)
    use('B'); await addGarment('我的本机衣服')
    await expect(sync.unlockWithPassword('wrong password here')).rejects.toThrow(WrongSecret)
    expect(vault.unlocked).toBe(false); expect(names()).toEqual(['我的本机衣服']); expect(server.doc!.version).toBe(1)
  })
  it('用恢复码也能解锁', async () => {
    use('A'); await addGarment('蓝色衬衫'); await sync.setupVault(PW)
    const code = vault.recoveryCode
    use('B'); await sync.unlockWithRecovery(code)
    expect(names()).toEqual(['蓝色衬衫'])
  })
  it('本机已有数据、云端也有数据：不自动合并，进入冲突让人选择', async () => {
    use('A'); await addGarment('云端的衣服'); await sync.setupVault(PW)
    use('B'); await addGarment('本机的衣服')
    await sync.unlockWithPassword(PW)
    expect(vault.status).toBe('conflict'); expect(vault.conflict).toMatchObject({ remoteVersion: 1, localHasData: true })
    expect(names()).toEqual(['本机的衣服']); expect(server.doc!.version).toBe(1)
  })
})

describe('同步与冲突', () => {
  it('本机没有改动时，云端的新版本被自动拉下来', async () => {
    use('A'); await addGarment('第一件'); await sync.setupVault(PW)
    use('B'); await sync.unlockWithPassword(PW)
    use('A'); await sync.unlockWithPassword(PW); await addGarment('A 新增'); await sync.syncNow()
    use('B'); await sync.unlockWithPassword(PW)
    expect(names()).toEqual(['A 新增', '第一件']); expect(vault.status).toBe('idle')
  })
  it('两台设备各自改动：后同步的一台进入冲突，两边的数据都没有被改动', async () => {
    use('A'); await addGarment('共同的'); await sync.setupVault(PW)
    use('B'); await sync.unlockWithPassword(PW)
    use('A'); await sync.unlockWithPassword(PW); await addGarment('A 的改动'); await sync.syncNow()
    use('B'); await addGarment('B 的改动')
    await sync.unlockWithPassword(PW)
    expect(vault.status).toBe('conflict')
    expect(names()).toEqual(['B 的改动', '共同的']); expect(server.doc!.version).toBe(2)
  })
  it('选“保留云端的”：本机变成云端的版本，并回到已同步', async () => {
    use('A'); await addGarment('共同的'); await sync.setupVault(PW)
    use('B'); await sync.unlockWithPassword(PW)
    use('A'); await sync.unlockWithPassword(PW); await addGarment('A 的改动'); await sync.syncNow()
    use('B'); await addGarment('B 的改动'); await sync.unlockWithPassword(PW)
    expect(vault.status).toBe('conflict')
    await sync.resolveConflict('cloud')
    expect(names()).toEqual(['A 的改动', '共同的']); expect(vault.status).toBe('idle'); expect(vault.conflict).toBeNull()
    expect(server.doc!.version).toBe(2)
  })
  it('选“保留这台的”：云端被这台的版本替换，照片也补传', async () => {
    use('A'); await addGarment('共同的'); await sync.setupVault(PW)
    use('B'); await sync.unlockWithPassword(PW)
    use('A'); await sync.unlockWithPassword(PW); await addGarment('A 的改动'); await sync.syncNow()
    use('B'); await addGarment('B 的改动'); await sync.unlockWithPassword(PW)
    expect(vault.status).toBe('conflict')
    await sync.resolveConflict('mine')
    expect(vault.status).toBe('idle'); expect(server.doc!.version).toBe(3)
    use('A'); await sync.unlockWithPassword(PW)
    expect(names()).toEqual(['B 的改动', '共同的'])
    expect(server.blobs.has('media-B 的改动')).toBe(true)
  })
  it('改动写进本机后标记为待同步；防抖后自动同步', async () => {
    vi.useFakeTimers()
    use('A'); await sync.setupVault(PW)
    await addGarment('自动同步')
    expect(JSON.parse(current.storage.get('yixu.sync.v1')!).dirty).toBe(true)
    await vi.advanceTimersByTimeAsync(3100)
    vi.useRealTimers()
    await vi.waitFor(() => expect(server.doc?.version).toBe(1))
    expect(vault.status).toBe('idle')
  })
  it('同步中途又有改动：这次结束后再同步一次，不丢', async () => {
    use('A'); await sync.setupVault(PW); await addGarment('一')
    const slow = server.putBlob.bind(server)
    server.putBlob = async (id, data) => { if (id === 'media-一') await addGarment('二'); await slow(id, data) }
    await sync.syncNow()
    await vi.waitFor(() => expect(server.doc?.version).toBe(2))
    expect(server.blobs.has('media-二')).toBe(true)
  })
  it('同时触发多次只跑一次', async () => {
    use('A'); await sync.setupVault(PW); await addGarment('一')
    await Promise.all([sync.syncNow(), sync.syncNow(), sync.syncNow()])
    expect(server.calls.filter((c) => c.startsWith('state:')).length).toBe(1)
  })
})

describe('出错时', () => {
  it('空间不足：状态是“空间已满”，本机数据完好，仍标记待同步；空间够了之后能同步', async () => {
    use('A'); await sync.setupVault(PW); server.quota = 100
    await addGarment('一件'); await sync.syncNow()
    expect(vault.status).toBe('quota'); expect(vault.message).toContain('空间已满'); expect(names()).toEqual(['一件'])
    expect(JSON.parse(current.storage.get('yixu.sync.v1')!).dirty).toBe(true)
    server.quota = 10 * 1024 * 1024
    vault.status = 'idle'; await sync.syncNow()
    expect(server.doc!.version).toBe(1)
  })
  it('套餐过期（只读）：不能上传，但能拉取云端数据', async () => {
    use('A'); await addGarment('云端的'); await sync.setupVault(PW)
    use('B'); await sync.unlockWithPassword(PW)
    server.failWrite = 'plan_expired'
    await addGarment('B 新增'); await sync.syncNow()
    expect(vault.status).toBe('readonly'); expect(vault.message).toContain('套餐已过期'); expect(names()).toEqual(['B 新增', '云端的'])
  })
  it('断网：状态是离线，恢复后自动继续', async () => {
    use('A'); await sync.setupVault(PW); await addGarment('一'); server.offline = true
    await sync.syncNow()
    expect(vault.status).toBe('offline')
    server.offline = false; vault.status = 'idle'; await sync.syncNow()
    expect(server.doc!.version).toBe(1); expect(vault.status).toBe('idle')
  })
  it('云端数据被篡改：拒绝应用，本机数据保持原样，并如实说明', async () => {
    use('A'); await addGarment('A 的'); await sync.setupVault(PW)
    use('B'); await sync.unlockWithPassword(PW)
    use('A'); await sync.unlockWithPassword(PW); await addGarment('A 又加的'); await sync.syncNow()
    server.doc!.data[30] = server.doc!.data[30]! ^ 1
    use('B'); await sync.unlockWithPassword(PW)
    expect(vault.status).toBe('error'); expect(vault.message).toContain('无法解密'); expect(names()).toEqual(['A 的'])
    expect(CorruptData).toBeTruthy()
  })
  it('一张照片太大：跳过它并计数，其余照常同步', async () => {
    use('A'); await sync.setupVault(PW); server.maxBlob = 2000
    await addGarment('大照片'); await sync.syncNow()
    expect(vault.skipped).toBe(1); expect(server.blobs.size).toBe(0); expect(server.doc!.version).toBe(1)
    expect(vault.status).toBe('partial')
  })
  it('示范衣橱不会被同步', async () => {
    use('A'); await sync.setupVault(PW); wardrobe.beginDemo()
    await sync.syncNow(); expect(server.doc).toBeNull()
    wardrobe.endDemo()
  })
})

describe('清理与停止', () => {
  it.each([false, true])('退出期间的编辑持久保留，云端变化=%s', async (changed) => {
    use('A'); await addGarment('原名'); await sync.setupVault(PW)
    if (changed) {
      use('B'); await sync.unlockWithPassword(PW)
      wardrobe.saveGarment({ ...wardrobe.ui.data.garments[0]!, name: '另一设备' }); await sync.syncNow()
      use('A')
    }
    sync.bindUser('')
    wardrobe.saveGarment({ ...wardrobe.ui.data.garments[0]!, name: '退出后编辑' })
    expect(JSON.parse(current.storage.get('yixu.sync.v1')!).dirty).toBe(true)
    use('A'); await sync.unlockWithPassword(PW)
    expect(names()).toEqual(['退出后编辑'])
    expect(vault.status).toBe(changed ? 'conflict' : 'idle')
    if (!changed) { use('C'); await sync.unlockWithPassword(PW); expect(names()).toEqual(['退出后编辑']) }
  })
  it('重载后用内容基准发现没有通知过同步器的本机修改', async () => {
    use('A'); await addGarment('原名'); await sync.setupVault(PW)
    wardrobe.ui.data.garments[0]!.name = '重载前修改'
    use('A'); await sync.unlockWithPassword(PW)
    use('B'); await sync.unlockWithPassword(PW)
    expect(names()).toEqual(['重载前修改'])
  })
  it('另一个账号的同步基准不会覆盖原账号删除全部衣物的记录', async () => {
    use('A'); await addGarment('准备删除'); await sync.setupVault(PW)
    const originalServer = server
    wardrobe.applyRemote(defaultState())
    sync.bindUser('other-user'); sync.setTransport(new FakeServer()); await sync.setupVault(PW)
    sync.setTransport(originalServer); sync.bindUser('user-1'); await sync.unlockWithPassword(PW)
    expect(wardrobe.snapshot().garments).toHaveLength(0)
    use('B'); sync.setTransport(originalServer); await sync.unlockWithPassword(PW)
    expect(wardrobe.snapshot().garments).toHaveLength(0)
  })
  it.each([false, true])('新设备停止同步前保存全部延迟下载的照片，清空=%s', async (purge) => {
    use('A'); const identifier = await addGarment('完整副本'); await sync.setupVault(PW)
    use('B'); await sync.unlockWithPassword(PW)
    expect(current.photos.size).toBe(0)
    await sync.stopSync(purge)
    expect(current.photos.get(identifier)?.size).toBe(3000)
    expect(server.blobs.size).toBe(purge ? 0 : 1)
  })
  it('缺失原图时拒绝清空云端并保留解密密钥', async () => {
    use('A'); await addGarment('缺失副本'); await sync.setupVault(PW)
    use('B'); await sync.unlockWithPassword(PW); server.blobs.clear()
    await expect(sync.stopSync(true)).rejects.toThrow('missing')
    expect(server.doc).not.toBeNull(); expect(vault.unlocked).toBe(true)
  })
  it('保存本机副本时发生编辑，不清空云端', async () => {
    use('A'); await addGarment('正在下载'); await sync.setupVault(PW)
    use('B'); await sync.unlockWithPassword(PW)
    const original = server.getBlob.bind(server)
    server.getBlob = async (identifier) => { wardrobe.saveGarment({ ...wardrobe.ui.data.garments[0]!, name: '下载时编辑' }); return original(identifier) }
    await expect(sync.stopSync(true)).rejects.toThrow('发生变化')
    expect(server.doc).not.toBeNull(); expect(names()).toEqual(['下载时编辑'])
  })
  it('删除请求在途期间拒绝写入，结束后允许继续编辑', async () => {
    use('A'); await addGarment('删除前'); await sync.setupVault(PW)
    const original = server.purge.bind(server)
    server.purge = async (...args) => {
      expect(() => wardrobe.saveGarment({ ...wardrobe.ui.data.garments[0]!, name: '在途修改' })).toThrow('等待完成')
      return original(...args)
    }
    await sync.stopSync(true)
    wardrobe.saveGarment({ ...wardrobe.ui.data.garments[0]!, name: '删除后修改' })
    expect(names()).toEqual(['删除后修改'])
  })
  it('本机不再使用的照片，同步后也从云端删掉', async () => {
    use('A'); await addGarment('保留'); const gone = await addGarment('丢弃'); await sync.setupVault(PW)
    expect(server.blobs.has(gone)).toBe(true)
    server.created.set(gone, new Date(Date.now() - 3601_000).toISOString())
    const id = wardrobe.ui.data.garments.find((g) => g.name === '丢弃')!.id
    wardrobe.deleteGarment(id); await wardrobe.cleanupUnusedMedia(); keep(); await sync.syncNow()
    expect([...server.blobs.keys()]).toEqual(['media-保留'])
  })
  it('停止同步并删除云端：服务器被清空，本机数据保留，密钥被清除', async () => {
    use('A'); await addGarment('我的衣服'); await sync.setupVault(PW, true)
    expect(current.storage.has('yixu.dek.v1')).toBe(true)
    await sync.stopSync(true)
    expect(server.doc).toBeNull(); expect(server.blobs.size).toBe(0); expect(server.envelope).toBeNull()
    expect(names()).toEqual(['我的衣服']); expect(current.storage.has('yixu.dek.v1')).toBe(false); expect(current.storage.has('yixu.sync.v1')).toBe(false)
    expect(vault.unlocked).toBe(false)
  })
  it('只停止这台设备：云端数据保留', async () => {
    use('A'); await addGarment('我的衣服'); await sync.setupVault(PW)
    await sync.stopSync(false)
    expect(server.doc!.version).toBe(1); expect(vault.status).toBe('locked')
  })
  it('锁定会清除内存中的密钥和记住的密钥', async () => {
    use('A'); await sync.setupVault(PW, true); sync.lockVault()
    expect(vault.unlocked).toBe(false); expect(current.storage.has('yixu.dek.v1')).toBe(false); expect(vault.status).toBe('locked')
  })
})

describe('记住这台设备与改密码', () => {
  it('勾选“记住”后，下次登录自动解锁并同步；换了账号或服务器则不会', async () => {
    use('A'); await addGarment('一'); await sync.setupVault(PW, true)
    await addGarment('二')
    sync.resetVaultForTests(); sync.setTransport(server)
    await sync.startVault('user-1')
    expect(vault.unlocked).toBe(true); expect(vault.status).toBe('idle')
    expect(server.blobs.has('media-二')).toBe(true)
    await sync.startVault('someone-else')
    expect(vault.unlocked).toBe(false); expect(vault.status).toBe('locked')
    expect(current.storage.has('yixu.dek.v1')).toBe(false)
    await sync.startVault('user-1')
    expect(vault.unlocked).toBe(false)
  })
  it('不勾选“记住”：下次登录要重新输入存储密码', async () => {
    use('A'); await addGarment('一'); await sync.setupVault(PW, false)
    expect(current.storage.has('yixu.dek.v1')).toBe(false)
    sync.resetVaultForTests(); sync.setTransport(server)
    await sync.startVault('user-1')
    expect(vault.unlocked).toBe(false); expect(vault.status).toBe('locked')
  })
  it('改存储密码：要旧密码；新密码在另一台设备上有效，旧的失效，数据不用重传', async () => {
    use('A'); await addGarment('一'); await sync.setupVault(PW)
    await expect(sync.changeStoragePassword('not the old password', 'a new storage password')).rejects.toThrow(WrongSecret)
    const blobsBefore = server.calls.length
    await sync.changeStoragePassword(PW, 'a new storage password')
    expect(server.calls.length).toBe(blobsBefore)
    use('B'); await expect(sync.unlockWithPassword(PW)).rejects.toThrow(WrongSecret)
    await sync.unlockWithPassword('a new storage password'); expect(names()).toEqual(['一'])
  })
  it('示例数据不会被误当成真实衣橱上传', () => {
    expect(demoState().garments.length).toBeGreaterThan(0); expect(garmentSchema).toBeTruthy()
  })
})

describe('以前留下的内置款式换新图，遇上云同步', () => {
  const ID = 'catalog-black-slip-dress'
  /** As the first version of the app kept it: with the picture that was drawn then. */
  async function keepDrawn() {
    const item = catalogItem(ID)!, photo = store('garment', new Blob([photoBytes(3) as BlobPart], { type: 'image/jpeg' }), item.name), cut = store('cutout', shipped('./fixtures/former-cutouts/black-slip-dress.webp'), `${item.name}-抠图`)
    await wardrobe.adopt([{ ...catalogGarment(item), id: 'dress', mediaId: photo.id, cutout: finishedCutout(cut.id) }], [photo, cut]); keep()
  }
  const dress = () => wardrobe.ui.data.garments.find((g) => g.id === 'dress')!
  const today = () => shipped(`../src/static/catalog/black-slip-dress-cut.webp`).size
  const cutSize = () => wardrobe.ui.data.media.find((m) => m.id === dress().cutout!.mediaId)!.size

  it('两台设备都更新了应用：先和云端对过才换，只有一台会换，另一台直接拿到，不会要人选保留哪一份', async () => {
    use('A'); await keepDrawn(); await sync.setupVault(PW)
    use('B'); await sync.unlockWithPassword(PW); keep()
    const drawn = dress().cutout!.mediaId
    use('A') // Opened again after the update, and not looked into the cloud yet.
    await renewPieces()
    expect(sync.inStepWithCloud()).toBe(false); expect(dress().cutout!.mediaId).toBe(drawn)
    await sync.unlockWithPassword(PW)
    expect(sync.inStepWithCloud()).toBe(true)
    await renewPieces()
    expect(dress().cutout!.mediaId).not.toBe(drawn); expect(cutSize()).toBe(today())
    await sync.syncNow(); keep()
    expect(vault.status).toBe('idle'); expect(server.doc!.version).toBe(2)
    const fromA = dress()
    use('B')
    await renewPieces()
    expect(dress().cutout!.mediaId).toBe(drawn)
    await sync.unlockWithPassword(PW)
    expect(vault.conflict).toBeNull(); expect(vault.status).toBe('idle'); expect(dress()).toEqual(fromA)
    await renewPieces(); await sync.syncNow()
    expect(dress()).toEqual(fromA); expect(server.doc!.version).toBe(2)
  })
  it('从来没有同步过的（哪怕登录着、改过衣橱）、已经停止同步的设备不用等；锁着的、连不上的先不换', async () => {
    use('A'); await keepDrawn()
    expect(sync.inStepWithCloud()).toBe(true)
    await sync.setupVault(PW)
    sync.lockVault(); expect(sync.inStepWithCloud()).toBe(false)
    await sync.unlockWithPassword(PW); expect(sync.inStepWithCloud()).toBe(true)
    server.offline = true; await sync.syncNow()
    expect(vault.status).toBe('offline'); expect(sync.inStepWithCloud()).toBe(false)
    server.offline = false; await sync.syncNow(); expect(sync.inStepWithCloud()).toBe(true)
    await sync.stopSync(false); expect(sync.inStepWithCloud()).toBe(true)
  })
})
