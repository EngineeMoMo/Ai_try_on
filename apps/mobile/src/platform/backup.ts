import { gcm } from '@noble/ciphers/aes'
import { pbkdf2Async } from '@noble/hashes/pbkdf2'
import { sha256 } from '@noble/hashes/sha256'
import { bytesToHex, hexToBytes } from '@noble/hashes/utils'
import { z } from 'zod'
import { MODEL_PICTURES } from '../domain/models'
import { dateKey } from '../domain/outfits'
import { stateSchema, validateRelations, type MediaAsset, type WardrobeState } from '../domain/schema'
import { downloadBlob } from './files'
import { readBlob, saveBlob, removeMedia, isApp, browserChoose } from './media'
import { makeId } from './utils'

/**
 * Encrypted backups.
 *
 * Version 2 (what is written now) is a stream of independently sealed chunks, so a large wardrobe never has to sit in memory as one
 * giant string, progress can be shown, and the work can be cancelled:
 *
 *   "YXB2" | header length (u32) | header JSON (plain: kdf cost, salt, chunk size, counts) | chunk*
 *   chunk = ciphertext length (u32) | final flag (1 byte) | nonce (12) | AES-256-GCM ciphertext
 *
 * Every chunk is authenticated together with SHA-256(header), its position and the final flag, so chunks cannot be reordered,
 * dropped, duplicated, or the end cut off without detection. The plaintext is a series of records: the wardrobe state first, then
 * each photo/video. Version 1 files (one JSON envelope, 50MB limit) can still be restored.
 */
const V1_ITERATIONS = 250000
const ITERATIONS = 600000
const MIN_ITERATIONS = 100_000, MAX_ITERATIONS = 2_000_000
const CHUNK = 1024 * 1024
export const MAX_MEDIA_BYTES = 1024 * 1024 * 1024 // 1 GB of photos/videos in one backup (version 1 allowed 50 MB)
const MAGIC = new Uint8Array([0x59, 0x58, 0x42, 0x32]) // "YXB2"
const hex = z.string().regex(/^[0-9a-f]+$/i)

export interface BackupProgress { phase: 'key' | 'read' | 'encrypt' | 'decrypt' | 'save' | 'check', done: number, total: number, label: string }
export interface BackupHooks { onProgress?: (progress: BackupProgress) => void, signal?: AbortSignal }
export class BackupCanceled extends Error { constructor() { super('已取消，没有任何改动。') } }

// ---------------------------------------------------------------------------------------------------------------------
// Version 1 (kept so old backups still restore)
const envelopeSchema = z.object({ format: z.literal('yixu-backup'), version: z.literal(1), salt: hex.length(32), nonce: hex.length(24), iterations: z.literal(V1_ITERATIONS), data: hex.max(240_000_000) })
const payloadSchema = z.object({ state: stateSchema, media: z.array(z.object({ id: z.string(), mime: z.enum(['image/jpeg', 'image/png', 'image/webp', 'video/mp4']), bytes: hex.max(100_000_000) })).max(20000) })
function randomBytes(length: number): Uint8Array {
  if (typeof crypto === 'undefined' || !crypto.getRandomValues) throw new Error('这个浏览器不支持加密，不能导出备份。')
  return crypto.getRandomValues(new Uint8Array(length))
}
/** Version 1 writer. Only tests use it now; exports are version 2. */
export async function encryptBackup(payload: string, password: string): Promise<string> {
  if (password.length < 10) throw new Error('备份密码至少 10 个字符。')
  const salt = randomBytes(16), nonce = randomBytes(12)
  const key = await pbkdf2Async(sha256, new TextEncoder().encode(password), salt, { c: V1_ITERATIONS, dkLen: 32 })
  try { return JSON.stringify({ format: 'yixu-backup', version: 1, salt: bytesToHex(salt), nonce: bytesToHex(nonce), iterations: V1_ITERATIONS, data: bytesToHex(gcm(key, nonce).encrypt(new TextEncoder().encode(payload))) }) } finally { key.fill(0) }
}
export async function decryptBackup(raw: string, password: string): Promise<z.infer<typeof payloadSchema>> {
  if (raw.length > 250_000_000) throw new Error('备份文件太大，没有恢复。')
  const envelope = envelopeSchema.parse(JSON.parse(raw))
  const key = await pbkdf2Async(sha256, new TextEncoder().encode(password), hexToBytes(envelope.salt), { c: V1_ITERATIONS, dkLen: 32 })
  let decoded: Uint8Array
  try { decoded = gcm(key, hexToBytes(envelope.nonce)).decrypt(hexToBytes(envelope.data)) } catch { throw new Error('密码不正确或备份已损坏，现在的衣橱没有变。') } finally { key.fill(0) }
  const payload = payloadSchema.parse(JSON.parse(new TextDecoder().decode(decoded)))
  validateRelations(payload.state)
  if (new Set(payload.media.map((m) => m.id)).size !== payload.media.length) throw new Error('备份里有重复的照片，没有恢复。')
  const ids = new Set(payload.media.map((m) => m.id))
  if (payload.state.media.some((m) => m.storage === 'bundled' || !ids.has(m.id))) throw new Error('备份里少了照片，没有恢复。')
  const totalBytes = payload.media.reduce((total, media) => total + media.bytes.length / 2, 0)
  if (totalBytes > 50 * 1024 * 1024) throw new Error('备份里的照片超过 50MB，没有恢复。')
  for (const asset of payload.state.media) {
    const media = payload.media.find((item) => item.id === asset.id)!
    if (media.bytes.length % 2 || media.bytes.length / 2 !== asset.size || media.mime !== asset.mime) throw new Error('备份里的照片和记录对不上，没有恢复。')
  }
  return payload
}

// ---------------------------------------------------------------------------------------------------------------------
// Version 2 helpers
const tick = () => new Promise<void>((resolve) => setTimeout(resolve, 0))
function checkCanceled(signal?: AbortSignal): void { if (signal?.aborted) throw new BackupCanceled() }
const u32 = (value: number): Uint8Array => { const out = new Uint8Array(4); new DataView(out.buffer).setUint32(0, value, false); return out }
const readU32 = (bytes: Uint8Array, offset = 0): number => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(offset, false)
function concat(parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0)); let at = 0
  for (const part of parts) { out.set(part, at); at += part.length }
  return out
}
const same = (a: Uint8Array, b: Uint8Array) => a.length === b.length && a.every((v, i) => v === b[i])

const headerSchema = z.object({
  format: z.literal('yixu-backup'), version: z.literal(2), kdf: z.literal('pbkdf2-sha256'),
  iterations: z.number().int().min(MIN_ITERATIONS).max(MAX_ITERATIONS), salt: hex.length(32),
  chunk: z.number().int().min(64 * 1024).max(16 * 1024 * 1024), media: z.number().int().min(0).max(20000), bytes: z.number().int().min(0).max(4 * 1024 * 1024 * 1024),
})
type Header = z.infer<typeof headerSchema>

async function derive(password: string, salt: Uint8Array, iterations: number): Promise<Uint8Array> {
  return pbkdf2Async(sha256, new TextEncoder().encode(password.normalize('NFKC')), salt, { c: iterations, dkLen: 32 })
}

/** Cuts the plaintext into chunks and seals each one. */
class Sealer {
  private parts: Uint8Array[] = []
  private size = 0
  private index = 0
  constructor(private key: Uint8Array, private aadBase: Uint8Array, private chunk: number, private sink: (piece: Uint8Array) => void) {}
  async write(data: Uint8Array): Promise<void> {
    let offset = 0
    while (offset < data.length) {
      const take = Math.min(this.chunk - this.size, data.length - offset)
      this.parts.push(data.subarray(offset, offset + take)); this.size += take; offset += take
      if (this.size === this.chunk) { this.flush(false); await tick() }
    }
  }
  finish(): void { this.flush(true) }
  private flush(final: boolean): void {
    const nonce = randomBytes(12), flag = new Uint8Array([final ? 1 : 0])
    const sealed = gcm(this.key, nonce, concat([this.aadBase, u32(this.index), flag])).encrypt(concat(this.parts))
    this.sink(u32(sealed.length)); this.sink(flag); this.sink(nonce); this.sink(sealed)
    this.index += 1; this.parts = []; this.size = 0
  }
}

/** Reads chunks back one at a time from a file and gives the plaintext out in pieces. */
class Opener {
  private offset: number
  private index = 0
  private done = false
  private queue: Uint8Array[] = []
  private queued = 0
  constructor(private source: Blob, start: number, private key: Uint8Array, private aadBase: Uint8Array, private chunk: number, private signal?: AbortSignal) { this.offset = start }
  private async bytes(from: number, count: number): Promise<Uint8Array> {
    if (from + count > this.source.size) throw new Error('备份文件不完整，没有恢复。')
    return new Uint8Array(await this.source.slice(from, from + count).arrayBuffer())
  }
  /** Decrypt the next chunk into the queue. Returns false when the final chunk has been read. */
  private async next(): Promise<boolean> {
    if (this.done) return false
    checkCanceled(this.signal)
    const head = await this.bytes(this.offset, 17)
    const length = readU32(head), flag = head[4]!
    if (length < 16 || length > this.chunk + 16 || flag > 1) throw new Error('备份文件已损坏，没有恢复。')
    const nonce = head.subarray(5, 17), sealed = await this.bytes(this.offset + 17, length)
    let plain: Uint8Array
    try { plain = gcm(this.key, nonce, concat([this.aadBase, u32(this.index), new Uint8Array([flag])])).decrypt(sealed) } catch {
      throw new Error(this.index === 0 ? '密码不正确或备份已损坏，现在的衣橱没有变。' : '备份文件已损坏或被改动过（认证失败），未导入。')
    }
    this.offset += 17 + length; this.index += 1
    if (plain.length) { this.queue.push(plain); this.queued += plain.length }
    if (flag === 1) {
      this.done = true
      if (this.offset !== this.source.size) throw new Error('备份文件被改动过，没有恢复。')
    }
    await tick()
    return true
  }
  /** Exactly `count` bytes of plaintext. */
  async read(count: number): Promise<Uint8Array> {
    while (this.queued < count) { if (!(await this.next())) throw new Error('备份内容不完整，没有恢复。') }
    return this.take(count)
  }
  /** `count` bytes as a Blob without gluing them into one big buffer. */
  async readBlob(count: number, type: string, onBytes?: (n: number) => void): Promise<Blob> {
    const parts: Uint8Array[] = []; let left = count
    while (left > 0) {
      if (!this.queued && !(await this.next())) throw new Error('备份内容不完整，没有恢复。')
      const piece = this.take(Math.min(left, this.queued)); parts.push(piece); left -= piece.length; onBytes?.(piece.length)
    }
    return new Blob(parts as BlobPart[], { type })
  }
  private take(count: number): Uint8Array {
    const out = new Uint8Array(count); let at = 0
    while (at < count) {
      const head = this.queue[0]!, use = Math.min(head.length, count - at)
      out.set(head.subarray(0, use), at); at += use
      if (use === head.length) this.queue.shift(); else this.queue[0] = head.subarray(use)
    }
    this.queued -= count
    return out
  }
  /** After the last record nothing may remain, and the final chunk must have been seen. */
  async expectEnd(): Promise<void> {
    while (await this.next()) { /* drain to the final chunk */ }
    if (this.queued) throw new Error('备份文件被改动过，没有恢复。')
  }
}

const recordHeader = (kind: number, meta: Uint8Array, dataLength: number) => concat([new Uint8Array([kind]), u32(meta.length), u32(dataLength)])

export interface BackupSources { read: (asset: MediaAsset) => Promise<Blob> }

/**
 * Build a version-2 backup. Returns the file as a Blob (no giant string). `read` supplies the bytes of each photo/video.
 */
export async function buildBackup(state: WardrobeState, password: string, hooks: BackupHooks = {}, sources: BackupSources = { read: readBlob }): Promise<Blob> {
  if (password.length < 10) throw new Error('备份密码至少 10 个字符。')
  if (state.media.some((a) => a.storage === 'bundled')) throw new Error('示例衣橱不能导出备份。')
  const declared = state.media.reduce((n, a) => n + a.size, 0)
  if (declared > MAX_MEDIA_BYTES) throw new Error(`备份最多包含 ${MAX_MEDIA_BYTES / 1024 / 1024 / 1024}GB 的照片和视频，请先清理没用到的照片。`)
  const safeState = JSON.parse(JSON.stringify(state)) as WardrobeState
  safeState.settings.serverUrl = ''
  const stateBytes = new TextEncoder().encode(JSON.stringify(safeState))
  const total = stateBytes.length + declared
  let done = 0
  const report = (phase: BackupProgress['phase'], label: string) => hooks.onProgress?.({ phase, done, total, label })

  const salt = randomBytes(16)
  const header: Header = { format: 'yixu-backup', version: 2, kdf: 'pbkdf2-sha256', iterations: ITERATIONS, salt: bytesToHex(salt), chunk: CHUNK, media: state.media.length, bytes: total }
  const headerBytes = new TextEncoder().encode(JSON.stringify(header))
  report('key', '正在从密码生成加密密钥（需要几秒）…')
  await tick()
  const key = await derive(password, salt, ITERATIONS)
  const pieces: Uint8Array[] = [MAGIC, u32(headerBytes.length), headerBytes]
  try {
    checkCanceled(hooks.signal)
    const sealer = new Sealer(key, sha256(headerBytes), CHUNK, (piece) => pieces.push(piece))
    const stateMeta = stateBytes
    await sealer.write(recordHeader(1, stateMeta, 0)); await sealer.write(stateMeta)
    done += stateBytes.length; report('encrypt', '正在加密衣橱数据…')
    for (const [i, asset] of state.media.entries()) {
      checkCanceled(hooks.signal)
      const blob = await sources.read(asset)
      if (blob.size !== asset.size) throw new Error(`照片「${asset.name}」和记录对不上，没有导出。`)
      const meta = new TextEncoder().encode(JSON.stringify({ id: asset.id, mime: asset.mime, size: blob.size }))
      await sealer.write(recordHeader(2, meta, blob.size)); await sealer.write(meta)
      for (let at = 0; at < blob.size; at += CHUNK) {
        checkCanceled(hooks.signal)
        const slice = new Uint8Array(await blob.slice(at, Math.min(blob.size, at + CHUNK)).arrayBuffer())
        await sealer.write(slice); done += slice.length
        hooks.onProgress?.({ phase: 'encrypt', done, total, label: `正在加密照片 ${i + 1} / ${state.media.length}` })
      }
    }
    sealer.finish()
  } finally { key.fill(0) }
  return new Blob(pieces as BlobPart[], { type: 'application/octet-stream' })
}

/** Makes the backup and hands it to the person. Says where the file is when the screen does not show that (see downloadBlob). */
export async function exportBackup(state: WardrobeState, password: string, hooks: BackupHooks = {}): Promise<string> {
  if (isApp()) throw new Error('App 里还不能导出备份，请不要把唯一的一份数据放在 App 里。App 和浏览器的数据是分开的。')
  // The day as the person's calendar has it, like every other file the app names by its day.
  return downloadBlob(`衣序备份-${dateKey()}.yixu`, await buildBackup(state, password, hooks))
}

export async function selectBackup(): Promise<File | null> {
  if (isApp()) throw new Error('App 里还不能恢复备份，请用浏览器版。')
  const file = (await browserChoose('.yixu,application/json,application/octet-stream', false))[0]
  return file ?? null
}

export interface RestoreSinks {
  save: (blob: Blob, kind: MediaAsset['kind'], name: string, forcedId: string) => Promise<MediaAsset>
  remove: (asset: MediaAsset) => Promise<void>
}
const defaultSinks: RestoreSinks = { save: saveBlob, remove: removeMedia }

/** Same result as before: a staged state whose photos are already stored, plus a way to undo that. */
export type Staged = { state: WardrobeState, rollback: () => Promise<void> }

function remap(state: WardrobeState, created: MediaAsset[], map: Map<string, string>): void {
  state.garments.forEach((g) => { if (g.mediaId) g.mediaId = map.get(g.mediaId) ?? null; if (g.cutout) { const id = map.get(g.cutout.mediaId); g.cutout = id ? { ...g.cutout, mediaId: id } : null } })
  state.people.forEach((p) => { p.mediaId = map.get(p.mediaId) ?? '' })
  for (const asset of created) {
    const original = state.media.find((m) => map.get(m.id) === asset.id)
    if (original?.sourceJobId) asset.sourceJobId = original.sourceJobId
    if (original?.serviceOrigin) asset.serviceOrigin = original.serviceOrigin
    // The picture a try-on was made from: a photo in the backup has a new id now, a sample model comes with the app and keeps its own.
    const from = original?.sourcePersonMediaId, person = from && (map.get(from) ?? MODEL_PICTURES.find((picture) => picture.id === from)?.id)
    if (person) asset.sourcePersonMediaId = person
  }
  state.media = created
  validateRelations(state)
}

async function stageV1(raw: string, password: string, sinks: RestoreSinks): Promise<Staged> {
  const payload = await decryptBackup(raw, password), created: MediaAsset[] = [], map = new Map<string, string>()
  try {
    for (const asset of payload.state.media) {
      const entry = payload.media.find((m) => m.id === asset.id)
      if (!entry) throw new Error('备份里少了照片，没有恢复。')
      const restored = await sinks.save(new Blob([hexToBytes(entry.bytes)], { type: entry.mime }), asset.kind, asset.name, makeId('restored'))
      created.push(restored); map.set(asset.id, restored.id)
    }
    remap(payload.state, created, map)
    return { state: payload.state, rollback: async () => { await Promise.allSettled(created.map(sinks.remove)) } }
  } catch (error) { await Promise.allSettled(created.map(sinks.remove)); throw error }
}

async function stageV2(file: Blob, password: string, hooks: BackupHooks, sinks: RestoreSinks): Promise<Staged> {
  const report = (phase: BackupProgress['phase'], done: number, total: number, label: string) => hooks.onProgress?.({ phase, done, total, label })
  if (file.size < 4 + 4 + 17) throw new Error('这不是衣序的备份文件。')
  const prefix = new Uint8Array(await file.slice(0, 8).arrayBuffer())
  if (!same(prefix.subarray(0, 4), MAGIC)) throw new Error('这不是衣序的备份文件。')
  const headerLength = readU32(prefix, 4)
  if (headerLength < 20 || headerLength > 4096) throw new Error('备份文件已损坏，没有恢复。')
  const headerBytes = new Uint8Array(await file.slice(8, 8 + headerLength).arrayBuffer())
  let header: Header
  try { header = headerSchema.parse(JSON.parse(new TextDecoder().decode(headerBytes))) } catch { throw new Error('备份文件已损坏，或者来自更新的版本，没有恢复。') }
  report('key', 0, header.bytes, '正在从密码生成解密密钥（需要几秒）…')
  await tick()
  const key = await derive(password, hexToBytes(header.salt), header.iterations)
  const created: MediaAsset[] = [], map = new Map<string, string>()
  try {
    const opener = new Opener(file, 8 + headerLength, key, sha256(headerBytes), header.chunk, hooks.signal)
    const readRecord = async (expected: number) => {
      const head = await opener.read(9)
      if (head[0] !== expected) throw new Error('备份文件已损坏，没有恢复。')
      const metaLength = readU32(head, 1), dataLength = readU32(head, 5)
      if (metaLength > 64 * 1024 * 1024) throw new Error('备份文件已损坏，没有恢复。')
      return { meta: await opener.read(metaLength), dataLength }
    }
    let done = 0
    const first = await readRecord(1)
    let state: WardrobeState
    try { state = stateSchema.parse(JSON.parse(new TextDecoder().decode(first.meta))) as WardrobeState } catch { throw new Error('备份里的衣橱数据不对，没有恢复。') }
    if (first.dataLength !== 0) throw new Error('备份文件已损坏，没有恢复。')
    validateRelations(state)
    if (state.media.some((m) => m.storage === 'bundled')) throw new Error('备份里少了照片，没有恢复。')
    if (state.media.length !== header.media) throw new Error('备份里的照片数量和记录对不上，没有恢复。')
    const declared = state.media.reduce((n, a) => n + a.size, 0)
    if (declared > MAX_MEDIA_BYTES) throw new Error('备份里的照片超过 1GB，没有恢复。')
    done += first.meta.length
    const wanted = new Map(state.media.map((a) => [a.id, a]))
    if (wanted.size !== state.media.length) throw new Error('备份里有重复的照片，没有恢复。')
    report('decrypt', done, header.bytes, '密码正确，正在恢复照片…')
    for (let i = 0; i < header.media; i++) {
      checkCanceled(hooks.signal)
      const record = await readRecord(2)
      let meta: { id: string, mime: string, size: number }
      try { meta = z.object({ id: z.string(), mime: z.enum(['image/jpeg', 'image/png', 'image/webp', 'video/mp4']), size: z.number().int().min(0) }).parse(JSON.parse(new TextDecoder().decode(record.meta))) } catch { throw new Error('备份里的照片信息不对，没有恢复。') }
      const asset = wanted.get(meta.id)
      if (!asset || map.has(meta.id)) throw new Error('备份里的照片和记录对不上，没有恢复。')
      if (meta.size !== record.dataLength || meta.size !== asset.size || meta.mime !== asset.mime) throw new Error('备份里的照片和记录对不上，没有恢复。')
      const blob = await opener.readBlob(record.dataLength, meta.mime, (n) => { done += n; report('decrypt', done, header.bytes, `正在恢复照片 ${i + 1} / ${header.media}`) })
      checkCanceled(hooks.signal)
      const restored = await sinks.save(blob, asset.kind, asset.name, makeId('restored'))
      created.push(restored); map.set(asset.id, restored.id)
      report('save', done, header.bytes, `已保存照片 ${i + 1} / ${header.media}`)
    }
    await opener.expectEnd()
    report('check', done, header.bytes, '正在检查完整性…')
    remap(state, created, map)
    return { state, rollback: async () => { await Promise.allSettled(created.map(sinks.remove)) } }
  } catch (error) {
    await Promise.allSettled(created.map(sinks.remove))
    throw error
  } finally { key.fill(0) }
}

/** Open a backup (either version), checking everything before the wardrobe is touched. Photos are stored as they are read; if anything fails, they are removed again. */
export async function stageRestore(source: Blob | string, password: string, hooks: BackupHooks = {}, sinks: RestoreSinks = defaultSinks): Promise<Staged> {
  if (typeof source === 'string') return stageV1(source, password, sinks)
  const start = new Uint8Array(await source.slice(0, 4).arrayBuffer())
  if (start[0] === 0x7b) { // "{": a version 1 file
    if (source.size > 250_000_000) throw new Error('备份文件太大，没有恢复。')
    return stageV1(await source.text(), password, sinks)
  }
  return stageV2(source, password, hooks, sinks)
}
