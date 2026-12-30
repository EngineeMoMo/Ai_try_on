import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { MediaAsset } from '../src/domain/schema'

/*
 * Reading a photo and making its small copy take a moment. A photo that is taken away in that moment must leave nothing behind: no
 * address that nobody gives back, no small copy without its photo. The browser's stores are stood in for by two maps, and a test can
 * hold a step back until it has done what it wants to happen in between.
 */
const PHOTOS = 'yixu-media-v1', SMALL = 'yixu-thumbs-v1'
const stored: Record<string, Map<string, Blob>> = { [PHOTOS]: new Map(), [SMALL]: new Map() }
/** While set, photos are not read (the first) or not unpacked (the second) until the test lets go. */
let readGate: Promise<void> | null = null, unpackGate: Promise<void> | null = null
let unpacked: Blob[] = [], side = 1800
const live = new Set<string>()
let made = 0

function database(name: string) {
  const records = stored[name]!
  return {
    createObjectStore: () => undefined,
    transaction: () => {
      const transaction: any = { abort() { transaction.onabort?.() } }
      const request = (action: () => unknown, wait: Promise<void> | null = null) => {
        const result: any = {}
        const run = () => { result.result = action(); result.onsuccess?.(); transaction.oncomplete?.() }
        if (wait) void wait.then(run); else queueMicrotask(run)
        return result
      }
      transaction.objectStore = () => ({
        get: (id: string) => request(() => records.get(id), name === PHOTOS ? readGate : null),
        put: (blob: Blob, id: string) => request(() => { records.set(id, blob); return id }),
        delete: (id: string) => request(() => { records.delete(id) }),
        getAllKeys: () => request(() => [...records.keys()]),
      })
      return transaction
    },
  }
}
vi.stubGlobal('indexedDB', { open: (name: string) => { const request: any = { result: database(name) }; queueMicrotask(() => request.onsuccess()); return request } })
vi.stubGlobal('createImageBitmap', async (blob: Blob) => { unpacked.push(blob); if (unpackGate) await unpackGate; return { width: side, height: side * 0.75, close: () => undefined } })
vi.stubGlobal('document', { createElement: () => ({ width: 0, height: 0, getContext: () => ({ drawImage: () => undefined }), toBlob: (done: (blob: Blob) => void, type: string) => done(new Blob(['small'], { type })) }) })

type Media = typeof import('../src/platform/media/browser')
let media: Media
/** A step that is held back, and the hand that lets it go. */
function held(): { gate: Promise<void>, letGo: () => void } {
  let letGo = () => undefined as void
  return { gate: new Promise<void>((resolve) => { letGo = resolve }), letGo }
}
/** Everything that was started has had its turn, the writes that nobody waits for included. */
const settled = () => new Promise<void>((resolve) => setTimeout(resolve, 5))
const outcome = (coming: Promise<string>) => coming.then((url) => ({ url, error: '' }), (error: Error) => ({ url: '', error: error.message }))
const photo = (name: string) => media.saveBlob(new Blob([name], { type: 'image/jpeg' }), 'garment', name)
const until = async (ready: () => boolean) => { for (let round = 0; round < 200 && !ready(); round++) await new Promise<void>((resolve) => setTimeout(resolve, 1)) }

beforeEach(async () => {
  stored[PHOTOS]!.clear(); stored[SMALL]!.clear(); live.clear()
  readGate = null; unpackGate = null; unpacked = []; side = 1800; made = 0
  vi.spyOn(URL, 'createObjectURL').mockImplementation(() => { const url = `blob:test/${++made}`; live.add(url); return url })
  vi.spyOn(URL, 'revokeObjectURL').mockImplementation((url: string) => { live.delete(url) })
  // The file keeps what is under way and what is ready: every test starts with a fresh one.
  vi.resetModules()
  media = await import('../src/platform/media/browser')
})
afterEach(() => { vi.restoreAllMocks() })

describe('照片的地址和小图：做到一半照片被拿走', () => {
  it('平常：小图做一次存下来，再要时给同一个地址；删照片时地址都收回，小图也删掉', async () => {
    const asset: MediaAsset = await photo('shirt')
    const first = await media.smallUrl(asset)
    await settled()
    expect(stored[SMALL]!.get(asset.id)?.type).toBe('image/jpeg')
    expect(await media.smallUrl(asset)).toBe(first)
    expect(unpacked).toHaveLength(1)
    const full = await media.mediaUrl(asset)
    expect(full).not.toBe(first)
    expect([...live].sort()).toEqual([first, full].sort())
    await media.removeMedia(asset)
    expect(live.size).toBe(0)
    expect(stored[SMALL]!.has(asset.id)).toBe(false)
    expect(stored[PHOTOS]!.has(asset.id)).toBe(false)
  })

  it('小图还在做，照片被删掉：不留地址，小图也不存回去', async () => {
    const asset = await photo('shirt'), step = held()
    unpackGate = step.gate
    const coming = outcome(media.smallUrl(asset))
    await until(() => unpacked.length === 1) // the photo has been read and is being made small
    await media.removeMedia(asset)
    step.letGo()
    expect(await coming).toEqual({ url: '', error: '这张照片已经删除。' })
    await settled()
    expect(live.size).toBe(0)
    expect(made).toBe(0)
    expect(stored[SMALL]!.size).toBe(0)
  })

  it('照片还在读，被删掉：读到了也不给地址', async () => {
    const asset = await photo('shirt'), step = held()
    readGate = step.gate
    const coming = outcome(media.mediaUrl(asset))
    await settled()
    readGate = null // what takes the photo away is not held back
    // The read was asked for before the photo went, so the store still hands the photo out.
    const kept = stored[PHOTOS]!.get(asset.id)!
    await media.removeMedia(asset)
    stored[PHOTOS]!.set(asset.id, kept)
    step.letGo()
    expect(await coming).toEqual({ url: '', error: '这张照片已经删除。' })
    expect(made).toBe(0)
    expect(live.size).toBe(0)
  })

  it('清理多余的照片时也一样：正在读的不给地址', async () => {
    const asset = await photo('left over'), step = held()
    readGate = step.gate
    const coming = outcome(media.mediaUrl(asset))
    await settled()
    readGate = null
    const kept = stored[PHOTOS]!.get(asset.id)!
    await media.removeStoredBlob(asset.id)
    stored[PHOTOS]!.set(asset.id, kept)
    step.letGo()
    expect((await coming).error).toBe('这张照片已经删除。')
    expect(live.size).toBe(0)
  })

  it('两处同时要同一张照片：只做一个地址，删的时候收得回来', async () => {
    const asset = await photo('shirt')
    const [one, two] = await Promise.all([media.mediaUrl(asset), media.mediaUrl(asset)])
    expect(one).toBe(two)
    expect(made).toBe(1)
    const [small, again] = await Promise.all([media.smallUrl(asset), media.smallUrl(asset)])
    expect(small).toBe(again)
    expect(made).toBe(2)
    await media.removeMedia(asset)
    expect(live.size).toBe(0)
  })

  it('删掉以后同一个编号的照片又回来（恢复备份）：拿到的是新照片的小图，旧的那次什么也不留', async () => {
    const asset = await photo('before'), step = held()
    unpackGate = step.gate
    const old = outcome(media.smallUrl(asset))
    await until(() => unpacked.length === 1)
    await media.removeMedia(asset)
    const back = await media.saveBlob(new Blob(['after'], { type: 'image/jpeg' }), 'garment', 'after', asset.id)
    const fresh = outcome(media.smallUrl(back))
    await until(() => unpacked.length === 2) // a new piece of work, not the old one handed on
    step.letGo()
    expect((await old).error).toBe('这张照片已经删除。')
    const { url } = await fresh
    expect(url).toMatch(/^blob:test\//)
    expect(await unpacked[1]!.text()).toBe('after')
    await settled()
    expect([...live]).toEqual([url])
    expect(await media.smallUrl(back)).toBe(url)
    expect(stored[SMALL]!.has(back.id)).toBe(true)
    // The old work ended after the new one began: it must not have cleared the new one's place, or a third would start beside it.
    expect(unpacked).toHaveLength(2)
  })

  it('排着队还没轮到，照片先被删了：轮到时不再去读它', async () => {
    const assets = await Promise.all(['a', 'b', 'c', 'd'].map(photo)), step = held()
    unpackGate = step.gate
    const coming = assets.map((asset) => outcome(media.smallUrl(asset)))
    await until(() => unpacked.length === 3) // three at a time; the fourth waits for its turn
    await media.removeMedia(assets[3]!)
    step.letGo()
    const answers = await Promise.all(coming)
    expect(answers.slice(0, 3).every((answer) => answer.url.startsWith('blob:test/'))).toBe(true)
    expect(answers[3]).toEqual({ url: '', error: '这张照片已经删除。' })
    expect(unpacked).toHaveLength(3)
    await settled()
    expect(live.size).toBe(3)
    expect([...stored[SMALL]!.keys()].sort()).toEqual(assets.slice(0, 3).map((asset) => asset.id).sort())
  })

  it('照片本来就小，用的是照片自己的地址：读到一半被删掉，小图那边也不记这个地址', async () => {
    side = 120
    const asset = await photo('tiny'), step = held()
    const whole = await media.smallUrl(asset)
    expect(whole).toBe(await media.mediaUrl(asset)) // no small copy: one address for both
    expect(stored[SMALL]!.size).toBe(0)
    await media.removeMedia(asset)
    expect(live.size).toBe(0)
    // Again, and this time it goes while it is made small.
    const again = await photo('tiny again')
    unpackGate = step.gate
    const coming = outcome(media.smallUrl(again))
    await until(() => unpacked.length === 2)
    await media.removeMedia(again)
    step.letGo()
    expect((await coming).error).toBe('这张照片已经删除。')
    expect(live.size).toBe(0)
  })

  it('照片读不出来：照旧说照片丢了，下一次再要时重新读', async () => {
    const asset = await photo('lost')
    stored[PHOTOS]!.delete(asset.id)
    expect((await outcome(media.mediaUrl(asset))).error).toBe('这张照片已经丢失，请重新添加。')
    stored[PHOTOS]!.set(asset.id, new Blob(['found'], { type: 'image/jpeg' }))
    expect(await media.mediaUrl(asset)).toMatch(/^blob:test\//)
  })
})
