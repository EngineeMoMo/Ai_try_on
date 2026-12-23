/**
 * Capture the real app (built H5, served by the real API on one origin) into site/assets/shots/.
 * The wardrobe is seeded with the project's own sample illustrations and made-up wear history, so no
 * personal photos are involved. Run after `npm run build`:
 *
 *     node tools/site/capture-screenshots.mjs
 */
import { spawn } from 'node:child_process'
import { existsSync, mkdirSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright-core'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..')
const WEB = join(ROOT, 'apps/mobile/dist/build/h5')
const OUT = join(ROOT, 'site/assets/shots')
const PORT = 8032, BASE = `http://127.0.0.1:${PORT}`
const PYTHON = [join(ROOT, 'services/api/.venv/Scripts/python.exe'), join(ROOT, 'services/api/.venv/bin/python')].find(existsSync)
if (!existsSync(join(WEB, 'index.html')) || !PYTHON) throw new Error('Run npm run build and create services/api/.venv first.')
mkdirSync(OUT, { recursive: true })

const day = (offset) => { const d = new Date(); d.setDate(d.getDate() + offset); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}` }
const iso = (offset) => new Date(Date.now() + offset * 86_400_000).toISOString()

const items = [
  ['蓝色条纹衬衫', 'tops', '蓝色', '#91A8C9', 'shirt', 239], ['燕麦色针织衫', 'tops', '米色', '#D5C8B1', 'knit', 329], ['白色基础 T 恤', 'tops', '白色', '#F4F4F0', 'tee', 99],
  ['靛蓝直筒牛仔裤', 'bottoms', '蓝色', '#526C92', 'jeans', 299], ['炭灰色垂感长裤', 'bottoms', '灰色', '#656C78', 'trousers', 269], ['海军蓝连衣裙', 'one-pieces', '蓝色', '#3D557B', 'dress', 469],
  ['短款米色风衣', 'outerwear', '米色', '#CFC0A4', 'coat', 599], ['奶白色休闲鞋', 'shoes', '白色', '#F4F4F0', 'shoes', 329], ['焦糖色通勤包', 'bags', '棕色', '#A87D53', 'bag', 399],
  ['玫瑰红羊毛围巾', 'accessories', '红色', '#B76470', 'scarf', 189, 'scarf'], ['黑色渔夫帽', 'accessories', '黑色', '#2F333D', 'hat', 129, 'hat'],
]
const created = [-200, -150, -20, -120, -90, -200, -170, -60, -45, -40, -35]
const state = {
  version: 1,
  media: items.map(([name, , , , image], i) => ({ id: `m${i}`, kind: 'garment', storage: 'bundled', path: `/static/demo/${image}.svg`, mime: 'image/svg+xml', size: 0, createdAt: iso(created[i]), name: `${name}（示例插画）` })),
  garments: items.map(([name, category, color, hex, , price, accessory], i) => ({
    id: `g${i}`, name, category, mediaId: `m${i}`, color, colorHex: hex, seasons: ['春', '秋', '冬'], occasions: ['日常', '通勤'], availability: 'ready', collection: 'owned',
    shoppingStatus: 'purchased', accessory: accessory ?? 'other', brand: '', size: 'M', price, location: i < 4 ? '衣柜左侧' : '衣柜右侧', note: '', productUrl: '', favorite: i === 0 || i === 5 || i === 7, createdAt: iso(created[i]), updatedAt: iso(created[i]),
  })),
  outfits: [
    { id: 'o1', name: '舒服一点去上班', garmentIds: ['g0', 'g4', 'g7', 'g8'], occasion: '通勤', note: '', createdAt: iso(-30) },
    { id: 'o2', name: '周末散步', garmentIds: ['g1', 'g3', 'g7'], occasion: '日常', note: '', createdAt: iso(-30) },
    { id: 'o3', name: '降温的一天', garmentIds: ['g2', 'g3', 'g6', 'g7'], occasion: '日常', note: '', createdAt: iso(-20) },
  ],
  plans: [
    { id: 'p1', date: day(0), outfitId: 'o1', occasion: '通勤', note: '' }, { id: 'p2', date: day(1), outfitId: 'o3', occasion: '日常', note: '' },
    { id: 'p3', date: day(2), outfitId: 'o2', occasion: '日常', note: '' }, { id: 'p4', date: day(4), outfitId: 'o1', occasion: '通勤', note: '' },
  ],
  wearLogs: [
    ...[2, 5, 9, 13, 16, 20, 24].map((back, k) => ({ id: `w${k}`, date: day(-back), outfitId: 'o1', garmentIds: ['g0', 'g4', 'g7', 'g8'], planId: null })),
    ...[3, 8, 15, 22].map((back, k) => ({ id: `v${k}`, date: day(-back), outfitId: 'o2', garmentIds: ['g1', 'g3', 'g7'], planId: null })),
    { id: 'u0', date: day(-11), outfitId: 'o3', garmentIds: ['g2', 'g3', 'g6', 'g7'], planId: null },
  ],
  people: [],
  settings: { displayName: '', occasion: '通勤', season: '秋', temperature: 16, serverUrl: '', providerId: 'local-catvton', onboardingDone: true },
}

const server = spawn(PYTHON, [join(ROOT, 'tools/run-api.py'), '--smoke-test', '--web-root', WEB, '--port', String(PORT)], { cwd: ROOT, stdio: 'ignore' })
let browser
try {
  for (let i = 0; i < 60; i++) { try { if ((await fetch(`${BASE}/api/health`)).ok) break } catch { /* starting */ } await new Promise((r) => setTimeout(r, 500)) }
  for (const channel of ['msedge', 'chrome']) { try { browser = await chromium.launch({ channel }); break } catch { /* next */ } }
  if (!browser) throw new Error('Edge or Chrome is required.')

  async function session(viewport, scale) {
    const context = await browser.newContext({ viewport, deviceScaleFactor: scale, locale: 'zh-CN' })
    const page = await context.newPage()
    await page.goto(BASE)
    await page.evaluate((json) => localStorage.setItem('yixu.wardrobe.v1', json), JSON.stringify(state))
    await page.reload()
    await page.getByText('今天，穿喜欢的。').waitFor()
    await page.waitForTimeout(800)
    return { context, page }
  }
  const shot = (page, name) => page.screenshot({ path: join(OUT, `${name}.png`) })

  // Desktop
  {
    const { context, page } = await session({ width: 1320, height: 860 }, 1)
    const nav = (name) => page.locator('.sidebar .nav-item', { hasText: name }).click().then(() => page.waitForTimeout(700))
    await shot(page, 'today')
    await nav('试衣间')
    for (const name of ['黑色渔夫帽', '玫瑰红羊毛围巾', '蓝色条纹衬衫', '靛蓝直筒牛仔裤', '奶白色休闲鞋', '焦糖色通勤包']) { await page.locator('.hanging', { hasText: name }).click(); await page.waitForTimeout(150) }
    await page.setViewportSize({ width: 1320, height: 1230 }); await page.evaluate(() => window.scrollTo(0, 0)); await page.waitForTimeout(500); await shot(page, 'studio'); await page.setViewportSize({ width: 1320, height: 860 })
    await nav('衣橱'); await shot(page, 'wardrobe')
    await page.locator('uni-button', { hasText: '多选 / 批量' }).click()
    await page.locator('.garment-card').nth(0).locator('button, uni-button').first().click()
    await page.locator('.garment-card').nth(3).locator('button, uni-button').first().click()
    await page.locator('uni-button', { hasText: '批量修改' }).click(); await page.waitForTimeout(500)
    await shot(page, 'batch'); await page.keyboard.press('Escape')
    await page.locator('uni-button', { hasText: '衣橱统计' }).click(); await page.waitForTimeout(700); await shot(page, 'stats')
    await nav('计划'); await shot(page, 'planner')
    await nav('我的'); await shot(page, 'profile')
    await context.close()
  }
  // Phone
  {
    const { context, page } = await session({ width: 390, height: 844 }, 2)
    const nav = (name) => page.locator('.bottom-nav uni-button', { hasText: name }).click().then(() => page.waitForTimeout(700))
    await shot(page, 'phone-today')
    await nav('衣橱'); await shot(page, 'phone-wardrobe')
    await nav('计划'); await shot(page, 'phone-planner')
    await context.close()
  }
  console.log('Screenshots written to', OUT)
} finally {
  await browser?.close()
  server.kill()
}
