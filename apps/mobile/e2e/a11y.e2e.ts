import { launchBrowser } from './browser'
import { spawn, type ChildProcess } from 'node:child_process'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { type Browser, type BrowserContext, type Locator, type Page } from 'playwright-core'
import { addPhotos, button as buttonOn, closeSheet, field, nav as navOn, settings, sheet, started, still } from './app'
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
  // uni-app puts the browser's own date field on a page only where navigator.platform says Windows or macOS,
  // and its wheel picker everywhere else. The keyboard test for "选其他日期" is about that date field, so the
  // page is told it is on Windows wherever the tests run; GitHub's runners are Linux.
  await context.addInitScript((platform) => Object.defineProperty(Navigator.prototype, 'platform', { get: () => platform }), process.env.E2E_NAVIGATOR_PLATFORM ?? 'Win32')
  page = await context.newPage()
  page.on('pageerror', (e) => problems.push(`pageerror: ${e.message} ${(e.stack ?? '').split('\n').slice(1, 4).join(' | ')}`))
})
afterAll(async () => { await browser?.close(); server?.kill(); if (process.env.A11Y_REPORT) writeFileSync(process.env.A11Y_REPORT, report.join('\n')) }) // The name of a file for the details.

const button = (text: string): Locator => buttonOn(page, text)
const place = (name: string): Locator => page.locator('.main-nav .nav-item', { hasText: name })
const nav = (name: string) => navOn(page, name)
const empty = () => page.getByText('衣橱还是空的').waitFor()

interface Violation { id: string, impact: string | null, help: string, nodes: Array<{ target: string[], html: string, failureSummary?: string }> }
async function scan(label: string, page: Page): Promise<Violation[]> {
  await still(page)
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
    await page.goto(BASE); await started(page); await check('今天，还没有衣服')
    await nav('衣橱'); await empty(); await check('空衣橱')
  })
  it('示例衣橱的每个页面', async () => {
    await button('看看示例').click()
    await nav('今天'); await started(page); await check('今天')
    await page.locator('uni-button[aria-label^="季节："]').click(); await page.locator('.pop-item').first().waitFor(); await check('季节菜单'); await page.keyboard.press('Escape')
    await nav('衣橱'); await page.locator('.garment-card').first().waitFor(); await check('衣橱')
    await page.locator('.finder uni-button', { hasText: '选择' }).click(); await page.locator('.garment-card .card-open').first().click(); await check('衣橱，选择'); await button('取消').click()
    await page.locator('.tabs .tab', { hasText: '统计' }).click(); await page.locator('.stat-numbers').waitFor(); await check('统计')
    await nav('试衣间'); await button('随机').click(); await page.locator('.stage .piece').first().click(); await page.locator('.piece-bar').waitFor(); await check('试衣间，搭配')
    await page.locator('.mode-tabs .tab', { hasText: 'AI 试穿' }).click(); await page.locator('.fitting-item').first().waitFor(); await check('试衣间，AI 试穿')
    await nav('挑衣服'); await page.locator('.piece-card').first().waitFor(); await check('挑衣服')
    await page.locator('.search-field input').fill('风衣'); await page.locator('.in-shops').waitFor(); await check('挑衣服，搜索')
    await nav('计划'); await page.locator('.day').first().waitFor(); await check('计划')
    await button('月').click(); await check('计划，一个月')
    await nav('我的'); await page.locator('.person').waitFor(); await check('我的')
  })
  it('对话框', async () => {
    await nav('挑衣服'); await page.locator('.piece-card').first().click(); await page.locator('.modal').waitFor(); await check('内置款式')
    await closeSheet(page)
    // The wardrobe is where it was left: on its numbers.
    await nav('衣橱'); await page.locator('.stat-numbers').waitFor(); await page.locator('.tabs .tab', { hasText: '已有' }).click()
    await page.locator('.garment-card .card-open').first().click(); await page.locator('.modal').waitFor(); await check('一件衣服')
    await page.locator('.tool', { hasText: '编辑' }).click(); await sheet(page, '编辑衣服').waitFor(); await field(page, '品牌').waitFor(); await check('编辑衣服')
    await closeSheet(page)
    await page.locator('.finder-button', { hasText: '筛选' }).click(); await sheet(page, '筛选').waitFor(); await check('筛选')
    await button('管理标签').click(); await sheet(page, '管理标签').waitFor(); await check('管理标签')
    for (let i = 0; i < 4; i++) { await page.keyboard.press('Tab'); expect(await page.evaluate(() => document.activeElement?.closest('[role="dialog"]')?.getAttribute('aria-label'))).toBe('管理标签') } // Tab stays in the sheet on top.
    await page.keyboard.press('Escape'); await sheet(page, '管理标签').waitFor({ state: 'detached' })
    await page.waitForTimeout(300); expect(await sheet(page, '筛选').count()).toBe(1) // One press closes one sheet, not the one below as well.
    await closeSheet(page)
    await page.locator('.finder uni-button', { hasText: '选择' }).click(); await button('全选').click(); await button('批量修改').click(); await page.locator('.modal').waitFor(); await check('批量修改')
    await closeSheet(page)
    await button('存为搭配').click(); await sheet(page, '保存搭配').waitFor(); await check('保存搭配')
    await closeSheet(page)
    await nav('计划'); await page.locator('uni-button[aria-label^="安排"]').first().click(); await sheet(page, '哪天穿').waitFor(); await check('哪天穿')
    await closeSheet(page)
    await button('退出示例').click()
    await nav('衣橱')
    for (const [item, title] of [['导入表格', '导入表格'], ['粘贴商品链接', '粘贴商品链接']] as const) {
      await page.locator('uni-button[aria-label="添加衣服"]').click(); await page.locator('.pop-item', { hasText: item }).click(); await sheet(page, title).waitFor(); await check(title)
      await closeSheet(page)
    }
  })
  it('“我的”里的每一项', async () => {
    for (const name of ['试穿服务', '本人照片', '备份与导出', '存储空间', '添加到主屏幕', '关于衣序']) { await settings(page, name); await page.locator('.profile-page .title', { hasText: name }).waitFor(); await check(`我的，${name}`) }
  })
  it('AI 试穿里选好的衣服，和“调整抠图”（电脑和手机宽度）', async () => {
    const own = await (await browser.newContext({ viewport: { width: 1280, height: 900 } })).newPage()
    own.on('pageerror', (e) => problems.push(`pageerror: ${e.message}`))
    await openWardrobe(own, BASE, [{ name: '地板上的毛衣', photo: photoOnFloor(480, 640, [38, 120, 74]) }])
    await navOn(own, '试衣间'); await own.locator('.mode-tabs .tab', { hasText: 'AI 试穿' }).click()
    await own.locator('.fitting-item').first().click(); await own.getByText('只发送衣服，不带背景').waitFor(); await check('试衣间，要试穿', own)
    await own.locator('uni-button', { hasText: '调整抠图' }).click(); await own.waitForFunction(() => document.querySelector('.checker .photo-fill') && !document.querySelector('.checker .working'))
    await own.locator('.photo-frame.original').click(); await own.waitForTimeout(500); await check('调整抠图', own)
    await own.setViewportSize({ width: 375, height: 812 }); await own.waitForTimeout(300); await check('手机，调整抠图', own)
    await own.context().close()
  })
  it('手机宽度（375px，底部导航）', async () => {
    await page.setViewportSize({ width: 375, height: 812 })
    await page.goto(BASE); await started(page); await check('手机，今天，还没有衣服')
    await button('看看示例').click()
    for (const name of ['今天', '衣橱', '试衣间', '挑衣服', '我的']) { await nav(name); await page.waitForTimeout(300); await check(`手机，${name}`) }
    await nav('今天'); await page.locator('.to-plan').click(); await page.locator('.day').first().waitFor(); await check('手机，计划')
    await nav('衣橱'); await page.locator('.garment-card .card-open').first().click(); await page.locator('.modal').waitFor(); await check('手机，一件衣服')
    await page.locator('.tool', { hasText: '更多' }).click(); await page.locator('.pop-item').first().waitFor(); await check('手机，更多'); await page.keyboard.press('Escape')
    await page.locator('.tool', { hasText: '编辑' }).click(); await sheet(page, '编辑衣服').waitFor(); await check('手机，编辑衣服')
    await closeSheet(page)
    await settings(page, '试穿服务'); await page.locator('.profile-page .title').waitFor(); await check('手机，试穿服务')
    await page.setViewportSize({ width: 1280, height: 900 })
  })
  it('深色模式（跟随系统）：每个页面、看一件衣服、菜单、编辑和确认框，电脑和手机宽度', async () => {
    const night = await (await browser.newContext({ viewport: { width: 1280, height: 900 }, colorScheme: 'dark' })).newPage()
    night.on('pageerror', (e) => problems.push(`pageerror: ${e.message}`))
    const ground = (selector: string) => night.evaluate((s) => getComputedStyle(document.querySelector(s)!).backgroundColor, selector)
    await night.goto(BASE); await started(night); await check('深色，今天，还没有衣服', night)
    expect(await ground('html')).toBe('rgb(25, 25, 25)'); expect(await ground('.side')).toBe('rgb(25, 25, 25)')
    expect(await ground('.outfit-board')).toBe('rgb(246, 246, 246)') // Clothes keep a light sheet: a black coat cannot be seen on a dark one.
    expect(await night.evaluate(() => getComputedStyle(document.querySelector('.nav-item .app-icon')!).backgroundColor)).toBe('rgb(236, 236, 236)') // Icons take the ink of the page.
    await navOn(night, '衣橱'); await buttonOn(night, '看看示例').click()
    for (const name of ['今天', '衣橱', '试衣间', '挑衣服', '计划', '我的']) { await navOn(night, name); await night.waitForTimeout(300); await check(`深色，${name}`, night) }
    await navOn(night, '衣橱'); await night.locator('.garment-card .card-open').first().click(); await night.locator('.modal').waitFor(); await check('深色，一件衣服', night)
    expect(await ground('.modal')).toBe('rgb(35, 35, 35)'); expect(await ground('.modal .photo')).toBe('rgb(246, 246, 246)') // What lies over the page is a little lighter than it.
    await night.locator('.tool', { hasText: '更多' }).click(); await night.locator('.pop-item').first().waitFor(); await check('深色，更多', night); await night.keyboard.press('Escape')
    await night.locator('.tool', { hasText: '编辑' }).click(); await sheet(night, '编辑衣服').waitFor(); await field(night, '品牌').waitFor(); await check('深色，编辑衣服', night)
    await field(night, '品牌').fill('试试'); await night.keyboard.press('Escape'); await night.locator('uni-modal').getByText('放弃修改').waitFor(); await check('深色，确认框', night)
    expect(await night.locator('uni-modal .uni-modal__btn_primary').evaluate((el) => getComputedStyle(el).color)).toBe('rgb(251, 101, 88)') // The red of the night.
    await night.locator('uni-modal .uni-modal__btn_primary').click(); await sheet(night, '编辑衣服').waitFor({ state: 'detached' })
    await night.setViewportSize({ width: 375, height: 812 }); await night.goto(BASE); await started(night); await buttonOn(night, '看看示例').click()
    for (const name of ['今天', '衣橱', '试衣间', '挑衣服', '我的']) { await navOn(night, name); await night.waitForTimeout(300); await check(`深色，手机，${name}`, night) }
    await navOn(night, '衣橱'); await night.locator('.garment-card .card-open').first().click(); await night.locator('.modal').waitFor(); await check('深色，手机，一件衣服', night)
    await night.context().close()
  })
  it('输入框用页面自己的颜色，不用 uni-app 自带的白底和深色底', async () => {
    // Since its release of December 2026 uni-app paints text fields itself: white by day, #3B3B3B with white letters at night.
    for (const colorScheme of ['light', 'dark'] as const) {
      const one = await (await browser.newContext({ viewport: { width: 1280, height: 900 }, colorScheme })).newPage()
      one.on('pageerror', (e) => problems.push(`pageerror: ${e.message}`))
      await one.goto(BASE); await started(one); await buttonOn(one, '看看示例').click(); await navOn(one, '衣橱')
      expect(await one.evaluate(() => getComputedStyle(document.querySelector('.search-field uni-input')!).backgroundColor)).toBe('rgba(0, 0, 0, 0)')
      await one.locator('.garment-card .card-open').first().click(); await one.locator('.tool', { hasText: '编辑' }).click(); await sheet(one, '编辑衣服').waitFor()
      const fields = await one.evaluate(() => [...document.querySelectorAll('uni-input, uni-textarea')].map((el) => { const style = getComputedStyle(el); return { ground: style.backgroundColor, ink: style.color } }))
      expect(fields.length).toBeGreaterThan(4)
      expect(fields.filter((one) => one.ground === (colorScheme === 'dark' ? 'rgb(59, 59, 59)' : 'rgb(255, 255, 255)'))).toEqual([])
      expect(new Set(fields.map((one) => one.ink))).toEqual(new Set([colorScheme === 'dark' ? 'rgb(236, 236, 236)' : 'rgb(26, 26, 26)']))
      await one.context().close()
    }
  })
  it('所有屏幕都没有违规（共 61 屏）', () => {
    expect(Object.keys(found).length).toBe(61)
    expect(Object.fromEntries(Object.entries(found).filter(([, v]) => v.length).map(([k, v]) => [k, v.map((x) => x.id)]))).toEqual({})
  })
})

const focusInfo = () => page.evaluate(() => { const e = document.activeElement as HTMLElement | null; return { tag: e?.tagName.toLowerCase() ?? '', text: (e?.getAttribute('aria-label') || e?.textContent || '').trim().slice(0, 30), inModal: !!e?.closest('.modal, uni-modal') } })

describe('键盘操作', () => {
  it('只用 Tab：能依次走到导航和页面里的按钮，不会掉到页面外', async () => {
    await page.goto(BASE); await started(page)
    const seen: string[] = []
    for (let i = 0; i < 12; i++) { await page.keyboard.press('Tab'); const f = await focusInfo(); seen.push(f.tag + ':' + f.text) }
    expect(seen.filter((s) => s.startsWith('body'))).toEqual([])
    expect(seen.every((s) => s.startsWith('uni-button') || s.startsWith('uni-checkbox') || s.startsWith('input'))).toBe(true)
    expect(new Set(seen).size).toBeGreaterThanOrEqual(8) // really moving, not stuck
    expect(seen.some((s) => s.includes('衣橱'))).toBe(true)
  })
  it('焦点所在处有清楚的外框', async () => {
    await place('衣橱').focus()
    await page.keyboard.press('Tab'); await page.keyboard.press('Shift+Tab')
    const outline = await place('衣橱').evaluate((el) => { const s = getComputedStyle(el); return { width: parseFloat(s.outlineWidth), style: s.outlineStyle, own: el === document.activeElement } })
    expect(outline).toEqual({ width: 2, style: 'solid', own: true })
  })
  it('Enter 和 空格 都能按下按钮：切换页面', async () => {
    await place('衣橱').focus(); await page.keyboard.press('Enter')
    await empty()
    await place('今天').focus(); await page.keyboard.press(' ')
    await started(page)
  })
  it('菜单（季节）：Enter 打开、方向键移动、Enter 选定，焦点回到原按钮；Esc 只关上', async () => {
    const chip = page.locator('.context-chip').first(), inList = () => page.waitForFunction(() => document.activeElement?.classList.contains('pop-item'))
    const onChip = () => page.waitForFunction(() => document.activeElement?.classList.contains('context-chip'))
    const before = await chip.innerText()
    await chip.focus(); await page.keyboard.press('Enter'); await inList()
    expect((await focusInfo()).text).toMatch(/^自动/)
    await page.keyboard.press('ArrowUp') // From the first to the last one,
    expect((await focusInfo()).text).toBe('冬季')
    for (const season of ['春季', '夏季', '秋季', '冬季'].filter((name) => name !== before.trim()).slice(0, 1)) { // and on to one that is not on now.
      while ((await focusInfo()).text !== season) await page.keyboard.press('ArrowDown')
      await page.keyboard.press('Enter'); await onChip()
      expect((await chip.innerText()).trim()).toBe(season)
    }
    await page.keyboard.press('Enter'); await inList()
    await page.keyboard.press('Escape'); await onChip()
    expect(await page.locator('.pop-item').count()).toBe(0)
  })
  it('“选其他日期”：键盘也能打开浏览器的日期选择，选好以后按钮上是那一天', async () => {
    await button('看看示例').click()
    await button('安排穿这套').click(); await sheet(page, '哪天穿').waitFor(); await still(page)
    await page.evaluate(() => { HTMLInputElement.prototype.showPicker = function () { (window as unknown as { asked: string | null }).asked = this.getAttribute('aria-label') } })
    await button('选其他日期').focus(); await page.keyboard.press('Enter')
    expect(await page.evaluate(() => (window as unknown as { asked?: string }).asked)).toBe('选其他日期')
    const later = new Date(Date.now() + 40 * 86_400_000), day = `${later.getFullYear()}-${String(later.getMonth() + 1).padStart(2, '0')}-${String(later.getDate()).padStart(2, '0')}`
    await page.locator('.uni-picker-system_input').evaluate((el, value) => { (el as HTMLInputElement).value = value; el.dispatchEvent(new Event('change', { bubbles: true })) }, day)
    await button(`安排在${later.getMonth() + 1}月${later.getDate()}日`).waitFor()
    await page.waitForTimeout(400) // uni-app puts its picker away on a timer, and stumbles when it is gone by then.
    await closeSheet(page)
    await button('退出示例').click()
  })
  it('对话框：用键盘打开，焦点进入对话框，Tab 不会跑出去，Esc 关闭并回到原来的按钮', async () => {
    await settings(page, '备份与导出')
    const opener = button('导入表格')
    await opener.focus(); await page.keyboard.press('Enter')
    await sheet(page, '导入表格').waitFor()
    await expect.poll(async () => (await focusInfo()).inModal).toBe(true)
    for (let i = 0; i < 14; i++) { await page.keyboard.press(i % 5 === 4 ? 'Shift+Tab' : 'Tab'); expect((await focusInfo()).inModal).toBe(true) }
    await closeSheet(page)
    await expect.poll(async () => (await focusInfo()).text).toContain('导入表格')
  })
  it('改过的内容不会被 Esc 直接丢掉：先问一句，取消就接着改', async () => {
    await addPhotos(page, [{ name: 'a.png', mimeType: 'image/png', buffer: solidPng(100, 140, [60, 120, 200]) }])
    const label = page.locator('uni-input[aria-label="标签"] input'), modal = page.locator('uni-modal'), form = sheet(page, '编辑衣服')
    await label.fill('面试'); await page.keyboard.press('Escape')
    await modal.getByText('放弃修改').waitFor()
    await page.waitForTimeout(500) // The same key must not answer the question as well.
    expect(await modal.evaluate((el) => getComputedStyle(el).display !== 'none')).toBe(true)
    await page.keyboard.press('Escape'); await modal.waitFor({ state: 'hidden' })
    expect(await label.inputValue()).toBe('面试')
    await form.locator('.primary').click(); await form.waitFor({ state: 'detached' })
  })
  it('确认框（删除标签）：Enter 打开后不会立刻被自己的“抬起”键确认；焦点在里面，Esc 取消，焦点在“删除”上按 Enter 才确认；消息会被朗读', async () => {
    await page.locator('.finder-button', { hasText: '筛选' }).click(); await button('管理标签').click(); await sheet(page, '管理标签').waitFor()
    const del = page.locator('uni-button[aria-label="删除标签「面试」"]'), modal = page.locator('uni-modal')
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
    expect(await del.count()).toBe(1) // cancelled: nothing was deleted
    await del.focus(); await page.keyboard.press('Enter')
    await modal.waitFor()
    await page.waitForTimeout(500)
    expect(await shown()).toBe(true)
    await expect.poll(async () => (await page.evaluate(() => document.activeElement?.className ?? ''))).toContain('uni-modal__btn_primary')
    await page.keyboard.press('Shift+Tab') // the other button: "取消". Enter there must cancel, not confirm.
    expect((await focusInfo()).text).toBe('取消')
    await page.keyboard.press('Enter')
    await modal.waitFor({ state: 'hidden' })
    expect(await del.count()).toBe(1)
    await del.focus(); await page.keyboard.press('Enter')
    await modal.waitFor(); await page.waitForTimeout(400)
    await page.keyboard.press('Enter') // focus is on "删除"
    await page.getByText('已从 1 件上去掉「面试」').first().waitFor()
    expect(await del.count()).toBe(0)
    expect(await page.locator('uni-toast[aria-live="polite"][role="status"]').count()).toBeGreaterThan(0)
  })
  it('整个过程没有页面错误', () => { expect(problems).toEqual([]) })
})
