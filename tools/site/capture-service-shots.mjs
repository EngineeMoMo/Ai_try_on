/**
 * Capture the screens that only exist with a running service into site/assets/shots/: the try-on service connected to the photo model
 * of this computer, and, on a phone, "添加到主屏幕" once the app is stored for use without a network, and "存储空间". The guide for
 * running everything on one's own computer (docs/deploy-local.md) shows them. Every screen is taken by day and by night, like the others.
 *
 * This is kept apart from capture-screenshots.mjs for two reasons: it needs the photo model and the graphics card, and running that
 * tool again would redo every other picture with today's dates. The service runs on a temporary data folder with a token made for this
 * run only; the token field of the app hides what is typed, so it is not in the pictures. Run after `npm run build`:
 *
 *     node tools/site/capture-service-shots.mjs
 */
import { spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright-core'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..')
const WEB = join(ROOT, 'apps/mobile/dist/build/h5'), OUT = join(ROOT, 'site/assets/shots')
const MODEL_DIR = join(ROOT, 'services/local-models/fashn-vton')
const PYTHON = [join(ROOT, 'services/api/.venv/Scripts/python.exe'), join(ROOT, 'services/api/.venv/bin/python')].find(existsSync)
const MODEL_PYTHON = [join(MODEL_DIR, '.venv/Scripts/python.exe'), join(MODEL_DIR, '.venv/bin/python')].find(existsSync)
/** The service is on its usual port, so the address in the picture is the one the guide tells people to open. */
const PORT = 8000, MODEL_PORT = 9104, BASE = `http://127.0.0.1:${PORT}`, MODEL = `http://127.0.0.1:${MODEL_PORT}`
/** The same width as the other phone screens of the site. */
const PHONE_WIDTH = 480
if (!existsSync(join(WEB, 'index.html')) || !PYTHON) throw new Error('Run npm run build and create services/api/.venv first.')
if (!MODEL_PYTHON) throw new Error('These pictures show the photo model connected; it is not installed here (services/local-models/fashn-vton/README.md).')
if (await fetch(`${BASE}/api/health`).then(() => true, () => false)) throw new Error(`Something already answers on port ${PORT}. Stop the service first: these pictures are taken on a service of their own.`)

const data = mkdtempSync(join(tmpdir(), 'yixu-service-shots-')), token = randomBytes(32).toString('base64url')
const quiet = { stdio: 'ignore', windowsHide: true }
const model = spawn(MODEL_PYTHON, ['server.py'], { ...quiet, cwd: MODEL_DIR, env: { ...process.env, YIXU_MODEL_PORT: String(MODEL_PORT) } })
const server = spawn(PYTHON, [join(ROOT, 'tools/run-api.py'), '--port', String(PORT)], {
  ...quiet, cwd: ROOT,
  env: { ...process.env, YIXU_DATA_DIR: data, YIXU_ACCESS_TOKEN: token, YIXU_WEB_ROOT: WEB, PYTHONPATH: join(ROOT, 'services/api'), YIXU_LOCAL_MODEL_URL: MODEL },
})
const until = async (what, check, seconds) => {
  for (let i = 0; i < seconds * 2; i++) { try { if (await check()) return } catch { /* not there yet */ } await new Promise((r) => setTimeout(r, 500)) }
  throw new Error(`${what} did not answer within ${seconds} seconds.`)
}
let browser
try {
  await until('The service', async () => (await fetch(`${BASE}/api/health`)).ok, 60)
  await until('The photo model', async () => (await (await fetch(`${MODEL}/health`)).json()).ready === true, 180)
  for (const channel of ['msedge', 'chrome']) { try { browser = await chromium.launch({ channel }); break } catch { /* next */ } }
  if (!browser) throw new Error('Edge or Chrome is required.')

  /** The browser that took the picture also packs it as WebP of the wanted width, without an image library. */
  const bench = await (await browser.newContext()).newPage()
  const packed = async (png, width = 0) => Buffer.from(await bench.evaluate(async ({ body, width }) => {
    const image = await createImageBitmap(new Blob([Uint8Array.from(atob(body), (c) => c.charCodeAt(0))], { type: 'image/png' }))
    const scale = width ? width / image.width : 1, canvas = new OffscreenCanvas(Math.round(image.width * scale), Math.round(image.height * scale))
    const context = canvas.getContext('2d')
    context.imageSmoothingQuality = 'high'
    context.drawImage(image, 0, 0, canvas.width, canvas.height)
    const blob = await canvas.convertToBlob({ type: 'image/webp', quality: 0.9 })
    if (blob.type !== 'image/webp') throw new Error('This browser cannot write WebP.')
    const bytes = new Uint8Array(await blob.arrayBuffer())
    let text = ''
    for (let from = 0; from < bytes.length; from += 0x8000) text += String.fromCharCode(...bytes.subarray(from, from + 0x8000))
    return btoa(text)
  }, { body: png.toString('base64'), width }), 'base64')
  const settled = async (page) => { await page.waitForTimeout(500); await page.waitForFunction(() => [...document.images].every((image) => image.complete)); await page.waitForTimeout(150) }
  const save = async (page, name, scheme, width) => { await page.mouse.move(2, 2); await settled(page); writeFileSync(join(OUT, `${name}${scheme === 'dark' ? '-dark' : ''}.webp`), await packed(await page.screenshot(), width)) }
  /** One of the settings behind 我的. */
  const setting = async (page, name) => {
    await page.locator('.main-nav .nav-item:visible, .bottom-nav uni-button:visible', { hasText: '我的' }).click()
    await page.locator('.profile-list .cell', { hasText: name }).click()
  }
  const start = async (context) => { const page = await context.newPage(); await page.goto(BASE); await page.locator('.today-look').waitFor(); await settled(page); return page }

  /** On a computer: the service connected, with photo try-on available through the model of this computer. */
  async function connected(scheme) {
    const page = await start(await browser.newContext({ viewport: { width: 1320, height: 860 }, locale: 'zh-CN', serviceWorkers: 'block', colorScheme: scheme }))
    await setting(page, '试穿服务')
    await page.locator('uni-input[aria-label="服务访问口令"] input').fill(token)
    await page.locator('uni-button', { hasText: '保存并连接' }).click()
    await page.locator('.connection', { hasText: '已连接' }).waitFor()
    await page.getByText('可用', { exact: true }).first().waitFor({ timeout: 20000 })
    await save(page, 'connect', scheme)
  }
  /** On a phone: the page for adding the app to the home screen, once every file is stored for use without a network, and the storage page. */
  async function installing(scheme) {
    const page = await start(await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, locale: 'zh-CN', colorScheme: scheme }))
    await setting(page, '添加到主屏幕')
    await page.getByText('离线打开已经准备好').waitFor({ timeout: 60000 })
    await save(page, 'phone-install', scheme, PHONE_WIDTH)
    await page.keyboard.press('Escape'); await page.waitForTimeout(400)
    await setting(page, '存储空间')
    await page.getByText('防止浏览器自动清除').waitFor()
    await save(page, 'phone-storage', scheme, PHONE_WIDTH)
  }
  for (const scheme of ['light', 'dark']) await Promise.all([connected(scheme), installing(scheme)])
  console.log('Service screenshots written to', OUT)
} finally {
  await browser?.close()
  server.kill(); model.kill()
  await new Promise((r) => setTimeout(r, 1500))
  rmSync(data, { recursive: true, force: true })
}
