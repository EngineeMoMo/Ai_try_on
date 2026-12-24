import { launchBrowser } from './browser'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { type Browser, type Locator, type Page } from 'playwright-core'
import { button as buttonOn, closeSheet, edit, field as fieldOn, nav, settings, sheet, started } from './app'
import { startServer, type Server } from './server'

/** Tags (edit, filter, batch) and importing a spreadsheet, in the real built app. */
const PORT = 8041
let server: Server, browser: Browser, page: Page
const problems: string[] = []
const dir = mkdtempSync(join(tmpdir(), 'yixu-csv-'))

const SHEET = [
  '名称,类别,颜色,季节,场合,标签,状态,清单,品牌,尺码,价格,收纳位置,喜欢,备注,商品链接,添加日期',
  '白衬衫,上装,白色,春/夏,通勤,基础款/面试,可穿,已有衣橱,Uniqlo,M,199,衣柜,是,,https://example.com/a,2025-03-01',
  '牛仔裤,下装,蓝色,春/秋,日常,基础款/周末,可穿,已有衣橱,,L,299,,,,,',
  '风衣,外套,米色,秋,出游,面试,可穿,想买清单,,,899,,,考虑中,,',
  '坏行,帽子,白色,,,,,,,,,,,,,',
  ',上装,,,,,,,,,,,,,,',
].join('\r\n')

const button = (text: string): Locator => buttonOn(page, text)
const field = (label: string): Locator => fieldOn(page, label)
const cards = () => page.locator('.garment-card')
/** Choosing by tag is part of the filter. */
const openFilter = async () => { await page.locator('.finder-button', { hasText: '筛选' }).click(); await sheet(page, '筛选').waitFor() }
const see = async (count: number) => { await page.locator('.modal-footer .primary', { hasText: `看 ${count} 件` }).click(); await page.locator('.modal-backdrop').waitFor({ state: 'detached' }) }
const openImport = async () => { await page.locator('uni-button[aria-label="添加衣服"]').click(); await page.locator('.pop-item', { hasText: '导入表格' }).click(); await sheet(page, '导入表格').waitFor() }
const tagChip = (text: string): Locator => page.locator('.tag-chips uni-button', { hasText: text })
const toast = (text: string) => page.getByText(text).first().waitFor({ state: 'visible', timeout: 10000 })

async function chooseFile(opener: Locator, file: string | { name: string, mimeType: string, buffer: Buffer }) {
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), opener.click()])
  await chooser.setFiles(file)
}

beforeAll(async () => {
  server = await startServer(PORT)
  browser = await launchBrowser()
  if (!browser) throw new Error('No Edge or Chrome found for end-to-end tests.')
  const context = await browser.newContext({ viewport: { width: 1280, height: 1000 }, acceptDownloads: true })
  page = await context.newPage()
  page.on('pageerror', (e) => problems.push(`pageerror: ${e.message}`))
  page.on('console', (m) => { if (m.type() === 'error') problems.push(`console: ${m.text()}`) })
  page.on('request', (r) => { if (!r.url().startsWith(server.base) && !/^(data|blob):/.test(r.url())) problems.push(`external request: ${r.url()}`) })
})
afterAll(async () => { await browser?.close(); server?.stop() })

describe('从表格导入', () => {
  it('选择文件 → 预览（可导入 3，有问题 2，原因说清楚）→ 导入', async () => {
    await page.goto(server.base); await started(page)
    await nav(page, '衣橱')
    await openImport()
    await chooseFile(button('选择文件'), { name: '衣服.csv', mimeType: 'text/csv', buffer: Buffer.from('﻿' + SHEET, 'utf8') })
    await page.getByText('可以导入 3').waitFor()
    expect(await page.getByText('有问题 2').count()).toBe(1)
    await page.getByText('类别“帽子”不认识').waitFor()
    await page.getByText('名称是空的').waitFor()
    await page.getByText('第 5 行').first().waitFor()
    await button('导入 3 件').click()
    await page.getByText('已导入 3 件').waitFor()
    await button('完成').click()
    expect(await cards().count()).toBe(2) // The third is on the wish list.
  })

  it('标签筛选：点标签只留下有它的；多个标签是“并且”；清除后恢复；搜索也能搜到标签', async () => {
    await openFilter()
    await tagChip('基础款 2').waitFor()
    await tagChip('基础款').click()
    await see(2)
    expect(await cards().count()).toBe(2)
    await openFilter()
    await tagChip('面试').click()
    await see(1)
    expect(await page.locator('.garment-card .garment-name').allInnerTexts()).toEqual(['白衬衫'])
    await openFilter()
    await tagChip('周末').click() // 基础款 + 面试 + 周末: nobody has all three
    await see(0)
    await page.getByText('没有找到').waitFor()
    await page.locator('.active-filters uni-button[aria-label="去掉“周末”"]').click()
    expect(await cards().count()).toBe(1)
    await page.locator('.active-filters uni-button[aria-label="去掉“面试”"]').click()
    expect(await cards().count()).toBe(2)
    await page.locator('input[aria-label="搜索衣橱"]').fill('周末')
    await page.waitForFunction(() => document.querySelectorAll('.garment-card').length === 1)
    await page.locator('input[aria-label="搜索衣橱"]').fill('')
    await page.waitForFunction(() => document.querySelectorAll('.garment-card').length === 2)
  })

  it('在衣服里改标签：新增、去掉，保存后筛选跟着变；常用标签可以一键加上', async () => {
    await edit(page, cards().filter({ hasText: '牛仔裤' }))
    expect(await field('标签').inputValue()).toBe('基础款 周末')
    await page.locator('.tag-suggest uni-button', { hasText: '面试' }).click()
    await expect.poll(() => field('标签').inputValue()).toBe('基础款 周末 面试')
    await field('标签').fill('基础款 通勤出行 ，面试')
    await button('保存').click()
    await toast('已保存')
    await openFilter()
    await tagChip('通勤出行').waitFor()
    expect(await tagChip('周末').count()).toBe(0) // its only garment dropped it
    await tagChip('面试 2').waitFor()
    await button('重置').click()
    await see(2)
  })

  it('标签太长或太多：不保存并说明', async () => {
    await edit(page, cards().filter({ hasText: '白衬衫' }))
    await field('标签').fill('长'.repeat(30))
    await button('保存').click()
    await toast('太长')
    await page.waitForTimeout(2800) // let the first message go: a second one shown while it is still up does not replace its text
    await field('标签').fill(Array.from({ length: 12 }, (_, i) => `标${i}`).join(' '))
    await button('保存').click()
    await toast('最多10个标签')
    await page.keyboard.press('Escape')
    await page.locator('.uni-modal__btn_primary', { hasText: '放弃' }).click() // Something was typed, so it asks.
    await page.locator('.modal-backdrop').waitFor({ state: 'detached' })
  })

  it('批量：给选中的衣服加标签、再去掉另一个标签', async () => {
    await page.locator('.finder uni-button', { hasText: '选择' }).click()
    await button('全选').click()
    await button('批量修改').click()
    await field('批量添加标签').fill('夏天 新标签')
    await page.locator('[aria-label="要移除的标签"] uni-button', { hasText: '基础款 2' }).click() // remove 基础款 from both
    await button('修改 2 件').click()
    await toast('已修改 2 件')
    await openFilter()
    await tagChip('夏天 2').waitFor()
    expect(await tagChip('基础款').count()).toBe(0)
    await see(2)
  })

  it('导出的表格里有标签列；把导出的文件再导入，全部被识别为重复而跳过', async () => {
    await settings(page, '备份与导出')
    const [download] = await Promise.all([page.waitForEvent('download'), button('导出表格').click()])
    const exported = join(dir, 'export.csv')
    await download.saveAs(exported)
    const text = readFileSync(exported, 'utf8')
    expect(text.split('\r\n')[0]).toContain('标签')
    expect(text).toContain('夏天/新标签')
    await button('导入表格').click()
    await chooseFile(button('选择文件'), exported)
    await page.getByText('跳过重复 3').waitFor() // two in the wardrobe and the wish-list coat
    expect(await page.getByText('可以导入 0').count()).toBe(1)
    expect(await button('导入 0 件').count()).toBe(1)
    await closeSheet(page)
  })

  it('撤销：导入后立刻撤销，只移除刚导入的', async () => {
    await nav(page, '衣橱')
    await openImport()
    const extra = '名称,类别\r\n临时A,上装\r\n临时B,下装\r\n'
    await chooseFile(button('选择文件'), { name: 'extra.csv', mimeType: 'text/csv', buffer: Buffer.from(extra, 'utf8') })
    await page.getByText('可以导入 2').waitFor()
    await button('导入 2 件').click()
    await page.getByText('已导入 2 件').waitFor()
    await button('撤销导入').click()
    await toast('已撤销，移除了 2 件')
    await page.waitForFunction(() => document.querySelectorAll('.garment-card').length === 2)
  })

  it('Excel 在中文系统保存的 GBK 文件也能读', async () => {
    await openImport()
    // "名称,类别\n白衫,上装" in GBK
    const gbk = Buffer.from([0xc3, 0xfb, 0xb3, 0xc6, 0x2c, 0xc0, 0xe0, 0xb1, 0xf0, 0x0a, 0xb0, 0xd7, 0xc9, 0xc0, 0x2c, 0xc9, 0xcf, 0xd7, 0xb0])
    await chooseFile(button('选择文件'), { name: 'gbk.csv', mimeType: 'text/csv', buffer: gbk })
    await page.getByText('gbk.csv，1 行，GBK').waitFor()
    await page.getByText('白衫').first().waitFor()
    await closeSheet(page)
  })

  it('文件有问题：缺少名称列、引号坏掉、空文件，都给出能照着改的提示，不会导入', async () => {
    const attempts: Array<[string, string]> = [['类别,颜色\r\n上装,白色', '名称'], ['名称\r\n"没有闭合', '引号'], ['', '空']]
    for (const [text, words] of attempts) {
      await openImport()
      await chooseFile(button('选择文件'), { name: 'bad.csv', mimeType: 'text/csv', buffer: Buffer.from(text, 'utf8') })
      await page.locator('uni-toast', { hasText: words }).waitFor()
      expect(await page.getByText('可以导入').count()).toBe(0)
      await closeSheet(page)
    }
    expect(await cards().count()).toBe(2)
  })

  it('“下载模板”：文件里有列名和两件示例', async () => {
    await openImport()
    const [download] = await Promise.all([page.waitForEvent('download'), button('下载模板').click()])
    const file = join(dir, 'template.csv')
    await download.saveAs(file)
    const text = readFileSync(file, 'utf8')
    expect(text).toContain('名称,类别,颜色')
    expect(text).toContain('示例：白衬衫')
    writeFileSync(join(dir, 'ok'), '')
    await closeSheet(page)
  })

  it('整个过程没有页面错误、控制台错误或外部请求', () => { expect(problems).toEqual([]) })
})
