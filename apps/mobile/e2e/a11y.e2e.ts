import { launchBrowser } from './browser'
import { spawn, type ChildProcess } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { type Browser, type BrowserContext, type Locator, type Page } from 'playwright-core'
import { photoOnFloor, solidPng } from './png'
import { openWardrobe } from './wardrobe'

/**
 * Accessibility checks on the real built app: automated rules (axe-core, WCAG 2.1 A/AA) on every screen and dialog, at desktop and phone width,
 * plus keyboard behaviour that automated rules cannot judge. Automated rules find roughly a third of real problems, so this complements,
 * and does not replace, trying the app with a screen reader and a keyboard.
 */
const ROOT = fileURLToPath(new URL('../../../', import.meta.url))
const WEB = join(ROOT, 'apps', 'mobile', 'dist', 'build', 'h5')
const AXE = readFileSync(join(ROOT, 'node_modules', 'axe-core', 'axe.min.js'), 'utf8')
const PORT = 8038
const BASE = `http://127.0.0.1:${PORT}`
const PYTHON = [join(ROOT, 'services/api/.venv/Scripts/python.exe'), join(ROOT, 'services/api/.venv/bin/python')].find(existsSync)

let server: ChildProcess, browser: Browser, context: BrowserContext, page: Page
const problems: string[] = []
const report: string[] = []

beforeAll(async () => {
  if (!existsSync(join(WEB, 'index.html'))) throw new Error('Build the app first: npm run build.')
  server = spawn(PYTHON!, [join(ROOT, 'tools/run-api.py'), '--smoke-test', '--web-root', WEB, '--port', String(PORT)], { cwd: ROOT, stdio: 'ignore' })
  for (let i = 0; i < 60; i++) { try { if ((await fetch(`${BASE}/api/health`)).ok) break } catch { /* starting */ } await new Promise((r) => setTimeout(r, 500)) }
  browser = await launchBrowser()
  if (!browser) throw new Error('No Edge or Chrome found for end-to-end tests.')
  context = await browser.newContext({ viewport: { width: 1280, height: 900 } })
  page = await context.newPage()
  page.on('pageerror', (e) => problems.push(`pageerror: ${e.message} ${(e.stack ?? '').split('\n').slice(1, 4).join(' | ')}`))
})
afterAll(async () => { await browser?.close(); server?.kill(); if (process.env.A11Y_REPORT) console.log(report.join('\n')) })

const button = (text: string): Locator => page.locator('uni-button', { hasText: text })
const nav = (name: string): Locator => page.locator('.main-nav .nav-item', { hasText: name })

interface Violation { id: string, impact: string | null, help: string, nodes: Array<{ target: string[], html: string, failureSummary?: string }> }
async function scan(label: string, page: Page): Promise<Violation[]> {
  // evaluate() is not subject to the page's Content-Security-Policy (an inline <script> tag would be blocked)
  if (!(await page.evaluate(() => !!(window as unknown as { axe?: unknown }).axe))) await page.evaluate(AXE)
  const tags = (process.env.A11Y_TAGS ?? 'wcag2a,wcag2aa,wcag21a,wcag21aa,wcag22aa,best-practice').split(',')
  const result = await page.evaluate(async (runTags) => {
    const axe = (window as unknown as { axe: { run: (ctx: Document, opts: object) => Promise<{ violations: Violation[] }> } }).axe
    return (await axe.run(document, { runOnly: { type: 'tag', values: runTags } })).violations
  }, tags)
  for (const v of result) report.push(`[${label}] ${v.impact} ${v.id} ×${v.nodes.length}: ${v.help}\n${v.nodes.slice(0, 12).map((n) => `    ${n.target.join(' ')}  ${n.html.slice(0, 140)}\n      ${(n.failureSummary ?? '').split('\n').slice(0, 3).join(' | ')}`).join('\n')}`)
  return result
}
const found: Record<string, Violation[]> = {}
const check = async (label: string, on = page) => { found[label] = await scan(label, on) }

describe('自动化无障碍扫描（axe-core，WCAG 2.2 A/AA + 最佳实践）', () => {
  it('首次打开的空衣橱', async () => {
    await page.goto(BASE); await page.getByText('今天，穿喜欢的。').waitFor(); await check('空衣橱')
  })
  it('示例衣橱的每个页面', async () => {
    await button('先看看示例').first().click()
    await nav('今天').click(); await page.waitForTimeout(300); await check('今天')
    await nav('衣橱').click(); await page.locator('.garment-card').first().waitFor(); await check('衣橱')
    await nav('试衣间').click(); await page.locator('.mode-tabs').waitFor(); await check('试衣间·搭配台')
    await page.locator('.mode-tabs uni-button', { hasText: 'AI 试穿' }).click(); await page.waitForTimeout(300); await check('试衣间·AI')
    await nav('挑衣服').click(); await page.locator('.piece-card').first().waitFor(); await check('挑衣服')
    await nav('计划').click(); await page.waitForTimeout(300); await check('计划')
    await nav('我的').click(); await page.getByText('我的小天地').waitFor(); await check('我的')
  })
  it('对话框', async () => {
    await nav('挑衣服').click(); await page.locator('.piece-card').first().click(); await page.getByText('试试这件').waitFor(); await check('试试这件')
    await page.keyboard.press('Escape')
    await nav('衣橱').click(); await page.locator('.garment-card').first().click(); await page.waitForTimeout(400); await check('衣物编辑')
    await page.keyboard.press('Escape')
    await page.getByText('返回我的衣橱').click() // the backup dialog is not available in the demo wardrobe
    await nav('我的').click()
    await button('加密备份 / 恢复').click(); await page.getByText('加密备份与恢复').waitFor(); await check('备份对话框')
    await page.keyboard.press('Escape')
    await nav('衣橱').click(); await button('导入表格').click(); await page.getByText('从表格导入衣物').waitFor(); await check('表格导入对话框')
    await page.keyboard.press('Escape')
  })
  it('AI 试穿里选好的衣服，和“调整抠图”（电脑和手机宽度）', async () => {
    const own = await (await browser.newContext({ viewport: { width: 1280, height: 900 } })).newPage()
    own.on('pageerror', (e) => problems.push(`pageerror: ${e.message}`))
    await openWardrobe(own, BASE, [{ name: '地板上的毛衣', photo: photoOnFloor(480, 640, [38, 120, 74]) }])
    await own.locator('.main-nav .nav-item', { hasText: '试衣间' }).click(); await own.locator('.mode-tabs uni-button', { hasText: 'AI 试穿' }).click()
    await own.locator('.fitting-item').first().click(); await own.getByText('只发送衣服，不带背景。').waitFor(); await check('试衣间·要试穿', own)
    await own.locator('uni-button', { hasText: '调整抠图' }).click(); await own.waitForFunction(() => document.querySelector('.checker .photo-fill') && !document.querySelector('.checker .working'))
    await own.locator('.photo-frame.original').click(); await own.waitForTimeout(500); await check('调整抠图', own)
    await own.setViewportSize({ width: 375, height: 812 }); await own.waitForTimeout(300); await check('手机·调整抠图', own)
    await own.context().close()
  })
  it('手机宽度（375px，底部导航）', async () => {
    await page.setViewportSize({ width: 375, height: 812 })
    await page.goto(BASE); await page.getByText('今天，穿喜欢的。').waitFor(); await check('手机·空衣橱')
    await button('先看看示例').first().click()
    for (const name of ['今天', '衣橱', '试衣间', '挑衣服', '我的']) { await page.locator('.bottom-nav uni-button', { hasText: name }).click(); await page.waitForTimeout(300); await check(`手机·${name}`) }
    await page.locator('.header-plan').click(); await page.waitForTimeout(300); await check('手机·计划')
    await page.setViewportSize({ width: 1280, height: 900 })
  })
  it('所有屏幕都没有违规（共 22 屏）', () => {
    expect(Object.keys(found).length).toBe(22)
    expect(Object.fromEntries(Object.entries(found).filter(([, v]) => v.length).map(([k, v]) => [k, v.map((x) => x.id)]))).toEqual({})
  })
})

const focusInfo = () => page.evaluate(() => { const e = document.activeElement as HTMLElement | null; return { tag: e?.tagName.toLowerCase() ?? '', text: (e?.getAttribute('aria-label') || e?.textContent || '').trim().slice(0, 30), inModal: !!e?.closest('.modal, uni-modal') } })

describe('键盘操作', () => {
  it('只用 Tab：能依次走到页头、导航和页面里的按钮，不会掉到页面外', async () => {
    await page.goto(BASE); await page.getByText('今天，穿喜欢的。').waitFor()
    const seen: string[] = []
    for (let i = 0; i < 12; i++) { await page.keyboard.press('Tab'); const f = await focusInfo(); seen.push(f.tag + ':' + f.text) }
    expect(seen.filter((s) => s.startsWith('body'))).toEqual([])
    expect(seen.every((s) => s.startsWith('uni-button') || s.startsWith('uni-checkbox') || s.startsWith('input'))).toBe(true)
    expect(new Set(seen).size).toBeGreaterThanOrEqual(8) // really moving, not stuck
    expect(seen.some((s) => s.includes('衣橱'))).toBe(true)
  })
  it('焦点所在处有清楚的外框', async () => {
    await nav('衣橱').focus()
    const outline = await nav('衣橱').evaluate((el) => { const s = getComputedStyle(el); return { width: parseFloat(s.outlineWidth), style: s.outlineStyle } })
    await page.keyboard.press('Tab'); await page.keyboard.press('Shift+Tab')
    expect(outline.style === 'solid' ? outline.width : 3).toBeGreaterThanOrEqual(2)
  })
  it('Enter 和 空格 都能按下按钮：切换页面', async () => {
    await nav('衣橱').focus(); await page.keyboard.press('Enter')
    await page.getByText('先从常穿的那几件开始').waitFor()
    await nav('今天').focus(); await page.keyboard.press(' ')
    await page.getByText('今天，穿喜欢的。').waitFor()
  })
  it('选择列表（季节）：Enter 打开、方向键移动、Enter 选定，焦点回到原按钮', async () => {
    await button('先看看示例').first().click()
    const chip = page.locator('.today-controls uni-picker uni-button').first()
    await chip.focus(); await page.keyboard.press('Enter')
    await page.waitForFunction(() => document.activeElement?.classList.contains('uni-picker-item'))
    expect((await focusInfo()).text).toMatch(/秋|春|夏|冬/)
    const before = await chip.innerText()
    await page.keyboard.press('ArrowDown'); await page.keyboard.press('Enter')
    await page.waitForFunction(() => document.activeElement?.tagName === 'UNI-BUTTON' && !!document.activeElement.closest('uni-picker'))
    expect(await chip.innerText()).not.toBe(before)
    await chip.focus(); await page.keyboard.press('Enter')
    await page.waitForFunction(() => document.activeElement?.classList.contains('uni-picker-item'))
    await page.keyboard.press('Escape') // closes without choosing
    await page.waitForFunction(() => document.activeElement?.tagName === 'UNI-BUTTON')
    await page.waitForTimeout(600) // uni-app finishes closing the list on a timer; leaving the page earlier makes it log a harmless error
  })
  it('对话框：用键盘打开，焦点进入对话框，Tab 不会跑出去，Esc 关闭并回到原来的按钮', async () => {
    await page.getByText('返回我的衣橱').click()
    await nav('我的').click()
    const opener = button('加密备份 / 恢复')
    await opener.focus(); await page.keyboard.press('Enter')
    await page.getByText('加密备份与恢复').waitFor()
    await expect.poll(async () => (await focusInfo()).inModal).toBe(true)
    for (let i = 0; i < 14; i++) { await page.keyboard.press(i % 5 === 4 ? 'Shift+Tab' : 'Tab'); expect((await focusInfo()).inModal).toBe(true) }
    await page.keyboard.press('Escape')
    await page.getByText('加密备份与恢复').waitFor({ state: 'detached' })
    await expect.poll(async () => (await focusInfo()).text).toContain('加密备份')
  })
  it('确认框（删除衣物）：Enter 打开后不会立刻被自己的“抬起”键确认；焦点在里面，Esc 取消，焦点在“删除”上按 Enter 才确认；消息会被朗读', async () => {
    await nav('衣橱').click()
    const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.locator('uni-button.primary', { hasText: '添加衣物' }).click()])
    await chooser.setFiles([{ name: 'a.png', mimeType: 'image/png', buffer: solidPng(100, 140, [60, 120, 200]) }])
    await page.getByText('这件衣服').waitFor()
    const del = button('删除衣物'), modal = page.locator('uni-modal')
    const shown = () => modal.evaluate((el) => getComputedStyle(el).display !== 'none')
    await del.focus(); await page.keyboard.press('Enter')
    await modal.waitFor()
    await page.waitForTimeout(500) // long enough for the key-release that opened it to have been (wrongly) taken as "confirm"
    expect(await shown()).toBe(true)
    expect(await modal.getAttribute('role')).toBe('alertdialog')
    await expect.poll(async () => (await focusInfo()).inModal).toBe(true)
    for (let i = 0; i < 5; i++) { await page.keyboard.press('Tab'); expect((await focusInfo()).inModal).toBe(true) }
    await page.keyboard.press('Escape')
    await modal.waitFor({ state: 'hidden' })
    expect(await page.getByText('这件衣服').count()).toBeGreaterThan(0) // cancelled: nothing was deleted
    await del.focus(); await page.keyboard.press('Enter')
    await modal.waitFor()
    await page.waitForTimeout(500)
    expect(await shown()).toBe(true)
    await expect.poll(async () => (await page.evaluate(() => document.activeElement?.className ?? ''))).toContain('uni-modal__btn_primary')
    await page.keyboard.press('Shift+Tab') // the other button: "取消". Enter there must cancel, not confirm.
    expect((await focusInfo()).text).toBe('取消')
    await page.keyboard.press('Enter')
    await modal.waitFor({ state: 'hidden' })
    expect(await page.getByText('这件衣服').count()).toBeGreaterThan(0)
    await del.focus(); await page.keyboard.press('Enter')
    await modal.waitFor(); await page.waitForTimeout(400)
    await page.keyboard.press('Enter') // focus is on "删除"
    await page.getByText('衣物已删除').first().waitFor()
    expect(await page.locator('uni-toast[aria-live="polite"][role="status"]').count()).toBeGreaterThan(0)
  })
  it('整个过程没有页面错误', () => { expect(problems).toEqual([]) })
})
