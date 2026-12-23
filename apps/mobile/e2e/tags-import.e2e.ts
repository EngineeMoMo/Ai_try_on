import { launchBrowser } from './browser'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { type Browser, type Locator, type Page } from 'playwright-core'
import { startServer, type Server } from './server'

/** Tags (edit, filter, batch) and importing a spreadsheet, in the real built app. */
const PORT = 8041
let server: Server, browser: Browser, page: Page
const problems: string[] = []
const dir = mkdtempSync(join(tmpdir(), 'yixu-csv-'))

const SHEET = [
  '名称,类别,颜色,季节,场景,标签,状态,清单,品牌,尺码,价格,收纳位置,喜欢,备注,商品链接,添加日期',
  '白衬衫,上装,白色,春/夏,通勤,基础款/面试,可穿,已有衣橱,Uniqlo,M,199,衣柜,是,,https://example.com/a,2025-03-01',
  '牛仔裤,下装,蓝色,春/秋,日常,基础款/周末,可穿,已有衣橱,,L,299,,,,,',
  '风衣,外套,米色,秋,出游,面试,可穿,想买清单,,,899,,,考虑中,,',
  '坏行,帽子,白色,,,,,,,,,,,,,',
  ',上装,,,,,,,,,,,,,,',
].join('\r\n')

const button = (text: string): Locator => page.locator('uni-button', { hasText: text })
const nav = (name: string) => page.locator('.sidebar .nav-item', { hasText: name })
const field = (label: string): Locator => page.locator(`uni-input[aria-label="${label}"] input`)
const cards = () => page.locator('.garment-card')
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
    await page.goto(server.base); await page.getByText('今天，穿喜欢的。').waitFor()
    await nav('衣橱').click()
    await button('导入表格').click()
    await page.getByText('从表格导入衣物').waitFor()
    await chooseFile(button('选择表格文件'), { name: '衣物.csv', mimeType: 'text/csv', buffer: Buffer.from('﻿' + SHEET, 'utf8') })
    await page.getByText('可导入 3 件').waitFor()
    expect(await page.getByText('有问题没导入 2').count()).toBe(1)
    await page.getByText('类别“帽子”不认识').waitFor()
    await page.getByText('名称是空的').waitFor()
    await page.getByText('第 5 行').first().waitFor()
    await button('导入 3 件').click()
    await page.getByText('已导入 3 件').waitFor()
    await button('完成').click()
    expect(await cards().count()).toBe(2) // 想买清单 holds the third
  })

  it('标签筛选：点标签只留下有它的；多个标签是“并且”；清除后恢复；搜索也能搜到标签', async () => {
    await tagChip('#基础款 2').waitFor()
    await tagChip('#基础款').click()
    expect(await cards().count()).toBe(2)
    await tagChip('#面试').click()
    await page.waitForFunction(() => document.querySelectorAll('.garment-card').length === 1)
    expect(await page.locator('.garment-card').first().innerText()).toContain('白衬衫')
    await tagChip('#周末').click() // 基础款 + 面试 + 周末: nobody has all three
    await page.getByText('没有找到这些衣服').waitFor()
    await button('清除标签筛选').click()
    expect(await cards().count()).toBe(2)
    await page.locator('input[aria-label="搜索衣橱"]').fill('周末')
    await page.waitForFunction(() => document.querySelectorAll('.garment-card').length === 1)
    await page.locator('input[aria-label="搜索衣橱"]').fill('')
    await page.waitForFunction(() => document.querySelectorAll('.garment-card').length === 2)
  })

  it('在衣物里改标签：新增、去掉，保存后筛选条跟着变；常用标签可以一键加上', async () => {
    await cards().filter({ hasText: '牛仔裤' }).locator('uni-button').first().click()
    await field('标签').waitFor()
    expect(await field('标签').inputValue()).toBe('基础款 周末')
    await page.locator('.tag-suggest uni-button', { hasText: '面试' }).click()
    await expect.poll(() => field('标签').inputValue()).toBe('基础款 周末 面试')
    await field('标签').fill('基础款 通勤出行 ，面试')
    await button('保存修改').click()
    await toast('衣物已保存')
    await tagChip('#通勤出行').waitFor()
    expect(await tagChip('#周末').count()).toBe(0) // its only garment dropped it
    await tagChip('#面试 2').waitFor()
  })

  it('标签太长或太多：不保存并说明', async () => {
    await cards().filter({ hasText: '白衬衫' }).locator('uni-button').first().click()
    await field('标签').fill('长'.repeat(30))
    await button('保存修改').click()
    await toast('太长')
    await page.waitForTimeout(2800) // let the first message go: a second one shown while it is still up does not replace its text
    await field('标签').fill(Array.from({ length: 12 }, (_, i) => `标${i}`).join(' '))
    await button('保存修改').click()
    await toast('最多10个标签')
    await page.keyboard.press('Escape')
  })

  it('批量：给选中的衣物加标签、再移除另一个标签', async () => {
    await button('多选 / 批量').click()
    await button('全选当前').click()
    await button('批量修改').click()
    await field('批量添加标签').fill('夏天 新标签')
    await page.locator('uni-button', { hasText: '基础款 · 2件' }).click() // remove 基础款 from both
    await button('应用到 2 件').click()
    await toast('已修改2件')
    await tagChip('#夏天 2').waitFor()
    expect(await tagChip('#基础款').count()).toBe(0)
  })

  it('导出的表格里有标签列；把导出的文件再导入，全部被识别为重复而跳过', async () => {
    await nav('我的').click()
    const [download] = await Promise.all([page.waitForEvent('download'), button('导出衣物清单').click()])
    const exported = join(dir, 'export.csv')
    await download.saveAs(exported)
    const text = readFileSync(exported, 'utf8')
    expect(text.split('\r\n')[0]).toContain('标签')
    expect(text).toContain('夏天/新标签')
    await button('从表格导入衣物').click()
    await chooseFile(button('选择表格文件'), exported)
    await page.getByText('跳过重复 3').waitFor() // two in the wardrobe and the wish-list coat
    expect(await page.getByText('可导入 0 件').count()).toBe(1)
    expect(await button('导入 0 件').count()).toBe(1)
    await page.keyboard.press('Escape')
  })

  it('撤销：导入后立刻撤销，只移除刚导入的', async () => {
    await nav('衣橱').click()
    await button('导入表格').click()
    const extra = '名称,类别\r\n临时衣物A,上装\r\n临时衣物B,下装\r\n'
    await chooseFile(button('选择表格文件'), { name: 'extra.csv', mimeType: 'text/csv', buffer: Buffer.from(extra, 'utf8') })
    await page.getByText('可导入 2 件').waitFor()
    await button('导入 2 件').click()
    await page.getByText('已导入 2 件').waitFor()
    await button('撤销这次导入').click()
    await toast('已撤销，移除了2件')
    await page.waitForFunction(() => document.querySelectorAll('.garment-card').length === 2)
  })

  it('Excel 在中文系统保存的 GBK 文件也能读', async () => {
    await button('导入表格').click()
    // "名称,类别\n白衫,上装" in GBK
    const gbk = Buffer.from([0xc3, 0xfb, 0xb3, 0xc6, 0x2c, 0xc0, 0xe0, 0xb1, 0xf0, 0x0a, 0xb0, 0xd7, 0xc9, 0xc0, 0x2c, 0xc9, 0xcf, 0xd7, 0xb0])
    await chooseFile(button('选择表格文件'), { name: 'gbk.csv', mimeType: 'text/csv', buffer: gbk })
    await page.getByText('编码 GBK').waitFor()
    await page.getByText('白衫').first().waitFor()
    await page.keyboard.press('Escape')
  })

  it('文件有问题：缺少名称列、引号坏掉、空文件，都给出能照着改的提示，不会导入', async () => {
    const attempts: Array<[string, string]> = [['类别,颜色\r\n上装,白色', '名称'], ['名称\r\n"没有闭合', '引号'], ['', '空']]
    for (const [text, words] of attempts) {
      await button('导入表格').click()
      await chooseFile(button('选择表格文件'), { name: 'bad.csv', mimeType: 'text/csv', buffer: Buffer.from(text, 'utf8') })
      await toast(words)
      expect(await page.getByText('可导入').count()).toBe(0)
      await page.keyboard.press('Escape')
    }
    expect(await cards().count()).toBe(2)
  })

  it('“下载导入模板”：文件里有列名和两件示例', async () => {
    await button('导入表格').click()
    const [download] = await Promise.all([page.waitForEvent('download'), button('下载导入模板').click()])
    const file = join(dir, 'template.csv')
    await download.saveAs(file)
    const text = readFileSync(file, 'utf8')
    expect(text).toContain('名称,类别,颜色')
    expect(text).toContain('示例：白衬衫')
    writeFileSync(join(dir, 'ok'), '')
    await page.keyboard.press('Escape')
  })

  it('整个过程没有页面错误、控制台错误或外部请求', () => { expect(problems).toEqual([]) })
})
