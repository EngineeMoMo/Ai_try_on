import { launchBrowser } from './browser'
import { spawn, type ChildProcess } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { type Browser, type Locator, type Page } from 'playwright-core'
import { PYTHON, ROOT, startServer, type Server } from './server'

/**
 * Opt-in: the whole app driven by a real browser against the real API, the real worker and the REAL local photo model (FASHN VTON v1.5 on the GPU).
 *
 *     YIXU_E2E_MODEL=1 npm run test:e2e --workspace @yixu/mobile -- e2e/tryon-model.e2e.ts
 *
 * Skipped unless YIXU_E2E_MODEL=1, because it needs the model environment in services/local-models/fashn-vton (weights, venv) and a GPU, and takes a minute.
 * Inputs are the upstream example model photo (a synthetic person that ships with the Apache-2.0 code), an own top photographed on a floor, and
 * built-in trousers; the two are tried on together.
 */
const ENABLED = process.env.YIXU_E2E_MODEL === '1'
const MODEL_DIR = join(ROOT, 'services', 'local-models', 'fashn-vton')
const MODEL_PY = [join(MODEL_DIR, '.venv', 'Scripts', 'python.exe'), join(MODEL_DIR, '.venv', 'bin', 'python')].find(existsSync)
const PERSON = join(MODEL_DIR, 'evaluation', 'input-model.png')
const KNIT = join(ROOT, 'apps', 'mobile', 'src', 'static', 'catalog', 'oat-knit.webp')
const MODEL_PORT = 9101, API_PORT = 8043

let server: Server, browser: Browser, page: Page
const children: ChildProcess[] = []
const problems: string[] = []

const button = (text: string): Locator => page.locator('uni-button', { hasText: text })
const nav = (name: string): Locator => page.locator('.main-nav .nav-item', { hasText: name })
const field = (label: string): Locator => page.locator(`uni-input[aria-label="${label}"] input`)
const confirm = () => page.locator('.uni-modal__btn_primary').click()
const toast = (text: string) => page.getByText(text).first().waitFor({ state: 'visible', timeout: 15000 })
/** One of the built-in knits lying on a floor of blue-green boards. Nothing else in this test has that colour, so it shows whether the floor got onto the person. */
async function knitOnFloor(): Promise<Buffer> {
  const url = await page.evaluate(async (knit) => {
    const canvas = document.createElement('canvas'); canvas.width = 900; canvas.height = 1200
    const context = canvas.getContext('2d')!; context.fillStyle = 'hsl(178 60% 18%)'; context.fillRect(0, 0, 900, 1200)
    for (let row = 0; row < 16; row++) for (let x = -(row % 3) * 110; x < 900; x += 330) {
      context.fillStyle = `hsl(178 55% ${31 + (row * 5 + x) % 9}%)`; context.fillRect(x, row * 76, 327, 73)
    }
    const image = new Image(); image.src = `data:image/webp;base64,${knit}`; await image.decode()
    const width = 480, height = width * image.naturalHeight / image.naturalWidth
    context.shadowColor = 'rgba(0, 0, 0, .4)'; context.shadowBlur = 16; context.shadowOffsetY = 6
    context.drawImage(image, 210, (1200 - height) / 2, width, height)
    const photo = context.getImageData(0, 0, 900, 1200) // The grain of a phone camera, always the same.
    for (let i = 0, seed = 7; i < photo.data.length; i += 4) {
      seed = (seed * 1664525 + 1013904223) % 4294967296
      for (let c = 0; c < 3; c++) photo.data[i + c]! += (seed / 4294967296 - 0.5) * 24
    }
    context.putImageData(photo, 0, 0)
    return canvas.toDataURL('image/png')
  }, readFileSync(KNIT).toString('base64'))
  return Buffer.from(url.slice(url.indexOf(',') + 1), 'base64')
}

describe.skipIf(!ENABLED)('AI 试穿：真实浏览器 + 真实 API + 真实 worker + 真实本地模型', () => {
  beforeAll(async () => {
    for (const needed of [MODEL_PY, PERSON]) if (!needed || !existsSync(needed)) throw new Error(`Missing ${needed}. See the comment at the top of this file and services/local-models/fashn-vton/README.md.`)
    const base = { ...process.env, YIXU_MODEL_PORT: String(MODEL_PORT) }
    children.push(spawn(MODEL_PY!, ['server.py'], { cwd: MODEL_DIR, env: base, stdio: 'ignore' }))
    server = await startServer(API_PORT, { YIXU_LOCAL_MODEL_URL: `http://127.0.0.1:${MODEL_PORT}` })
    // The worker is a separate process in real deployments; start one the same way, on the same data folder.
    children.push(spawn(PYTHON, ['-m', 'app.worker'], {
      cwd: join(ROOT, 'services', 'api'), stdio: 'ignore',
      env: { ...process.env, YIXU_DATA_DIR: server.dataDir, YIXU_ACCESS_TOKEN: server.token, YIXU_LOCAL_MODEL_URL: `http://127.0.0.1:${MODEL_PORT}`, PYTHONPATH: join(ROOT, 'services', 'api') },
    }))
    for (let i = 0; i < 180; i++) {
      try { if ((await (await fetch(`http://127.0.0.1:${MODEL_PORT}/health`)).json()).ready === true) break } catch { /* loading */ }
      await new Promise((r) => setTimeout(r, 1000))
    }
    browser = await launchBrowser()
    if (!browser) throw new Error('No Edge or Chrome found for end-to-end tests.')
    const context = await browser.newContext({ viewport: { width: 1280, height: 1000 } })
    page = await context.newPage()
    page.on('pageerror', (e) => problems.push(`pageerror: ${e.message}`))
    page.on('console', (m) => { if (m.type() === 'error') problems.push(`console: ${m.text()}`) })
    page.on('request', (r) => { if (!r.url().startsWith(server.base) && !/^(data|blob):/.test(r.url())) problems.push(`external request: ${r.url()}`) })
  })
  afterAll(async () => {
    await browser?.close()
    for (const child of children) child.kill()
    server?.stop()
  })

  it('在“我的”里连接服务：显示 1 项模型能力可用', async () => {
    await page.goto(server.base)
    await page.getByText('今天，穿喜欢的。').waitFor()
    await nav('我的').click()
    await field('试穿服务地址').fill(server.base)
    await field('服务访问口令').fill(server.token)
    await button('保存并检查连接').click()
    const note = page.locator('.connection-note')
    await note.waitFor({ timeout: 20000 })
    expect(await note.innerText()).toBe('服务已连接，当前1项模型能力可用。')
  })

  it('添加一件自己的上装（放在蓝绿色地板上拍的针织衫）', async () => {
    await nav('衣橱').click()
    const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.locator('uni-button.primary', { hasText: '添加衣物' }).click()])
    await chooser.setFiles({ name: 'knit.png', mimeType: 'image/png', buffer: await knitOnFloor() })
    await page.getByText('这件衣服').waitFor()
    await field('衣物名称').fill('针织衫')
    await button('保存修改').click()
    await page.getByText('这件衣服').waitFor({ state: 'hidden' })
  })

  it('试衣间 → AI 试穿 → 添加本人照片，选自己的上装和内置的西裤，勾选同意，生成', async () => {
    await nav('试衣间').click()
    await page.locator('.mode-tabs uni-button', { hasText: 'AI 试穿' }).click()
    await page.getByText('今天想试哪件？').waitFor()
    await button('添加本人照片').click()
    await page.getByText('请确认素材中的成年人已同意用于试穿').waitFor()
    const [chooser] = await Promise.all([page.waitForEvent('filechooser'), confirm()])
    await chooser.setFiles(PERSON)
    await page.getByText('我的试穿照片').first().waitFor()
    await page.locator('.fitting-item', { hasText: '针织衫' }).click()
    await page.locator('.pick-head uni-button', { hasText: '内置款式' }).click()
    await page.locator('.more-garments').click()
    await page.locator('.fitting-item', { hasText: '炭灰垂感西裤' }).click()
    const knit = page.locator('.try-on-piece', { hasText: '针织衫' }), trousers = page.locator('.try-on-piece', { hasText: '炭灰垂感西裤' })
    await knit.getByText('只发送衣服，不带背景。').waitFor()
    await trousers.getByText('内置款式，图里只有衣服。').waitFor()
    expect(await page.getByText('本人已同意使用这些素材进行试穿。').count()).toBe(1)
    expect(await page.getByText('同意将本次选中的素材交给').count()).toBe(0) // a local model is not a cloud service: no cloud consent box
    await button('生成照片试穿').click()
    await page.getByText('上传选中的试穿素材').waitFor()
    await confirm()
    await page.getByText('确认生成').waitFor({ timeout: 30000 })
    expect(await page.locator('.uni-modal').innerText()).toContain('无云端计费')
    await confirm()
    await toast('任务已提交')
  })

  it('任务由 worker 交给真实模型，先下装后上装，约一分钟；不按刷新，状态自己变成已完成', async () => {
    const row = page.locator('.job-row').first()
    expect(await row.innerText()).toContain('上装和下装')
    await row.locator('.pill', { hasText: /已完成|未完成/ }).waitFor({ timeout: 110_000 })
    expect((await row.locator('.pill').innerText()).trim()).toBe('已完成')
  })

  it('保存 / 查看：结果图是 576×864，地板没有画到身上，深色西裤上没有白条，标明“AI 生成结果”，并能与原照片对比', async () => {
    await button('保存 / 查看').click()
    await page.getByText('AI 生成结果，存在本机').waitFor({ timeout: 30000 })
    const result = await page.locator('.result-canvas img[src^="blob:"]').evaluate(async (img: HTMLImageElement) => {
      await img.decode()
      const canvas = document.createElement('canvas'), width = canvas.width = img.naturalWidth, height = canvas.height = img.naturalHeight
      const context = canvas.getContext('2d')!; context.drawImage(img, 0, 0)
      const leg = context.getImageData(Math.floor(width * 0.35), Math.floor(height * 0.62), Math.floor(width * 0.45), Math.floor(height * 0.36)).data
      let white = 0, floor = 0
      for (let i = 0; i < leg.length; i += 4) if (Math.min(leg[i]!, leg[i + 1]!, leg[i + 2]!) > 232) white++
      const all = context.getImageData(0, 0, width, height).data
      for (let i = 0; i < all.length; i += 4) if (Math.min(all[i + 1]!, all[i + 2]!) - all[i]! > 35) floor++
      return { size: [width, height], white, floor }
    })
    expect(result.size).toEqual([576, 864])
    // With a closely cropped picture of these trousers the model once drew the edge of the picture down this leg, about 3000 white pixels (see garment_page.py).
    expect(result.white).toBeLessThan(30)
    // With the whole photo instead of the cut-out, about 38000 pixels of the person take on the colour of the floor.
    expect(result.floor).toBeLessThan(500)
    await button('对比原照片').click()
    await page.getByText('生成时的本人素材').waitFor()
  })

  it('结果的本机副本可以删除，不影响服务端任务', async () => {
    await button('返回素材选择').click()
    await page.locator('.saved-result uni-button', { hasText: '删除' }).click() // not the job row's 删除任务
    await confirm()
    await toast('本机结果已删除')
    expect(await page.locator('.job-row').count()).toBe(1)
  })

  it('整个过程没有页面错误、控制台错误或外部请求', () => { expect(problems).toEqual([]) })
})
