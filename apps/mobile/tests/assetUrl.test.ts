import { beforeEach, expect, it, vi } from 'vitest'
import { nextTick, ref, watch } from 'vue'

const media = vi.hoisted(() => ({ mediaUrl: vi.fn() }))
vi.mock('../src/platform/media', async (original) => ({ ...await original<object>(), mediaUrl: media.mediaUrl }))
import { useAssetUrl } from '../src/components/assetUrl'
import { wardrobe } from '../src/stores/wardrobe'
import type { MediaAsset } from '../src/domain/schema'

const photo = (id: string): MediaAsset => ({ id, kind: 'garment', storage: 'indexeddb', path: id, mime: 'image/jpeg', size: 1, name: id, createdAt: '2026-12-01T00:00:00.000Z' })
/** What every save does: the whole state is replaced by a copy. */
const save = async (assets: MediaAsset[]) => { wardrobe.ui.data = { ...JSON.parse(JSON.stringify(wardrobe.ui.data)), media: assets.map((one) => ({ ...one })) }; await settle() }
const settle = async () => { for (let i = 0; i < 5; i++) await nextTick() }

beforeEach(async () => { media.mediaUrl.mockReset().mockImplementation(async (asset: MediaAsset) => `blob:${asset.id}`); await save([photo('a'), photo('b')]) })

it('保存别的内容时，已经显示的照片原样保留，不重新读取', async () => {
  const { src } = useAssetUrl(() => 'a'); await settle()
  expect(src.value).toBe('blob:a')
  const seen: string[] = []
  watch(src, (value) => seen.push(value), { flush: 'sync' })
  await save([photo('a'), photo('b'), photo('c')]); await save([photo('a')])
  expect(seen).toEqual([])
  expect(media.mediaUrl).toHaveBeenCalledTimes(1)
})

it('还在读取时保存，不会从头再读一遍', async () => {
  let finish!: (url: string) => void
  media.mediaUrl.mockImplementation(() => new Promise((resolve) => { finish = resolve }))
  const { src } = useAssetUrl(() => 'a'); await settle()
  await save([photo('a')])
  expect(media.mediaUrl).toHaveBeenCalledTimes(1)
  finish('blob:late'); await settle()
  expect(src.value).toBe('blob:late')
})

it('还在读取的照片不算没有：只有真的没有这张照片时才这样说', async () => {
  let finish!: (url: string) => void
  media.mediaUrl.mockImplementation(() => new Promise((resolve) => { finish = resolve }))
  const id = ref<string | null>('a')
  const { src, failed, missing } = useAssetUrl(() => id.value); await settle()
  expect([src.value, failed.value, missing.value]).toEqual(['', false, false])
  finish('blob:a'); await settle()
  expect([src.value, missing.value]).toEqual(['blob:a', false])
  for (const none of [null, 'deleted']) { id.value = none; expect(missing.value).toBe(true) }
})

it('读取失败的照片在下一次保存或同步后重试；显示时才发现坏掉的也一样', async () => {
  media.mediaUrl.mockRejectedValueOnce(new Error('offline'))
  const { src, failed } = useAssetUrl(() => 'a'); await settle()
  expect([src.value, failed.value]).toEqual(['', true])
  await save([photo('a')])
  expect([src.value, failed.value]).toEqual(['blob:a', false])
  failed.value = true // What the picture element reports when it cannot decode the file.
  await save([photo('a')])
  expect([src.value, failed.value, media.mediaUrl.mock.calls.length]).toEqual(['blob:a', false, 3])
})

it('换了照片或删掉照片时马上更新，旧照片迟到的结果不会盖住新的', async () => {
  const id = ref<string | null>('a')
  const slow: Array<(url: string) => void> = []
  media.mediaUrl.mockImplementation((asset: MediaAsset) => (asset.id === 'a' ? new Promise((resolve) => slow.push(resolve)) : Promise.resolve(`blob:${asset.id}`)))
  const { src } = useAssetUrl(() => id.value); await settle()
  id.value = 'b'; await settle()
  slow.forEach((finish) => finish('blob:a')); await settle()
  expect(src.value).toBe('blob:b')
  await save([photo('a')])
  expect(src.value).toBe('')
  id.value = null; await settle()
  expect(src.value).toBe('')
})
