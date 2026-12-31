/**
 * Capture the real app (built H5, served by the real API on one origin) into site/assets/shots/, and copy the cut-outs of the built-in
 * garments, which the website shows, into site/assets/garments/. The wardrobe is filled with the built-in pictures (photo and cut-out,
 * as one's own clothes have them) and a made-up wear history, so no personal photos are involved. Every screen is taken twice, by day and by night (`name.webp`, `name-dark.webp`): the website shows the one that fits
 * the visitor's own setting. The pictures are WebP, a quarter of the size of PNG, and the phone screens are kept at the width the site
 * needs (480 wide, twice the 240 points they are shown at), not at the 780 they are taken at. The picture for link previews (`share.jpg`) is made here too.
 * Run after `npm run build`:
 *
 *     node tools/site/capture-screenshots.mjs
 */
import { spawn } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright-core'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..')
const WEB = join(ROOT, 'apps/mobile/dist/build/h5'), CATALOG = join(ROOT, 'apps/mobile/src/static/catalog')
const OUT = join(ROOT, 'site/assets/shots'), GARMENTS = join(ROOT, 'site/assets/garments')
const PORT = 8032, BASE = `http://127.0.0.1:${PORT}`
/** The site shows a phone screen 240 points wide at most; twice that is sharp on the screens people have. */
const PHONE_WIDTH = 480
const PYTHON = [join(ROOT, 'services/api/.venv/Scripts/python.exe'), join(ROOT, 'services/api/.venv/bin/python')].find(existsSync)
if (!existsSync(join(WEB, 'index.html')) || !PYTHON) throw new Error('Run npm run build and create services/api/.venv first.')
for (const folder of [OUT, GARMENTS]) mkdirSync(folder, { recursive: true })
const CUT = '-cut.webp', shown = readdirSync(CATALOG).filter((file) => file.endsWith(CUT))
// Pictures of pieces that are gone, or that were drawings once, do not stay behind.
for (const file of readdirSync(GARMENTS)) if (file.endsWith('.webp') && !shown.includes(file)) rmSync(join(GARMENTS, file))
for (const file of shown) copyFileSync(join(CATALOG, file), join(GARMENTS, file))

const day = (offset) => { const d = new Date(); d.setDate(d.getDate() + offset); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}` }
const iso = (offset) => new Date(Date.now() + offset * 86_400_000).toISOString()

/** name, category, colour, its value (as apps/mobile/src/domain/catalog.ts has it), built-in picture, price, days since it was added, tags, kind of accessory */
const items = [
  ['蓝色条纹衬衫', 'tops', '蓝色', '#CED6E3', 'stripe-shirt', 239, 200, ['通勤']], ['燕麦色针织衫', 'tops', '米色', '#C5B5A2', 'oat-knit', 329, 150, ['柔软']], ['白色基础 T 恤', 'tops', '白色', '#E7E8EB', 'white-tee', 99, 20, ['基础款']],
  ['墨绿连帽卫衣', 'tops', '绿色', '#3B5647', 'green-hoodie', 259, 90, ['周末']], ['靛蓝直筒牛仔裤', 'bottoms', '蓝色', '#46617F', 'straight-jeans', 299, 120, ['基础款']], ['炭灰色垂感长裤', 'bottoms', '灰色', '#626265', 'charcoal-slacks', 269, 90, ['通勤']],
  ['海军蓝碎花连衣裙', 'one-pieces', '蓝色', '#161928', 'navy-tea-dress', 469, 200, []], ['米色风衣', 'outerwear', '米色', '#C9B699', 'beige-trench', 599, 170, []], ['奶白短款羽绒服', 'outerwear', '白色', '#E6E4DC', 'cream-puffer', 529, 60, []],
  ['奶白色休闲鞋', 'shoes', '白色', '#E1E1DF', 'white-sneakers', 329, 60, []], ['焦糖色通勤包', 'bags', '棕色', '#AE7153', 'caramel-bag', 399, 45, []],
  ['蓝灰格纹围巾', 'accessories', '蓝色', '#7E848C', 'plaid-scarf', 189, 40, [], 'scarf'], ['姜黄毛线帽', 'accessories', '黄色', '#DEA744', 'mustard-beanie', 129, 35, [], 'hat'],
]
const at = (name) => { const index = items.findIndex((item) => item[0] === name); if (index < 0) throw new Error(name); return `g${index}` }
const looks = {
  o1: ['上班', '通勤', ['蓝色条纹衬衫', '炭灰色垂感长裤', '奶白色休闲鞋', '焦糖色通勤包']],
  o2: ['周末出门', '日常', ['燕麦色针织衫', '靛蓝直筒牛仔裤', '奶白色休闲鞋']],
  o3: ['冷天', '日常', ['墨绿连帽卫衣', '靛蓝直筒牛仔裤', '奶白短款羽绒服', '奶白色休闲鞋']],
}
const pieces = (outfit) => looks[outfit][2].map(at)
const worn = (outfit, days) => days.map((back) => ({ id: `${outfit}-${back}`, date: day(-back), outfitId: outfit, garmentIds: pieces(outfit), planId: null }))
const state = {
  version: 1,
  media: items.flatMap(([name, , , , piece, , age], i) => [
    { id: `m${i}`, kind: 'garment', storage: 'bundled', path: `/static/catalog/${piece}-photo.webp`, mime: 'image/webp', size: 0, createdAt: iso(-age), name },
    { id: `c${i}`, kind: 'cutout', storage: 'bundled', path: `/static/catalog/${piece}${CUT}`, mime: 'image/webp', size: 0, createdAt: iso(-age), name: `${name}-抠图` },
  ]),
  garments: items.map(([name, category, color, colorHex, piece, price, age, tags, accessory], i) => ({
    id: `g${i}`, name, category, mediaId: `m${i}`, color, colorHex, seasons: ['春', '秋', '冬'], occasions: ['日常', '通勤'], availability: 'ready', collection: 'owned', shoppingStatus: 'purchased',
    accessory: accessory ?? 'other', cutout: { mediaId: `c${i}`, quality: 'good', tolerance: 50, background: null, marks: [], enabled: true, tryOn: true, checked: true, method: 3 }, tags, catalogId: `catalog-${piece}`, brand: '', size: 'M', price, location: i < 6 ? '衣柜左侧' : '衣柜右侧', note: '', productUrl: '', favorite: [0, 6, 9].includes(i), createdAt: iso(-age), updatedAt: iso(-age),
  })),
  outfits: Object.entries(looks).map(([id, [name, occasion]]) => ({ id, name, garmentIds: pieces(id), occasion, note: '', createdAt: iso(-30) })),
  plans: [[0, 'o1'], [1, 'o3'], [2, 'o2'], [4, 'o1']].map(([offset, outfitId]) => ({ id: `p${offset}`, date: day(offset), outfitId, occasion: looks[outfitId][1], note: '' })),
  wearLogs: [...worn('o1', [2, 5, 9, 13, 16, 20, 24]), ...worn('o2', [3, 8, 15, 22]), ...worn('o3', [11])],
  people: [],
  settings: { displayName: '', occasion: '通勤', season: '秋', temperature: 16, serverUrl: '', providerId: 'local-catvton', onboardingDone: true },
}

const server = spawn(PYTHON, [join(ROOT, 'tools/run-api.py'), '--smoke-test', '--web-root', WEB, '--port', String(PORT)], { cwd: ROOT, stdio: 'ignore', windowsHide: true })
let browser
try {
  for (let i = 0; i < 60; i++) { try { if ((await fetch(`${BASE}/api/health`)).ok) break } catch { /* starting */ } await new Promise((r) => setTimeout(r, 500)) }
  for (const channel of ['msedge', 'chrome']) { try { browser = await chromium.launch({ channel }); break } catch { /* next */ } }
  if (!browser) throw new Error('Edge or Chrome is required.')

  /** One page with the wardrobe above; `phone` decides the size, the picture density and which navigation is used, `scheme` whether it is day or night. */
  async function session(phone, scheme) {
    const context = await browser.newContext({ viewport: phone ? { width: 390, height: 844 } : { width: 1320, height: 860 }, deviceScaleFactor: phone ? 2 : 1, isMobile: phone, hasTouch: phone, locale: 'zh-CN', serviceWorkers: 'block', colorScheme: scheme })
    const page = await context.newPage()
    suffix.set(page, scheme === 'dark' ? '-dark' : ''); if (phone) phones.add(page)
    await page.goto(BASE)
    await page.evaluate((json) => localStorage.setItem('yixu.wardrobe.v1', json), JSON.stringify(state))
    await page.reload()
    await page.locator('.today-look').waitFor()
    await settled(page)
    return page
  }
  /** The end of the file name for each page: the pictures of the night carry `-dark`. */
  const suffix = new Map(), phones = new WeakSet()
  const file = (page, name) => join(OUT, `${name}${suffix.get(page)}.webp`)
  /** The browser that took the picture also packs it: WebP or JPEG of the wanted width, without an image library. */
  const bench = await (await browser.newContext()).newPage()
  const packed = async (png, { width = 0, type = 'image/webp', quality = 0.9 } = {}) => Buffer.from(await bench.evaluate(async ({ body, width, type, quality }) => {
    const image = await createImageBitmap(new Blob([Uint8Array.from(atob(body), (c) => c.charCodeAt(0))], { type: 'image/png' }))
    const scale = width ? width / image.width : 1, canvas = new OffscreenCanvas(Math.round(image.width * scale), Math.round(image.height * scale))
    const context = canvas.getContext('2d')
    context.imageSmoothingQuality = 'high'
    context.drawImage(image, 0, 0, canvas.width, canvas.height)
    const blob = await canvas.convertToBlob({ type, quality })
    if (blob.type !== type) throw new Error(`This browser cannot write ${type}.`)
    const bytes = new Uint8Array(await blob.arrayBuffer())
    let text = ''
    for (let from = 0; from < bytes.length; from += 0x8000) text += String.fromCharCode(...bytes.subarray(from, from + 0x8000))
    return btoa(text)
  }, { body: png.toString('base64'), width, type, quality }), 'base64')
  const save = async (page, name) => writeFileSync(file(page, name), await packed(await page.screenshot(), { width: phones.has(page) ? PHONE_WIDTH : 0 }))
  /** Every picture on the page is loaded. */
  const settled = async (page) => { await page.waitForTimeout(500); await page.waitForFunction(() => [...document.images].every((image) => image.complete)); await page.waitForTimeout(150) }
  const shot = async (page, name, height) => {
    const size = page.viewportSize()
    if (height) await page.setViewportSize({ ...size, height })
    await page.evaluate(() => window.scrollTo(0, 0)); await page.mouse.move(2, 2); await settled(page)
    await save(page, name)
    if (height) await page.setViewportSize(size)
  }
  const closed = async (page) => { await page.keyboard.press('Escape'); await page.locator('.modal-backdrop').waitFor({ state: 'detached' }); await page.waitForTimeout(200) }
  const button = (page, text) => page.locator('uni-button', { hasText: text }).first()
  const open = async (page, name) => { await page.locator('.main-nav .nav-item:visible, .bottom-nav uni-button:visible', { hasText: name }).click(); await settled(page) }
  const dress = async (page, names) => { for (const name of names) { await page.locator('.rack-item', { hasText: name }).click(); await page.waitForTimeout(150) } await page.locator('.piece-off').click() }
  const WORN = ['姜黄毛线帽', '蓝灰格纹围巾', '燕麦色针织衫', '靛蓝直筒牛仔裤', '奶白色休闲鞋', '焦糖色通勤包']

  async function looking(scheme) {
    const page = await session(false, scheme)
    await shot(page, 'today')
    await open(page, '衣橱'); await shot(page, 'wardrobe')
    await page.locator('.tabs .tab', { hasText: '统计' }).click(); await shot(page, 'stats')
    await page.locator('.tabs .tab', { hasText: '已有' }).click()
    await page.locator('.finder-button', { hasText: '选择' }).click()
    for (const index of [0, 3]) await page.locator('.garment-card .card-open').nth(index).click()
    await button(page, '批量修改').click(); await page.waitForTimeout(500); await save(page, 'batch'); await closed(page)
    await open(page, '计划'); await shot(page, 'planner')
    await open(page, '我的'); await shot(page, 'profile')
  }
  async function trying(scheme) {
    const page = await session(false, scheme)
    await open(page, '试衣间'); await dress(page, WORN); await shot(page, 'studio')
    await page.locator('.mode-tabs .tab', { hasText: 'AI 试穿' }).click()
    await page.locator('.sources .chip', { hasText: '内置款式' }).click(); await shot(page, 'fitting')
    await open(page, '挑衣服'); await shot(page, 'browse')
    await page.locator('.piece-card', { hasText: '孔雀蓝百褶长裙' }).click(); await page.waitForTimeout(400); await settled(page); await save(page, 'piece')
  }
  async function phone(scheme) {
    const page = await session(true, scheme)
    await shot(page, 'phone-today')
    await open(page, '衣橱'); await shot(page, 'phone-wardrobe')
    await page.locator('.garment-card', { hasText: '海军蓝碎花连衣裙' }).locator('.card-open').click(); await page.waitForTimeout(400); await settled(page); await save(page, 'phone-view'); await closed(page)
    await open(page, '挑衣服'); await shot(page, 'phone-browse')
    await open(page, '试衣间'); await dress(page, WORN.slice(1)); await page.locator('.rack-list').evaluate((list) => list.scrollTo(0, 0)); await shot(page, 'phone-studio')
    await page.locator('.mode-tabs .tab', { hasText: 'AI 试穿' }).click(); await page.locator('.fitting-item').first().click(); await shot(page, 'phone-fitting')
    await open(page, '今天'); await page.locator('.to-plan').click(); await shot(page, 'phone-planner')
  }
  /** What a link to the site shows in a chat or a feed: the wardrobe, 1200×630, as JPEG because not every preview reads WebP. */
  async function sharing() {
    const page = await session(false, 'light')
    await page.setViewportSize({ width: 1200, height: 630 })
    await open(page, '衣橱'); await page.mouse.move(2, 2); await settled(page)
    writeFileSync(join(ROOT, 'site/assets/share.jpg'), await packed(await page.screenshot(), { type: 'image/jpeg', quality: 0.86 }))
  }
  for (const scheme of ['light', 'dark']) await Promise.all([looking(scheme), trying(scheme), phone(scheme)])
  await sharing()
  // What this tool wrote before it wrote WebP.
  for (const old of readdirSync(OUT)) if (old.endsWith('.png')) rmSync(join(OUT, old))
  console.log('Screenshots written to', OUT)
} finally {
  await browser?.close()
  server.kill()
}
