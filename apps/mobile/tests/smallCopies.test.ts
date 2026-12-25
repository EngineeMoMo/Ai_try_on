import { describe, expect, it } from 'vitest'
import type { MediaAsset } from '../src/domain/schema'
import { SMALL_SIDE, smallFormat, smallSize, smallUrl } from '../src/platform/media'

const asset = (over: Partial<MediaAsset>): MediaAsset => ({ id: 'm1', kind: 'garment', storage: 'indexeddb', path: 'm1', mime: 'image/jpeg', size: 1, name: 'photo', createdAt: '2026-12-25T00:00:00.000Z', ...over })

describe('列表里用的小图', () => {
  it('最长的一边缩到 480，另一边按比例；本来就小的不另做', () => {
    expect(SMALL_SIDE).toBe(480)
    expect(smallSize(1800, 1350)).toEqual({ width: 480, height: 360 })
    expect(smallSize(1350, 1800)).toEqual({ width: 360, height: 480 })
    expect(smallSize(1800, 2)).toEqual({ width: 480, height: 1 })
    expect(smallSize(480, 300)).toBeNull()
    expect(smallSize(120, 160)).toBeNull()
  })
  it('照片存成 JPEG；抠图要留着透明的地方，存成 WebP', () => {
    expect(smallFormat('image/jpeg')).toBe('image/jpeg')
    expect(smallFormat('image/png')).toBe('image/webp')
    expect(smallFormat('image/webp')).toBe('image/webp')
  })
  it('应用自带的图片和 App 里的文件直接用原来的地址，不另存小图', async () => {
    expect(await smallUrl(asset({ storage: 'bundled', path: '/static/catalog/white-tee.webp' }))).toBe('/static/catalog/white-tee.webp')
    expect(await smallUrl(asset({ storage: 'app-file', path: '_doc/uniapp_save/1.jpg' }))).toBe('_doc/uniapp_save/1.jpg')
  })
})
