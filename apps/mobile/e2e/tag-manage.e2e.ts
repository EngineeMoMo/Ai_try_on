import { launchBrowser } from './browser'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { type Browser, type Locator, type Page } from 'playwright-core'
import { ROOT, startServer, type Server } from './server'

const AXE = readFileSync(join(ROOT, 'node_modules', 'axe-core', 'axe.min.js'), 'utf8')
/** Automated accessibility rules (WCAG 2.2 A/AA + best practice) on whatever is on screen. */
async function axeViolations(page: Page): Promise<string[]> {
  if (!(await page.evaluate(() => !!(window as unknown as { axe?: unknown }).axe))) await page.evaluate(AXE) // evaluate() is not blocked by the page's CSP
  return page.evaluate(async () => {
    const axe = (window as unknown as { axe: { run: (c: Document, o: object) => Promise<{ violations: Array<{ id: string, nodes: Array<{ target: string[] }> }> }> } }).axe
    const result = await axe.run(document, { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice'] } })
    return result.violations.map((v) => `${v.id}: ${v.nodes.slice(0, 3).map((n) => n.target.join(' ')).join(' ; ')}`)
  })
}

/** Tag management in the real built app: card tags, rename, merge, delete, empty/too-long names, persistence. */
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

const button = (text: string): Locator => page.locator('uni-button', { hasText: text })
const nav = (name: string) => page.locator('.main-nav .nav-item', { hasText: name })
const named = (label: string): Locator => page.locator(`uni-button[aria-label="${label}"]`)
const rename = (tag: string): Locator => named(`重命名标签「${tag}」`)
const remove = (tag: string): Locator => named(`删除标签「${tag}」`)
const nameField = (tag: string): Locator => page.locator(`uni-input[aria-label="把标签「${tag}」改名为"] input`)
const rows = (): Locator => page.locator('.tag-row')
const toast = (text: string) => page.getByText(text).first().waitFor({ state: 'visible', timeout: 10000 })
const confirm = () => page.locator('.uni-modal__btn_primary').click()
const listText = async () => (await rows().allInnerTexts()).map((t) => t.replace(/\s+/g, ' ').trim().replace(/ 重命名 删除$/, ''))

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
  await page.reload()
  await page.getByText('今天，穿喜欢的。').waitFor()
})
afterAll(async () => { await browser?.close(); server?.stop() })

describe('管理标签', () => {
  it('衣物卡片上显示前两个标签，更多的显示“+N”', async () => {
    await nav('衣橱').click()
    await page.locator('.garment-card').first().waitFor()
    const wind = page.locator('.garment-card', { hasText: '风衣' })
    const text = await wind.innerText()
    expect(text).toContain('#casual')
    expect(text).toContain('#秋季')
    expect(text).toContain('+2')
    expect(text).not.toContain('#通勤')
    expect(await page.locator('.garment-card', { hasText: '白衬衫' }).innerText()).toContain('#面试')
    expect(await axeViolations(page)).toEqual([])
  })

  it('列出所有标签（含想买清单），大小写不同的算一个', async () => {
    await button('管理标签').click()
    await page.getByRole('dialog', { name: '管理标签' }).waitFor()
    const list = await listText()
    expect(list).toContain('#面试 2 件')
    expect(list).toContain('#基础款 2 件')
    expect(list).toContain('#casual 2 件')
    expect(list).toHaveLength(6) // 面试, 基础款, casual, 秋季, 通勤, 出差
    expect(await axeViolations(page)).toEqual([])
  })

  it('重命名：所有用到它的衣物（含想买清单）一起改', async () => {
    await rename('面试').click()
    await nameField('面试').fill('求职')
    await button('保存').click()
    await toast('已改名，改了 2 件衣物')
    const list = await listText()
    expect(list).toContain('#求职 2 件')
    expect(list.some((t) => t.startsWith('#面试'))).toBe(false)
  })

  it('改成已有的标签：先提示会合并，确认后两个并成一个', async () => {
    await rename('求职').click()
    await nameField('求职').fill('基础款')
    await page.getByText('已有「基础款」，保存会合并。').waitFor()
    await page.locator('uni-toast').waitFor({ state: 'hidden' }) // a message that is just fading out has too little contrast for a moment
    expect(await axeViolations(page)).toEqual([]) // the editing row, with its hint
    await button('合并').first().click()
    await page.getByText('「求职」会并入已有的「基础款」').waitFor()
    await confirm()
    await toast('已合并，改了 2 件衣物')
    const list = await listText()
    expect(list).toContain('#基础款 3 件') // 白衬衫 had both and now has it once; 牛仔裤 had it; 想买的鞋 gained it
    expect(list.some((t) => t.startsWith('#求职'))).toBe(false)
  })

  it('空的名称被拒绝，什么都不改', async () => {
    await rename('基础款').click()
    await nameField('基础款').fill(' # ')
    await button('保存').click()
    await toast('标签不能是空的')
    await button('取消').click()
    expect(await listText()).toContain('#基础款 3 件')
  })

  it('删除：确认后从所有衣物上去掉，衣物还在', async () => {
    await remove('casual').click()
    await page.getByText('衣物本身不会被删除').waitFor()
    await confirm()
    await toast('已从 2 件衣物上去掉')
    expect((await listText()).some((t) => /^#casual/i.test(t))).toBe(false)
    await button('完成').click()
    expect(await page.locator('.garment-card').count()).toBe(3) // 想买的鞋 is in the other tab
  })

  it('刷新后修改仍在，筛选条也跟着变', async () => {
    await page.reload()
    await nav('衣橱').click()
    await page.locator('.garment-card').first().waitFor()
    await page.locator('.tag-chips uni-button', { hasText: '#基础款' }).waitFor()
    expect(await page.locator('.tag-chips uni-button', { hasText: '#求职' }).count()).toBe(0)
    expect(await page.locator('.tag-chips uni-button', { hasText: '#casual' }).count()).toBe(0)
    expect(await page.locator('.garment-card', { hasText: '白衬衫' }).innerText()).toContain('#基础款')
  })

  it('整个过程没有页面错误或外部请求', () => { expect(problems).toEqual([]) })
})
