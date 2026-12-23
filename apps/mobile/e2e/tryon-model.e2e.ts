import { launchBrowser } from './browser'
import { spawn, type ChildProcess } from 'node:child_process'
import { existsSync } from 'node:fs'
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
 * Inputs are the upstream example model photo (a synthetic person that ships with the Apache-2.0 code) and one of the project's sample garment
 * illustrations. Run `node tools/site/render-svg.mjs services/local-models/fashn-vton/evaluation/illustrations` once to create the garment image.
 */
const ENABLED = process.env.YIXU_E2E_MODEL === '1'
const MODEL_DIR = join(ROOT, 'services', 'local-models', 'fashn-vton')
const MODEL_PY = [join(MODEL_DIR, '.venv', 'Scripts', 'python.exe'), join(MODEL_DIR, '.venv', 'bin', 'python')].find(existsSync)
const PERSON = join(MODEL_DIR, 'evaluation', 'input-model.png')
const GARMENT = join(MODEL_DIR, 'evaluation', 'illustrations', 'knit.png')
const MODEL_PORT = 9101, API_PORT = 8043

let server: Server, browser: Browser, page: Page
const children: ChildProcess[] = []
const problems: string[] = []

const button = (text: string): Locator => page.locator('uni-button', { hasText: text })
const nav = (name: string): Locator => page.locator('.sidebar .nav-item', { hasText: name })
const field = (label: string): Locator => page.locator(`uni-input[aria-label="${label}"] input`)
const confirm = () => page.locator('.uni-modal__btn_primary').click()
const toast = (text: string) => page.getByText(text).first().waitFor({ state: 'visible', timeout: 15000 })

describe.skipIf(!ENABLED)('AI 试穿：真实浏览器 + 真实 API + 真实 worker + 真实本地模型', () => {
  beforeAll(async () => {
    for (const needed of [MODEL_PY, PERSON, GARMENT]) if (!needed || !existsSync(needed)) throw new Error(`Missing ${needed}. See the comment at the top of this file and services/local-models/fashn-vton/README.md.`)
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

  it('添加一件衣物（针织衫插画）', async () => {
    await nav('衣橱').click()
    const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.locator('uni-button.primary', { hasText: '添加衣物' }).click()])
    await chooser.setFiles(GARMENT)
    await page.getByText('这件衣服').waitFor()
    await field('衣物名称').fill('针织衫')
    await button('保存修改').click()
    await page.getByText('这件衣服').waitFor({ state: 'hidden' })
  })

  it('试衣间 → AI 试穿 → 添加本人照片，选衣物，勾选同意，生成', async () => {
    await nav('试衣间').click()
    await page.locator('.mode-tabs uni-button', { hasText: 'AI 试穿' }).click()
    await page.getByText('今天想试哪件？').waitFor()
    await button('添加本人照片').click()
    await page.getByText('请确认素材中的成年人已同意用于试穿').waitFor()
    const [chooser] = await Promise.all([page.waitForEvent('filechooser'), confirm()])
    await chooser.setFiles(PERSON)
    await page.getByText('我的试穿照片').first().waitFor()
    await page.locator('.fitting-item', { hasText: '针织衫' }).click()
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

  it('任务由 worker 交给真实模型，约半分钟内完成', async () => {
    const pill = page.locator('.job-row .pill').first()
    let text = ''
    for (let i = 0; i < 40; i++) {
      await button('刷新状态').click()
      await page.waitForTimeout(3000)
      text = (await pill.innerText().catch(() => '')).trim()
      if (text === '已完成' || text === '未完成') break
    }
    expect(text).toBe('已完成')
  })

  it('保存 / 查看：结果图是 576×864，标明“AI生成结果”，并能与原照片对比', async () => {
    await button('保存 / 查看').click()
    await page.getByText('AI生成结果 · 本机副本').waitFor({ timeout: 30000 })
    const size = await page.locator('.result-canvas img').first().evaluate((img: HTMLImageElement) => new Promise<[number, number]>((resolve) => {
      if (img.complete && img.naturalWidth) resolve([img.naturalWidth, img.naturalHeight]); else img.onload = () => resolve([img.naturalWidth, img.naturalHeight])
    }))
    expect(size).toEqual([576, 864])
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
