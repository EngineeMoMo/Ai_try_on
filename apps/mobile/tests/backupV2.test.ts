import { describe, expect, it } from 'vitest'
import { BackupCanceled, MAX_MEDIA_BYTES, buildBackup, encryptBackup, stageRestore, type BackupProgress } from '../src/platform/backup'
import { defaultState, garmentSchema, type MediaAsset } from '../src/domain/schema'

const password = 'test-backup-password-2026'
const NOW = '2026-01-01T00:00:00.000Z'

function bytesOf(size: number, seed: number): Uint8Array {
  const out = new Uint8Array(size)
  for (let i = 0; i < size; i++) out[i] = (i * 31 + seed * 17 + (i >> 8)) & 255
  return out
}
/** A wardrobe whose photos have the given sizes, the in-memory "media store" behind it, and recording sinks for a restore. */
function world(sizes: number[]) {
  const state = defaultState(), blobs = new Map<string, Blob>()
  sizes.forEach((size, i) => {
    const mime = i % 2 ? 'image/png' : 'image/jpeg'
    state.media.push({ id: `m${i}`, kind: 'garment', storage: 'indexeddb', path: `m${i}`, mime, size, createdAt: NOW, name: `照片${i}` })
    blobs.set(`m${i}`, new Blob([bytesOf(size, i) as BlobPart], { type: mime }))
    state.garments.push(garmentSchema.parse({ id: `g${i}`, name: `白衬衫${i}`, category: 'tops', mediaId: `m${i}`, color: '白', colorHex: '#ffffff', seasons: ['春'], occasions: ['通勤'], availability: 'ready', collection: 'owned', shoppingStatus: 'purchased', accessory: 'other', cutout: null, brand: '', size: '', price: null, location: '', note: '', productUrl: '', favorite: false, createdAt: NOW, updatedAt: NOW }))
  })
  const read = async (asset: MediaAsset) => blobs.get(asset.id)!
  const restored = new Map<string, Blob>()
  let counter = 0
  const sinks = {
    save: async (blob: Blob, kind: MediaAsset['kind'], name: string, forcedId: string) => { restored.set(forcedId, blob); counter++; return { id: forcedId, kind, storage: 'indexeddb', path: forcedId, mime: blob.type, size: blob.size, createdAt: NOW, name } as MediaAsset },
    remove: async (asset: MediaAsset) => { restored.delete(asset.id) },
  }
  return { state, blobs, read, sinks, restored, saved: () => counter }
}
const bytesFromBlob = async (blob: Blob) => new Uint8Array(await blob.arrayBuffer())
const equal = (a: Uint8Array, b: Uint8Array) => a.length === b.length && a.every((v, i) => v === b[i])

// Every backup and every restore derives a key with PBKDF2 at the real 600,000 rounds, in plain JavaScript,
// and some tests here do that eight times. The slowest takes about 4 s on a developer machine and went past
// the default 5 s on GitHub's runners, so the whole group gets a longer limit.
describe('加密备份 v2：分块', { timeout: 60_000 }, () => {
  it('往返：衣橱数据和每张照片都原样回来，文件里没有明文，且大小接近照片本身', async () => {
    const sizes = [5000, 1_300_000, 2_500_000], w = world(sizes)
    const file = await buildBackup(w.state, password, {}, { read: w.read })
    const raw = new TextDecoder('latin1').decode(await bytesFromBlob(file))
    for (const secret of ['白衬衫', 'garments', password]) expect(raw).not.toContain(secret)
    expect(file.size).toBeLessThan(3_805_000 * 1.01 + 8192) // no hex doubling
    const staged = await stageRestore(file, password, {}, w.sinks)
    expect(staged.state.garments.map((g) => g.name)).toEqual(['白衬衫0', '白衬衫1', '白衬衫2'])
    for (const [i, asset] of staged.state.media.entries()) {
      expect(asset.size).toBe(sizes[i])
      expect(equal(await bytesFromBlob(w.restored.get(asset.id)!), bytesOf(asset.size, i))).toBe(true)
    }
    expect(new Set(staged.state.garments.map((g) => g.mediaId))).toEqual(new Set(staged.state.media.map((m) => m.id)))
  })
  it('试穿结果记得是从哪张照片来的：本人照片换成恢复后的编号，示例模特是应用自带的，编号原样留着；照片已经不在的不留', async () => {
    const w = world([1000])
    const add = (id: string, kind: MediaAsset['kind'], more: Partial<MediaAsset> = {}) => {
      w.state.media.push({ id, kind, storage: 'indexeddb', path: id, mime: 'image/jpeg', size: 10, createdAt: NOW, name: id, ...more })
      w.blobs.set(id, new Blob([bytesOf(10, 3) as BlobPart], { type: 'image/jpeg' }))
    }
    add('me', 'person-image'); w.state.people.push({ id: 'p1', name: '我的试穿照片', mediaId: 'me', kind: 'image', subjectAuthorized: true, createdAt: NOW })
    add('of-me', 'result', { sourcePersonMediaId: 'me' }); add('of-model', 'result', { sourcePersonMediaId: 'model-wen-walk' }); add('of-nobody', 'result', { sourcePersonMediaId: 'gone' })
    const { state } = await stageRestore(await buildBackup(w.state, password, {}, { read: w.read }), password, {}, w.sinks)
    const named = (name: string) => state.media.find((m) => m.name === name)!
    expect(named('me').id).not.toBe('me')
    expect(state.people[0]!.mediaId).toBe(named('me').id)
    expect(named('of-me').sourcePersonMediaId).toBe(named('me').id)
    expect(named('of-model').sourcePersonMediaId).toBe('model-wen-walk')
    expect(named('of-nobody').sourcePersonMediaId).toBeUndefined()
  })
  it('没有照片的衣橱、以及空照片，也能往返', async () => {
    const empty = world([])
    expect((await stageRestore(await buildBackup(empty.state, password, {}, { read: empty.read }), password, {}, empty.sinks)).state.media).toEqual([])
    const tiny = world([0, 1])
    expect((await stageRestore(await buildBackup(tiny.state, password, {}, { read: tiny.read }), password, {}, tiny.sinks)).state.media).toHaveLength(2)
  })
  it('每份备份用不同的 salt 和 nonce，同样的内容密文不同', async () => {
    const w = world([2000])
    const a = await bytesFromBlob(await buildBackup(w.state, password, {}, { read: w.read })), b = await bytesFromBlob(await buildBackup(w.state, password, {}, { read: w.read }))
    expect(equal(a, b)).toBe(false)
    expect(equal(a.subarray(0, 4), new Uint8Array([0x59, 0x58, 0x42, 0x32]))).toBe(true)
  })
  it('进度：先是生成密钥，再单调前进到总量；恢复时先密钥、再保存照片', async () => {
    const w = world([3_000_000]), seen: BackupProgress[] = []
    const file = await buildBackup(w.state, password, { onProgress: (p) => seen.push(p) }, { read: w.read })
    expect(seen[0]!.phase).toBe('key')
    const encrypt = seen.filter((p) => p.phase === 'encrypt')
    expect(encrypt.length).toBeGreaterThanOrEqual(3)
    expect(encrypt.every((p, i) => i === 0 || p.done >= encrypt[i - 1]!.done)).toBe(true)
    expect(encrypt.at(-1)!.done).toBe(encrypt.at(-1)!.total)
    const restoring: BackupProgress[] = []
    await stageRestore(file, password, { onProgress: (p) => restoring.push(p) }, w.sinks)
    expect(restoring[0]!.phase).toBe('key'); expect(restoring.some((p) => p.phase === 'save')).toBe(true)
    expect(restoring.every((p) => p.done <= p.total)).toBe(true)
  })
  it('错误密码：不保存任何照片，提示密码不正确', async () => {
    const w = world([2_000_000]), file = await buildBackup(w.state, password, {}, { read: w.read })
    await expect(stageRestore(file, 'another-password-1', {}, w.sinks)).rejects.toThrow('密码不正确')
    expect(w.saved()).toBe(0)
  })
  it('篡改任意一处（头部、某个块、顺序、截断、末尾多余）都被拒绝，已存的照片被撤回', async () => {
    const w = world([2_600_000]), good = await bytesFromBlob(await buildBackup(w.state, password, {}, { read: w.read }))
    const attempt = async (bytes: Uint8Array) => { await expect(stageRestore(new Blob([bytes as BlobPart]), password, {}, w.sinks)).rejects.toThrow(); return w.restored.size }
    const flip = (offset: number) => { const copy = good.slice(); copy[offset] = copy[offset]! ^ 1; return copy }
    const headerLength = new DataView(good.buffer).getUint32(4, false), start = 8 + headerLength, size = 17 + 1_048_576 + 16
    expect(await attempt(flip(10))).toBe(0)                                  // header
    expect(await attempt(flip(start + 30))).toBe(0)                          // first chunk
    expect(await attempt(flip(good.length - 5))).toBe(0)                     // last chunk
    expect(await attempt(good.slice(0, good.length - 1))).toBe(0)            // cut short
    expect(await attempt(good.slice(0, start + size))).toBe(0)               // whole chunks dropped, so no final chunk
    expect(await attempt(new Uint8Array([...good, 0]))).toBe(0)              // trailing garbage
    const swapped = good.slice(); swapped.set(good.subarray(start + size, start + 2 * size), start); swapped.set(good.subarray(start, start + size), start + size)
    expect(await attempt(swapped)).toBe(0)                                   // chunks reordered
  })
  it('不是备份文件、迭代次数被改成天文数字：拒绝', async () => {
    const w = world([100]), good = await bytesFromBlob(await buildBackup(w.state, password, {}, { read: w.read }))
    await expect(stageRestore(new Blob([new TextEncoder().encode('hello this is not a backup file at all')]), password, {}, w.sinks)).rejects.toThrow('不是衣序的备份')
    const length = new DataView(good.buffer).getUint32(4, false)
    const heavy = new TextEncoder().encode(new TextDecoder().decode(good.subarray(8, 8 + length)).replace(/"iterations":\d+/, '"iterations":999999999'))
    const forged = new Uint8Array(8 + heavy.length + (good.length - 8 - length))
    forged.set(good.subarray(0, 8)); forged.set(heavy, 8); forged.set(good.subarray(8 + length), 8 + heavy.length)
    new DataView(forged.buffer).setUint32(4, heavy.length, false)
    await expect(stageRestore(new Blob([forged as BlobPart]), password, {}, w.sinks)).rejects.toThrow('来自更新的版本')
  })
  it('素材与记录不一致、示例衣橱、短密码：不生成坏备份', async () => {
    const w = world([1000]); w.blobs.set('m0', new Blob([new Uint8Array(999)], { type: 'image/jpeg' }))
    await expect(buildBackup(w.state, password, {}, { read: w.read })).rejects.toThrow('和记录对不上')
    const demo = world([10]); demo.state.media[0]!.storage = 'bundled'
    await expect(buildBackup(demo.state, password, {}, { read: demo.read })).rejects.toThrow('示例衣橱')
    await expect(buildBackup(world([10]).state, 'short', {}, { read: async () => new Blob([]) })).rejects.toThrow('至少 10')
  })
  it('超过 1GB 的素材：生成前就拒绝，不去读文件', async () => {
    const w = world([10]); w.state.media[0]!.size = MAX_MEDIA_BYTES + 1
    let reads = 0
    await expect(buildBackup(w.state, password, {}, { read: async (a) => { reads++; return w.read(a) } })).rejects.toThrow('最多包含')
    expect(reads).toBe(0)
  })
  it('随时可以取消：导出取消没有产物；恢复取消会撤回已存的照片', async () => {
    const w = world([1_500_000, 1_500_000, 1_500_000]), controller = new AbortController()
    await expect(buildBackup(w.state, password, { signal: controller.signal, onProgress: (p) => { if (p.phase === 'encrypt' && p.done > 1_000_000) controller.abort() } }, { read: w.read })).rejects.toBeInstanceOf(BackupCanceled)
    const file = await buildBackup(w.state, password, {}, { read: w.read }), again = new AbortController()
    let saved = 0
    const sinks = { ...w.sinks, save: async (...args: Parameters<typeof w.sinks.save>) => { const r = await w.sinks.save(...args); saved++; if (saved === 2) again.abort(); return r } }
    await expect(stageRestore(file, password, { signal: again.signal }, sinks)).rejects.toBeInstanceOf(BackupCanceled)
    expect(w.restored.size).toBe(0)
  })
  it('旧的 v1 备份文件（单个 JSON）仍然能恢复，错误密码仍被拒绝', async () => {
    const w = world([]), raw = await encryptBackup(JSON.stringify({ state: w.state, media: [] }), password)
    expect((await stageRestore(new Blob([raw]), password, {}, w.sinks)).state.version).toBe(1)
    expect((await stageRestore(raw, password, {}, w.sinks)).state.garments).toEqual([])
    await expect(stageRestore(new Blob([raw]), 'wrong-password-1', {}, w.sinks)).rejects.toThrow('密码不正确')
  })
  it('约 40MB 的备份（v1 的上限是 50MB 且文件会翻倍）能完成，大小接近原始', async () => {
    const w = world([20_000_000, 20_000_000])
    const file = await buildBackup(w.state, password, {}, { read: w.read })
    expect(file.size).toBeLessThan(40_100_000)
    const staged = await stageRestore(file, password, {}, w.sinks)
    expect(staged.state.media.map((m) => m.size)).toEqual([20_000_000, 20_000_000])
    expect(equal(await bytesFromBlob(w.restored.get(staged.state.media[1]!.id)!), bytesOf(20_000_000, 1))).toBe(true)
  }, 180_000)
})
