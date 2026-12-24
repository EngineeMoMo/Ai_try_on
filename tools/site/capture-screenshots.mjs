/**
 * Capture the real app (built H5, served by the real API on one origin) into site/assets/shots/, and copy the built-in garments the
 * website hangs on its rail into site/assets/garments/. The wardrobe is filled with those same pictures and a made-up wear history, so
 * no personal photos are involved. Run after `npm run build`:
 *
 *     node tools/site/capture-screenshots.mjs
 */
import { spawn } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, readdirSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright-core'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..')
const WEB = join(ROOT, 'apps/mobile/dist/build/h5'), CATALOG = join(ROOT, 'apps/mobile/src/static/catalog')
const OUT = join(ROOT, 'site/assets/shots'), GARMENTS = join(ROOT, 'site/assets/garments')
const PORT = 8032, BASE = `http://127.0.0.1:${PORT}`
const PYTHON = [join(ROOT, 'services/api/.venv/Scripts/python.exe'), join(ROOT, 'services/api/.venv/bin/python')].find(existsSync)
if (!existsSync(join(WEB, 'index.html')) || !PYTHON) throw new Error('Run npm run build and create services/api/.venv first.')
for (const folder of [OUT, GARMENTS]) mkdirSync(folder, { recursive: true })
for (const file of readdirSync(CATALOG)) copyFileSync(join(CATALOG, file), join(GARMENTS, file))

const day = (offset) => { const d = new Date(); d.setDate(d.getDate() + offset); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}` }
const iso = (offset) => new Date(Date.now() + offset * 86_400_000).toISOString()

/** name, category, colour, its value, built-in picture, price, days since it was added, tags, kind of accessory */
const items = [
  ['蓝色条纹衬衫', 'tops', '蓝色', '#B4C6E0', 'stripe-shirt', 239, 200, ['通勤']], ['燕麦色针织衫', 'tops', '米色', '#D3C6AC', 'oat-knit', 329, 150, ['柔软']], ['白色基础 T 恤', 'tops', '白色', '#F1F0EC', 'white-tee', 99, 20, ['基础款']],
  ['墨绿连帽卫衣', 'tops', '绿色', '#46705E', 'green-hoodie', 259, 90, ['周末']], ['靛蓝直筒牛仔裤', 'bottoms', '蓝色', '#4C6FA3', 'straight-jeans', 299, 120, ['基础款']], ['炭灰色垂感长裤', 'bottoms', '灰色', '#4E525C', 'charcoal-slacks', 269, 90, ['通勤']],
  ['海军蓝碎花连衣裙', 'one-pieces', '蓝色', '#364A75', 'navy-tea-dress', 469, 200, []], ['米色风衣', 'outerwear', '米色', '#D0B083', 'beige-trench', 599, 170, []], ['奶白短款羽绒服', 'outerwear', '白色', '#E3DED1', 'cream-puffer', 529, 60, []],
  ['奶白色休闲鞋', 'shoes', '白色', '#EFEEE9', 'white-sneakers', 329, 60, []], ['焦糖色通勤包', 'bags', '棕色', '#AE6F3E', 'caramel-bag', 399, 45, []],
  ['蓝灰格纹围巾', 'accessories', '蓝色', '#8290A6', 'plaid-scarf', 189, 40, [], 'scarf'], ['姜黄毛线帽', 'accessories', '黄色', '#E0A12E', 'mustard-beanie', 129, 35, [], 'hat'],
]
const at = (name) => { const index = items.findIndex((item) => item[0] === name); if (index < 0) throw new Error(name); return `g${index}` }
const looks = {
  o1: ['舒服一点去上班', '通勤', ['蓝色条纹衬衫', '炭灰色垂感长裤', '奶白色休闲鞋', '焦糖色通勤包']],
  o2: ['周末散步', '日常', ['燕麦色针织衫', '靛蓝直筒牛仔裤', '奶白色休闲鞋']],
  o3: ['降温的一天', '日常', ['墨绿连帽卫衣', '靛蓝直筒牛仔裤', '奶白短款羽绒服', '奶白色休闲鞋']],
}
const pieces = (outfit) => looks[outfit][2].map(at)
const worn = (outfit, days) => days.map((back) => ({ id: `${outfit}-${back}`, date: day(-back), outfitId: outfit, garmentIds: pieces(outfit), planId: null }))
const state = {
  version: 1,
  media: items.map(([name, , , , piece, , age], i) => ({ id: `m${i}`, kind: 'garment', storage: 'bundled', path: `/static/catalog/${piece}.webp`, mime: 'image/webp', size: 0, createdAt: iso(-age), name })),
  garments: items.map(([name, category, color, colorHex, piece, price, age, tags, accessory], i) => ({
    id: `g${i}`, name, category, mediaId: `m${i}`, color, colorHex, seasons: ['春', '秋', '冬'], occasions: ['日常', '通勤'], availability: 'ready', collection: 'owned', shoppingStatus: 'purchased',
    accessory: accessory ?? 'other', tags, catalogId: `catalog-${piece}`, brand: '', size: 'M', price, location: i < 6 ? '衣柜左侧' : '衣柜右侧', note: '', productUrl: '', favorite: [0, 6, 9].includes(i), createdAt: iso(-age), updatedAt: iso(-age),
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

  /** One page with the wardrobe above; `phone` decides the size, the picture density and which navigation is used. */
  async function session(phone) {
    const context = await browser.newContext({ viewport: phone ? { width: 390, height: 844 } : { width: 1320, height: 860 }, deviceScaleFactor: phone ? 2 : 1, isMobile: phone, hasTouch: phone, locale: 'zh-CN', serviceWorkers: 'block' })
    const page = await context.newPage()
    await page.goto(BASE)
    await page.evaluate((json) => localStorage.setItem('yixu.wardrobe.v1', json), JSON.stringify(state))
    await page.reload()
    await page.getByText('今天，穿喜欢的。').waitFor()
    await settled(page)
    return page
  }
  /** Every picture on the page is loaded and the title font is there. */
  const settled = async (page) => { await page.waitForTimeout(500); await page.waitForFunction(() => document.fonts.status === 'loaded' && [...document.images].every((image) => image.complete)); await page.waitForTimeout(150) }
  const shot = async (page, name, height) => {
    const size = page.viewportSize()
    if (height) await page.setViewportSize({ ...size, height })
    await page.evaluate(() => window.scrollTo(0, 0)); await settled(page)
    await page.screenshot({ path: join(OUT, `${name}.png`) })
    if (height) await page.setViewportSize(size)
  }
  const button = (page, text) => page.locator('uni-button', { hasText: text }).first()

  async function desktop() {
    const page = await session(false), nav = async (name) => { await page.locator('.main-nav .nav-item', { hasText: name }).click(); await settled(page) }
    await shot(page, 'today')
    await nav('试衣间')
    for (const name of ['姜黄毛线帽', '蓝灰格纹围巾', '燕麦色针织衫', '靛蓝直筒牛仔裤', '奶白色休闲鞋', '焦糖色通勤包']) { await page.locator('.hanging', { hasText: name }).click(); await page.waitForTimeout(150) }
    await shot(page, 'studio', 1130)
    await page.locator('.mode-tabs uni-button', { hasText: 'AI 试穿' }).click()
    await button(page, '内置款式').click(); await shot(page, 'fitting', 960)
    await nav('挑衣服'); await shot(page, 'browse', 1000)
    await page.locator('.piece-card', { hasText: '孔雀蓝百褶长裙' }).click(); await page.waitForTimeout(400); await settled(page); await page.screenshot({ path: join(OUT, 'piece.png') }); await page.keyboard.press('Escape')
    await nav('衣橱'); await shot(page, 'wardrobe')
    await button(page, '衣橱统计').click(); await shot(page, 'stats')
    await button(page, '已有衣服').click(); await button(page, '多选 / 批量').click()
    for (const index of [0, 3]) await page.locator('.garment-card').nth(index).locator('button, uni-button').first().click()
    await button(page, '批量修改').click(); await page.waitForTimeout(500); await page.screenshot({ path: join(OUT, 'batch.png') }); await page.keyboard.press('Escape')
    await nav('计划'); await shot(page, 'planner')
    await nav('我的'); await shot(page, 'profile')
  }
  async function phone() {
    const page = await session(true), nav = async (name) => { await page.locator(`.bottom-nav uni-button[aria-label="${name}"]`).click(); await settled(page) }
    await shot(page, 'phone-today')
    await nav('衣橱'); await shot(page, 'phone-wardrobe')
    await nav('挑衣服'); await shot(page, 'phone-browse')
    await page.locator('.header-plan').click(); await shot(page, 'phone-planner')
  }
  await Promise.all([desktop(), phone()])
  console.log('Screenshots written to', OUT)
} finally {
  await browser?.close()
  server.kill()
}
