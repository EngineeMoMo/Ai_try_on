import { afterAll, beforeAll, expect, it } from 'vitest'
import { spawnSync } from 'node:child_process'
import { writeFileSync } from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { chromium, type Browser, type Page, type Route } from 'playwright-core'
import { ADMIN_PASSWORD, PYTHON, ROOT, startServer, type Server } from '../../../../apps/mobile/e2e/server'
import { solidPng } from '../../../../apps/mobile/e2e/png'
import { defaultState } from '../../../../apps/mobile/src/domain/schema'
import { createKeys, encryptBlob, encryptState } from '../../../../apps/mobile/src/platform/vaultCrypto'

const password = 'full chain browser password', storagePassword = 'full chain browser storage password'
let server: Server, browser: Browser
const tokens = new Map<string, string>()
const observations: unknown[] = []

async function api(path: string, token = '', method = 'GET', body?: unknown, raw?: Buffer, extra: Record<string, string> = {}) {
  const response = await fetch(server.base + path, { method, headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(body ? { 'Content-Type': 'application/json' } : {}), ...extra }, body: raw ?? (body ? JSON.stringify(body) : undefined) })
  if (!response.ok) throw new Error(`${method} ${path}: ${response.status} ${await response.text()}`)
  return response
}

const button = (page: Page, text: string) => page.locator('uni-button', { hasText: text })
const field = (page: Page, label: string) => page.locator(`uni-input[aria-label="${label}"] input`)
const nav = (page: Page, name: string) => page.locator('.sidebar .nav-item', { hasText: name }).click()

async function signIn(page: Page, username: string) {
  await field(page, '账号用户名').fill(username)
  await field(page, '账号密码').fill(password)
  await button(page, '登录').last().click()
  await page.getByText('退出登录', { exact: true }).waitFor()
}

async function device(username: string) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 1000 }, serviceWorkers: 'block' })
  const page = await context.newPage()
  await page.goto(server.base)
  await page.getByText('今天，穿喜欢的。').waitFor()
  await nav(page, '我的')
  await button(page, '保存并检查连接').click()
  await page.getByText('服务已连接').first().waitFor()
  await signIn(page, username)
  return { page, context }
}

async function storedIds(page: Page): Promise<string[]> {
  return page.evaluate(async () => {
    const database = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open('yixu-media-v1', 1)
      request.onupgradeneeded = () => request.result.createObjectStore('assets')
      request.onsuccess = () => resolve(request.result)
      request.onerror = () => reject(request.error)
    })
    return new Promise<string[]>((resolve, reject) => {
      const request = database.transaction('assets').objectStore('assets').getAllKeys()
      request.onsuccess = () => { resolve(request.result as string[]); database.close() }
      request.onerror = () => reject(request.error)
    })
  })
}

beforeAll(async () => {
  if (process.env.YIXU_E2E_BASE) throw new Error('This review requires a disposable server, never an existing service')
  server = await startServer(8063)
  for (const channel of ['msedge', 'chrome'] as const) { try { browser = await chromium.launch({ channel }); break } catch {} }
  if (!browser) throw new Error('No browser available')
  const admin = (await (await api('/api/auth/login', '', 'POST', { username: 'root', password: ADMIN_PASSWORD })).json()).token
  await api('/api/admin/settings', admin, 'PUT', { storage_enabled: true, storage_paid_required: false, free_quota_mb: 10 })
  for (const username of ['download-owner', 'download-next', 'cloud-only']) {
    await api('/api/admin/users', admin, 'POST', { username, password })
    tokens.set(username, (await (await api('/api/auth/login', '', 'POST', { username, password })).json()).token)
  }
  const seeded = spawnSync(PYTHON, [join(ROOT, 'docs/reviews/2026-11-23/full-chain/repro_backend.py'), '--seed-result', server.dataDir, 'download-owner'], { cwd: ROOT, encoding: 'utf8' })
  if (seeded.status !== 0) throw new Error(seeded.stderr || seeded.stdout)
}, 60_000)

afterAll(async () => {
  writeFileSync(join(ROOT, 'docs/reviews/2026-11-23/full-chain/browser-observations.json'), JSON.stringify(observations, null, 2) + '\n')
  await browser?.close()
  if (server) {
    const directory = resolve(server.dataDir)
    if (dirname(directory).toLowerCase() !== resolve(tmpdir()).toLowerCase() || !basename(directory).startsWith('yixu-e2e-data-')) throw new Error('Unexpected disposable server directory')
    server.stop()
  }
})

it('saves and syncs a previous account result after the account has changed', async () => {
  const { page, context } = await device('download-owner')
  let releaseDownload!: () => void, sawDownload!: () => void
  const held = new Promise<void>((resolve) => { releaseDownload = resolve })
  const arrived = new Promise<void>((resolve) => { sawDownload = resolve })
  const hold = async (route: Route) => {
    const response = await route.fetch()
    sawDownload()
    await held
    await route.fulfill({ response })
  }
  await page.route(/\/api\/media\/[a-z0-9]+$/, hold)
  try {
    await nav(page, '试衣间')
    await page.locator('.mode-tabs .tab', { hasText: 'AI 试穿' }).click()
    await page.locator('.job-row').first().waitFor()
    await button(page, '保存 / 查看').click()
    await arrived
    await nav(page, '我的')
    await button(page, '退出登录').click()
    await signIn(page, 'download-next')
    await field(page, '存储密码').fill(storagePassword)
    await field(page, '确认存储密码').fill(storagePassword)
    await button(page, '开启并开始同步').click()
    await page.locator('[aria-label="恢复码"]').waitFor()
    await page.locator('uni-checkbox').last().click()
    await button(page, '完成').last().click()
    releaseDownload()
    await expect.poll(async () => page.evaluate(() => JSON.parse(localStorage.getItem('yixu.wardrobe.v1') || '{}').media?.length), { timeout: 15_000 }).toBe(1)
    await expect.poll(async () => ((await (await api('/api/vault/blobs', tokens.get('download-next'))).json()).blobs as unknown[]).length, { timeout: 15_000 }).toBe(1)
    const state = await page.evaluate(() => JSON.parse(localStorage.getItem('yixu.wardrobe.v1')!))
    const remote = await (await api('/api/vault/blobs', tokens.get('download-next'))).json()
    observations.push({ finding: 'C06', currentUser: 'download-next', previousUser: 'download-owner', savedResultCount: state.media.length, syncedIntoNextAccount: remote.blobs.some((blob: { id: string }) => blob.id === state.media[0].id) })
    expect(remote.blobs[0].id).toBe(state.media[0].id)
  } finally { releaseDownload(); await context.close() }
})

it('purges the only photo copy while promising local data is unaffected', async () => {
  const token = tokens.get('cloud-only')!
  const keys = await createKeys(storagePassword)
  const plain = solidPng(64, 64, [20, 100, 150])
  const identifier = 'cloud-only-result'
  const state = defaultState()
  state.media = [{ id: identifier, kind: 'result', storage: 'indexeddb', path: identifier, mime: 'image/png', size: plain.length, name: 'Cloud only result', createdAt: '2026-11-23T12:00:00Z' }]
  await api('/api/vault/key', token, 'PUT', { envelope: keys.envelope, expected_version: 0 })
  await api('/api/vault/blobs/' + identifier, token, 'PUT', undefined, Buffer.from(encryptBlob(keys.dek, new Uint8Array(plain), identifier)))
  const references = Buffer.from(JSON.stringify([identifier])), length = Buffer.alloc(4)
  length.writeUInt32BE(references.length)
  await api('/api/vault/state', token, 'PUT', undefined, Buffer.concat([length, references, Buffer.from(encryptState(keys.dek, JSON.stringify(state)))]), { 'X-Vault-Protocol': '2', 'X-Vault-Expected-Version': '0', 'X-Vault-Epoch': '0', 'X-Vault-Device': 'full-chain-seed' })
  const { page, context } = await device('cloud-only')
  try {
    await field(page, '存储密码').fill(storagePassword)
    await button(page, '解锁并同步').click()
    await expect.poll(async () => page.locator('.status-line .pill').innerText(), { timeout: 15_000 }).toBe('已同步')
    expect(await storedIds(page)).toEqual([])
    await button(page, '删除云端的全部数据').click()
    await page.getByText('这台设备上的数据不受影响。', { exact: false }).last().waitFor()
    await page.locator('.uni-modal__btn_primary').click()
    await expect.poll(async () => ((await (await api('/api/vault/blobs', token)).json()).blobs as unknown[]).length).toBe(0)
    await nav(page, '试衣间')
    await page.locator('.mode-tabs .tab', { hasText: 'AI 试穿' }).click()
    await page.getByText('素材无法读取', { exact: true }).waitFor()
    const remaining = await page.evaluate(() => JSON.parse(localStorage.getItem('yixu.wardrobe.v1')!).media.map((asset: { id: string }) => asset.id))
    observations.push({ finding: 'C05', localRecords: remaining.length, localPhotoFiles: (await storedIds(page)).length, cloudPhotoFiles: 0, userVisible: '素材无法读取' })
    expect(remaining).toEqual([identifier])
    expect(await storedIds(page)).toEqual([])
  } finally { await context.close() }
})
