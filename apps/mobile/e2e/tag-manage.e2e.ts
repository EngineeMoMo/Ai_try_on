import { launchBrowser } from './browser'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { type Browser, type Locator, type Page } from 'playwright-core'
import { button as buttonOn, closeSheet, nav, reload, sheet, started, still } from './app'
import { ROOT, startServer, type Server } from './server'

const AXE = readFileSync(join(ROOT, 'node_modules', 'axe-core', 'axe.min.js'), 'utf8')
/** Automated accessibility rules (WCAG 2.2 A/AA + best practice) on whatever is on screen. */
async function axeViolations(page: Page): Promise<string[]> {
  await still(page)
  if (!(await page.evaluate(() => !!(window as unknown as { axe?: unknown }).axe))) await page.evaluate(AXE) // evaluate() is not blocked by the page's CSP
  return page.evaluate(async () => {
    const axe = (window as unknown as { axe: { run: (c: Document, o: object) => Promise<{ violations: Array<{ id: string, nodes: Array<{ target: string[] }> }> }> } }).axe
    const result = await axe.run(document, { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice'] } })
    return result.violations.map((v) => `${v.id}: ${v.nodes.slice(0, 3).map((n) => n.target.join(' ')).join(' ; ')}`)
  })
}

/** Tag management in the real built app: rename, merge, delete, empty/too-long names, persistence. */
const PORT = 8042
let server: Server, browser: Browser, page: Page
const problems: string[] = []

const NOW = '2026-01-01T00:00:00.000Z'
const garment = (id: string, name: string, tags: string[], collection: 'owned' | 'wishlist' = 'owned') => ({
  id, name, category: 'tops', mediaId: null, color: '白色', colorHex: '#F4F4F0', seasons: ['春'], occasions: ['通勤'], availability: 'ready', collection,
  shoppingStatus: collection === 'owned' ? 'purchased' : 'considering', accessory: 'other', cutout: null, tags, brand: '', size: '', price: null, location: '', note: '', productUrl: '',
  favorite: false, createdAt: NOW, updatedAt: NOW,
})
const STATE = {
  version: 1, media: [], outfits: [], plans: [], wearLogs: [], people: [],
  garments: [garment('a', '白衬衫', ['面试', '基础款']), garment('b', '牛仔裤', ['基础款', 'Casual']), garment('c', '风衣', ['casual', '秋季', '通勤', '出差']), garment('d', '想买的鞋', ['面试'], 'wishlist')],
  settings: { displayName: '', occasion: '通勤', season: '春', temperature: 20, serverUrl: '', providerId: 'local-catvton', onboardingDone: true },
}

const button = (text: string): Locator => buttonOn(page, text)
const manage = (): Locator => sheet(page, '管理标签')
const named = (label: string): Locator => page.locator(`uni-button[aria-label="${label}"]`)
const rename = (tag: string): Locator => named(`重命名标签「${tag}」`)
const remove = (tag: string): Locator => named(`删除标签「${tag}」`)
const nameField = (tag: string): Locator => page.locator(`uni-input[aria-label="把标签「${tag}」改名为"] input`)
const rows = (): Locator => page.locator('.tag-row')
const toast = (text: string) => page.getByText(text).first().waitFor({ state: 'visible', timeout: 10000 })
const confirm = () => page.locator('.uni-modal__btn_primary').click()
const listText = async () => (await rows().allInnerTexts()).map((t) => t.replace(/\s+/g, ' ').trim())
/** Choosing by tag is part of the filter. */
const openFilter = async () => { await page.locator('.finder-button', { hasText: '筛选' }).click(); await sheet(page, '筛选').waitFor() }
const tagChip = (text: string): Locator => page.locator('.tag-chips uni-button', { hasText: text })

beforeAll(async () => {
  server = await startServer(PORT)
  browser = await launchBrowser()
  if (!browser) throw new Error('No Edge or Chrome found for end-to-end tests.')
  const context = await browser.newContext({ viewport: { width: 1280, height: 1000 } })
  page = await context.newPage()
  page.on('pageerror', (e) => problems.push(`pageerror: ${e.message}`))
  page.on('console', (m) => { if (m.type() === 'error') problems.push(`console: ${m.text()}`) })
  page.on('request', (r) => { if (!r.url().startsWith(server.base) && !/^(data|blob):/.test(r.url())) problems.push(`external request: ${r.url()}`) })
  await page.goto(server.base)
  await page.evaluate((json) => localStorage.setItem('yixu.wardrobe.v1', json), JSON.stringify(STATE))
  await reload(page)
  await started(page)
})
afterAll(async () => { await browser?.close(); server?.stop() })

describe('管理标签', () => {
  it('点开一件衣服，看得到它的全部标签', async () => {
    await nav(page, '衣橱')
    await page.locator('.garment-card', { hasText: '风衣' }).locator('.card-open').click()
    expect(await page.locator('.fact', { hasText: '标签' }).locator('.fact-value').innerText()).toBe('casual、秋季、通勤、出差')
    expect(await axeViolations(page)).toEqual([])
    await closeSheet(page)
  })

  it('从筛选里进入，列出所有标签（包括想买的衣服），大小写不同的算一个', async () => {
    await openFilter()
    await button('管理标签').click()
    await manage().waitFor()
    const list = await listText()
    expect(list).toContain('面试 2 件')
    expect(list).toContain('基础款 2 件')
    expect(list).toContain('casual 2 件')
    expect(list).toHaveLength(6) // 面试, 基础款, casual, 秋季, 通勤, 出差
    expect(await axeViolations(page)).toEqual([])
  })

  it('重命名：所有用到它的衣服（包括想买的）一起改', async () => {
    await rename('面试').click()
    await nameField('面试').fill('求职')
    await button('保存').click()
    await toast('已改名，改了 2 件')
    const list = await listText()
    expect(list).toContain('求职 2 件')
    expect(list.some((t) => t.startsWith('面试'))).toBe(false)
  })

  it('改成已有的标签：先提示会合并，确认后两个并成一个', async () => {
    await rename('求职').click()
    await nameField('求职').fill('基础款')
    await page.getByText('已有「基础款」，会合并成一个').waitFor()
    await page.locator('uni-toast').waitFor({ state: 'hidden' }) // a message that is just fading out has too little contrast for a moment
    expect(await axeViolations(page)).toEqual([]) // the editing row, with its hint
    await button('合并').first().click()
    await page.locator('.uni-modal', { hasText: '「求职」' }).waitFor()
    expect(await page.locator('.uni-modal').innerText()).toContain('「基础款」')
    await confirm()
    await toast('已合并，改了 2 件')
    const list = await listText()
    expect(list).toContain('基础款 3 件') // 白衬衫 had both and now has it once; 牛仔裤 had it; 想买的鞋 gained it
    expect(list.some((t) => t.startsWith('求职'))).toBe(false)
  })

  it('空的名称被拒绝，什么都不改', async () => {
    await rename('基础款').click()
    await nameField('基础款').fill(' # ')
    await button('保存').click()
    await toast('标签不能是空的')
    await manage().locator('uni-button', { hasText: '取消' }).click()
    expect(await listText()).toContain('基础款 3 件')
  })

  it('删除：确认后从所有衣服上去掉，衣服还在', async () => {
    await remove('casual').click()
    await page.locator('.uni-modal', { hasText: '衣服' }).waitFor()
    await confirm()
    await page.getByText('已从 2 件上去掉').first().waitFor()
    expect((await listText()).some((t) => /^casual/i.test(t))).toBe(false)
    await page.keyboard.press('Escape'); await manage().waitFor({ state: 'detached' })
    await closeSheet(page)
    expect(await page.locator('.garment-card').count()).toBe(3) // 想买的鞋 is in the other tab
  })

  it('刷新后修改仍在，筛选里的标签也跟着变', async () => {
    await reload(page)
    await nav(page, '衣橱')
    await openFilter()
    await tagChip('基础款').click()
    expect(await tagChip('求职').count()).toBe(0)
    expect(await tagChip('casual').count()).toBe(0)
    await page.locator('.modal-footer .primary', { hasText: '看 2 件' }).click()
    await expect.poll(() => page.locator('.garment-card .garment-name').allInnerTexts()).toEqual(['白衬衫', '牛仔裤'])
  })

  it('整个过程没有页面错误或外部请求', () => { expect(problems).toEqual([]) })
})
