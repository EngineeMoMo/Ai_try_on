import { afterAll, beforeEach, expect, it, vi } from 'vitest'
import { writeFileSync } from 'node:fs'
import { defaultState, type MediaAsset } from '../../../../apps/mobile/src/domain/schema'

const media = vi.hoisted(() => ({
  stored: new Set<string>(),
  removed: [] as string[],
  listing: null as null | (() => Promise<string[]>),
}))

vi.mock('../../../../apps/mobile/src/platform/media', () => ({
  listStoredIds: async () => media.listing ? media.listing() : [...media.stored],
  removeMedia: async (asset: MediaAsset) => { media.removed.push(asset.id); media.stored.delete(asset.id) },
  removeStoredBlob: async (identifier: string) => { media.removed.push(identifier); media.stored.delete(identifier) },
}))

const { wardrobe } = await import('../../../../apps/mobile/src/stores/wardrobe')
const observations: { case: string, reference_present: boolean, photo_present: boolean }[] = []

afterAll(() => {
  writeFileSync(new URL('./frontend-observations.json', import.meta.url), JSON.stringify(observations, null, 2) + '\n')
})

beforeEach(() => {
  media.stored.clear(); media.removed.length = 0; media.listing = null
  const storage = new Map<string, string>()
  vi.stubGlobal('uni', {
    getStorageSync: (key: string) => storage.get(key) ?? '',
    setStorageSync: (key: string, value: string) => storage.set(key, value),
    removeStorageSync: (key: string) => storage.delete(key),
  })
  wardrobe.ui.demo = false; wardrobe.ui.data = defaultState()
  wardrobe.ui.initialized = true; wardrobe.ui.loadingError = ''
})

it('reproduces cleanup deleting a photo registered while IndexedDB listing is pending', async () => {
  const asset: MediaAsset = { id: 'pending-import-photo', kind: 'garment', storage: 'indexeddb',
    path: 'pending-import-photo', mime: 'image/png', size: 128, name: 'Review photo', createdAt: new Date().toISOString() }
  media.stored.add(asset.id)
  let completeListing!: (identifiers: string[]) => void
  media.listing = () => new Promise(resolve => { completeListing = resolve })
  const cleaning = wardrobe.cleanupUnusedMedia()
  const [garmentId] = await wardrobe.importGarments([asset], 'owned')
  completeListing([asset.id])
  await cleaning
  expect(wardrobe.ui.data.garments.find(garment => garment.id === garmentId)?.mediaId).toBe(asset.id)
  expect(wardrobe.ui.data.media.some(item => item.id === asset.id)).toBe(true)
  expect(media.stored.has(asset.id)).toBe(false)
  expect(media.removed).toEqual([asset.id])
  observations.push({ case: 'cleanup_import_race', reference_present: wardrobe.ui.data.media.some(item => item.id === asset.id), photo_present: media.stored.has(asset.id) })
})

it('reproduces cleanup deleting a cached photo adopted by an automatic cloud pull', async () => {
  const asset: MediaAsset = { id: 'cloud-pull-photo', kind: 'result', storage: 'indexeddb',
    path: 'cloud-pull-photo', mime: 'image/png', size: 128, name: 'Review result', createdAt: new Date().toISOString() }
  media.stored.add(asset.id)
  let completeListing!: (identifiers: string[]) => void
  media.listing = () => new Promise(resolve => { completeListing = resolve })
  const cleaning = wardrobe.cleanupUnusedMedia()
  const remote = defaultState()
  remote.media.push(asset)
  wardrobe.applyRemote(remote)
  completeListing([asset.id])
  await cleaning
  expect(wardrobe.ui.data.media.some(item => item.id === asset.id)).toBe(true)
  expect(media.stored.has(asset.id)).toBe(false)
  observations.push({ case: 'cleanup_cloud_pull_race', reference_present: wardrobe.ui.data.media.some(item => item.id === asset.id), photo_present: media.stored.has(asset.id) })
})
