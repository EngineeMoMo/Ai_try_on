import { launchBrowser } from './browser'
import { spawn, spawnSync, type ChildProcess } from 'node:child_process'
import { createServer } from 'node:http'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { type Browser, type Locator, type Page } from 'playwright-core'
import { button as buttonOn, connect, nav } from './app'
import { PYTHON, ROOT, startServer, type Server } from './server'
import { paintedPng, photoOnFloor, solidPng } from './png'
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
const button = (text: string): Locator => buttonOn(page, text)
const mode = (name: string) => page.locator('.mode-tabs .tab', { hasText: name }).click()
const source = (name: string) => page.locator('.sources .chip', { hasText: name }).click()
const item = (name: string): Locator => page.locator('.fitting-item', { hasText: name })
const chosen = () => page.locator('.fitting-item[aria-pressed="true"]').allInnerTexts()
const status = (text: string) => page.locator('.job-row').first().locator('.pill', { hasText: text }).waitFor({ timeout: 15_000 })
const agree = () => page.locator('.uni-modal__btn_primary').click()
const until = async (check: () => boolean) => { for (let i = 0; i < 150 && !check(); i++) await new Promise((next) => setTimeout(next, 100)); expect(check()).toBe(true) }
const startWorker = () => spawn(PYTHON, ['-m', 'app.worker'], { cwd: join(ROOT, 'services/api'), stdio: 'ignore', windowsHide: true, env: { ...process.env, YIXU_DATA_DIR: server.dataDir, YIXU_ACCESS_TOKEN: server.token, YIXU_LOCAL_MODEL_URL: `http://127.0.0.1:${MODEL_PORT}`, PYTHONPATH: join(ROOT, 'services/api') } })
/** Press the button, agree, and return what the question said. */
async function generate(): Promise<string> {
  await button('生成试穿照片').click()
  await page.getByText('发送并生成').waitFor()
  const question = await page.locator('.uni-modal').innerText()
  await agree()
  await page.getByText('开始生成了').waitFor()
  return question
}
/** A picture that the model received, of the garment or of the person: its size, its corner and its middle. */
async function garmentPicture({ body }: { body: Buffer }, part = 'garment'): Promise<{ size: number[], corner: number[], chest: number[] }> {
  const from = body.indexOf('\r\n\r\n', body.indexOf(`name="${part}"`)) + 4
  return page.evaluate(async (data) => {
    const image = new Image(); image.src = `data:image/*;base64,${data}`; await image.decode()
    const canvas = document.createElement('canvas'); canvas.width = image.naturalWidth; canvas.height = image.naturalHeight
    const context = canvas.getContext('2d')!; context.drawImage(image, 0, 0)
    const at = (x: number, y: number) => [...context.getImageData(Math.floor(x * (canvas.width - 1)), Math.floor(y * (canvas.height - 1)), 1, 1).data].slice(0, 3)
    return { size: [canvas.width, canvas.height], corner: at(0, 0), chest: at(0.5, 0.45) }
  }, body.subarray(from, body.indexOf('\r\n--', from)).toString('base64'))
}
const pieces = () => page.locator('.try-on-piece .picked-name').allInnerTexts()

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
    { name: '针织衫', photo: paintedPng(90, 120, () => [210, 90, 90]) }, { name: '白衬衫', photo: photo([235, 235, 235]) }, { name: '牛仔裤', category: 'bottoms', photo: photo([60, 80, 140]) },
    { name: '连衣裙', category: 'one-pieces', photo: photo([120, 160, 120]) }, { name: '还没拍的裤子', category: 'bottoms' }, { name: '地板上的毛衣', photo: photoOnFloor(480, 640, [38, 120, 74]) },
  ], { person: photo([225, 200, 180]) })
  await connect(page, server.token)
  await page.locator('.profile-page .cell', { hasText: '照片试穿' }).getByText('可用', { exact: true }).waitFor({ timeout: 20_000 })
  await nav(page, '试衣间')
  await mode('AI 试穿')
  await page.getByText('上装下装可以一起试').waitFor()
})
afterAll(async () => { await browser?.close(); worker?.kill(); answers.forEach((answer) => answer()); model.closeAllConnections(); model.close(); server?.stop() })

describe('AI 试穿：上装和下装一次看整套', () => {
  it('同类的互相替换，上装和下装可以同时选，再点一下取消；连衣裙单独试', async () => {
    await item('针织衫').click(); await item('牛仔裤').click()
    expect(await chosen()).toEqual(['针织衫', '牛仔裤'])
    await item('白衬衫').click(); expect(await chosen()).toEqual(['白衬衫', '牛仔裤'])
    await item('连衣裙').click(); expect(await chosen()).toEqual(['连衣裙'])
    const bar = page.locator('.undo-bar', { hasText: '已换下上装和下装' })
    await bar.locator('.undo-button').click(); expect(await chosen()).toEqual(['白衬衫', '牛仔裤'])
    await item('连衣裙').click(); await bar.waitFor()
    await item('针织衫').click(); await item('牛仔裤').click(); await item('牛仔裤').click()
    expect(await chosen()).toEqual(['针织衫'])
  })

  it('其中一件没有照片时说清楚是哪一件，什么都不上传', async () => {
    await page.locator('.check-row', { hasText: '已同意用来试穿' }).click()
    await item('还没拍的裤子').click()
    await button('生成试穿照片').click()
    await page.getByText('「还没拍的裤子」还没有照片').first().waitFor()
    expect(calls).toHaveLength(0)
  })

  it('提交后先试下装，再在那张图上试上装；不按刷新也会自己变成已完成', async () => {
    await item('牛仔裤').click()
    expect(await generate()).toMatch(/上装和下装/)
    await status('处理中')
    expect(await page.locator('.job-row').first().innerText()).toContain('上装和下装')
    await page.locator('.canvas-state', { hasText: '正在生成' }).waitFor()
    await until(() => answers.length === 1); answers[0]!()
    await until(() => answers.length === 2); answers[1]!()
    await status('已完成')
    await page.locator('.canvas-state', { hasText: '试穿完成' }).waitFor()
    expect(calls.map((call) => call.category)).toEqual(['bottoms', 'tops'])
    expect(calls[1]!.body.includes(RESULTS.bottoms!)).toBe(true) // The second step starts from the picture of the first.
    expect(await page.locator('.canvas-state', { hasText: '正在生成' }).count()).toBe(0)
  })

  it('没有任务在处理时不再反复询问服务', async () => {
    const before = asked.length
    await page.waitForTimeout(4000)
    expect(asked.length).toBe(before)
  })

  it('结果可以保存到本机，保存的是第二步的图', async () => {
    await page.locator('.canvas-state uni-button', { hasText: '查看' }).click()
    await page.locator('.canvas-badge', { hasText: 'AI 生成，仅供参考' }).waitFor()
    const size = await page.locator('.result-canvas img[src^="blob:"]').evaluate(async (image: HTMLImageElement) => { await image.decode(); return [image.naturalWidth, image.naturalHeight] })
    expect(size).toEqual([60, 90])
    expect((await savedWardrobe(page)).media.filter((one) => one.kind === 'result')).toHaveLength(1)
    // The photo from before, as long as the picture is held down, or until the button is pressed again.
    const badge = () => page.locator('.canvas-badge').innerText(), canvas = (await page.locator('.result-canvas').boundingBox())!
    await page.mouse.move(canvas.x + canvas.width / 2, canvas.y + canvas.height / 2); await page.mouse.down()
    await expect.poll(badge).toBe('原照片')
    await page.mouse.up()
    await expect.poll(badge).toBe('AI 生成，仅供参考')
    await button('对比原照片').click()
    expect(await badge()).toBe('原照片')
    await button('再试一套').click()
    await page.locator('.canvas-badge', { hasText: '本人照片' }).waitFor()
  })
})

describe('AI 试穿：内置款式', () => {
  it('自己的裤子配内置的上装：图片铺在白底上交给模型，试过也不会混进自己的衣橱', async () => {
    answers = []; calls.length = 0
    const before = (await savedWardrobe(page)).garments.length
    await source('内置款式')
    await item('墨绿连帽卫衣').click()
    expect(await pieces()).toEqual(['墨绿连帽卫衣', '牛仔裤'])
    await generate()
    await until(() => answers.length === 1); answers[0]!()
    await until(() => answers.length === 2); answers[1]!()
    await status('已完成')
    expect(calls.map((call) => call.category)).toEqual(['bottoms', 'tops'])
    const pixels = await garmentPicture(calls[1]!)
    for (const value of pixels.corner) expect(value).toBeGreaterThan(245) // White paper, not black, under the transparent parts.
    expect(pixels.chest[1]!).toBeGreaterThan(pixels.chest[0]!) // And the green hoodie on it.
    expect((await savedWardrobe(page)).garments).toHaveLength(before)
    await source('我的衣服')
    await item('针织衫').click()
    expect(await chosen()).toEqual(['针织衫', '牛仔裤'])
  })
})

describe('AI 试穿：自己拍的照片只发送衣服，不带房间里的背景', () => {
  const knit = () => page.locator('.try-on-piece', { hasText: '地板上的毛衣' })
  const record = async () => (await savedWardrobe(page)).garments.find((g) => g.name === '地板上的毛衣')!
  const isWhite = (colour: number[]) => colour.every((value) => value > 245), isFloor = ([r, g, b]: number[]) => r! > 90 && r! > g! + 20 && g! > b! + 20

  it('选中后自动去掉背景，模型收到的是白底上的衣服', async () => {
    answers = []; calls.length = 0
    await item('针织衫').click(); await item('牛仔裤').click(); await item('地板上的毛衣').click()
    await knit().getByText('只发送衣服，不带背景').waitFor()
    expect((await record()).cutout).toMatchObject({ quality: 'good', enabled: true, tryOn: true, checked: false })
    expect(await generate()).not.toContain('原照片')
    await until(() => answers.length === 1); answers[0]!()
    await status('已完成')
    const picture = await garmentPicture(calls[0]!)
    expect(picture.size).toEqual([900, 1200])
    expect(isWhite(picture.corner)).toBe(true)
    expect(picture.chest[1]!).toBeGreaterThan(picture.chest[0]! + 40) // The green knit.
  })

  it('可以改用原照片：上传前写明带背景，模型收到的就是那张照片', async () => {
    answers = []; calls.length = 0
    await knit().locator('uni-button', { hasText: '改用原照片' }).click()
    await knit().getByText('背景可能会画到身上').waitFor()
    expect(await generate()).toContain('「地板上的毛衣」是带背景的原照片')
    await until(() => answers.length === 1); answers[0]!()
    await status('已完成')
    const picture = await garmentPicture(calls[0]!)
    expect(picture.size).toEqual([480, 640])
    expect(isFloor(picture.corner)).toBe(true)
  })

  it('这个选择会记住，只影响 AI 试穿：搭配时照样用抠图；随时可以改回来', async () => {
    expect((await record()).cutout).toMatchObject({ enabled: true, tryOn: false })
    await mode('搭配')
    await page.locator('.rack-item', { hasText: '地板上的毛衣' }).click()
    await page.locator('.stage .piece.cut').waitFor()
    await mode('AI 试穿')
    // What was picked for the try-on is still picked after a look at the stage.
    expect((await chosen()).join()).toContain('地板上的毛衣')
    await knit().locator('uni-button', { hasText: '改用抠图' }).click()
    await knit().getByText('只发送衣服，不带背景').waitFor()
    expect((await record()).cutout).toMatchObject({ enabled: true, tryOn: true })
  })

  it('抠不出来的照片照实说明，发送原照片', async () => {
    await item('针织衫').click()
    await page.locator('.try-on-piece', { hasText: '针织衫' }).getByText('背景没有去干净，先发送原照片').waitFor()
  })
})

describe('电脑上的任务程序中途被关掉', () => {
  it('任务自己变成“未完成”并说明原因，可以删除，也可以马上重新生成', async () => {
    answers = []
    expect(await chosen()).toEqual(['针织衫'])
    await page.locator('.check-row', { hasText: '已同意用来试穿' }).click() // Asked anew because the page was left in between.
    const before = await page.locator('.job-row').count()
    await generate()
    await until(() => answers.length === 1)
    worker.kill()
    await new Promise((done) => worker.once('exit', done))
    // The killed worker's claim on the job runs out after a minute; the test does not wait for it.
    const expire = spawnSync(PYTHON, ['-c', 'import sqlite3,sys; c=sqlite3.connect(sys.argv[1]); print(c.execute("UPDATE jobs SET lease_until=1 WHERE status=\'running\'").rowcount); c.commit()', join(server.dataDir, 'wardrobe.db')], { encoding: 'utf8' })
    expect(expire.stdout.trim(), expire.stderr).toBe('1')
    worker = startWorker()
    await status('未完成')
    expect(await page.locator('.job-row').first().innerText()).toContain('可以重新生成，不收费')
    await page.locator('.job-row').first().locator('uni-button[aria-label="删除这条记录"]').click(); await agree()
    await page.getByText('记录和图片已删除').waitFor()
    expect(await page.locator('.job-row').count()).toBe(before)
    answers = []
    await generate()
    await until(() => answers.length === 1); answers[0]!()
    await status('已完成')
  })

  it('整个过程没有页面错误、控制台错误或外部请求', () => { expect(problems).toEqual([]) })
})

describe('AI 试穿：人像 + 姿势 + 服饰，用示例模特', () => {
  const figure = (name: string): Locator => page.locator('.figure', { hasText: name })
  const pose = (name: string): Locator => page.locator('.pose', { hasText: name })
  const badge = () => page.locator('.canvas-badge').innerText()
  /** The size of the picture that fills the canvas. */
  const shown = () => page.locator('.canvas .canvas-fill img').evaluate(async (image: HTMLImageElement) => { await image.decode(); return [image.naturalWidth, image.naturalHeight] })

  it('人像一排是我自己和四位示例模特；有自己的照片时先选中自己', async () => {
    expect(await page.locator('.figure .strip-name').allInnerTexts()).toEqual(['我自己', '小安', '文静', '阿杰', '大伟'])
    expect(await page.locator('.figure[aria-pressed="true"] .strip-name').allInnerTexts()).toEqual(['我自己'])
    expect(await page.locator('.check-row').allInnerTexts()).toEqual(['照片里的人已同意用来试穿'])
  })

  it('选一位示例模特：画布换成她，写明不是真人，有四个姿势，不再问“照片里的人已同意”', async () => {
    await figure('小安').click()
    await page.locator('.canvas-badge', { hasText: '示例模特，不是真人' }).waitFor()
    expect(await page.locator('.pose .strip-name').allInnerTexts()).toEqual(['站立', '插兜', '走动', '侧身'])
    expect(await page.locator('.pose[aria-pressed="true"]').getAttribute('aria-label')).toBe('站立')
    // Who and which pose is chosen carries a tick on the picture: the frame around it cannot be seen on a dark page.
    expect(await page.locator('.figure:has(.chosen-mark) .strip-name').allInnerTexts()).toEqual(['小安'])
    expect(await page.locator('.pose:has(.chosen-mark) .strip-name').allInnerTexts()).toEqual(['站立'])
    expect(await page.locator('.check-row').count()).toBe(0)
    await expect.poll(shown).toEqual([704, 1056])
  })

  it('换姿势就是换一张图；生成前写明发送的是示例模特的照片，模型收到的就是那一张', async () => {
    answers = []; calls.length = 0
    await pose('插兜').click()
    expect(await page.locator('.pose[aria-pressed="true"]').getAttribute('aria-label')).toBe('插兜')
    expect(await page.locator('.pose:has(.chosen-mark) .strip-name').allInnerTexts()).toEqual(['插兜'])
    await source('内置款式')
    await item('墨绿连帽卫衣').click()
    expect(await pieces()).toEqual(['墨绿连帽卫衣'])
    const question = await generate()
    expect(question).toContain('示例模特“小安”的照片和「墨绿连帽卫衣」')
    expect(question).not.toContain('本人照片')
    await until(() => answers.length === 1); answers[0]!()
    await status('已完成')
    expect(calls.map((call) => call.category)).toEqual(['tops'])
    const person = await garmentPicture(calls[0]!, 'person')
    expect(person.size).toEqual([704, 1056])
    expect(Math.max(...person.corner) - Math.min(...person.corner)).toBeLessThan(24) // The grey wall of the studio, not white paper.
    expect(person.corner[0]!).toBeLessThan(235)
  })

  it('结果能和示例模特的那张图对比；再试一套，回到示例模特', async () => {
    await page.locator('.canvas-state uni-button', { hasText: '查看' }).click()
    await page.locator('.canvas-badge', { hasText: 'AI 生成，仅供参考' }).waitFor()
    await button('对比原照片').click()
    expect(await badge()).toBe('原照片')
    await expect.poll(shown).toEqual([704, 1056])
    await button('再试一套').click()
    await page.locator('.canvas-badge', { hasText: '示例模特，不是真人' }).waitFor()
  })

  it('选谁、哪个姿势，换到搭配再回来还在；选回我自己，照片和同意那一行都回来', async () => {
    await mode('搭配'); await mode('AI 试穿')
    expect(await page.locator('.figure[aria-pressed="true"] .strip-name').allInnerTexts()).toEqual(['小安'])
    expect(await page.locator('.pose[aria-pressed="true"]').getAttribute('aria-label')).toBe('插兜')
    await figure('我自己').click()
    await page.locator('.canvas-badge', { hasText: '本人照片' }).waitFor()
    expect(await page.locator('.check-row').allInnerTexts()).toEqual(['照片里的人已同意用来试穿'])
    expect(problems).toEqual([])
  })
})
