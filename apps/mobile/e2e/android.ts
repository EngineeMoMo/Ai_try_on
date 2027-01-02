/**
 * The Android app (apps/android-shell) on a device or an emulator, driven through adb. The tests that use this are not part of the
 * usual run: they run only when YIXU_ANDROID names the device as `adb devices` lists it. YIXU_ADB is adb when that is not on the
 * PATH, ANDROID_ADB_SERVER_PORT its server when that is not the usual one, YIXU_ANDROID_PACKAGE the app's name when it was built
 * under another one. The package on the device has to be one built with `tools/android/build-apk.py --debuggable`: only into such a
 * package can a test look. tools/android/emulator.py starts a test phone and prints these settings.
 *
 * YIXU_ANDROID_NORMAL=1 says that the package on the device is a normal one, not one built for testing. Into the page of such a
 * package a test can look only on an emulator, whose Android is itself a build for testing; and what needs a look into the app's
 * own files, or a certificate authority put on the device by hand, is left out then.
 *
 * The app's data on that device is cleared, and so is what the app saved to the photos and downloads: use a test device.
 */
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { _android as android, type AndroidDevice, type Page } from 'playwright-core'

export const SERIAL = process.env.YIXU_ANDROID ?? '', ADB = process.env.YIXU_ADB || 'adb', PACKAGE = process.env.YIXU_ANDROID_PACKAGE || 'io.github.engineemomo.yixu'
export const NORMAL = process.env.YIXU_ANDROID_NORMAL === '1'
export const WINDOW = `${PACKAGE}/io.github.engineemomo.yixu.MainActivity`, ORIGIN = 'https://appassets.androidplatform.net'
export const adb = (...args: string[]): string => execFileSync(ADB, ['-s', SERIAL, ...args], { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 })
export const fileOnDevice = (path: string): Buffer => execFileSync(ADB, ['-s', SERIAL, 'exec-out', 'cat', path], { maxBuffer: 256 * 1024 * 1024 })
export const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
export const sha256 = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex')
/** The window that has the keys right now, as Android names it. */
export const inFront = (): string => adb('shell', 'dumpsys', 'window').split('\n').find((line) => line.includes('mCurrentFocus'))?.trim() ?? ''
export async function until(what: string, test: () => boolean | Promise<boolean>, patience = 10_000): Promise<void> {
  for (const end = Date.now() + patience; Date.now() < end; await sleep(200)) if (await test()) return
  throw new Error(`Waited in vain: ${what}`)
}
/** What the phone's store of photos or downloads has from this app. */
export function kept(shelf: 'images' | 'downloads'): Array<{ name: string, folder: string, size: number, type: string, pending: string }> {
  const listed = adb('shell', 'content', 'query', '--uri', `content://media/external/${shelf === 'images' ? 'images/media' : 'downloads'}`, '--projection', '_display_name:relative_path:_size:mime_type:is_pending:owner_package_name')
  return listed.split('\n').filter((line) => line.includes(`owner_package_name=${PACKAGE}`)).map((line) => {
    const value = (key: string) => new RegExp(`${key}=(.*?)(?:, \\w+=|\\s*$)`).exec(line)?.[1] ?? ''
    return { name: value('_display_name'), folder: value('relative_path'), size: Number(value('_size')), type: value('mime_type'), pending: value('is_pending') }
  })
}
/**
 * Whether adb acts as root on the device. Only a test device lets it (an emulator with a plain system image); as root adb may read
 * what no app may, so a test that asks "can a stranger read this?" has to run without it.
 */
export async function root(wanted: boolean): Promise<boolean> {
  const is = () => adb('shell', 'id', '-u').trim() === '0'
  if (is() === wanted) return true
  let said: string
  try { said = adb(wanted ? 'root' : 'unroot') } catch (error) { said = String(error) }
  if (/cannot run as root/.test(said)) return false // an ordinary phone
  // adb on the device starts anew for this, and is away for a moment.
  for (let attempt = 0; attempt < 20; attempt++) {
    await sleep(1000)
    try { adb('wait-for-device'); if (is() === wanted) return true } catch { /* not back yet */ }
  }
  return false
}
/**
 * Takes away what the app saved to the photos and downloads, through the phone's own list of files. A file that is only deleted
 * stays on that list, and the phone then refuses the next file of the same name (the shell saves it under another name then).
 */
export function forget(): void {
  const ours = ["_data LIKE '/storage/emulated/0/Pictures/衣序/%'", ...['衣序', 'yixu-check', 'etcpasswd'].map((start) => `_data LIKE '/storage/emulated/0/Download/${start}%'`)].join(' OR ')
  adb('shell', `content delete --uri content://media/external/file --where "${ours}"`)
  adb('shell', 'rm', '-rf', '/sdcard/Pictures/衣序', '/sdcard/Download/衣序*', '/sdcard/Download/yixu-check*', '/sdcard/Download/etcpasswd*')
}
/**
 * Switches the phone between its dark and its light look. Android 10 does not let adb do that as it is; a test device has `su`,
 * and with it the switch is made without adb starting anew (which would cut the tool off from the page).
 */
export function night(dark: boolean): void {
  const order = ['cmd', 'uimode', 'night', dark ? 'yes' : 'no'], done = (said: string) => said.includes(`Night mode: ${dark ? 'yes' : 'no'}`)
  if (done(adb('shell', ...order))) return
  let said: string
  try { said = adb('shell', 'su', '0', ...order) } catch (error) { said = String(error) }
  if (!done(said)) throw new Error(`The device did not switch to its ${dark ? 'dark' : 'light'} look: ${said.trim().split('\n')[0]}`)
}
/**
 * The app as a person finds it after installing: nothing in it, nothing of it among the phone's photos and downloads, the phone in its light look.
 *
 * The first time anything takes the whole screen on a phone, Android itself explains how to leave it (“Viewing full screen”), and until
 * its button is tapped that explanation has the keys: back does not reach the app. On the test phone it counts as read, as it is on a
 * phone that has ever played a video over the whole screen.
 *
 * It does not ask GitHub for a newer version: GitHub counts how often it is asked from here, and answers sixty times an hour.
 */
export function freshApp(): void {
  adb('shell', 'am', 'force-stop', PACKAGE)
  adb('shell', 'pm', 'clear', PACKAGE)
  forget()
  night(false)
  adb('shell', 'settings', 'put', 'secure', 'immersive_mode_confirmations', 'confirmed')
  if (!NORMAL) updatesFrom('https://127.0.0.1:9')
  adb('shell', 'am', 'start', '-W', '-n', WINDOW)
}
/** Where the app looks for a newer version of itself from its next start on. Only a package built for testing heeds this. */
export const updatesFrom = (place: string): void => { adb('shell', `run-as ${PACKAGE} sh -c 'mkdir -p files && (echo ${place}; echo ${place}/archive) > files/update-from.txt'`) }

/** What is on the phone's screen, whosever window it is: each part with its words, the name its maker gave it and its middle. Empty while the screen is moving. */
export function onScreen(): Array<{ text: string, id: string, switch: boolean, x: number, y: number }> {
  let said: string
  try { adb('shell', 'uiautomator', 'dump', '/data/local/tmp/yixu-screen.xml'); said = adb('shell', 'cat', '/data/local/tmp/yixu-screen.xml') } catch { return [] }
  return [...said.matchAll(/<node [^>]*>/g)].map(([node]) => {
    const value = (key: string) => new RegExp(` ${key}="([^"]*)"`).exec(node)?.[1] ?? '', [left, top, right, bottom] = (value('bounds').match(/\d+/g) ?? []).map(Number) as [number, number, number, number]
    return { text: value('text'), id: value('resource-id'), switch: value('checkable') === 'true', x: Math.round((left + right) / 2), y: Math.round((top + bottom) / 2) }
  })
}
/** Presses a part of the phone's own windows, which the page's tool does not reach, as soon as it is there. */
export async function press(what: string, is: (part: ReturnType<typeof onScreen>[number]) => boolean, patience = 30_000): Promise<void> {
  let found: ReturnType<typeof onScreen>[number] | undefined
  await until(what, () => !!(found = onScreen().find(is)), patience)
  adb('shell', 'input', 'tap', String(found!.x), String(found!.y))
}

/**
 * A web view from before Chrome 105 lacks one function that the test tool itself calls when it asks whether something can be seen.
 * It is given to the tool here, in the tool's own corner of the page and nowhere else: the app has no such function on those
 * phones and is tested without it.
 */
async function helpOldWebView(page: Page): Promise<void> {
  if (await page.evaluate(() => 'checkVisibility' in Element.prototype)) return
  const source = `if (!Element.prototype.checkVisibility) Element.prototype.checkVisibility = function () {
    for (let one = this; one; one = one.parentElement || (one.getRootNode() instanceof ShadowRoot ? one.getRootNode().host : null)) if (getComputedStyle(one).display === 'none') return false
    return this.isConnected
  }`
  const session = await page.context().newCDPSession(page), corners = new Set<string>()
  session.on('Runtime.executionContextCreated', ({ context }) => {
    if ((context.auxData as { type?: string } | undefined)?.type !== 'isolated') return
    // In every page that is opened from now on, before the tool looks at it; and in the one that is open.
    if (!corners.has(context.name)) { corners.add(context.name); void session.send('Page.addScriptToEvaluateOnNewDocument', { source, worldName: context.name }).catch(() => undefined) }
    void session.send('Runtime.evaluate', { expression: source, contextId: context.id }).catch(() => undefined)
  })
  await session.send('Runtime.enable')
}

/**
 * The page of the app that is open on the device. What goes wrong in it is written into `problems`: an error, and a request to any
 * place but the package itself and the places named in `own` (the server the app is connected to).
 * Light or dark is left to the phone: the tool would otherwise hold the page at light.
 */
export async function attach(problems: string[], own: string[] = []): Promise<{ device: AndroidDevice, page: Page }> {
  let device: AndroidDevice | undefined
  // The tool asks every phone that adb lists, and one whose adb is starting anew right then gives no answer.
  const list = () => android.devices({ port: Number(process.env.ANDROID_ADB_SERVER_PORT || 5037), omitDriverInstall: true }).catch(() => [])
  await until(`adb lists ${SERIAL}`, async () => !!(device = (await list()).find((one) => one.serial() === SERIAL)), 20_000)
  const page = await (await device!.webView({ pkg: PACKAGE })).page()
  await page.emulateMedia({ colorScheme: null })
  await helpOldWebView(page)
  // A normal package asks GitHub and nobody else, once a day. Here it has done so today.
  if (NORMAL) await page.evaluate(() => localStorage.setItem('yixu:update-looked', JSON.stringify({ type: 'number', data: Date.now() })))
  page.on('pageerror', (error) => problems.push(`pageerror: ${error.message}`))
  page.on('console', (message) => { if (message.type() === 'error') problems.push(`console: ${message.text()}`) })
  page.on('request', (request) => { if (![ORIGIN, ...own].some((place) => request.url().startsWith(`${place}/`)) && !/^(data|blob):/.test(request.url())) problems.push(`request to another place: ${request.url()}`) })
  return { device: device!, page }
}
