import { afterEach, describe, expect, it, vi } from 'vitest'
import type { MediaAsset } from '../src/domain/schema'
import { chooseImages, chooseVideo, copyBundled, croppedCopy, dropSmallExcept, isApp, isMediaProtectedFromCleanup, listStoredIds, mediaUrl, photoForUpload, readBlob, readLocalBlob, removeMedia, removeStoredBlob, saveBlob, smallUrl } from '../src/platform/media'
import { appMedia, appPath } from '../src/platform/media/app'
import { browserMedia } from '../src/platform/media/browser'

const asset = (over: Partial<MediaAsset>): MediaAsset => ({ id: 'm1', kind: 'garment', storage: 'app-file', path: '_doc/uniapp_save/1.jpg', mime: 'image/jpeg', size: 3, name: '衬衫', createdAt: '2026-12-29T00:00:00.000Z', ...over })
const bundled = asset({ id: 'tee', storage: 'bundled', path: '/static/catalog/white-tee.webp', mime: 'image/webp', name: '白色基础 T 恤' })

/**
 * The Android App as far as photos see it: its files (`plus.io`) and its album, camera and storage (`uni`). Nothing here is a device;
 * these tests say what the code asks of the App and what it does with the answers.
 */
function app(files: Record<string, string> = {}) {
  const asked: string[] = [], removed: string[] = [], copied: string[] = []
  let saved = 0
  const plus = {
    io: {
      resolveLocalFileSystemURL(path: string, found: (entry: unknown) => void, failed: (error: unknown) => void) {
        asked.push(path)
        if (path === '_doc/') { found({ path }); return }
        if (!(path in files)) { failed(new Error('not found')); return }
        found({
          file: (give: (file: unknown) => void) => give({ path }),
          remove: (done: () => void) => { removed.push(path); delete files[path]; done() },
          copyTo: (folder: { path: string }, name: string, done: (copy: unknown) => void) => { copied.push(`${path} -> ${folder.path}${name}`); done({ toLocalURL: () => `file:///storage/doc/${name}` }) },
        })
      },
      FileReader: class {
        result = ''; onloadend = () => undefined; onerror = () => undefined
        readAsDataURL(file: { path: string }) { this.result = `data:application/octet-stream;base64,${btoa(files[file.path]!)}`; this.onloadend() }
      },
    },
  }
  const uni = {
    picked: { tempFilePaths: [] as string[], tempFiles: [] as unknown[] } as { tempFilePaths: string[], tempFiles: unknown[] } | { errMsg: string },
    video: null as { tempFilePath: string, duration: number, size: number } | { errMsg: string } | null,
    full: 0,
    options: [] as Record<string, unknown>[],
    chooseImage(options: { success: (result: unknown) => void, fail: (error: { errMsg: string }) => void } & Record<string, unknown>) { uni.options.push(options); if ('errMsg' in uni.picked) options.fail(uni.picked); else options.success(uni.picked) },
    chooseVideo(options: { success: (result: unknown) => void, fail: (error: { errMsg: string }) => void } & Record<string, unknown>) { uni.options.push(options); if (uni.video && 'errMsg' in uni.video) options.fail(uni.video); else options.success(uni.video) },
    saveFile(options: { tempFilePath: string, success: (result: { savedFilePath: string }) => void, fail: () => void }) {
      if (uni.full && saved >= uni.full) { options.fail(); return }
      const path = `_doc/uniapp_save/${++saved}.jpg`
      files[path] = files[options.tempFilePath] ?? 'photo'; options.success({ savedFilePath: path })
    },
  }
  vi.stubGlobal('plus', plus); vi.stubGlobal('uni', uni)
  return { uni, asked, removed, copied, files }
}

describe('照片放在哪里：按运行的地方分给两份代码', () => {
  afterEach(() => { vi.unstubAllGlobals() })

  it('两份代码会的事情一样多，名字一样', () => {
    expect(Object.keys(appMedia).sort()).toEqual(Object.keys(browserMedia).sort())
    for (const [name, value] of Object.entries(appMedia)) expect(typeof value, name).toBe('function')
    for (const [name, value] of Object.entries(browserMedia)) expect(typeof value, name).toBe('function')
  })

  it('浏览器里：交给浏览器那一份；App 的文件读不到，说清楚，删掉它的记录也不出错', async () => {
    expect(isApp()).toBe(false)
    expect(await mediaUrl(bundled)).toBe('/static/catalog/white-tee.webp')
    expect(await listStoredIds()).toEqual([]) // No IndexedDB here: nothing is stored.
    await expect(readBlob(asset({}))).rejects.toThrow('读取不到这张照片。')
    expect(await readLocalBlob(asset({}))).toBeNull()
    await expect(removeMedia(asset({}))).resolves.toBeUndefined()
  })

  it('App 里：交给 App 那一份', async () => {
    app()
    expect(isApp()).toBe(true)
    await expect(saveBlob(new Blob(['x']), 'cutout', '抠图')).rejects.toThrow('App 里请从相册选。')
    await expect(croppedCopy(asset({}))).rejects.toThrow('App 里还不能裁剪，请先在系统相册里裁好再添加。')
    expect(await listStoredIds()).toEqual([])
    await expect(removeStoredBlob('m1')).resolves.toBeUndefined()
    await expect(dropSmallExcept(new Set())).resolves.toBeUndefined()
    expect(isMediaProtectedFromCleanup('m1')).toBe(false)
    expect(await readLocalBlob(asset({}))).toBeNull()
  })
})

describe('App 里的照片（用假的系统接口，没有在真机上跑过）', () => {
  afterEach(() => { vi.unstubAllGlobals() })

  it('照片直接从文件显示，列表里也是；随应用带的图片在应用自己的文件夹里', async () => {
    app()
    expect(await mediaUrl(asset({}))).toBe('_doc/uniapp_save/1.jpg')
    expect(await smallUrl(asset({}))).toBe('_doc/uniapp_save/1.jpg')
    expect(await mediaUrl(bundled)).toBe('/static/catalog/white-tee.webp')
    expect(appPath(bundled)).toBe('_www/static/catalog/white-tee.webp')
    expect(appPath(asset({}))).toBe('_doc/uniapp_save/1.jpg')
    await expect(mediaUrl(asset({ storage: 'indexeddb', path: 'm1' }))).rejects.toThrow('读取不到这张照片。')
  })

  it('读照片：从文件里读出原来的字节；文件不在了说清楚', async () => {
    const phone = app({ '_doc/uniapp_save/1.jpg': 'JPEG bytes \u00ff\u00d8', '_www/static/catalog/white-tee.webp': 'WEBP' })
    const blob = await readBlob(asset({}))
    expect(blob.type).toBe('image/jpeg')
    expect(Array.from(new Uint8Array(await blob.arrayBuffer()))).toEqual(Array.from('JPEG bytes \u00ff\u00d8', (sign) => sign.charCodeAt(0)))
    expect(await (await readBlob(bundled)).text()).toBe('WEBP')
    expect(await (await photoForUpload(bundled)).text()).toBe('WEBP') // Sent as it is.
    expect(phone.asked).toEqual(['_doc/uniapp_save/1.jpg', '_www/static/catalog/white-tee.webp', '_www/static/catalog/white-tee.webp'])
    await expect(readBlob(asset({ path: '_doc/uniapp_save/gone.jpg' }))).rejects.toThrow('not found')
    await expect(readBlob(asset({ storage: 'indexeddb', path: 'm1' }))).rejects.toThrow('读取不到这张照片。')
  })

  it('从相册选衣服：一次最多 9 张，每张存成 App 自己的文件；取消就是一张都没选', async () => {
    const phone = app({ '/tmp/a.jpg': 'A', '/tmp/b.jpg': 'B' })
    phone.uni.picked = { tempFilePaths: ['/tmp/a.jpg', '/tmp/b.jpg'], tempFiles: [] }
    const chosen = await chooseImages()
    expect(phone.uni.options[0]).toMatchObject({ count: 9, sizeType: ['compressed'], sourceType: ['album'] })
    expect(chosen.map((one) => [one.kind, one.storage, one.path, one.mime, one.name])).toEqual([['garment', 'app-file', '_doc/uniapp_save/1.jpg', 'image/jpeg', '新衣服'], ['garment', 'app-file', '_doc/uniapp_save/2.jpg', 'image/jpeg', '新衣服']])
    expect(new Set(chosen.map((one) => one.id)).size).toBe(2)
    phone.uni.picked = { errMsg: 'chooseImage:fail cancel' }
    expect(await chooseImages()).toEqual([])
    phone.uni.picked = { errMsg: 'chooseImage:fail No Permission' }
    await expect(chooseImages()).rejects.toThrow('打不开相机或相册，请检查权限。')
  })

  it('拍本人照片：只要一张，用相机', async () => {
    const phone = app({ '/tmp/me.jpg': 'ME' })
    phone.uni.picked = { tempFilePaths: ['/tmp/me.jpg'], tempFiles: [] }
    const chosen = await chooseImages('person-image', true)
    expect(phone.uni.options[0]).toMatchObject({ count: 1, sourceType: ['camera'] })
    expect(chosen.map((one) => [one.kind, one.name])).toEqual([['person-image', '本人照片']])
  })

  it('存到一半存不下了：已经存好的那几张删掉，不留半截', async () => {
    const phone = app({ '/tmp/a.jpg': 'A', '/tmp/b.jpg': 'B', '/tmp/c.jpg': 'C' })
    phone.uni.picked = { tempFilePaths: ['/tmp/a.jpg', '/tmp/b.jpg', '/tmp/c.jpg'], tempFiles: [] }
    phone.uni.full = 2
    await expect(chooseImages()).rejects.toThrow('照片没有保存，请检查剩余空间和权限。')
    expect(phone.removed).toEqual(['_doc/uniapp_save/1.jpg', '_doc/uniapp_save/2.jpg'])
  })

  it('选视频：10 秒以内、50MB 以内才收；取消就是没选', async () => {
    const phone = app({ '/tmp/v.mp4': 'V' })
    phone.uni.video = { tempFilePath: '/tmp/v.mp4', duration: 8, size: 4_000_000 }
    const video = await chooseVideo()
    expect(phone.uni.options[0]).toMatchObject({ sourceType: ['album', 'camera'], maxDuration: 10, compressed: true })
    expect([video!.kind, video!.storage, video!.mime, video!.size, video!.name]).toEqual(['person-video', 'app-file', 'video/mp4', 4_000_000, '本人短视频'])
    phone.uni.video = { tempFilePath: '/tmp/v.mp4', duration: 11, size: 4_000_000 }
    await expect(chooseVideo()).rejects.toThrow('请选 10 秒以内、50MB 以内的视频。')
    phone.uni.video = { tempFilePath: '/tmp/v.mp4', duration: 8, size: 50 * 1024 * 1024 + 1 }
    await expect(chooseVideo()).rejects.toThrow('请选 10 秒以内、50MB 以内的视频。')
    phone.uni.video = { errMsg: 'chooseVideo:fail cancel' }
    expect(await chooseVideo()).toBeNull()
    phone.uni.video = { errMsg: 'chooseVideo:fail denied' }
    await expect(chooseVideo()).rejects.toThrow('打不开相机或相册，请检查权限。')
  })

  it('删照片：只删 App 自己存的文件，随应用带的图片不动', async () => {
    const phone = app({ '_doc/uniapp_save/1.jpg': 'A' })
    await removeMedia(asset({}))
    expect(phone.removed).toEqual(['_doc/uniapp_save/1.jpg'])
    await removeMedia(bundled)
    await removeMedia(asset({ storage: 'indexeddb', path: 'm1' }))
    expect(phone.removed).toEqual(['_doc/uniapp_save/1.jpg'])
    expect(phone.asked).toEqual(['_doc/uniapp_save/1.jpg'])
  })

  it('把内置款式留下来：原图和抠图各抄一份到 App 自己的文件夹；抄不全就一张都不留', async () => {
    const cut = asset({ id: 'tee-cut', kind: 'cutout', storage: 'bundled', path: '/static/catalog/white-tee-cut.webp', mime: 'image/webp', name: '白色基础 T 恤-抠图' })
    const phone = app({ '_www/static/catalog/white-tee.webp': 'WEBP', '_www/static/catalog/white-tee-cut.webp': 'CUT' })
    const { photo, cutout } = await copyBundled(bundled, cut)
    expect([photo.kind, photo.storage, photo.mime, photo.name]).toEqual(['garment', 'app-file', 'image/webp', '白色基础 T 恤'])
    expect([cutout.kind, cutout.storage, cutout.mime, cutout.name]).toEqual(['cutout', 'app-file', 'image/webp', '白色基础 T 恤-抠图'])
    expect(photo.path).toMatch(/^file:\/\/\/storage\/doc\/piece-.+\.webp$/)
    expect(cutout.path).not.toBe(photo.path)
    expect(phone.copied).toHaveLength(2)
    expect(phone.copied[0]).toMatch(/^_www\/static\/catalog\/white-tee\.webp -> _doc\/piece-.+\.webp$/)
    expect(phone.copied[1]).toMatch(/^_www\/static\/catalog\/white-tee-cut\.webp -> _doc\/piece-.+\.webp$/)
    const half = app({ '_www/static/catalog/white-tee.webp': 'WEBP' })
    await expect(copyBundled(bundled, cut)).rejects.toThrow('图片没有保存，请检查剩余空间。')
    expect(half.copied).toHaveLength(1)
    const missing = app()
    await expect(copyBundled(bundled, cut)).rejects.toThrow('图片没有保存，请检查剩余空间。')
    expect(missing.copied).toEqual([])
  })
})
