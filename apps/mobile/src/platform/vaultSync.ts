import { reactive } from 'vue'
import { sha256 } from '@noble/hashes/sha256'
import { bytesToHex } from '@noble/hashes/utils'
import { stateSchema, validateRelations, type MediaAsset, type WardrobeState } from '../domain/schema'
import { onWardrobeChange, wardrobe } from '../stores/wardrobe'
import { onSessionChange, type Entitlement } from './account'
import { isApp, listStoredIds, readBlob, readLocalBlob, setBlobFallback } from './media'
import { CorruptData, createKeys, dekFromHex, dekToHex, decryptBlob, decryptState, encryptBlob, encryptState, rewrap, unwrapWithPassword, unwrapWithRecovery, type Envelope } from './vaultCrypto'
import { HttpTransport, VaultError, type Transport } from './vaultTransport'

/**
 * Cloud sync of the wardrobe and its photos, encrypted on this device before anything is uploaded.
 *
 * Local data stays the working copy: the app keeps working offline, and the cloud is where it is backed up and shared with
 * other devices. There is no automatic merging: if two devices changed things independently, the person chooses which
 * version to keep. Nothing is ever overwritten without that choice.
 */
export type SyncStatus = 'unavailable' | 'needs-setup' | 'locked' | 'idle' | 'partial' | 'syncing' | 'offline' | 'conflict' | 'quota' | 'readonly' | 'error'

export const vault = reactive({
  status: 'unavailable' as SyncStatus,
  message: '',
  hasKey: false,
  unlocked: false,
  entitlement: null as Entitlement | null,
  uploading: 0,           // photos still to upload in the current run
  skipped: 0,             // photos too large for the server's limit
  missing: 0,
  pending: 0,
  lastSyncAt: '',
  conflict: null as null | { remoteVersion: number, localHasData: boolean },
  recoveryCode: '',       // shown once after setup
})

interface Meta { userId: string, origin: string, epoch: number, syncedVersion: number, dirty: boolean, baseline?: string }
interface Context { generation: number, userId: string, origin: string, epoch: number, transport: Transport, key: Uint8Array | null, verify?: boolean }
interface Run { generation: number, promise: Promise<void>, again: boolean }
const META = 'yixu.sync.v1', DEK = 'yixu.dek.v1', DEVICE = 'yixu.device.v1'
const DEBOUNCE_MS = 3000, FOCUS_MIN_MS = 30_000

let transport: Transport = new HttpTransport()
let dek: Uint8Array | null = null
let userId = ''
let keyVersion = 0
let maxBlob = 25 * 1024 * 1024
let running: Run | null = null
let generation = 0
let boundOrigin = ''
let epoch = 0
let sessionToken = ''
let timer: ReturnType<typeof setTimeout> | undefined
let changeCounter = 0
let lastFocusSync = 0
let remember = false
let stopping: Context | null = null

export function setTransport(next: Transport): void { invalidate(!!userId); transport = next }
/** Tests only: forget everything held in memory. */
export function resetVaultForTests(): void { invalidate(false); userId = ''; boundOrigin = ''; epoch = 0; sessionToken = ''; running = null; stopping = null; changeCounter = 0; Object.assign(vault, { status: 'unavailable', message: '', hasKey: false, unlocked: false, entitlement: null, uploading: 0, skipped: 0, missing: 0, pending: 0, lastSyncAt: '', conflict: null, recoveryCode: '' }) }

// ---- small persistent bits --------------------------------------------------------------------------------------
function readJson<T>(key: string): T | null { try { const raw = uni.getStorageSync(key); return raw && typeof raw === 'string' ? JSON.parse(raw) as T : null } catch { return null } }
function deviceId(): string {
  const saved = uni.getStorageSync(DEVICE)
  if (typeof saved === 'string' && /^[A-Za-z0-9_-]{8,64}$/.test(saved)) return saved
  const fresh = Array.from(crypto.getRandomValues(new Uint8Array(8)), (b) => b.toString(16).padStart(2, '0')).join('')
  uni.setStorageSync(DEVICE, fresh)
  return fresh
}
const fingerprint = (): string => bytesToHex(sha256(new TextEncoder().encode(JSON.stringify(stripLocal(wardrobe.snapshot())))))
const metaKey = (id: string, origin: string, vaultEpoch: number): string => `yixu.sync.v2.${bytesToHex(sha256(new TextEncoder().encode(JSON.stringify([id, origin, vaultEpoch]))))}`
const loadMeta = (): Meta => {
  const saved = readJson<Meta>(metaKey(userId, boundOrigin, epoch)) ?? readJson<Meta>(META)
  if (saved && saved.userId === userId && saved.origin === boundOrigin && saved.epoch === epoch) return { ...saved, dirty: saved.dirty || saved.baseline !== fingerprint() }
  return { userId, origin: boundOrigin, epoch, syncedVersion: 0, dirty: !localIsEmpty() }
}
const saveMeta = (meta: Meta): void => {
  const value = JSON.stringify(meta.dirty ? meta : { ...meta, baseline: fingerprint() })
  uni.setStorageSync(metaKey(meta.userId, meta.origin, meta.epoch), value)
  uni.setStorageSync(META, value)
}
function localIsEmpty(state: WardrobeState = wardrobe.snapshot()): boolean {
  return !state.garments.length && !state.outfits.length && !state.plans.length && !state.wearLogs.length && !state.people.length && !state.media.length
}
const originNow = (): string => wardrobe.ui.data.settings.serverUrl
/**
 * Whether the app may change the wardrobe of its own accord now. Where it has been in the cloud, only after this device has looked there:
 * another one may have made the same change already, and with both changed the person would have to choose between two that are alike.
 * (A note about the cloud is also made for somebody who signed in and never switched it on. Its version is 0.)
 */
export const inStepWithCloud = (): boolean => !readJson<Meta>(META)?.syncedVersion || vault.status === 'idle'

function persistKey(): void {
  if (remember && dek) uni.setStorageSync(DEK, JSON.stringify({ userId, origin: boundOrigin, epoch, hex: dekToHex(dek) }))
  else uni.removeStorageSync(DEK)
}
function forgetKey(): void { dek = null; vault.unlocked = false; uni.removeStorageSync(DEK) }

class StaleSync extends Error {}
function invalidate(clearSaved = true): void {
  generation++; clearTimeout(timer)
  if (transport instanceof HttpTransport) { transport.cancel(); transport = new HttpTransport() }
  dek = null; keyVersion = 0; remember = false; vault.unlocked = false
  if (clearSaved) uni.removeStorageSync(DEK)
}
function context(): Context { return { generation, userId, origin: boundOrigin, epoch, transport, key: dek } }
function current(captured: Context): boolean { return captured.generation === generation && captured.userId === userId && captured.origin === originNow() && captured.transport === transport && (!captured.key || captured.key === dek) }
function assertCurrent(captured: Context): void { if (!current(captured)) throw new StaleSync('同步会话已变化。') }
async function perform<T>(captured: Context, work: () => Promise<T>): Promise<T> {
  assertCurrent(captured)
  try { const value = await work(); assertCurrent(captured); return value } catch (error) { assertCurrent(captured); throw error }
}
async function readStatus(captured: Context, changingKey = false) {
  const status = await perform(captured, () => captured.transport.status())
  vault.entitlement = status.entitlement; vault.hasKey = status.has_key; maxBlob = status.max_blob_bytes
  const remoteEpoch = status.epoch ?? 0
  epoch = remoteEpoch
  if (!changingKey && captured.key && remoteEpoch !== captured.epoch) throw new VaultError('云存储已被清空，请重新解锁。', 'vault_reset', 409)
  captured.epoch = remoteEpoch
  return status
}
function conflict(remoteVersion: number): void { vault.conflict = { remoteVersion, localHasData: !localIsEmpty() }; fail('conflict', '云端和这台设备都有新的改动，需要你选择保留哪一份。') }

// ---- helpers -----------------------------------------------------------------------------------------------------
const fail = (status: SyncStatus, message: string): void => { vault.status = status; vault.message = message }
function classify(error: unknown): void {
  if (error instanceof StaleSync) return
  if (error instanceof VaultError) {
    if (error.code === 'vault_reset' || error.code === 'vault_locked') { invalidate(); return fail(vault.hasKey ? 'locked' : 'needs-setup', '云存储已被清空或重新设置，请重新解锁后同步。') }
    if (error.code === 'offline') return fail('offline', '现在连不上服务器，联网后会自动同步。')
    if (error.code === 'storage_quota_exceeded') return fail('quota', '云存储空间已满：删除不需要的照片、升级套餐，或联系管理员后再同步。')
    if (error.code === 'plan_expired' || error.code === 'plan_required') return fail('readonly', error.code === 'plan_expired' ? '套餐已过期：可以读取云端的数据，续费后才能继续同步。' : '开通套餐后才能同步。')
    if (error.code === 'storage_disabled') return fail('unavailable', '管理员关闭了云存储。')
    if (error.status === 401) return fail('unavailable', '登录已失效，请重新登录。')
    return fail('error', error.message)
  }
  if (error instanceof CorruptData) return fail('error', error.message)
  fail('error', error instanceof Error ? error.message : '同步没有完成。')
}
const stripLocal = (state: WardrobeState): WardrobeState => { const copy = JSON.parse(JSON.stringify(state)) as WardrobeState; copy.settings.serverUrl = ''; return copy }

// ---- fetching a photo that another device added ------------------------------------------------------------------
async function fetchMissing(asset: MediaAsset): Promise<Blob | null> {
  if (!dek || !vault.unlocked || vault.status === 'unavailable') return null
  const captured = context()
  try { const data = await perform(captured, () => captured.transport.getBlob(asset.id)); return new Blob([decryptBlob(captured.key!, data, asset.id) as BlobPart], { type: asset.mime }) } catch { return null }
}

// ---- the sync itself ---------------------------------------------------------------------------------------------
async function pullState(captured: Context): Promise<number | null> {
  const started = changeCounter
  const remote = await perform(captured, () => captured.transport.getState())
  if (!remote) return 0
  if (remote.epoch !== undefined && remote.epoch !== captured.epoch) throw new VaultError('云存储已变化，请重新解锁。', 'vault_reset', 409)
  if (started !== changeCounter) { conflict(remote.version); return null }
  const parsed = stateSchema.parse(JSON.parse(decryptState(captured.key!, remote.data)))
  validateRelations(parsed)
  parsed.settings.serverUrl = wardrobe.ui.data.settings.serverUrl // Where this device connects is its own business.
  wardrobe.applyRemote(parsed)
  return remote.version
}

async function uploadMissing(captured: Context, state: WardrobeState, expectedVersion: number): Promise<{ references: string[], uploaded: boolean }> {
  const remoteIds = new Set((await perform(captured, () => captured.transport.listBlobs(captured.verify))).map((blob) => blob.id))
  const local = new Set(await perform(captured, () => listStoredIds()))
  const todo = state.media.filter((m) => m.storage === 'indexeddb' && !remoteIds.has(m.id) && local.has(m.id))
  const uncertain = new Set<string>(), oversized = new Set<string>()
  let uploaded = false
  vault.uploading = todo.length; vault.skipped = 0; vault.missing = 0; vault.pending = 0
  for (const asset of todo) {
    const blob = await perform(captured, () => readLocalBlob(asset))
    if (blob) {
      const bytes = new Uint8Array(await perform(captured, () => blob.arrayBuffer()))
      if (bytes.length + 32 > maxBlob) oversized.add(asset.id)
      else {
        try {
          await perform(captured, () => captured.transport.putBlob(asset.id, encryptBlob(captured.key!, bytes, asset.id), captured.epoch, expectedVersion))
          remoteIds.add(asset.id); uploaded = true
        } catch (error) {
          if (!(error instanceof VaultError && ['blob_exists', 'blob_pending', 'blob_changed'].includes(error.code))) throw error
          uncertain.add(asset.id)
        }
      }
    }
    vault.uploading--
  }
  vault.uploading = 0
  if (uncertain.size) {
    const ready = new Set((await perform(captured, () => captured.transport.listBlobs())).map((blob) => blob.id))
    for (const identifier of uncertain) {
      if (ready.has(identifier)) { remoteIds.add(identifier); uploaded = true }
      else vault.pending++
    }
  }
  vault.skipped = oversized.size
  vault.missing = state.media.filter((asset) => asset.storage !== 'bundled' && !remoteIds.has(asset.id) && !uncertain.has(asset.id) && !oversized.has(asset.id)).length
  return { references: state.media.filter((asset) => remoteIds.has(asset.id)).map((asset) => asset.id), uploaded }
}

function incomplete(): boolean {
  const messages: string[] = []
  if (vault.missing) messages.push(`有 ${vault.missing} 张照片在这台设备和云端都找不到。请在有原图的设备上同步，或者从备份恢复。`)
  if (vault.pending) messages.push(`还有 ${vault.pending} 张照片没有传完，请稍后重新同步。`)
  if (vault.skipped) messages.push(`有 ${vault.skipped} 张照片超过服务器的大小限制，请换小一点的，或者联系管理员。`)
  if (!messages.length) return false
  fail('partial', messages.join(''))
  return true
}

async function runOnce(captured: Context): Promise<boolean> {
  assertCurrent(captured)
  if (!captured.key) { fail('locked', '输入存储密码后开始同步。'); return false }
  vault.status = 'syncing'; vault.message = ''
  const status = await readStatus(captured)
  if (!status.has_key) { invalidate(); vault.hasKey = false; fail('needs-setup', '云端还没有设置存储密码。'); return false }
  let meta = loadMeta()
  const remoteVersion = status.state_version
  const localHasData = !localIsEmpty()

  if (remoteVersion > meta.syncedVersion) {
    if (meta.dirty && (localHasData || meta.syncedVersion > 0)) { conflict(remoteVersion); return false }
    const version = await pullState(captured)
    if (version === null) return false
    meta = { userId: captured.userId, origin: captured.origin, epoch: captured.epoch, syncedVersion: version, dirty: false }; saveMeta(meta)
  }
  if (wardrobe.ui.demo) { vault.status = 'idle'; return false }

  const startedAt = changeCounter
  const snapshot = wardrobe.snapshot()
  const { references, uploaded } = await uploadMissing(captured, snapshot, meta.syncedVersion)
  if (vault.missing || vault.pending) { incomplete(); return false }
  const needsPush = meta.dirty || uploaded || (remoteVersion === 0 && !localIsEmpty())
  if (!needsPush) { if (!incomplete()) { vault.status = 'idle'; vault.lastSyncAt = new Date().toISOString() }; return false }
  let version: number
  try { version = await perform(captured, () => captured.transport.putState(encryptState(captured.key!, JSON.stringify(stripLocal(snapshot))), meta.syncedVersion, deviceId(), references, captured.epoch)) } catch (error) {
    if (error instanceof VaultError && error.code === 'version_conflict') { conflict(error.currentVersion ?? remoteVersion + 1); return false }
    throw error
  }
  saveMeta({ userId: captured.userId, origin: captured.origin, epoch: captured.epoch, syncedVersion: version, dirty: changeCounter !== startedAt || vault.skipped > 0 })
  const keep = new Set(snapshot.media.map((asset) => asset.id))
  for (const blob of await perform(captured, () => captured.transport.listBlobs(false))) {
    if (keep.has(blob.id) || (blob.created_at && Date.parse(blob.created_at) + 3600_000 > Date.now())) continue
    try { await perform(captured, () => captured.transport.deleteBlob(blob.id, version, captured.epoch)) } catch (error) {
      if (error instanceof StaleSync) throw error
      if (error instanceof VaultError && error.code === 'version_conflict') break
      if (!(error instanceof VaultError && ['blob_referenced', 'blob_recent', 'references_unknown', 'blob_not_found'].includes(error.code))) break
    }
  }
  assertCurrent(captured)
  saveMeta({ userId: captured.userId, origin: captured.origin, epoch: captured.epoch, syncedVersion: version, dirty: changeCounter !== startedAt || vault.skipped > 0 })
  if (incomplete()) return false
  vault.status = 'idle'; vault.lastSyncAt = new Date().toISOString(); vault.conflict = null
  return changeCounter !== startedAt
}

/** Sync now. Safe to call at any time and from anywhere: only one run happens at a time, and a call made mid-run triggers one more. */
export function syncNow(verify = true): Promise<void> {
  if (stopping || !userId || !dek || !vault.unlocked || vault.status === 'unavailable' || vault.status === 'conflict') return Promise.resolve()
  if (running && running.generation === generation) { running.again = true; return running.promise }
  const captured = context()
  captured.verify = verify
  const operation: Run = { generation, promise: Promise.resolve(), again: false }
  running = operation
  operation.promise = (async () => {
    try {
      do { operation.again = false; operation.again = await runOnce(captured) || operation.again } while (!stopping && current(captured) && operation.again && vault.status === 'idle')
    } catch (error) { if (current(captured)) classify(error) } finally { if (running === operation) { running = null; vault.uploading = 0 } }
  })()
  return operation.promise
}
function schedule(delay = DEBOUNCE_MS): void { clearTimeout(timer); const scheduled = generation; timer = setTimeout(() => { if (scheduled === generation) void syncNow(false) }, delay) }

// ---- turning it on, unlocking, locking ---------------------------------------------------------------------------
export async function setupVault(password: string, rememberHere = false): Promise<void> {
  invalidate()
  const captured = context()
  const status = await readStatus(captured, true)
  if (status.has_key) throw new Error('这个账号已经设置过云存储，请直接输入存储密码解锁。')
  if (!status.entitlement.can_write) throw new Error(status.entitlement.state === 'unpaid' ? '开通套餐后才能开启云存储。' : '现在不能写入云存储（套餐已过期或空间已满）。')
  const keys = await perform(captured, () => createKeys(password))
  keyVersion = await perform(captured, () => captured.transport.putKey(keys.envelope, 0, captured.epoch))
  dek = keys.dek; remember = rememberHere
  vault.hasKey = true; vault.unlocked = true; vault.recoveryCode = keys.recoveryCode
  persistKey()
  const meta = loadMeta(); saveMeta({ ...meta, dirty: meta.dirty || !localIsEmpty() })
  vault.status = 'idle'
  await syncNow()
}

async function adopt(captured: Context, secret: Uint8Array, rememberHere: boolean): Promise<void> {
  assertCurrent(captured)
  dek = secret; remember = rememberHere; vault.unlocked = true; persistKey()
  await syncNow()
}
async function fetchEnvelope(captured: Context): Promise<Envelope> {
  await readStatus(captured, captured.key === null)
  const key = await perform(captured, () => captured.transport.getKey())
  if (!key) { invalidate(); vault.hasKey = false; fail('needs-setup', '云端还没有设置存储密码。'); throw new Error('云端还没有设置存储密码。') }
  if (key.epoch !== undefined && key.epoch !== captured.epoch) throw new VaultError('云存储已变化，请重新解锁。', 'vault_reset', 409)
  keyVersion = key.version
  return key.envelope
}
export async function unlockWithPassword(password: string, rememberHere = false): Promise<void> {
  invalidate()
  const captured = context()
  const wrapped = await fetchEnvelope(captured)
  await adopt(captured, await perform(captured, () => unwrapWithPassword(wrapped, password)), rememberHere)
}
export async function unlockWithRecovery(code: string, rememberHere = false): Promise<void> {
  invalidate()
  const captured = context()
  const wrapped = await fetchEnvelope(captured)
  await adopt(captured, unwrapWithRecovery(wrapped, code), rememberHere)
}

export function lockVault(): void { invalidate(); if (vault.status !== 'unavailable') fail('locked', '已锁定。输入存储密码后继续同步。') }

export async function changeStoragePassword(oldPassword: string, newPassword: string): Promise<void> {
  const captured = context()
  const wrapped = await fetchEnvelope(captured)
  const secret = await perform(captured, () => unwrapWithPassword(wrapped, oldPassword))
  const next = await perform(captured, () => rewrap(secret, wrapped, newPassword))
  keyVersion = await perform(captured, () => captured.transport.putKey(next, keyVersion, captured.epoch))
}

/** Stop syncing on this device. Optionally delete everything from the server too (cannot be undone). */
export async function stopSync(deleteCloud: boolean): Promise<void> {
  if (stopping) throw new Error('正在保存本机照片，请等待完成。')
  generation++; clearTimeout(timer)
  if (transport instanceof HttpTransport) { transport.cancel(); transport = new HttpTransport() }
  const captured = context()
  stopping = captured; clearTimeout(timer)
  try {
    if (vault.conflict) throw new Error('先选好保留哪一份，再停止同步或删除云端的数据。')
    const status = deleteCloud ? await readStatus(captured) : null
    if (status && status.state_version !== loadMeta().syncedVersion) throw new Error('云端有新的改动，请先同步再删除。')
    const started = changeCounter, baseline = fingerprint()
    vault.status = 'syncing'; vault.message = '正在把照片下载到这台设备'
    for (const asset of wardrobe.snapshot().media) {
      if (asset.storage === 'bundled') continue
      const local = await perform(captured, () => readLocalBlob(asset))
      if (!captured.key && !local) throw new Error('还有照片没有下载，先解锁，再停止同步。')
      const blob = local ?? await perform(captured, () => readBlob(asset))
      if (blob.size !== asset.size || blob.type !== asset.mime) throw new Error('有的照片没有完整下载，已停止。请重试，或者从备份恢复。')
    }
    assertCurrent(captured)
    if (changeCounter !== started || fingerprint() !== baseline) throw new Error('衣橱刚刚发生变化，请再试一次。')
    const releaseWrites = wardrobe.holdWrites()
    let removed
    try { removed = deleteCloud ? await perform(captured, () => captured.transport.purge(captured.epoch, status!.state_version)) : undefined }
    finally { releaseWrites() }
    invalidate()
    uni.removeStorageSync(metaKey(captured.userId, captured.origin, captured.epoch))
    if (deleteCloud) epoch = removed?.epoch ?? epoch + 1
    uni.removeStorageSync(META)
    vault.hasKey = deleteCloud ? false : vault.hasKey; vault.conflict = null; vault.recoveryCode = ''
    fail(deleteCloud ? 'needs-setup' : 'locked', deleteCloud ? (removed?.pending_deletions ? '照片都在这台设备上了。云端的数据已清空，剩余文件正在后台删除。' : '照片都在这台设备上了，云端的数据已删除。') : '这台设备已停止同步，照片都在，云端的数据也还在。')
  } catch (error) { if (current(captured)) classify(error); throw error }
  finally { if (stopping === captured) stopping = null }
}

export function acknowledgeRecoveryCode(): void { vault.recoveryCode = '' }

// ---- conflicts ---------------------------------------------------------------------------------------------------
export async function resolveConflict(keep: 'cloud' | 'mine'): Promise<void> {
  if (!dek || !vault.conflict) return
  vault.conflict = null; vault.status = 'syncing'
  const captured = context()
  try {
    if (keep === 'cloud') {
      const version = await pullState(captured)
      if (version === null) return
      saveMeta({ userId: captured.userId, origin: captured.origin, epoch: captured.epoch, syncedVersion: version, dirty: false })
    } else {
      // Take the cloud's current version number so our save is allowed to replace it.
      const status = await readStatus(captured)
      saveMeta({ userId: captured.userId, origin: captured.origin, epoch: captured.epoch, syncedVersion: status.state_version, dirty: true })
    }
    vault.status = 'idle'
    await syncNow()
  } catch (error) { if (current(captured)) classify(error) }
}

// ---- wiring ------------------------------------------------------------------------------------------------------
/** Tell the engine whose vault this device is syncing. */
export function bindUser(id: string): void {
  const origin = originNow()
  if (id !== userId || origin !== boundOrigin) {
    invalidate(!!userId); userId = id; boundOrigin = origin; epoch = 0
    vault.hasKey = false; vault.entitlement = null; vault.conflict = null; vault.recoveryCode = ''; vault.lastSyncAt = ''; vault.message = ''; vault.uploading = 0; vault.skipped = 0; vault.missing = 0; vault.pending = 0
    vault.status = id ? 'locked' : 'unavailable'
  } else if (vault.status === 'unavailable') vault.status = 'locked'
}

export async function startVault(user: string): Promise<void> {
  if (isApp()) return // The cloud vault is part of the browser version for now.
  bindUser(user)
  const captured = context()
  try {
    const status = await readStatus(captured)
    if (!status.entitlement.storage_enabled) { invalidate(); return fail('unavailable', '管理员还没有开启云存储。') }
    if (!status.has_key) { invalidate(); return fail('needs-setup', '开启云存储同步：给它设一个存储密码。') }
    if (dek && vault.unlocked) { await fetchEnvelope(context()); await syncNow(); return }
    const saved = readJson<{ userId: string, origin: string, epoch?: number, hex: string }>(DEK)
    if (saved && saved.userId === userId && saved.origin === boundOrigin && (saved.epoch ?? 0) === epoch) {
      dek = dekFromHex(saved.hex); remember = true; vault.unlocked = true
      await fetchEnvelope(context()); await syncNow()
    } else { forgetKey(); fail('locked', '输入存储密码后开始同步。') }
  } catch (error) { if (current(captured)) classify(error) }
}
function end(): void { invalidate(); userId = ''; boundOrigin = ''; epoch = 0; sessionToken = ''; Object.assign(vault, { status: 'unavailable', message: '', hasKey: false, entitlement: null, conflict: null, recoveryCode: '', uploading: 0, skipped: 0, missing: 0, pending: 0, lastSyncAt: '' }) }

let wired = false
export function wireVault(): void {
  if (wired) return
  wired = true
  setBlobFallback(fetchMissing, () => { const captured = context(); return () => assertCurrent(captured) })
  onSessionChange((session) => {
    if (!session?.userId) { end(); return }
    if (userId && (session.token !== sessionToken || session.userId !== userId || originNow() !== boundOrigin)) end()
    sessionToken = session.token; bindUser(session.userId)
    const started = generation
    void wardrobe.initialize().then(() => { if (started === generation && originNow() === boundOrigin) return startVault(session.userId) }).catch((error) => { if (started === generation) classify(error) })
  })
  onWardrobeChange(() => {
    changeCounter++
    const saved = readJson<Meta>(META)
    if (saved) saveMeta({ ...saved, dirty: true })
    if (!userId) return
    if (originNow() !== boundOrigin) { end(); return }
    saveMeta({ ...loadMeta(), dirty: true })
    if (vault.unlocked && vault.status !== 'conflict') schedule()
  })
  if (typeof document !== 'undefined') document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && vault.unlocked && Date.now() - lastFocusSync > FOCUS_MIN_MS) { lastFocusSync = Date.now(); schedule(300) }
  })
  if (typeof window !== 'undefined') window.addEventListener('online', () => { if (vault.unlocked) schedule(1000) })
}
