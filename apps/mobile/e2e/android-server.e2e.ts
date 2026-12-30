/**
 * The Android app and a try-on server. The page of the app has an origin of its own, so the server is another origin for it: every
 * request is one the server has to allow (DEFAULT_ORIGINS in services/api/app/config.py), and one the page's rules have to let out
 * (Assets.java). Here the app on the device talks to the real API with the real worker, over HTTPS as a phone does; only the photo
 * model is a stand-in.
 *
 * Besides what e2e/android.ts says, this needs
 * - an emulator on which adb can be root (a plain "default" system image): the test server's certificate is signed by an authority
 *   that is made here for two days and put on the device for the time of the test. A package built for testing trusts such an
 *   authority; a normal package does not;
 * - openssl, as YIXU_OPENSSL or on the PATH (Git for Windows has one in mingw64\bin).
 * Without them the tests here are skipped, and say why.
 *
 * With a normal package (YIXU_ANDROID_NORMAL=1, see e2e/android.ts) one thing is asked instead: that it does not take the
 * authority that was put on the device by hand.
 */
import { execFileSync, spawn, type ChildProcess } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer, request as ask, type Server as Plain } from 'node:http'
import { createServer as createSecure, type Server as Secure } from 'node:https'
import { tmpdir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { type AndroidDevice, type Page } from 'playwright-core'
import { NORMAL, ORIGIN, SERIAL, adb, attach, freshApp, root } from './android'
import { button, field, nav, settings, started } from './app'
import { solidPng } from './png'
import { PYTHON, ROOT, startServer, type Server } from './server'
import { openWardrobe, savedWardrobe } from './wardrobe'
import { OLD_SERVER } from '../src/platform/shell'

const PORT = 8051, OLD_PORT = 8052, MODEL_PORT = 9103
/** The computer the emulator runs on, as the emulator's phone sees it. */
const HOST = '10.0.2.2', BASE = `https://${HOST}:${PORT + 400}`, OLD_BASE = `https://${HOST}:${OLD_PORT + 400}`, NOBODY = `https://${HOST}:8459`
const AUTHORITIES = '/data/misc/user/0/cacerts-added'
const RESULT = solidPng(60, 90, [200, 80, 80])
const sent: Array<{ category: string, bytes: number }> = []
const model = createServer(async (request, response) => {
  if (request.url === '/health') { response.setHeader('Content-Type', 'application/json'); response.end(JSON.stringify({ ready: true, modes: ['photo_tryon'] })); return }
  const parts: Buffer[] = []
  for await (const part of request) parts.push(part as Buffer)
  const body = Buffer.concat(parts)
  sent.push({ category: /name="category"\r\n\r\n([a-z-]+)/.exec(body.toString('latin1'))?.[1] ?? '', bytes: body.length })
  response.setHeader('Content-Type', 'image/png'); response.end(RESULT)
})

let server: Server | undefined, old: Server | undefined, worker: ChildProcess | undefined, device: AndroidDevice | undefined, page: Page
let work = '', authority = '', unavailable = ''
const FOR_TESTING = 'only with a package built for testing'
const fronts: Secure[] = [], problems: string[] = []

/** An authority and a certificate for HOST signed by it, both good for two days. Gives back the name under which Android files the authority. */
function certificates(folder: string): string {
  const openssl = (...args: string[]) => execFileSync(process.env.YIXU_OPENSSL || 'openssl', args, { cwd: folder, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, OPENSSL_CONF: join(folder, 'openssl.cnf') } })
  writeFileSync(join(folder, 'openssl.cnf'), '[req]\ndistinguished_name = name\nprompt = no\n[name]\nCN = unused\n')
  writeFileSync(join(folder, 'server.ext'), `subjectAltName = IP:${HOST}\nbasicConstraints = CA:FALSE\nkeyUsage = digitalSignature, keyEncipherment\nextendedKeyUsage = serverAuth\n`)
  openssl('req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', 'ca.key', '-out', 'ca.pem', '-days', '2', '-subj', '/CN=Yixu test authority', '-addext', 'basicConstraints=critical,CA:TRUE', '-addext', 'keyUsage=critical,keyCertSign')
  openssl('req', '-new', '-newkey', 'rsa:2048', '-nodes', '-keyout', 'server.key', '-out', 'server.csr', '-subj', `/CN=${HOST}`)
  openssl('x509', '-req', '-in', 'server.csr', '-CA', 'ca.pem', '-CAkey', 'ca.key', '-CAcreateserial', '-out', 'server.pem', '-days', '2', '-extfile', 'server.ext')
  return openssl('x509', '-in', 'ca.pem', '-noout', '-subject_hash_old').trim()
}
/** What stands in front of a server on the internet: it speaks HTTPS and hands every request on unchanged. */
function front(port: number, to: number, key: Buffer, cert: Buffer): Promise<Secure> {
  const secure = createSecure({ key, cert }, (request, response) => {
    const onward = ask({ host: '127.0.0.1', port: to, method: request.method, path: request.url, headers: request.headers }, (answer) => { response.writeHead(answer.statusCode ?? 502, answer.headers); answer.pipe(response) })
    onward.on('error', () => response.destroy())
    request.pipe(onward)
  })
  return new Promise((ready, fail) => { secure.once('error', fail); secure.listen(port, '127.0.0.1', () => ready(secure)) })
}
const listening = (one: Plain, port: number) => new Promise<void>((ready, fail) => { one.once('error', fail); one.listen(port, '127.0.0.1', ready) })
const connection = () => page.locator('.connection')
async function connectTo(base: string, token: string): Promise<string> {
  await field(page, '试穿服务地址').fill(base)
  await field(page, '服务访问口令').fill(token)
  await button(page, '保存并连接').click()
  await button(page, '保存并连接').waitFor({ timeout: 40_000 }) // back from "连接中"
  await connection().waitFor()
  return (await connection().innerText()).trim()
}

describe.skipIf(!SERIAL)('安卓应用：连上试穿服务', () => {
  beforeAll(async () => {
    if (!(await root(true))) { unavailable = 'adb cannot be root on this device, so the test authority cannot be put on it. Use an emulator with a "default" system image.'; return }
    work = mkdtempSync(join(tmpdir(), 'yixu-android-tls-'))
    try { authority = certificates(work) } catch (error) { unavailable = `openssl did not make the test certificates (${String(error).split('\n')[0]}). Set YIXU_OPENSSL to an openssl program.`; return }
    const key = readFileSync(join(work, 'server.key')), cert = readFileSync(join(work, 'server.pem'))
    await listening(model, MODEL_PORT)
    server = await startServer(PORT, { YIXU_LOCAL_MODEL_URL: `http://127.0.0.1:${MODEL_PORT}` })
    worker = spawn(PYTHON, ['-m', 'app.worker'], { cwd: join(ROOT, 'services/api'), stdio: 'ignore', windowsHide: true, env: { ...process.env, YIXU_DATA_DIR: server.dataDir, YIXU_ACCESS_TOKEN: server.token, YIXU_LOCAL_MODEL_URL: `http://127.0.0.1:${MODEL_PORT}`, PYTHONPATH: join(ROOT, 'services/api') } })
    // A server as it was before there was an Android app: it answers the pages it serves itself and the development server, nobody else.
    old = await startServer(OLD_PORT, { YIXU_ALLOWED_ORIGINS: 'http://localhost:5173,http://127.0.0.1:5173' })
    fronts.push(await front(PORT + 400, PORT, key, cert), await front(OLD_PORT + 400, OLD_PORT, key, cert))
    adb('shell', `mkdir -p ${AUTHORITIES}`)
    adb('push', join(work, 'ca.pem'), `${AUTHORITIES}/${authority}.0`)
    adb('shell', `chown system:system ${AUTHORITIES} ${AUTHORITIES}/${authority}.0 && chmod 755 ${AUTHORITIES} && chmod 644 ${AUTHORITIES}/${authority}.0 && restorecon -R ${AUTHORITIES}`)
    freshApp()
    ;({ device, page } = await attach(problems, [BASE, OLD_BASE, NOBODY]))
    page.setDefaultTimeout(20_000)
    await started(page)
  }, 180_000)
  afterAll(async () => {
    await device?.close()
    if (authority) { try { adb('shell', `rm -f ${AUTHORITIES}/${authority}.0`) } catch { /* the device is gone */ } }
    await root(false).catch(() => false)
    worker?.kill()
    for (const one of fronts) { one.closeAllConnections(); one.close() }
    model.closeAllConnections(); model.close()
    server?.stop(); old?.stop()
    if (work && dirname(resolve(work)).toLowerCase() === resolve(tmpdir()).toLowerCase() && basename(work).startsWith('yixu-android-tls-')) rmSync(work, { recursive: true, force: true })
  }, 60_000)

  it('一个还不认识安卓应用的服务：说的是服务要更新，不是连不上', async (test) => {
    if (unavailable || NORMAL) test.skip(unavailable || FOR_TESTING)
    await nav(page, '我的')
    await settings(page, '试穿服务')
    expect(await connectTo(OLD_BASE, old!.token)).toBe(OLD_SERVER)
    // An address where nothing answers is another matter, and is not blamed on the server's age.
    const nobody = await connectTo(NOBODY, old!.token)
    expect(nobody).not.toBe('')
    expect(nobody).not.toContain('已连接')
    expect(nobody).not.toBe(OLD_SERVER)
  })

  it('认识这个应用的服务：连上了，照片试穿可用', async (test) => {
    if (unavailable || NORMAL) test.skip(unavailable || FOR_TESTING)
    problems.length = 0 // What the two refusals above left in the page's log is expected.
    await openWardrobe(page, ORIGIN, [{ name: '针织衫', photo: solidPng(90, 120, [210, 90, 90]) }, { name: '牛仔裤', category: 'bottoms', photo: solidPng(90, 120, [60, 80, 140]) }], { person: solidPng(90, 120, [225, 200, 180]) })
    await nav(page, '我的')
    await settings(page, '试穿服务')
    expect(await connectTo(BASE, server!.token)).toBe('已连接')
    await page.locator('.profile-page .cell', { hasText: '照片试穿' }).getByText('可用', { exact: true }).waitFor({ timeout: 20_000 })
    // The token went to the server as a header that the page set itself; nothing is kept in a cookie.
    expect(await page.evaluate(() => document.cookie)).toBe('')
  })

  it('AI 试穿走完整一遍：照片传上去，结果取回来，显示在页面里并存在手机上', async (test) => {
    if (unavailable || NORMAL) test.skip(unavailable || FOR_TESTING)
    await page.goBack()
    await nav(page, '试衣间')
    await page.locator('.mode-tabs .tab', { hasText: 'AI 试穿' }).click()
    await page.getByText('上装下装可以一起试').waitFor()
    // The person here has a photo of their own, so that is who is dressed, not one of the sample models.
    expect((await page.locator('.figure:has(.chosen-mark)').innerText()).trim()).toBe('我自己')
    await page.locator('.fitting-item', { hasText: '针织衫' }).click()
    await page.locator('.check-row', { hasText: '已同意用来试穿' }).click()
    await button(page, '生成试穿照片').click()
    await page.getByText('发送并生成').waitFor()
    await page.locator('.uni-modal__btn_primary').click()
    await page.getByText('开始生成了').waitFor()
    await page.locator('.job-row').first().locator('.pill', { hasText: '已完成' }).waitFor({ timeout: 60_000 })
    await page.locator('.canvas-state', { hasText: '试穿完成' }).waitFor()
    expect(sent.map((one) => one.category)).toEqual(['tops'])
    expect(sent[0]!.bytes).toBeGreaterThan(500) // the person's photo and the garment's
    await page.locator('.canvas-state uni-button', { hasText: '查看' }).click()
    await page.locator('.canvas-badge', { hasText: 'AI 生成，仅供参考' }).waitFor()
    const size = await page.locator('.result-canvas img[src^="blob:"]').evaluate(async (image: HTMLImageElement) => { await image.decode(); return [image.naturalWidth, image.naturalHeight] })
    expect(size).toEqual([60, 90])
    expect((await savedWardrobe(page)).media.filter((one) => one.kind === 'result')).toHaveLength(1)
  })

  it('正式的安装包不认手机上另装的证书：连不上，也不说成是服务太旧', async (test) => {
    if (unavailable || !NORMAL) test.skip(unavailable || 'only with a normal package (YIXU_ANDROID_NORMAL=1)')
    await nav(page, '我的')
    await settings(page, '试穿服务')
    const answer = await connectTo(BASE, server!.token)
    expect(answer).not.toBe('')
    expect(answer).not.toContain('已连接')
    expect(answer).not.toBe(OLD_SERVER)
  })

  it('页面只和自己的包、和它连的服务说话，一路没有出错', (test) => {
    if (unavailable || NORMAL) test.skip(unavailable || FOR_TESTING)
    expect(problems).toEqual([])
  })
})
