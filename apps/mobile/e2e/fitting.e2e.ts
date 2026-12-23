import { launchBrowser } from './browser'
import { spawn, spawnSync, type ChildProcess } from 'node:child_process'
import { createServer } from 'node:http'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { type Browser, type Locator, type Page } from 'playwright-core'
import { PYTHON, ROOT, startServer, type Server } from './server'
import { solidPng } from './png'
import { openWardrobe, savedWardrobe } from './wardrobe'

/** AI try-on in the real app with the real API and the real worker. Only the photo model is a stand-in that answers when the test lets it. */
const PORT = 8045, MODEL_PORT = 9102
const RESULTS: Record<string, Buffer> = { bottoms: solidPng(60, 90, [40, 60, 120]), tops: solidPng(60, 90, [200, 80, 80]) }
const calls: Array<{ category: string, body: Buffer }> = []
let answers: Array<() => void> = []
const model = createServer(async (request, response) => {
  if (request.url === '/health') { response.setHeader('Content-Type', 'application/json'); response.end(JSON.stringify({ ready: true, modes: ['photo_tryon'] })); return }
  const parts: Buffer[] = []
  for await (const part of request) parts.push(part as Buffer)
  const body = Buffer.concat(parts), category = /name="category"\r\n\r\n([a-z-]+)/.exec(body.toString('latin1'))?.[1] ?? ''
  calls.push({ category, body })
  await new Promise<void>((answer) => { answers.push(answer) })
  response.setHeader('Content-Type', 'image/png'); response.end(RESULTS[category])
})

let server: Server, browser: Browser, page: Page, worker: ChildProcess
const problems: string[] = [], asked: number[] = []
const button = (text: string): Locator => page.locator('uni-button', { hasText: text })
const nav = (name: string): Locator => page.locator('.sidebar .nav-item', { hasText: name })
const item = (name: string): Locator => page.locator('.fitting-item', { hasText: name })
const chosen = () => page.locator('.fitting-item[aria-pressed="true"]').allInnerTexts()
const status = (text: string) => page.locator('.job-row').first().locator('.pill', { hasText: text }).waitFor({ timeout: 15_000 })
const agree = () => page.locator('.uni-modal__btn_primary').click()
const until = async (check: () => boolean) => { for (let i = 0; i < 150 && !check(); i++) await new Promise((next) => setTimeout(next, 100)); expect(check()).toBe(true) }
const startWorker = () => spawn(PYTHON, ['-m', 'app.worker'], { cwd: join(ROOT, 'services/api'), stdio: 'ignore', windowsHide: true, env: { ...process.env, YIXU_DATA_DIR: server.dataDir, YIXU_ACCESS_TOKEN: server.token, YIXU_LOCAL_MODEL_URL: `http://127.0.0.1:${MODEL_PORT}`, PYTHONPATH: join(ROOT, 'services/api') } })
async function generate(): Promise<string> {
  await button('生成照片试穿').click()
  await page.getByText('上传选中的试穿素材').waitFor(); await agree()
  await page.getByText('无云端计费').waitFor()
  const question = await page.locator('.uni-modal').innerText()
  await agree()
  await page.getByText('任务已提交，状态会自动更新').waitFor()
  return question
}

beforeAll(async () => {
  await new Promise<void>((ready, fail) => { model.once('error', fail); model.listen(MODEL_PORT, '127.0.0.1', ready) })
  server = await startServer(PORT, { YIXU_LOCAL_MODEL_URL: `http://127.0.0.1:${MODEL_PORT}` })
  worker = startWorker()
  browser = await launchBrowser()
  page = await (await browser.newContext({ viewport: { width: 1280, height: 1000 } })).newPage()
  page.setDefaultTimeout(15_000)
  page.on('pageerror', (e) => problems.push(`pageerror: ${e.message}`))
  page.on('console', (m) => { if (m.type() === 'error') problems.push(`console: ${m.text()}`) })
  page.on('request', (r) => {
    if (!r.url().startsWith(server.base) && !/^(data|blob):/.test(r.url())) problems.push(`external request: ${r.url()}`)
    if (r.url() === `${server.base}/api/jobs` && r.method() === 'GET') asked.push(Date.now())
  })
  const photo = (color: [number, number, number]) => solidPng(90, 120, color)
  await openWardrobe(page, server.base, [
    { name: '针织衫', photo: photo([210, 90, 90]) }, { name: '白衬衫', photo: photo([235, 235, 235]) }, { name: '牛仔裤', category: 'bottoms', photo: photo([60, 80, 140]) },
    { name: '连衣裙', category: 'one-pieces', photo: photo([120, 160, 120]) }, { name: '还没拍的裤子', category: 'bottoms' },
  ], { person: photo([225, 200, 180]) })
  await nav('我的').click()
  await page.locator('uni-input[aria-label="试穿服务地址"] input').fill(server.base)
  await page.locator('uni-input[aria-label="服务访问口令"] input').fill(server.token)
  await button('保存并检查连接').click()
  await page.getByText('当前1项模型能力可用').waitFor({ timeout: 20_000 })
  await nav('试衣间').click()
  await page.locator('.mode-tabs uni-button', { hasText: 'AI 试穿' }).click()
  await page.getByText('可以同时选一件上装和一件下装').waitFor()
})
afterAll(async () => { await browser?.close(); worker?.kill(); answers.forEach((answer) => answer()); model.closeAllConnections(); model.close(); server?.stop() })

describe('AI 试穿：上装和下装一次看整套', () => {
  it('同类的互相替换，上装和下装可以同时选，再点一下取消；连衣裙单独试', async () => {
    await item('针织衫').click(); await item('牛仔裤').click()
    expect(await chosen()).toEqual(['针织衫', '牛仔裤'])
    await item('白衬衫').click(); expect(await chosen()).toEqual(['白衬衫', '牛仔裤'])
    await item('连衣裙').click(); expect(await chosen()).toEqual(['连衣裙'])
    await item('针织衫').click(); await item('牛仔裤').click(); await item('牛仔裤').click()
    expect(await chosen()).toEqual(['针织衫'])
  })

  it('其中一件没有照片时说清楚是哪一件，什么都不上传', async () => {
    await page.locator('.check-row', { hasText: '本人已同意' }).click()
    await item('还没拍的裤子').click()
    await button('生成照片试穿').click()
    await page.getByText('「还没拍的裤子」还没有照片，先在衣橱里补一张。').waitFor()
    expect(calls).toHaveLength(0)
  })

  it('提交后先试下装，再在那张图上试上装；不按“刷新状态”也会自己变成已完成', async () => {
    await item('牛仔裤').click()
    expect(await generate()).toContain('上装和下装先后生成')
    await status('处理中')
    expect(await page.locator('.job-row').first().innerText()).toContain('上装和下装')
    await page.getByText('正在处理，状态会自动更新').waitFor()
    await until(() => answers.length === 1); answers[0]!()
    await until(() => answers.length === 2); answers[1]!()
    await status('已完成')
    await page.getByText('试穿完成，可以在下方的试穿记录里查看').waitFor()
    expect(calls.map((call) => call.category)).toEqual(['bottoms', 'tops'])
    expect(calls[1]!.body.includes(RESULTS.bottoms!)).toBe(true) // The second step starts from the picture of the first.
    expect(await page.getByText('正在处理，状态会自动更新').count()).toBe(0)
  })

  it('没有任务在处理时不再反复询问服务', async () => {
    const before = asked.length
    await page.waitForTimeout(4000)
    expect(asked.length).toBe(before)
  })

  it('结果可以保存到本机，保存的是第二步的图', async () => {
    await button('保存 / 查看').click()
    await page.getByText('AI生成结果 · 本机副本').waitFor()
    const size = await page.locator('.result-canvas img').first().evaluate(async (image: HTMLImageElement) => { await image.decode(); return [image.naturalWidth, image.naturalHeight] })
    expect(size).toEqual([60, 90])
    expect((await savedWardrobe(page)).media.filter((one) => one.kind === 'result')).toHaveLength(1)
    await button('返回素材选择').click()
  })
})

describe('电脑上的任务程序中途被关掉', () => {
  it('任务自己变成“未完成”并说明原因，可以删除，也可以马上重新生成', async () => {
    answers = []
    await item('牛仔裤').click() // Only the knit top is left.
    await generate()
    await until(() => answers.length === 1)
    worker.kill()
    await new Promise((done) => worker.once('exit', done))
    // The killed worker's claim on the job runs out after a minute; the test does not wait for it.
    const expire = spawnSync(PYTHON, ['-c', 'import sqlite3,sys; c=sqlite3.connect(sys.argv[1]); print(c.execute("UPDATE jobs SET lease_until=1 WHERE status=\'running\'").rowcount); c.commit()', join(server.dataDir, 'wardrobe.db')], { encoding: 'utf8' })
    expect(expire.stdout.trim(), expire.stderr).toBe('1')
    worker = startWorker()
    await status('未完成')
    expect(await page.locator('.job-row').first().innerText()).toContain('本地模型不收费，可以重新生成')
    await page.getByText('试穿没有完成，原因写在下方的试穿记录里').waitFor()
    await page.locator('.job-row').first().locator('uni-button', { hasText: '删除任务' }).click(); await agree()
    await page.getByText('任务及无引用素材已删除').waitFor()
    expect(await page.locator('.job-row').count()).toBe(1)
    answers = []
    await generate()
    await until(() => answers.length === 1); answers[0]!()
    await status('已完成')
  })

  it('整个过程没有页面错误、控制台错误或外部请求', () => { expect(problems).toEqual([]) })
})
