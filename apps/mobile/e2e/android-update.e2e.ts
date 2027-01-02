/**
 * The Android app brings itself up to date (apps/android-shell/java/.../Update.java). GitHub is played by a server on this computer: it has
 * what tools/android/publish-apk.py would have put there, and it can be slow, break off or answer with something else. The package is a
 * real one, and the phone's own installer puts it in the place of the app.
 *
 * Besides what e2e/android.ts and e2e/authority.ts say, this needs a newer package, built for testing like the one on the device:
 *     python tools/android/build-apk.py --debuggable --version-name 9.9.9 --version-code 99999
 * A normal package asks nobody but GitHub. That is all that is looked at with one (YIXU_ANDROID_NORMAL=1), and it costs one question there.
 */
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { type IncomingHttpHeaders } from 'node:http'
import { createServer, type Server } from 'node:https'
import { createServer as listen } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { crc32, deflateRawSync } from 'node:zlib'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { type AndroidDevice, type Page } from 'playwright-core'
import { NORMAL, ORIGIN, PACKAGE, SERIAL, WINDOW, adb, attach, freshApp, inFront, onScreen, press, root, sha256, sleep, until, updatesFrom } from './android'
import { formatBytes } from '../src/domain/mediaAudit'
import { nav, settings, started, still } from './app'
import { Authority, HOST } from './authority'
import { misfits } from './fits'
import { solidPng } from './png'
import { PYTHON, ROOT } from './server'
import { openWardrobe } from './wardrobe'

const NEWER = join(ROOT, 'artifacts', 'android', 'yixu-9.9.9-debug.apk'), FOR_TESTING = 'only with a package built for testing'
/** One port per device, so that two can be tested at the same time. */
const PORT = 8460 + Math.floor(Number(/\d+$/.exec(SERIAL)?.[0] ?? 0) % 100 / 2)

let authority: Authority | undefined, github: Server | undefined, device: AndroidDevice | undefined, page: Page, unavailable = '', work = ''
const problems: string[] = []

/** What the server says it has, and how it behaves. */
let offered: Record<string, unknown> | number = 404, content = Buffer.alloc(0), breaksAfter = 0, silent = false
/** How many questions are still answered before GitHub says that there were too many, and after how many bytes the next archives break off. Archives are not counted. */
let allowance = Infinity, broken: number[] = []
const asked: Array<{ path: string, range: [number, number] | null, headers: IncomingHttpHeaders }> = []
const git = (bytes: Buffer) => createHash('sha1').update(`blob ${bytes.length}\0`).update(bytes).digest('hex')
/** A package as latest.json describes it. */
const offer = (bytes: Buffer, more: Record<string, unknown> = {}) => { content = bytes; offered = { package: PACKAGE, version: '9.9.9', code: 99999, android: 29, size: bytes.length, blob: git(bytes), sha256: sha256(bytes), certificate, commit: '0'.repeat(40), notes: ['第一条改动', '第二条改动'], ...more } }
/** The archive that GitHub makes of the branch: its files in the order of their names, each behind a head of its own. */
const archive = () => Buffer.concat(Object.entries({ 'README.md': Buffer.from('# 衣序\n'), 'latest.json': Buffer.from(JSON.stringify(offered)), 'yixu-9.9.9.apk': content }).flatMap(([name, bytes]) => {
  const title = Buffer.from(`Ai_try_on-android-package/${name}`), packed = deflateRawSync(bytes), head = Buffer.alloc(30)
  head.writeUInt32LE(0x04034b50, 0); head.writeUInt16LE(20, 4); head.writeUInt16LE(8, 8); head.writeUInt32LE(crc32(bytes), 14); head.writeUInt32LE(packed.length, 18); head.writeUInt32LE(bytes.length, 22); head.writeUInt16LE(title.length, 26)
  return [head, title, packed]
}))
let certificate = '', newer = Buffer.alloc(0), stranger = Buffer.alloc(0), installed = ''

/** The same package signed by somebody else, and the certificate of the real one: both with the tools that build-apk.py uses. */
const SIGN = `
import re, subprocess, sys
from importlib.util import module_from_spec, spec_from_file_location
from pathlib import Path
specification = spec_from_file_location('build_apk', sys.argv[1]); tool = module_from_spec(specification); specification.loader.exec_module(tool)
package, folder = Path(sys.argv[2]), Path(sys.argv[3])
jdk, sdk = tool.Jdk(), tool.Sdk(tool.ROOT / '.cache' / 'android' / 'sdk')
store, password = tool.signing_key(jdk, folder, True)
signer = [str(jdk.java), '-jar', str(sdk.apksigner)]
subprocess.run(signer + ['sign', '--ks', str(store), '--ks-key-alias', tool.KEY_ALIAS, '--ks-pass', f'file:{password}', '--min-sdk-version', '29', '--out', str(folder / 'stranger.apk'), str(package)], check=True, capture_output=True)
said = subprocess.run(signer + ['verify', '--print-certs', str(package)], check=True, capture_output=True, text=True).stdout
print('certificate', re.search(r'certificate SHA-256 digest: ([0-9a-f]{64})', said).group(1))
`

/** Has the app ask this computer in the place of GitHub, and starts it: with what it found and fetched before, or as if there had been nothing. Only a package built for testing heeds the file. */
function begin(anew = false): void {
  adb('shell', 'am', 'force-stop', PACKAGE)
  if (anew) adb('shell', `run-as ${PACKAGE} rm -rf cache/update`)
  asked.length = 0
  updatesFrom(`https://${HOST}:${PORT}`)
  adb('shell', 'am', 'start', '-W', '-n', WINDOW)
}
const about = () => page.locator('.app-update'), notice = () => page.locator('.update-banner')
const version = () => adb('shell', 'dumpsys', 'package', PACKAGE).match(/versionName=(\S+)/)?.[1]
/** As if the app had last looked on another day: the next start of the page looks again. */
const nextDay = async () => { await page.evaluate(() => localStorage.removeItem('yixu:update-looked')); await page.reload(); await started(page) }
const pieces = () => asked.filter((one) => one.range)
/** How many bytes of the package were asked for. What had come of a piece when its connection broke counts once. */
function fetched(): number {
  const firsts = new Map<number, number>()
  for (const { range } of pieces()) { const piece = Math.floor(range![0] / (512 * 1024)); firsts.set(piece, Math.min(firsts.get(piece) ?? Infinity, range![0])) }
  return [...firsts].reduce((sum, [piece, from]) => sum + Math.min((piece + 1) * 512 * 1024, content.length) - from, 0)
}
/** The test's tool lets go of the page: while it looks into one, Chrome keeps the phone's screen on. */
const letGo = async () => { await device!.close(); await sleep(1000) }
const lookInto = async () => { ({ device, page } = await attach(problems)); page.setDefaultTimeout(20_000) }
/** Whether the app's window keeps the phone's screen on, once the tool has let go. */
const lit = () => /\bfl=([^\n]*)/.exec(adb('shell', 'dumpsys', 'window', 'windows').split(/^ *Window #/m).find((one) => one.split('\n')[0]!.includes(WINDOW)) ?? '')![1]!.includes('KEEP_SCREEN_ON')
/** What the app keeps of a newer version. */
const keeps = () => adb('shell', `run-as ${PACKAGE} ls cache/update`).split(/\s+/).filter(Boolean)
/** How the app says it stands with the newer version, and how many bytes of it it has. */
const state = () => page.evaluate(() => JSON.parse((window as unknown as { YixuShell: { updateState(): string } }).YixuShell.updateState()) as { at: string, loaded: number })
const at = async () => (await state()).at, loaded = async () => (await state()).loaded
/** The button with just these words. */
const button = (at: Page, words: string | RegExp) => at.locator('.app-update uni-button').filter({ hasText: typeof words === 'string' ? new RegExp(`^${words}$`) : words })
const look = () => button(page, '检查更新').click()
const installer = () => /packageinstaller/i.test(inFront())
/** The button that says yes in a window of the phone: “Settings”, “Update”, “Open”. */
const yes = (part: ReturnType<typeof onScreen>[number]) => /:id\/button1$/.test(part.id)
/** The installer first makes its own copy of the package. Only then does it ask, and only then does it heed a key. */
const question = () => until('the question of the phone’s installer', () => installer() && onScreen().some(yes), 30_000)
const appInFront = () => until('the app in front', () => inFront().includes(PACKAGE)).catch((late: Error) => { throw new Error(`${late.message}. In front is ${inFront()}`) })
/** When the phone asks, the person says no this time. Between its windows the installer has none for a moment. */
const notNow = async () => { if (inFront().includes(PACKAGE)) return; await question(); adb('shell', 'input', 'keyevent', 'KEYCODE_BACK'); await appInFront() }
/** The newer version found, and its button there. */
const findIt = async () => { await settings(page, '关于衣序'); await look(); await button(page, '更新').waitFor() }
/** The phone's installer and its settings without the windows that something broken off has left: they would lie under the new ones. */
const tidy = () => { for (const name of ['com.android.packageinstaller', 'com.google.android.packageinstaller', 'com.android.settings']) adb('shell', 'am', 'force-stop', name) }
/** The app as it is after the phone was off. */
async function restart(anew = false): Promise<void> {
  await device!.close(); begin(anew); await lookInto(); await started(page)
}

describe.skipIf(!SERIAL)('安卓应用：更新自己', () => {
  beforeAll(async () => {
    if (NORMAL) { freshApp(); ({ device, page } = await attach(problems)); await started(page); return }
    if (!existsSync(NEWER)) { unavailable = `there is no ${NEWER}. Build it with: python tools/android/build-apk.py --debuggable --version-name 9.9.9 --version-code 99999`; return }
    work = mkdtempSync(join(tmpdir(), 'yixu-android-update-'))
    certificate = /certificate (\w+)/.exec(execFileSync(PYTHON, ['-c', SIGN, join(ROOT, 'tools/android/build-apk.py'), NEWER, work], { encoding: 'utf8', env: { ...process.env, PYTHONUTF8: '1' } }))![1]!
    newer = readFileSync(NEWER); stranger = readFileSync(join(work, 'stranger.apk'))
    installed = version()!
    adb('pull', adb('shell', 'pm', 'path', PACKAGE).trim().replace(/^package:/, ''), join(work, 'before.apk'))
    authority = await Authority.trusted()
    unavailable = authority.unavailable
    if (unavailable) return
    github = createServer({ key: authority.key, cert: authority.cert }, (request, response) => {
      const given = /^bytes=(\d+)-(\d+)$/.exec(request.headers.range ?? ''), range: [number, number] | null = given ? [Number(given[1]), Number(given[2])] : null
      asked.push({ path: request.url ?? '', range, headers: request.headers })
      if (silent) { request.socket.destroy(); return }
      if (request.url === '/archive') {
        if (typeof offered === 'number') { response.writeHead(404); response.end(); return }
        const bytes = archive(), until = broken.shift()
        response.writeHead(200, { 'Content-Type': 'application/zip' })
        if (until) response.write(bytes.subarray(0, until), () => setTimeout(() => request.socket.destroy(), 100)); else response.end(bytes)
      } else if (allowance-- <= 0) {
        setTimeout(() => { response.writeHead(403, { 'X-RateLimit-Remaining': '0' }); response.end('{"message":"API rate limit exceeded"}') }, range ? 1000 : 0)
      } else if (request.url === '/contents/latest.json?ref=android-package') {
        if (typeof offered === 'number') { response.writeHead(offered); response.end('{"message":"no"}') } else { response.writeHead(200, { 'Content-Type': 'application/vnd.github.raw+json' }); response.end(JSON.stringify(offered)) }
      } else if (typeof offered !== 'number' && request.url === `/git/blobs/${String(offered.blob)}` && range) {
        const part = content.subarray(range[0], range[1] + 1)
        response.writeHead(206, { 'Content-Type': 'text/plain; charset=utf-8', 'Content-Range': `bytes ${range[0]}-${range[1]}/*`, 'Content-Length': part.length })
        if (breaksAfter && part.length > breaksAfter) response.write(part.subarray(0, breaksAfter), () => setTimeout(() => request.socket.destroy(), 100))
        else setTimeout(() => response.end(part), 300)
      } else { response.writeHead(404); response.end() }
    })
    await new Promise<void>((ready, fail) => { github!.once('error', fail); github!.listen(PORT, '127.0.0.1', ready) })
    offer(newer, { version: installed, code: 1 })
    // As on a phone where the app never installed anything.
    adb('shell', 'appops', 'set', PACKAGE, 'REQUEST_INSTALL_PACKAGES', 'default')
    tidy(); freshApp(); begin()
    ;({ device, page } = await attach(problems))
    page.setDefaultTimeout(20_000)
    await started(page)
  }, 180_000)
  afterAll(async () => {
    await device?.close()
    github?.closeAllConnections(); github?.close()
    if (github) tidy()
    if (work && existsSync(join(work, 'before.apk'))) {
      // The app that was there before. A package built for testing may go back to a smaller version.
      try { adb('install', '-r', '-d', join(work, 'before.apk')) } catch { adb('uninstall', PACKAGE); adb('install', join(work, 'before.apk')) }
    }
    await authority?.forget()
    if (work) rmSync(work, { recursive: true, force: true })
  }, 120_000)

  it('没有更新的版本：说已经是最新的；问的时候不说这是哪部手机，也不问别处', async (test) => {
    if (unavailable || NORMAL) test.skip(unavailable || FOR_TESTING)
    await until('the look of the day', () => asked.length > 0)
    await settings(page, '关于衣序')
    await about().getByText(`版本 ${installed}`).waitFor()
    await look()
    await about().getByText('已经是最新版本').waitFor()
    expect(await notice().count()).toBe(0)
    expect(asked.map((one) => one.path)).toEqual(['/contents/latest.json?ref=android-package', '/contents/latest.json?ref=android-package'])
    for (const { headers } of asked) expect(headers).toEqual({ 'accept': 'application/vnd.github.raw+json', 'user-agent': 'Yixu', 'host': `${HOST}:${PORT}`, 'connection': expect.any(String), 'accept-encoding': 'identity' })
  })

  it('查不到的时候说为什么：没发布过、查得太多、连不上、不是给这个包的、手机太旧', async (test) => {
    if (unavailable || NORMAL) test.skip(unavailable || FOR_TESTING)
    const answer = async (words: string) => { await look(); await about().locator('.error').getByText(words).waitFor() }
    offered = 404; await answer('没有找到发布的安装包。')
    offered = 403; await answer('GitHub 说查得太多了，过一小时再试。')
    offer(newer, { certificate: 'f'.repeat(64) }); await answer('这个安装包不是从衣序的 GitHub 页面来的，不能在这里更新。')
    offer(newer, { package: 'com.example.other' }); await answer('这个安装包不是从衣序的 GitHub 页面来的，不能在这里更新。')
    offer(newer, { blob: '../../../user' }); await answer('下载的安装包不对，已经删掉了。请再试一次。') // Not what latest.json looks like.
    silent = true; await answer('连不上 GitHub，查不到有没有新版本。'); silent = false
    offer(newer, { android: 99 }); await answer('这个新版本要更新的安卓系统，这台手机装不了。')
    expect(await about().getByText('有新版本').count()).toBe(0) // Nothing is offered that this phone cannot take.
    offer(newer, { code: 1, android: 99 }); await look(); await about().getByText('已经是最新版本').waitFor()
    expect(pieces()).toEqual([])
    // Each time it was the second way's turn as well, but for where GitHub had said clearly that there is nothing.
    expect(asked.filter((one) => one.path === '/archive')).toHaveLength(2)
  })

  it('打开应用就知道有新版本，一天只问一次；“稍后”以后不再提示，“我的”里还看得到', async (test) => {
    if (unavailable || NORMAL) test.skip(unavailable || FOR_TESTING)
    offer(newer); await restart(); asked.length = 0
    await nextDay()
    await notice().getByText('有新版本 9.9.9').waitFor()
    await page.reload(); await started(page); await notice().waitFor(); await sleep(4000)
    expect(asked).toHaveLength(1)
    await notice().locator('uni-button', { hasText: '稍后' }).click()
    await notice().waitFor({ state: 'detached' })
    await page.reload(); await started(page)
    await nav(page, '我的')
    await page.locator('.profile-list .cell', { hasText: '关于衣序' }).getByText('有新版本').waitFor()
    expect(await notice().count()).toBe(0)
    await settings(page, '关于衣序')
    expect(await about().locator('.change').allInnerTexts()).toEqual(['第一条改动', '第二条改动'])
    await about().getByText(`现在是 ${installed}，要下载 ${(newer.length / 1024 / 1024).toFixed(1)} MB。`).waitFor()
    await still(page)
    expect(await misfits(page)).toEqual([])
  })

  it('别人签名的包、传坏了的包：下载完一查就扔掉，不交给手机安装', async (test) => {
    if (unavailable || NORMAL) test.skip(unavailable || FOR_TESTING)
    const damaged = Buffer.from(newer); damaged[damaged.length >> 1]! ^= 1
    for (const [bytes, more] of [[stranger, {}], [damaged, { sha256: sha256(newer) }], [newer, { code: 99998 }]] as const) {
      offer(bytes, more); asked.length = 0
      await button(page, /更新|再试一次/).click()
      // The first time the app still knows of the package from before, and that one is gone here: it is told so, and asks anew.
      if (bytes === stranger) { await about().getByText('没有找到发布的安装包。').waitFor(); await button(page, '再试一次').click() }
      await about().getByText('下载的安装包不对，已经删掉了。').waitFor({ timeout: 60_000 })
      expect(pieces().length).toBeGreaterThanOrEqual(Math.ceil(bytes.length / (512 * 1024)))
      expect(inFront()).toContain(PACKAGE)
      expect(adb('shell', `run-as ${PACKAGE} ls cache/out`).trim()).toBe('')
      expect(keeps()).toEqual(['latest.json'])
    }
  })

  it('下载到一半断了：说没有下载完；再试一次接着下，断断续续也下得完，已经有的不重下', async (test) => {
    if (unavailable || NORMAL) test.skip(unavailable || FOR_TESTING)
    offer(newer); asked.length = 0; breaksAfter = 100_000
    await button(page, '再试一次').click()
    await about().locator('.coming').waitFor()
    await until('something to come', () => pieces().length >= 4)
    silent = true
    await about().getByText('没有下载完').waitFor({ timeout: 60_000 })
    await about().locator('uni-button', { hasText: '用浏览器下载' }).waitFor()
    const got = await loaded()
    expect(got).toBeGreaterThan(0)
    asked.length = 0; silent = false; breaksAfter = 300_000
    await button(page, '再试一次').click()
    await until('the installer of the phone', installer, 60_000)
    // Every byte that is still missing is asked for; what came before the break is not.
    expect(fetched()).toBe(newer.length - got)
    for (const { headers } of pieces()) expect(headers['accept-encoding']).toBe('identity')
  })

  it('下载的时候屏幕不会自己关；离开应用，手机断了它的网：先等着，回来自己接着下，不说出了错', async (test) => {
    if (unavailable || NORMAL) test.skip(unavailable || FOR_TESTING)
    offer(newer); await notNow(); await restart(true); await findIt()
    await letGo(); expect(lit()).toBe(false); await lookInto()
    breaksAfter = 100_000; asked.length = 0
    await button(page, '更新').click()
    await until('something to come', async () => await loaded() > 300_000, 30_000)
    // From here on without the tool, as on anybody's phone. What Chrome asks for because of it would stay with the window for good once the app was left and came back.
    await letGo(); expect(lit()).toBe(true)
    // A phone with Android 15 or later cuts the app off a few seconds after it was left. Here the other side does that, for all phones.
    adb('shell', 'input', 'keyevent', 'KEYCODE_HOME')
    await until('another window in front', () => !inFront().includes(PACKAGE))
    silent = true
    for (let last = -1, since = Date.now(); Date.now() - since < 5000; await sleep(200)) if (asked.length !== last) { last = asked.length; since = Date.now() }
    silent = false; breaksAfter = 0; asked.length = 0
    await sleep(3000)
    expect(asked).toEqual([]) // It does not go on trying while nobody sees it.
    adb('shell', 'am', 'start', '-W', '-n', WINDOW); await appInFront()
    await until('the next piece', () => pieces().length > 0) // By itself: nobody tapped anything.
    await until('the installer of the phone', installer, 60_000)
    expect(fetched()).toBeLessThan(newer.length - 300_000)
    await notNow(); expect(lit()).toBe(false)
    await lookInto(); expect([await at(), await about().locator('.error').count()]).toEqual(['ready', 0])
  })

  it('下载到一半关掉应用：再打开马上提示，不用先问 GitHub，接着下；下好了没装，下次打开也不用重下', async (test) => {
    if (unavailable || NORMAL) test.skip(unavailable || FOR_TESTING)
    // Another version than the one that was put off, or there would be no notice.
    offer(newer, { version: '9.9.10' })
    await notNow(); await restart(true); await findIt()
    breaksAfter = 100_000
    await button(page, '更新').click()
    await until('a part of it', async () => await loaded() > 700_000, 30_000)
    await restart()
    await notice().getByText('有新版本 9.9.10').waitFor({ timeout: 3000 })
    await settings(page, '关于衣序')
    const got = await loaded()
    expect(got).toBeGreaterThan(700_000)
    await about().getByText(`现在是 ${installed}，还要下载 ${formatBytes(newer.length - got)}。`).waitFor()
    await sleep(4000); expect(asked).toEqual([]) // By then it would have looked by itself.
    breaksAfter = 0
    await button(page, '更新').click()
    await until('the installer of the phone', installer, 60_000)
    expect(fetched()).toBe(newer.length - got)
    await notNow(); await restart()
    await notice().waitFor({ timeout: 3000 }); await settings(page, '关于衣序')
    await about().getByText(`现在是 ${installed}，已经下载好了。`).waitFor()
    await button(page, '安装').click()
    await until('the installer of the phone', installer, 30_000)
    expect(asked).toEqual([])
  })

  it('手机把缓存清掉了：说要重新下载，再点一下就从头下', async (test) => {
    if (unavailable || NORMAL) test.skip(unavailable || FOR_TESTING)
    await notNow()
    adb('shell', `run-as ${PACKAGE} sh -c 'rm -rf cache/out/* cache/update'`)
    await button(page, '安装').click()
    await about().getByText(`现在是 ${installed}，要下载 ${formatBytes(newer.length)}。`).waitFor()
    await button(page, '更新').click()
    await until('the installer of the phone', installer, 60_000)
    expect(fetched()).toBe(newer.length)
  })

  it('GitHub 说查得太多的时候走另一条路：从整个分支的压缩包里查、从里面取，断了再来，不算两遍', async (test) => {
    if (unavailable || NORMAL) test.skip(unavailable || FOR_TESTING)
    offer(newer); await notNow(); breaksAfter = 0; allowance = 0
    await restart(true); await findIt()
    expect(asked.map((one) => one.path)).toEqual(['/contents/latest.json?ref=android-package', '/archive'])
    // A few pieces come the first way, and then there were too many questions. The archive breaks off once.
    allowance = 3; broken = [1_500_000]; asked.length = 0
    await button(page, '更新').click()
    await until('the installer of the phone', installer, 60_000)
    expect(asked.filter((one) => one.path === '/archive')).toHaveLength(2)
    expect(await loaded()).toBe(newer.length)
    allowance = Infinity
  })

  it('手机自己的安装窗口：不装就退回来，再点“安装”不用重下；第一次要先允许；装好以后是新版本，衣橱还在', async (test) => {
    if (unavailable || NORMAL) test.skip(unavailable || FOR_TESTING)
    await notNow(); await button(page, '安装').waitFor()
    await openWardrobe(page, ORIGIN, [{ name: '更新以前的白衬衫', photo: solidPng(60, 80, [240, 240, 236]) }])
    asked.length = 0
    await settings(page, '关于衣序'); await button(page, '安装').click()
    await until('the installer of the phone', installer)
    expect(asked).toEqual([])
    // “This source is not allowed to install”: the button leads to the switch for this app.
    await press('the way to the settings', yes)
    await press('the switch for this app', (part) => part.switch)
    // On newer phones the question follows by itself, on older ones when the settings are left.
    for (let n = 0; n < 12 && !installer(); n++) await sleep(250)
    if (!installer()) adb('shell', 'input', 'keyevent', 'KEYCODE_BACK')
    await question()
    await press('the button that installs', (part) => yes(part) && /update|install/i.test(part.text))
    await until('the newer version', () => version() === '9.9.9', 60_000)
    await press('the button that opens it', (part) => /^open$/i.test(part.text), 60_000)
    await until('the app in front again', () => inFront().includes(PACKAGE))
    await device!.close()
    ;({ device, page } = await attach(problems)); await started(page)
    await nav(page, '衣橱')
    await page.locator('.garment-card', { hasText: '更新以前的白衬衫' }).waitFor()
    // What was kept for the update has served its purpose.
    expect([await notice().count(), keeps()]).toEqual([0, []])
    await settings(page, '关于衣序')
    await about().getByText('版本 9.9.9').waitFor()
  })

  it('正式的包只问 GitHub：叫它去问别处的那个文件，它不看', async (test) => {
    if (!NORMAL) test.skip('only with a normal package (YIXU_ANDROID_NORMAL=1)')
    const own = `/data/data/${PACKAGE}`, place = `https://${HOST}:${PORT}`
    let knocks = 0
    const other = listen((socket) => { knocks++; socket.destroy() })
    await new Promise<void>((ready, fail) => { other.once('error', fail); other.listen(PORT, '127.0.0.1', ready) })
    await device!.close(); adb('shell', 'am', 'force-stop', PACKAGE)
    try {
      // Only root can put a file among those of a normal package.
      if (!(await root(true))) test.skip('adb cannot be root on this device')
      adb('shell', `mkdir -p ${own}/files && (echo ${place}; echo ${place}/archive) > ${own}/files/update-from.txt && chown -R $(stat -c %u:%g ${own}) ${own}/files && restorecon -R ${own}/files`)
      adb('shell', 'am', 'start', '-W', '-n', WINDOW)
      ;({ device, page } = await attach(problems)); page.setDefaultTimeout(20_000); await started(page)
      await settings(page, '关于衣序'); await about().getByText(`版本 ${version()}`).waitFor(); await look()
      await until('an answer from GitHub', async () => !['', 'looking'].includes(await at()), 90_000)
      expect(adb('shell', 'cat', `${own}/files/update-from.txt`)).toContain(place)
      expect(knocks).toBe(0)
    } finally { other.close(); await root(false) }
  })

  it('页面自己没有向别处要过东西，一路没有出错', (test) => {
    if (unavailable) test.skip(unavailable)
    expect(problems).toEqual([])
  })
})
