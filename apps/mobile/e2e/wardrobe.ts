import { type Page } from 'playwright-core'
import { started } from './app'
import { finishedCutout } from '../src/domain/catalog'
import { defaultState, garmentSchema, stateSchema, type Garment, type MediaAsset, type Settings, type WardrobeState } from '../src/domain/schema'

const NOW = '2026-11-20T00:00:00.000Z'
/** `photo` is a PNG, `cut` a cut-out that came with the app (WebP). */
export type Piece = Partial<Garment> & { name: string, photo?: Buffer, cut?: Buffer }

/** Open the app with a filled wardrobe, written the way the app itself stores it: the records in localStorage, the photos in IndexedDB. */
export async function openWardrobe(page: Page, base: string, pieces: Piece[], more: { person?: Buffer, settings?: Partial<Settings> } = {}): Promise<void> {
  const state = defaultState(), photos: Array<[string, string, string]> = []
  const keep = (id: string, kind: MediaAsset['kind'], photo: Buffer, mime = 'image/png') => {
    state.media.push({ id, kind, storage: 'indexeddb', path: id, mime, size: photo.length, createdAt: NOW, name: id })
    photos.push([id, photo.toString('base64'), mime])
    return id
  }
  state.garments = pieces.map(({ photo, cut, ...piece }, index) => garmentSchema.parse({
    id: `garment-${index}`, category: 'tops', mediaId: photo ? keep(`photo-${index}`, 'garment', photo) : null, cutout: cut ? finishedCutout(keep(`cut-${index}`, 'cutout', cut, 'image/webp')) : null, color: '白色', colorHex: '#F4F4F0', seasons: [], occasions: [],
    availability: 'ready', collection: 'owned', brand: '', size: '', price: null, location: '', note: '', productUrl: '', favorite: false, createdAt: NOW, updatedAt: NOW, ...piece,
  }))
  if (more.person) state.people.push({ id: 'person', name: '我的试穿照片', mediaId: keep('person-photo', 'person-image', more.person), kind: 'image', subjectAuthorized: true, createdAt: NOW })
  state.settings = { ...state.settings, onboardingDone: true, ...more.settings }
  await page.goto(base)
  await started(page)
  await page.evaluate(async ([json, stored]) => {
    const database = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open('yixu-media-v1', 1)
      request.onupgradeneeded = () => request.result.createObjectStore('assets')
      request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error)
    })
    const blobs = stored.map(([id, body, type]) => [id, new Blob([Uint8Array.from(atob(body), (c) => c.charCodeAt(0))], { type })] as const)
    await new Promise<void>((resolve, reject) => {
      const work = database.transaction('assets', 'readwrite')
      for (const [id, blob] of blobs) work.objectStore('assets').put(blob, id)
      work.oncomplete = () => resolve(); work.onerror = () => reject(work.error)
    })
    database.close(); localStorage.setItem('yixu.wardrobe.v1', json)
  }, [JSON.stringify(stateSchema.parse(state)), photos] as const)
  await page.reload()
  await started(page)
}

export const savedWardrobe = (page: Page): Promise<WardrobeState> => page.evaluate(() => JSON.parse(localStorage.getItem('yixu.wardrobe.v1')!) as WardrobeState)
