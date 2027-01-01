import { computed, reactive, toRaw } from 'vue'
import { nameFromFile } from '../domain/garmentName'
import { defaultState, garmentSchema, outfitSchema, planSchema, type CutoutRecord, type Garment, type MediaAsset, type Outfit, type Settings, type WardrobeState } from '../domain/schema'
import { checked, createRepository, platformStorage } from '../repositories/state'
import { demoState } from '../domain/demo'
import { forgetViews } from './views'
import { dateKey, outfitWarnings } from '../domain/outfits'
import { conditions } from '../domain/conditions'
import { makeId, messageOf } from '../platform/utils'
import { dropSmallExcept, isMediaProtectedFromCleanup, listStoredIds, removeMedia, removeStoredBlob } from '../platform/media'
import { auditMedia, type MediaAudit } from '../domain/mediaAudit'
import { applyBatch, isEmptyPatch, type BatchPatch } from '../domain/batch'
import { checkTagName, replaceTag, tagKey } from '../domain/tags'

const repository = createRepository(platformStorage)
const ui = reactive({ initialized: false, loadingError: '', notice: '', demo: false, data: defaultState() })
let realData: WardrobeState | null = null
const clone = (state: WardrobeState): WardrobeState => JSON.parse(JSON.stringify(state)) as WardrobeState
const changeListeners = new Set<() => void>()
let writeLock: Promise<void> | undefined
const mediaDeletionLocks = new Map<string, number>()
let canWrite = typeof window === 'undefined'
let maintenanceWrites = 0
/** How often the whole wardrobe was exchanged for another one (sample, backup, cloud), so nothing is ever put back into the wrong one. */
let exchanged = 0
const LISTS = ['garments', 'outfits', 'plans', 'wearLogs'] as const
/** Other pictures for a garment, stored already. `former`: the ids of the photo and the cut-out that it has now. `put` writes the new ones into it. */
export interface PictureExchange { garmentId: string, former: [photo: string, cutout: string], fresh: MediaAsset[], put: (garment: Garment) => void }
async function acquireWriteLock(): Promise<void> {
  if (typeof window === 'undefined' || typeof plus !== 'undefined') { canWrite = true; return }
  writeLock ??= new Promise<void>((resolve, reject) => {
    if (!navigator.locks) { reject(new Error('这个浏览器太旧了，请换新版的浏览器打开。')); return }
    void navigator.locks.request('yixu.wardrobe.writer', { mode: 'exclusive', ifAvailable: true }, async (lock) => {
      if (!lock) { reject(new Error('衣橱已经在另一个页面打开。关掉那个页面，再刷新这里。')); return }
      canWrite = true
      const held = new Promise<void>((release) => window.addEventListener('pagehide', () => { canWrite = false; release() }, { once: true }))
      window.addEventListener('pageshow', (event) => { if (event.persisted) window.location.reload() })
      resolve()
      await held
    }).catch(reject)
  })
  return writeLock
}
function requireWrite(): void {
  if (!canWrite) throw new Error('衣橱还没有加载完。如果另一个页面也开着，请关掉它，再刷新这里。')
  if (maintenanceWrites) throw new Error('正在把照片下载到这台设备，请等待完成后再改。')
}
/** Called after every saved change made on this device (not for data that arrives from the cloud). */
export function onWardrobeChange(listener: () => void): () => void { changeListeners.add(listener); return () => changeListeners.delete(listener) }
function notifyChanged(): void { for (const listener of changeListeners) { try { listener() } catch { /* A sync problem must never break saving. */ } } }

function commit(change: (next: WardrobeState) => void): void {
  requireWrite()
  if (ui.loadingError) throw new Error('衣橱数据读取不了，暂时不能改。')
  // The page's own copy is read as it is, not through the wrapper that watches it for the screen: that is several times slower.
  const shown = toRaw(ui.data), next = clone(shown)
  change(next)
  const parsed = checked(next)
  ensureNoDeletingMedia(parsed)
  if (!ui.demo) repository.write(parsed, shown)
  ui.data = parsed
  if (!ui.demo) notifyChanged()
}
function requireReal(): void { requireWrite(); if (ui.demo) throw new Error('这是示例衣橱，先退出示例。') }

function reserveMediaDeletion(ids: Iterable<string>): () => void {
  const unique = [...new Set(ids)]
  unique.forEach((id) => mediaDeletionLocks.set(id, (mediaDeletionLocks.get(id) ?? 0) + 1))
  let released = false
  return () => {
    if (released) return
    released = true
    for (const id of unique) {
      const count = (mediaDeletionLocks.get(id) ?? 1) - 1
      if (count) mediaDeletionLocks.set(id, count)
      else mediaDeletionLocks.delete(id)
    }
  }
}

function ensureNoDeletingMedia(state: WardrobeState): void {
  if (state.media.some((asset) => mediaDeletionLocks.has(asset.id))) throw new Error('照片正在清理，请稍后重试。')
}

async function withMediaDeletionLock<T>(ids: Iterable<string>, action: () => Promise<T> | T): Promise<T> {
  const release = reserveMediaDeletion(ids)
  try { return await action() } finally { release() }
}

function removeMediaWithLock(asset: MediaAsset): Promise<void> {
  return withMediaDeletionLock([asset.id], () => removeMedia(asset))
}

export const wardrobe = {
  ui,
  holdWrites(): () => void {
    requireWrite(); maintenanceWrites++
    let held = true
    return () => { if (held) { held = false; maintenanceWrites-- } }
  },
  owned: computed(() => ui.data.garments.filter((g) => g.collection === 'owned')),
  async initialize(): Promise<void> {
    if (ui.initialized) return
    try {
      await acquireWriteLock()
      const loaded = repository.load()
      ui.data = loaded.state
      void dropSmallExcept(new Set(loaded.state.media.map((asset) => asset.id)))
      if (loaded.recovered) ui.notice = '已从上一次完整保存恢复。建议现在导出一份备份。'
    } catch (error) { ui.loadingError = messageOf(error) }
    finally { ui.initialized = true }
  },
  beginDemo(): void {
    if (ui.demo || ui.loadingError) return
    realData = clone(ui.data); ui.data = demoState(); ui.demo = true; exchanged++; forgetViews()
  },
  endDemo(): void { if (!ui.demo) return; ui.data = realData ?? defaultState(); realData = null; ui.demo = false; exchanged++; forgetViews() },
  /**
   * Make a change that only takes records away and get the way back: what disappeared returns to its old place. The photos are still there,
   * because deleting a garment leaves its photo to the clean-up.
   */
  undoable(change: () => void): () => void {
    const before = clone(ui.data), turn = exchanged
    change()
    const lost = LISTS.map((list) => ({ list, rows: before[list].map((row, at) => ({ row, at })).filter(({ row }) => !ui.data[list].some((kept) => kept.id === row.id)) }))
    const unlinked = before.wearLogs.filter((log) => log.planId && !ui.data.plans.some((plan) => plan.id === log.planId))
    return () => {
      if (turn !== exchanged) throw new Error('衣橱已经换过，不能再恢复。')
      commit((s) => {
        for (const { list, rows } of lost) for (const { row, at } of rows) {
          const now = s[list] as Array<{ id: string }>
          if (!now.some((kept) => kept.id === row.id)) now.splice(at, 0, row)
        }
        for (const log of unlinked) { const now = s.wearLogs.find((kept) => kept.id === log.id); if (now && !now.planId) now.planId = log.planId }
      })
    }
  },
  settings(patch: Partial<Settings>): void { commit((s) => { s.settings = { ...s.settings, ...patch } }) },
  async importGarments(assets: MediaAsset[], collection: Garment['collection']): Promise<string[]> {
    requireReal()
    const now = new Date().toISOString()
    const result = assets.map((asset) => garmentSchema.parse({
      id: makeId('garment'), name: nameFromFile(asset.name),
      category: 'tops', mediaId: asset.id, color: '白色', colorHex: '#F4F4F0', seasons: [conditions(ui.data.settings).season], occasions: [],
      availability: 'ready', collection, shoppingStatus: collection === 'owned' ? 'purchased' : 'considering', brand: '', size: '',
      tags: [], price: null, location: '', note: '', productUrl: '', favorite: false, createdAt: now, updatedAt: now,
    }))
    try { commit((s) => { s.media.push(...assets); s.garments.push(...result); s.settings.onboardingDone = true }) }
    catch (error) { await Promise.allSettled(assets.map(removeMedia)); throw error }
    return result.map((g) => g.id)
  },
  /** Add garments made from rows of a spreadsheet (no photos). All or nothing; returns their ids so the import can be undone. */
  addGarmentRows(rows: Garment[]): string[] {
    requireReal()
    if (!rows.length) throw new Error('没有可以导入的衣服。')
    const parsed = rows.map((row) => garmentSchema.parse(row))
    commit((s) => { s.garments.push(...parsed); s.settings.onboardingDone = true })
    return parsed.map((g) => g.id)
  },
  /** Add garments together with their pictures, which are already stored; if the record cannot be saved the pictures are removed again. */
  async adopt(garments: Garment[], media: MediaAsset[]): Promise<void> {
    try { commit((s) => { s.media.push(...media); s.garments.push(...garments.map((g) => garmentSchema.parse(g))) }) }
    catch (error) { await Promise.allSettled(media.filter((asset) => asset.storage !== 'bundled').map(removeMediaWithLock)); throw error }
  },
  saveGarment(garment: Garment): void {
    const parsed = garmentSchema.parse({ ...garment, name: garment.name.trim(), updatedAt: new Date().toISOString() })
    if (parsed.productUrl && !/^https?:\/\/[^\s]+$/i.test(parsed.productUrl)) throw new Error('商品链接需要以 http:// 或 https:// 开头。')
    commit((s) => {
      const index = s.garments.findIndex((g) => g.id === parsed.id)
      if (index < 0) throw new Error('这件衣服已经不在了。')
      s.garments[index] = parsed
    })
  },
  /** Apply one change to many garments atomically: if any one fails validation, none are changed. */
  batchUpdate(ids: string[], patch: BatchPatch): number {
    const unique = [...new Set(ids)]
    if (!unique.length) throw new Error('先选几件衣服。')
    if (isEmptyPatch(patch)) throw new Error('至少改一项。')
    const now = new Date().toISOString()
    commit((s) => {
      for (const id of unique) {
        const index = s.garments.findIndex((g) => g.id === id)
        if (index < 0) throw new Error('有的衣服已经不在了，请重新选择。')
        s.garments[index] = applyBatch(s.garments[index]!, patch, now)
      }
    })
    return unique.length
  },
  /** Delete the garments no outfit or wear log refers to; the rest are kept and counted so history is never broken. */
  deleteGarments(ids: string[]): { deleted: number, kept: number } {
    const unique = new Set(ids)
    const referenced = (id: string) => ui.data.outfits.some((o) => o.garmentIds.includes(id)) || ui.data.wearLogs.some((w) => w.garmentIds.includes(id))
    const removable = new Set([...unique].filter((id) => ui.data.garments.some((g) => g.id === id) && !referenced(id)))
    if (removable.size) commit((s) => { s.garments = s.garments.filter((g) => !removable.has(g.id)) })
    return { deleted: removable.size, kept: unique.size - removable.size }
  },
  /**
   * Attach (or clear) the background-removed copy of a garment's photo. The new file is already stored; if the record cannot be
   * saved it is removed again. The replaced file is removed after the record is saved, so a failure never leaves a dangling reference.
   */
  async setCutout(garmentId: string, asset: MediaAsset | null, meta?: Omit<CutoutRecord, 'mediaId'>): Promise<void> {
    requireReal()
    const previous = ui.data.garments.find((g) => g.id === garmentId)?.cutout?.mediaId
    const replaced = previous && previous !== asset?.id ? [previous] : []
    await withMediaDeletionLock(replaced, async () => {
      try {
        commit((s) => {
          const g = s.garments.find((g) => g.id === garmentId)
          if (!g) throw new Error('这件衣服已经不在了。')
          if (asset && meta) { s.media.push(asset); g.cutout = { mediaId: asset.id, ...meta } } else g.cutout = null
          if (previous) s.media = s.media.filter((m) => m.id !== previous)
        })
      } catch (error) { if (asset) await removeMediaWithLock(asset).catch(() => undefined); throw error }
      if (replaced.length) await removeStoredBlob(previous!).catch(() => undefined)
    })
  },
  /** Turn the use of an existing cutout on or off without touching the file. This is the user's word, so it stays that way. */
  useCutout(garmentId: string, enabled: boolean): void {
    commit((s) => { const g = s.garments.find((g) => g.id === garmentId); if (g?.cutout) g.cutout = { ...g.cutout, enabled, checked: true } })
  },
  /** Choose what AI try-on sends for a garment, the cutout or the original photo. The studio goes on using the cutout. */
  sendCutout(garmentId: string, tryOn: boolean): void {
    commit((s) => { const g = s.garments.find((g) => g.id === garmentId); if (g?.cutout) g.cutout = { ...g.cutout, tryOn } })
  },
  /**
   * Rename a tag on every garment (wardrobe and wish list), or merge it into another tag that already exists. Matching ignores case.
   * All garments change together or none do. Returns how many garments were touched.
   */
  renameTag(from: string, to: string): number {
    const { tag, problem } = checkTagName(to)
    if (problem === 'empty') throw new Error('标签不能是空的。')
    if (problem === 'too-long') throw new Error('标签太长，最多 20 个字。')
    const fromKey = tagKey(from)
    const affected = ui.data.garments.filter((g) => g.tags.some((t) => tagKey(t) === fromKey))
    if (!affected.length) throw new Error('已经没有衣服用这个标签了。')
    if (affected.every((g) => g.tags.includes(tag) && !g.tags.some((t) => tagKey(t) === fromKey && t !== tag))) return 0
    const now = new Date().toISOString()
    commit((s) => {
      for (const g of s.garments) {
        if (!g.tags.some((t) => tagKey(t) === fromKey)) continue
        g.tags = replaceTag(g.tags, from, tag); g.updatedAt = now
      }
    })
    return affected.length
  },
  /** Remove a tag from every garment. The garments themselves are untouched. */
  deleteTag(tag: string): number {
    const key = tagKey(tag)
    const affected = ui.data.garments.filter((g) => g.tags.some((t) => tagKey(t) === key))
    if (!affected.length) return 0
    const now = new Date().toISOString()
    commit((s) => { for (const g of s.garments) if (g.tags.some((t) => tagKey(t) === key)) { g.tags = replaceTag(g.tags, tag, ''); g.updatedAt = now } })
    return affected.length
  },
  favorite(garmentId: string): void { commit((s) => { const g = s.garments.find((g) => g.id === garmentId); if (g) g.favorite = !g.favorite }) },
  deleteGarment(garmentId: string): void {
    commit((s) => {
      if (s.outfits.some((o) => o.garmentIds.includes(garmentId)) || s.wearLogs.some((w) => w.garmentIds.includes(garmentId))) throw new Error('它在搭配或穿着记录里，不能删除，可以收起来。')
      s.garments = s.garments.filter((g) => g.id !== garmentId)
    })
  },
  replaceGarmentMedia(garmentId: string, asset: MediaAsset): void {
    requireReal()
    commit((s) => {
      const g = s.garments.find((g) => g.id === garmentId)
      if (!g) throw new Error('这件衣服已经不在了。')
      // A cutout belongs to one photo; a new photo needs a new cutout. The old file is picked up by the storage clean-up.
      s.media.push(asset); g.mediaId = asset.id; g.cutout = null; g.updatedAt = new Date().toISOString()
    })
  },
  /**
   * Exchange the photo and the cut-out of garments for others, all at once. A garment whose pictures somebody has changed in the meantime
   * keeps them, and so do those in `held`; the new pictures that are not needed then are removed again. This is no edit by the person: the
   * garment keeps its dates. The former files go when the record is saved.
   */
  async exchangePictures(exchanges: PictureExchange[], held: readonly string[] = []): Promise<void> {
    const find = (state: WardrobeState, one: PictureExchange) => state.garments.find((g) => g.id === one.garmentId && !held.includes(g.id) && g.mediaId === one.former[0] && g.cutout?.mediaId === one.former[1])
    let spare = exchanges
    try {
      requireReal()
      const wanted = exchanges.filter((one) => find(ui.data, one)), former = new Set(wanted.flatMap((one) => one.former))
      await withMediaDeletionLock(former, async () => {
        if (wanted.length) commit((s) => {
          for (const one of wanted) { s.media.push(...one.fresh); one.put(find(s, one)!) }
          s.media = s.media.filter((m) => !former.has(m.id))
        })
        spare = exchanges.filter((one) => !wanted.includes(one))
        for (const id of former) await removeStoredBlob(id).catch(() => undefined)
      })
    } finally { await Promise.allSettled(spare.flatMap((one) => one.fresh).map(removeMediaWithLock)) }
  },
  createOutfit(garmentIds: string[], name: string, occasion = ui.data.settings.occasion): Outfit {
    const item = outfitSchema.parse({ id: makeId('outfit'), name: name.trim() || '我的搭配', garmentIds: [...new Set(garmentIds)], occasion, note: '', createdAt: new Date().toISOString() })
    if (!item.garmentIds.every((id) => ui.data.garments.some((g) => g.id === id))) throw new Error('有的衣服已经不在了，请重新选择。')
    commit((s) => s.outfits.push(item))
    return item
  },
  /** Edit a saved outfit in place. Calendar entries keep pointing at it; past wear logs keep their own garment snapshot. */
  updateOutfit(outfitId: string, patch: { name?: string, garmentIds?: string[], occasion?: Outfit['occasion'] }): Outfit {
    let result: Outfit | undefined
    commit((s) => {
      const index = s.outfits.findIndex((o) => o.id === outfitId)
      if (index < 0) throw new Error('这套搭配已经不在了。')
      const current = s.outfits[index]!
      const next = outfitSchema.parse({
        ...current,
        name: patch.name !== undefined ? patch.name.trim() || current.name : current.name,
        garmentIds: patch.garmentIds ? [...new Set(patch.garmentIds)] : current.garmentIds,
        occasion: patch.occasion ?? current.occasion,
      })
      if (!next.garmentIds.every((id) => s.garments.some((g) => g.id === id))) throw new Error('有的衣服已经不在了，请重新选择。')
      s.outfits[index] = next
      result = next
    })
    return result!
  },
  deleteOutfit(outfitId: string): void {
    commit((s) => {
      if (s.wearLogs.some((w) => w.outfitId === outfitId)) throw new Error('这一套有穿着记录，不能删除。')
      const plan = s.plans.find((p) => p.outfitId === outfitId)
      if (plan) throw new Error(`这一套还安排在${Number(plan.date.slice(5, 7))}月${Number(plan.date.slice(8))}日，先移除那天的安排。`)
      s.outfits = s.outfits.filter((o) => o.id !== outfitId)
    })
  },
  schedule(outfitId: string, date: string, occasion = ui.data.settings.occasion): void {
    const plan = planSchema.parse({ id: makeId('plan'), date, outfitId, occasion, note: '' })
    const outfit = ui.data.outfits.find((o) => o.id === outfitId)
    if (!outfit) throw new Error('请先保存搭配。')
    if (outfit.garmentIds.some((id) => ui.data.garments.find((g) => g.id === id)?.collection !== 'owned')) throw new Error('里面有还没买的衣服，买下后才能安排。')
    if (ui.data.plans.some((p) => p.date === date && p.occasion === occasion)) throw new Error('那天这个场合已经有安排了，换个场合，或者先移除原来的。')
    commit((s) => s.plans.push(plan))
  },
  removePlan(planId: string): void {
    commit((s) => { s.plans = s.plans.filter((p) => p.id !== planId); s.wearLogs.forEach((w) => { if (w.planId === planId) w.planId = null }) })
  },
  wear(outfitId: string, date = dateKey(), planId: string | null = null): void {
    if (date > dateKey()) throw new Error('还没到那一天，不能记录穿着。')
    const outfit = ui.data.outfits.find((o) => o.id === outfitId)
    if (!outfit) throw new Error('这套搭配已经不在了。')
    const warnings = outfitWarnings(ui.data, outfit)
    if (warnings.length) throw new Error(`${warnings.join('，')}，不能记录穿着。`)
    if (ui.data.wearLogs.some((w) => w.date === date && w.outfitId === outfitId)) throw new Error('那天已经记录过这一套了。')
    commit((s) => s.wearLogs.push({ id: makeId('wear'), date, outfitId, garmentIds: [...outfit.garmentIds], planId }))
  },
  undoWear(wearId: string): void { commit((s) => { s.wearLogs = s.wearLogs.filter((w) => w.id !== wearId) }) },
  async addPerson(asset: MediaAsset, name: string): Promise<void> {
    requireReal()
    try { commit((s) => { s.media.push(asset); s.people.push({ id: makeId('person'), name: name.slice(0, 120), mediaId: asset.id, kind: asset.kind === 'person-video' ? 'video' : 'image', subjectAuthorized: true, createdAt: new Date().toISOString() }) }) }
    catch (error) { await removeMediaWithLock(asset).catch(() => undefined); throw error }
  },
  async deletePerson(personId: string): Promise<void> {
    const person = ui.data.people.find((p) => p.id === personId)
    if (!person) return
    const asset = ui.data.media.find((m) => m.id === person.mediaId)
    await withMediaDeletionLock(asset ? [asset.id] : [], async () => {
      commit((s) => { s.people = s.people.filter((p) => p.id !== personId); s.media = s.media.filter((m) => m.id !== person.mediaId) })
      if (asset && !ui.demo) await removeMedia(asset)
    })
  },
  saveResult(asset: MediaAsset): void { requireReal(); commit((s) => s.media.push(asset)) },
  async deleteResult(mediaId: string): Promise<void> {
    requireReal()
    const asset = ui.data.media.find(m => m.id === mediaId && m.kind === 'result')
    if (!asset) throw new Error('这张结果已经不在了。')
    await withMediaDeletionLock([asset.id], async () => {
      commit(s => {
        if (s.garments.some(g => g.mediaId === mediaId) || s.people.some(p => p.mediaId === mediaId)) throw new Error('这张照片还有别处在用，不能删除。')
        s.media = s.media.filter(m => m.id !== mediaId)
      })
      await removeMedia(asset)
    })
  },
  /** Counts only; nothing is deleted until cleanupUnusedMedia runs. It counts exactly what that would take away, so a photo that came in a moment ago is in neither. */
  async auditMedia(): Promise<MediaAudit> { const storedIds = await listStoredIds(); return auditMedia(ui.data, storedIds.filter((id) => !isMediaProtectedFromCleanup(id))) },
  /**
   * Remove media nothing refers to. Wardrobe state is committed first: if deleting a blob then fails,
   * the leftover is an untracked blob (picked up by the next cleanup), never a record pointing at a missing file.
   */
  async cleanupUnusedMedia(): Promise<{ removed: number, bytes: number, failed: number }> {
    requireReal()
    const storedIds = await listStoredIds() // Nothing may come between the count and the reservation below, so no other await.
    const audit = auditMedia(ui.data, storedIds.filter((id) => !isMediaProtectedFromCleanup(id)))
    const unused = audit.unused
    const ids = new Set([...unused.map((asset) => asset.id), ...audit.untrackedIds])
    const release = reserveMediaDeletion(ids)
    try {
      if (unused.length) commit((s) => { s.media = s.media.filter((m) => !ids.has(m.id)) })
      let failed = 0
      for (const asset of unused) { try { await removeMedia(asset) } catch { failed++ } }
      for (const id of audit.untrackedIds) { try { await removeStoredBlob(id) } catch { failed++ } }
      return { removed: unused.length + audit.untrackedIds.length - failed, bytes: audit.unusedBytes, failed }
    } finally { release() }
  },
  restore(state: WardrobeState): void {
    requireWrite()
    requireReal(); const parsed = checked(state)
    ensureNoDeletingMedia(parsed)
    repository.write(parsed, ui.loadingError ? undefined : toRaw(ui.data)); ui.data = parsed; ui.loadingError = ''; exchanged++; forgetViews()
    notifyChanged()
  },
  /** Replace the wardrobe with the version downloaded from the cloud. Saved like any change, but not reported as a local edit. */
  applyRemote(state: WardrobeState): void {
    requireWrite()
    requireReal(); const parsed = checked(state)
    ensureNoDeletingMedia(parsed)
    repository.write(parsed, toRaw(ui.data)); ui.data = parsed; ui.loadingError = ''; exchanged++
  },
  snapshot(): WardrobeState { return clone(ui.data) },
  assertReal: requireReal,
}
